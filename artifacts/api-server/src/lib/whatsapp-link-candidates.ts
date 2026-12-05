/**
 * whatsapp-link-candidates.ts
 *
 * Persisted "مراجعة الربط" (link review) inbox.
 *
 * Candidate generation runs ONLY on the queue pass (`autoAcceptWhatsAppSuggestions`
 * -> `persistWhatsAppLinkCandidates`). `GET /social/whatsapp/link-reviews` is a
 * dumb paginated read over `mena_whatsapp_link_candidates` joined with message
 * text, stored media previews and sender display names — opening the Catalog
 * never runs pairing rules or vision.
 */

import { randomUUID } from "node:crypto";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db, menaWhatsAppMessages } from "@workspace/db";
import {
  menaWhatsAppLinkCandidates,
  type WhatsAppLinkCandidateStatus,
} from "@workspace/db/schema";
import type {
  WhatsAppAssociationSuggestion,
  WhatsAppLinkEvidence,
  WhatsAppSuggestionMessage,
} from "./whatsapp-association-suggestions.ts";
import { isConfirmedWhatsAppMediaGroupSource } from "./whatsapp-album-relations.ts";
import { sameWhatsAppSender } from "./whatsapp-message-sender.ts";
import {
  getWhatsAppSenderPolicies,
  senderPolicyBlocksAutoLink,
} from "./whatsapp-sender-registry.ts";

export const WHATSAPP_LINK_CANDIDATE_ENGINE_VERSION = "v2";

export function isOptionalCandidateTableUnavailable(error: unknown): boolean {
  const code = (error as { code?: string; cause?: { code?: string } } | null)?.code ??
    (error as { cause?: { code?: string } } | null)?.cause?.code;
  return code === "42P01" || error instanceof TypeError;
}

function fallbackRule(reason: string): WhatsAppLinkEvidence["rule"] {
  if (reason.includes("REPLY")) return "reply";
  if (reason.includes("UNAMBIGUOUS")) return "unambiguous_album";
  if (reason.includes("ALBUM")) return "album";
  if (reason.includes("MODEL") || reason.includes("SKU") || reason.includes("IDENTIFIER")) return "model_or_sku";
  if (reason.includes("CONTINUATION")) return "continuation";
  if (reason.includes("VISION")) return "vision";
  if (reason.includes("LEXICAL") || reason.includes("TOKEN")) return "lexical";
  return "proximity";
}

function fallbackConfidence(reason: string): number {
  if (reason.includes("REPLY") || reason.includes("UNAMBIGUOUS")) return 0.95;
  if (reason.includes("MODEL") || reason.includes("SKU")) return 0.85;
  if (reason.includes("LEXICAL") || reason.includes("CONTINUATION")) return 0.65;
  return 0.4;
}

/** Normalize a suggestion into the persisted row shape (pure, testable). */
export function toLinkCandidateRecord(input: {
  suggestion: WhatsAppAssociationSuggestion;
  sourceMessage: WhatsAppSuggestionMessage;
  candidateMessage: WhatsAppSuggestionMessage;
  allMessages?: readonly WhatsAppSuggestionMessage[];
}): {
  candidateMessageId: string;
  candidateGroupKey: string;
  candidateMediaGroupId: string | null;
  reason: string;
  rule: string;
  confidence: number;
  autoAcceptable: boolean;
  evidence: Record<string, unknown>;
} | null {
  const { suggestion, sourceMessage, candidateMessage } = input;
  // Never surface cross-sender pairs or intra-album self-links in review.
  if (!sameWhatsAppSender(sourceMessage.senderId, candidateMessage.senderId)) return null;
  if (
    sourceMessage.mediaGroupId &&
    sourceMessage.mediaGroupId === candidateMessage.mediaGroupId &&
    isConfirmedWhatsAppMediaGroupSource(sourceMessage.mediaGroupSource) &&
    isConfirmedWhatsAppMediaGroupSource(candidateMessage.mediaGroupSource)
  ) return null;
  const evidence: WhatsAppLinkEvidence = suggestion.evidence ?? {
    rule: fallbackRule(suggestion.reason),
    autoAcceptable: false,
    confidence: fallbackConfidence(suggestion.reason),
  };
  const albumMediaGroupId =
    suggestion.candidateMediaGroupId ??
    (suggestion.candidateGroupKey.startsWith("album:")
      ? suggestion.candidateGroupKey.slice("album:".length)
      : null);
  const candidateIds = albumMediaGroupId && input.allMessages
    ? input.allMessages
        .filter((item) =>
          item.mediaGroupId === albumMediaGroupId &&
          isConfirmedWhatsAppMediaGroupSource(item.mediaGroupSource),
        )
        .map((item) => item.id)
        .sort()
    : [];
  if (candidateIds.length === 0) candidateIds.push(suggestion.candidateMessageId);
  return {
    candidateMessageId: suggestion.candidateMessageId,
    candidateGroupKey: suggestion.candidateGroupKey,
    candidateMediaGroupId: albumMediaGroupId,
    reason: suggestion.reason,
    rule: evidence.rule,
    confidence: Math.max(0, Math.min(1, evidence.confidence)),
    autoAcceptable: evidence.autoAcceptable,
    evidence: {
      ...evidence,
      candidateMediaCount: suggestion.candidateMediaCount,
      candidateMessageIds: candidateIds,
    },
  };
}

export async function persistWhatsAppLinkCandidates(input: {
  workspaceId: string;
  instanceName: string;
  groupId: string;
  suggestionsByMessage: Map<string, WhatsAppAssociationSuggestion[]>;
  messagesById: ReadonlyMap<string, WhatsAppSuggestionMessage>;
  decisions: ReadonlyMap<string, WhatsAppContentAssociationDecisionLike>;
  decidedPairs?: ReadonlySet<string>;
}): Promise<{ upserted: number }> {
  if (typeof (db as { insert?: unknown }).insert !== "function") return { upserted: 0 };
  if (!(await isWhatsAppLinkCandidateTableAvailable())) return { upserted: 0 };
  const records: {
    suggestion: WhatsAppAssociationSuggestion;
    sourceMessage: WhatsAppSuggestionMessage;
    candidateMessage: WhatsAppSuggestionMessage;
    row: NonNullable<ReturnType<typeof toLinkCandidateRecord>>;
  }[] = [];
  for (const suggestions of input.suggestionsByMessage.values()) {
    for (const suggestion of suggestions) {
      const sourceMessage = input.messagesById.get(suggestion.sourceMessageId);
      const candidateMessage = input.messagesById.get(suggestion.candidateMessageId);
      if (!sourceMessage || !candidateMessage) continue;
      const pairKey = [suggestion.sourceMessageId, suggestion.candidateMessageId].sort().join("\u0000");
      if (input.decisions.has(pairKey) || input.decidedPairs?.has(pairKey)) continue;
      const row = toLinkCandidateRecord({
        suggestion,
        sourceMessage,
        candidateMessage,
        allMessages: [...input.messagesById.values()],
      });
      if (row) records.push({ suggestion, sourceMessage, candidateMessage, row });
    }
  }
  if (records.length === 0) return { upserted: 0 };

  try {
    const policies = await getWhatsAppSenderPolicies(
      input.workspaceId,
      input.instanceName,
      input.groupId,
    );
    const sourceIds = [...new Set(records.map((item) => item.suggestion.sourceMessageId))];
    const ownerRows = await db
      .select({ id: menaWhatsAppMessages.id, ownerId: menaWhatsAppMessages.ownerId })
      .from(menaWhatsAppMessages)
      .where(and(
        eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
        inArray(menaWhatsAppMessages.id, sourceIds),
      ));
    const ownerId = ownerRows[0]?.ownerId;
    if (!ownerId) return { upserted: 0 };
    const now = new Date();
    let upserted = 0;
    for (const { suggestion, sourceMessage, row } of records) {
      if (senderPolicyBlocksAutoLink(sourceMessage.senderId, policies)) continue;
      await db
        .insert(menaWhatsAppLinkCandidates)
        .values({
          id: randomUUID(),
          ownerId,
          workspaceId: input.workspaceId,
          instanceName: input.instanceName,
          groupId: input.groupId,
          sourceMessageId: suggestion.sourceMessageId,
          candidateMessageId: row.candidateMessageId,
          candidateGroupKey: row.candidateGroupKey,
          candidateMediaGroupId: row.candidateMediaGroupId,
          reason: row.reason,
          rule: row.rule,
          confidence: row.confidence,
          autoAcceptable: row.autoAcceptable,
          evidence: row.evidence,
          status: "pending",
          engineVersion: WHATSAPP_LINK_CANDIDATE_ENGINE_VERSION,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [
            menaWhatsAppLinkCandidates.workspaceId,
            menaWhatsAppLinkCandidates.instanceName,
            menaWhatsAppLinkCandidates.groupId,
            menaWhatsAppLinkCandidates.sourceMessageId,
            menaWhatsAppLinkCandidates.candidateGroupKey,
            menaWhatsAppLinkCandidates.engineVersion,
          ],
          set: {
            reason: row.reason,
            rule: row.rule,
            confidence: row.confidence,
            autoAcceptable: row.autoAcceptable,
            evidence: row.evidence,
            updatedAt: now,
          },
        });
      upserted += 1;
    }
    return { upserted };
  } catch (error) {
    if (!isOptionalCandidateTableUnavailable(error)) throw error;
    return { upserted: 0 };
  }
}

export type WhatsAppContentAssociationDecisionLike = "accepted" | "rejected" | "dismissed";

// Probed OUTSIDE any transaction and cached per `db` instance. Catching a
// `42P01` error inside an open PostgreSQL transaction does not clear the
// aborted state — COMMIT would silently roll back the caller's writes.
const candidateTableAvailability = new WeakMap<object, Promise<boolean>>();

export function isWhatsAppLinkCandidateTableAvailable(): Promise<boolean> {
  if (typeof (db as { execute?: unknown }).execute !== "function") {
    return Promise.resolve(false);
  }
  const key = db as unknown as object;
  let probe = candidateTableAvailability.get(key);
  if (!probe) {
    probe = db
      .execute(sql`select to_regclass('mena_whatsapp_link_candidates') is not null as present`)
      .then((result) => Boolean((result.rows?.[0] as { present?: boolean } | undefined)?.present))
      .catch(() => {
        candidateTableAvailability.delete(key);
        return false;
      });
    candidateTableAvailability.set(key, probe);
  }
  return probe;
}

/**
 * Keep candidate rows in sync when any member of a candidate pair is decided
 * (accepted -> accepted; rejected/dismissed -> dismissed; reset -> superseded if
 * still undecided so a later queue pass can re-surface it cleanly).
 */
export async function syncWhatsAppLinkCandidatesForDecision(input: {
  workspaceId: string;
  instanceName: string;
  groupId: string;
  firstMessageId: string;
  secondMessageId: string;
  decision: WhatsAppContentAssociationDecisionLike | "reset";
  transaction?: Pick<typeof db, "update">;
  tableAvailable?: boolean;
}): Promise<void> {
  const writer = input.transaction ?? db;
  if (typeof (writer as { update?: unknown }).update !== "function") return;
  const available = input.tableAvailable ?? await isWhatsAppLinkCandidateTableAvailable();
  if (!available) return;
  const status: WhatsAppLinkCandidateStatus =
    input.decision === "accepted"
      ? "accepted"
      : input.decision === "reset"
        ? "superseded"
        : "dismissed";
  const endpoints = [input.firstMessageId, input.secondMessageId];
  try {
    // Linking a text to ANY member of an album candidate decides that album's
    // candidate row too, not only the album's first message id.
    const albumRows = await (input.transaction && "select" in input.transaction
      ? (input.transaction as Pick<typeof db, "select">)
      : db)
      .select({ mediaGroupId: menaWhatsAppMessages.mediaGroupId })
      .from(menaWhatsAppMessages)
      .where(and(
        eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
        inArray(menaWhatsAppMessages.id, endpoints),
      ));
    const albumIds = [...new Set(albumRows.flatMap((row) => row.mediaGroupId ? [row.mediaGroupId] : []))];
    const candidateTarget = albumIds.length > 0
      ? or(
          inArray(menaWhatsAppLinkCandidates.candidateMessageId, endpoints),
          inArray(menaWhatsAppLinkCandidates.candidateMediaGroupId, albumIds),
        )
      : inArray(menaWhatsAppLinkCandidates.candidateMessageId, endpoints);
    await writer
      .update(menaWhatsAppLinkCandidates)
      .set({ status, updatedAt: new Date() })
      .where(and(
        eq(menaWhatsAppLinkCandidates.workspaceId, input.workspaceId),
        eq(menaWhatsAppLinkCandidates.instanceName, input.instanceName),
        eq(menaWhatsAppLinkCandidates.groupId, input.groupId),
        inArray(menaWhatsAppLinkCandidates.sourceMessageId, endpoints),
        candidateTarget,
      ));
  } catch (error) {
    if (!isOptionalCandidateTableUnavailable(error)) throw error;
  }
}
