/**
 * whatsapp-link-candidates.ts
 *
 * Persisted "مراجعة الربط" (link review) inbox.
 *
 * Candidate generation runs ONLY on the queue pass (`autoAcceptWhatsAppSuggestions`
 * and `runWhatsAppVisionGroupingForGroup` -> `persistWhatsAppLinkCandidates`).
 * Both `GET /social/whatsapp/link-reviews` and `GET /social/whatsapp/groups/:groupJid/messages`
 * read from `mena_whatsapp_link_candidates` and never invoke the pairing rules
 * or vision matcher on page load.
 */

import { randomUUID } from "node:crypto";
import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import { db, menaWhatsAppMessages } from "@workspace/db";
import {
  menaWhatsAppContentAssociations,
  menaWhatsAppLinkCandidates,
  type WhatsAppLinkCandidateStatus,
} from "@workspace/db/schema";
import {
  WHATSAPP_BUNDLE_REASON,
  whatsAppBundleReasonStrength,
  whatsAppSuggestionGroupKey,
  whatsAppSuggestionMessageText,
  type WhatsAppAssociationSuggestion,
  type WhatsAppLinkEvidence,
  type WhatsAppSuggestionMessage,
} from "./whatsapp-association-suggestions.ts";
import {
  WHATSAPP_MEDIA_GROUP_SOURCES,
  isConfirmedWhatsAppMediaGroupSource,
  normalizeWhatsAppCandidateGroupKey,
  whatsAppAlbumGroupKey,
} from "./whatsapp-album-relations.ts";
import { isEmptyWhatsAppAlbumContainer } from "./whatsapp-product-bundle-settle.ts";
import {
  connectedWhatsAppMessageIds,
  isOptionalWhatsAppTableUnavailable,
  whatsappAssociationPairKey,
} from "./whatsapp-content-association-logic.ts";
import { sameWhatsAppSender } from "./whatsapp-message-sender.ts";
import {
  getWhatsAppSenderPolicies,
  senderPolicyBlocksAutoLink,
  type SenderPolicy,
} from "./whatsapp-sender-registry.ts";

export const WHATSAPP_LINK_CANDIDATE_ENGINE_VERSION = "v2";

function reasonStrengthSql(column: ReturnType<typeof sql>) {
  return sql`case ${column}
    when ${WHATSAPP_BUNDLE_REASON.reply} then 7
    when ${WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum} then 6
    when ${WHATSAPP_BUNDLE_REASON.visionMatch} then 5
    when ${WHATSAPP_BUNDLE_REASON.productName} then 4
    when ${WHATSAPP_BUNDLE_REASON.continuation} then 3
    when ${WHATSAPP_BUNDLE_REASON.mediaAfterProduct} then 2
    else 1 end`;
}

// Only an `incomplete_album` placeholder may be refreshed by `visionMatch`;
// other block reasons (such as `price_conflict`, reply issues, or
// `vision_conflict`) keep their stronger rank so review warnings are never
// hidden from the human reviewer.
const INCOMPLETE_ALBUM_NOTE = "incomplete_album";
// Keep JS and PostgreSQL trimming identical (explicit ASCII whitespace bytes,
// avoiding JS-only Unicode whitespace divergence from PG `btrim`).
const EVIDENCE_NOTE_TRIM_CHARS = " \t\r\n";
const EVIDENCE_NOTE_TRIM_RE = /^[ \t\r\n]+|[ \t\r\n]+$/g;

type PendingCandidateGuardInput = {
  reason: string;
  autoAcceptable?: boolean | null;
  evidence: unknown;
};

function hasIncompleteAlbumNote(evidence: unknown): boolean {
  if (typeof evidence !== "object" || evidence === null || Array.isArray(evidence)) {
    return false;
  }
  const note = (evidence as Record<string, unknown>).note;
  return (
    typeof note === "string" &&
    note.replace(EVIDENCE_NOTE_TRIM_RE, "") === INCOMPLETE_ALBUM_NOTE
  );
}

function hasIncompleteAlbumNoteSql(column: ReturnType<typeof sql>) {
  return sql`coalesce(jsonb_typeof(${column}) = 'object' and jsonb_typeof(${column}->'note') = 'string' and btrim(${column}->>'note', ${EVIDENCE_NOTE_TRIM_CHARS}) = ${INCOMPLETE_ALBUM_NOTE}, false)`;
}

function isIncompleteUnambiguousAlbum(candidate: PendingCandidateGuardInput): boolean {
  return (
    candidate.reason === WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum &&
    hasIncompleteAlbumNote(candidate.evidence)
  );
}

function isIncompleteUnambiguousAlbumSql(
  reason: ReturnType<typeof sql>,
  evidence: ReturnType<typeof sql>,
) {
  return sql`(${reason} = ${WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum} and ${hasIncompleteAlbumNoteSql(evidence)})`;
}

/**
 * Decide whether an incoming candidate may replace an existing pending row
 * (pure, testable; mirrored verbatim by `canReplacePendingLinkCandidateSql`).
 *
 * Preserves `whatsAppBundleReasonStrength` globally while allowing a
 * `visionMatch` to refresh a blocked `unambiguousProductAlbum` ONLY when its
 * `evidence.note` is `"incomplete_album"` (for example once vision finishes
 * analyzing the album), and blocks that same `incomplete_album` row from
 * overwriting the vision match right back on the following rule pass
 * (preventing ping-pong). Higher-signal block reasons such as `price_conflict`,
 * reply issues, `vision_conflict`, or a completed album retain rank 6 and may
 * still upgrade above `visionMatch`.
 */
export function canReplacePendingLinkCandidate(
  incoming: PendingCandidateGuardInput,
  existing: PendingCandidateGuardInput,
): boolean {
  if (
    incoming.reason === WHATSAPP_BUNDLE_REASON.visionMatch &&
    isIncompleteUnambiguousAlbum(existing)
  ) {
    return true;
  }
  if (
    existing.reason === WHATSAPP_BUNDLE_REASON.visionMatch &&
    isIncompleteUnambiguousAlbum(incoming)
  ) {
    return false;
  }
  return (
    whatsAppBundleReasonStrength(incoming.reason) >=
    whatsAppBundleReasonStrength(existing.reason)
  );
}

function canReplacePendingLinkCandidateSql() {
  const incomingReason = sql`excluded.reason`;
  const incomingEvidence = sql`excluded.evidence`;
  const existingReason = sql`${menaWhatsAppLinkCandidates.reason}`;
  const existingEvidence = sql`${menaWhatsAppLinkCandidates.evidence}`;
  return sql`((${incomingReason} = ${WHATSAPP_BUNDLE_REASON.visionMatch} and ${isIncompleteUnambiguousAlbumSql(existingReason, existingEvidence)}) or (not (${existingReason} = ${WHATSAPP_BUNDLE_REASON.visionMatch} and ${isIncompleteUnambiguousAlbumSql(incomingReason, incomingEvidence)}) and ${reasonStrengthSql(incomingReason)} >= ${reasonStrengthSql(existingReason)}))`;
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

export type PersistedLinkCandidateRecord = {
  candidateMessageId: string;
  candidateGroupKey: string;
  candidateMediaGroupId: string | null;
  reason: string;
  rule: string;
  confidence: number;
  autoAcceptable: boolean;
  evidence: Record<string, unknown>;
};

export type SelectedLinkCandidate = {
  suggestion: WhatsAppAssociationSuggestion;
  sourceMessage: WhatsAppSuggestionMessage;
  candidateMessage: WhatsAppSuggestionMessage;
  sourceGroupKey: string;
  undirectedGroupPairKey: string;
  row: PersistedLinkCandidateRecord;
};

/** Normalize a suggestion into the persisted row shape (pure, testable). */
export function toLinkCandidateRecord(input: {
  suggestion: WhatsAppAssociationSuggestion;
  sourceMessage: WhatsAppSuggestionMessage;
  candidateMessage: WhatsAppSuggestionMessage;
  allMessages?: readonly WhatsAppSuggestionMessage[];
}): PersistedLinkCandidateRecord | null {
  const { suggestion, sourceMessage, candidateMessage } = input;
  if (suggestion.reason === WHATSAPP_BUNDLE_REASON.album) return null;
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
    (candidateMessage.mediaGroupId &&
    isConfirmedWhatsAppMediaGroupSource(candidateMessage.mediaGroupSource)
      ? candidateMessage.mediaGroupId
      : null) ??
    (suggestion.candidateGroupKey.startsWith("album:")
      ? normalizeWhatsAppCandidateGroupKey(suggestion.candidateGroupKey).slice("album:".length)
      : null);
  const candidateGroupKey = albumMediaGroupId
    ? whatsAppAlbumGroupKey(albumMediaGroupId)
    : normalizeWhatsAppCandidateGroupKey(suggestion.candidateGroupKey);
  const albumMembers = albumMediaGroupId && input.allMessages
    ? input.allMessages.filter((item) =>
        item.mediaGroupId === albumMediaGroupId &&
        isConfirmedWhatsAppMediaGroupSource(item.mediaGroupSource),
      )
    : [];
  // Exclude empty `albumMessage` metadata containers (`!hasText && !mediaAvailable`)
  // while keeping real photos whose bytes are still pending download.
  const candidateIds = albumMembers
    .filter((item) =>
      !isEmptyWhatsAppAlbumContainer({
        textBody: item.textBody,
        caption: item.caption,
        mediaAvailable: item.mediaAvailable,
        mediaCount: item.mediaCount,
        mediaGroupId: item.mediaGroupId,
        mediaGroupSource: item.mediaGroupSource,
      }),
    )
    .map((item) => item.id)
    .sort();
  if (candidateIds.length === 0) candidateIds.push(suggestion.candidateMessageId);
  return {
    candidateMessageId: suggestion.candidateMessageId,
    candidateGroupKey,
    candidateMediaGroupId: albumMediaGroupId,
    reason: suggestion.reason,
    rule: evidence.rule,
    confidence: Math.max(0, Math.min(1, evidence.confidence)),
    autoAcceptable: evidence.autoAcceptable,
    evidence: {
      ...evidence,
      candidateMediaCount: suggestion.candidateMediaCount,
      candidateMessageIds: candidateIds,
      ...(albumMediaGroupId ? { candidateMediaGroupId: albumMediaGroupId } : {}),
    },
  };
}

function compareSelectedCandidateStrength(
  incoming: SelectedLinkCandidate,
  existing: SelectedLinkCandidate,
): number {
  const strengthDiff =
    whatsAppBundleReasonStrength(incoming.row.reason) -
    whatsAppBundleReasonStrength(existing.row.reason);
  if (strengthDiff !== 0) return strengthDiff;
  const confidenceDiff = incoming.row.confidence - existing.row.confidence;
  if (confidenceDiff !== 0) return confidenceDiff;
  // Prefer the text-bearing message as source so review cards read text -> photos.
  const incomingHasText = whatsAppSuggestionMessageText(incoming.sourceMessage) ? 1 : 0;
  const existingHasText = whatsAppSuggestionMessageText(existing.sourceMessage) ? 1 : 0;
  if (incomingHasText !== existingHasText) return incomingHasText - existingHasText;
  const srcCompare = existing.suggestion.sourceMessageId.localeCompare(
    incoming.suggestion.sourceMessageId,
  );
  if (srcCompare !== 0) return srcCompare;
  return existing.row.candidateMessageId.localeCompare(incoming.row.candidateMessageId);
}

/**
 * Filter and deduplicate review candidates before writing (pure, testable):
 * - Drops pairs already decided directly (`decisions` / `decidedPairs`).
 * - Drops pairs whose accepted/confirmed-album components already intersect
 *   (already bundled together) or carry a cross-component rejection/dismissal.
 * - Collapses mirrored (`P -> T` vs `T -> P`) and same-album duplicate rows
 *   into one canonical candidate, keeping the strongest evidence.
 */
export function selectLinkCandidatesToPersist(input: {
  suggestionsByMessage: ReadonlyMap<string, readonly WhatsAppAssociationSuggestion[]>;
  messagesById: ReadonlyMap<string, WhatsAppSuggestionMessage>;
  decisions: ReadonlyMap<string, WhatsAppContentAssociationDecisionLike>;
  decidedPairs?: ReadonlySet<string>;
}): SelectedLinkCandidate[] {
  const allMessages = [...input.messagesById.values()];
  const albumMembersById = new Map<string, string[]>();
  for (const message of allMessages) {
    if (!message.mediaGroupId || !isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource)) {
      continue;
    }
    const members = albumMembersById.get(message.mediaGroupId) ?? [];
    members.push(message.id);
    albumMembersById.set(message.mediaGroupId, members);
  }

  const edges = [...input.decisions].map(([pair, decision]) => {
    const [leftMessageId, rightMessageId] = pair.split("\u0000");
    return { leftMessageId, rightMessageId, decision };
  });
  const componentCache = new Map<string, string[]>();
  const expandedComponentFor = (message: WhatsAppSuggestionMessage): string[] => {
    const cacheKey = whatsAppSuggestionGroupKey(message);
    const cached = componentCache.get(cacheKey);
    if (cached) return cached;
    const seeds =
      message.mediaGroupId && isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource)
        ? (albumMembersById.get(message.mediaGroupId) ?? [message.id])
        : [message.id];
    const members = new Set<string>();
    for (const seed of seeds) {
      for (const connectedId of connectedWhatsAppMessageIds(seed, edges)) {
        members.add(connectedId);
        const connectedMsg = input.messagesById.get(connectedId);
        if (
          connectedMsg?.mediaGroupId &&
          isConfirmedWhatsAppMediaGroupSource(connectedMsg.mediaGroupSource)
        ) {
          for (const siblingId of albumMembersById.get(connectedMsg.mediaGroupId) ?? []) {
            members.add(siblingId);
          }
        }
      }
    }
    const resolved = [...members];
    componentCache.set(cacheKey, resolved);
    return resolved;
  };

  const isClaimedMediaForExternalLink = (
    message: WhatsAppSuggestionMessage,
    component: readonly string[],
  ): boolean => {
    const isAlbum = Boolean(
      message.mediaGroupId &&
      isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource),
    );
    const ownIds = isAlbum && message.mediaGroupId
      ? (albumMembersById.get(message.mediaGroupId) ?? [message.id])
      : [message.id];
    const ownSet = new Set(ownIds);
    const hasExternalText = component.some((id) => {
      if (ownSet.has(id)) return false;
      const peer = input.messagesById.get(id);
      return Boolean(peer && whatsAppSuggestionMessageText(peer));
    });
    if (!hasExternalText) return false;
    return isAlbum || !whatsAppSuggestionMessageText(message);
  };

  const chosenByGroupPair = new Map<string, SelectedLinkCandidate>();
  for (const suggestions of input.suggestionsByMessage.values()) {
    for (const suggestion of suggestions) {
      const sourceMessage = input.messagesById.get(suggestion.sourceMessageId);
      const candidateMessage = input.messagesById.get(suggestion.candidateMessageId);
      if (!sourceMessage || !candidateMessage) continue;
      if (sourceMessage.id === candidateMessage.id) continue;
      const pairKey = whatsappAssociationPairKey(
        suggestion.sourceMessageId,
        suggestion.candidateMessageId,
      );
      if (input.decisions.has(pairKey) || input.decidedPairs?.has(pairKey)) continue;

      const sourceComponent = expandedComponentFor(sourceMessage);
      const candidateComponent = expandedComponentFor(candidateMessage);
      const sourceSet = new Set(sourceComponent);
      if (candidateComponent.some((id) => sourceSet.has(id))) continue;
      const blockedAcrossComponents = sourceComponent.some((srcId) =>
        candidateComponent.some((candId) => {
          const decision = input.decisions.get(whatsappAssociationPairKey(srcId, candId));
          return decision === "rejected" || decision === "dismissed" ||
            input.decidedPairs?.has(whatsappAssociationPairKey(srcId, candId));
        }),
      );
      if (blockedAcrossComponents) continue;

      const row = toLinkCandidateRecord({
        suggestion,
        sourceMessage,
        candidateMessage,
        allMessages,
      });
      if (!row) continue;
      // Do not surface competing non-reply candidates against a media-only photo
      // or confirmed album already accepted into another text-bearing bundle.
      if (
        row.rule !== "reply" &&
        (isClaimedMediaForExternalLink(sourceMessage, sourceComponent) ||
          isClaimedMediaForExternalLink(candidateMessage, candidateComponent))
      ) {
        continue;
      }

      const sourceGroupKey = whatsAppSuggestionGroupKey(sourceMessage);
      const undirectedGroupPairKey = whatsappAssociationPairKey(
        sourceGroupKey,
        row.candidateGroupKey,
      );
      const selected: SelectedLinkCandidate = {
        suggestion,
        sourceMessage,
        candidateMessage,
        sourceGroupKey,
        undirectedGroupPairKey,
        row,
      };
      const prior = chosenByGroupPair.get(undirectedGroupPairKey);
      if (!prior || compareSelectedCandidateStrength(selected, prior) > 0) {
        chosenByGroupPair.set(undirectedGroupPairKey, selected);
      }
    }
  }
  return [...chosenByGroupPair.values()];
}

/** Human decisions adjust the displayed review score only. No score can confer auto-accept. */
export function calibratedReviewConfidence(base: number, accepted: number, total: number): number {
  if (total < 20) return base;
  const delta = Math.max(-0.1, Math.min(0.1, (accepted - base * total) / (total + 40)));
  return Math.round(100 * Math.min(0.95, Math.max(0.05, base + delta))) / 100;
}

async function reviewHistory(scope: { workspaceId: string; groupId: string; instanceName: string }) {
  const counts = new Map<string, { total: number; accepted: number }>();
  if (typeof db.execute !== "function") return counts;
  try {
    // Only direct human decisions; a sibling's status or a system acceptance is not a label.
    const result = await db.execute(sql`
      select c.rule, m.sender_id, count(*)::int as total,
             count(*) filter (where a.decision = 'accepted')::int as accepted
      from ${menaWhatsAppLinkCandidates} c join ${menaWhatsAppContentAssociations} a
        on a.workspace_id = c.workspace_id and a.instance_name = c.instance_name and a.group_id = c.group_id
       and a.left_message_id = least(c.source_message_id,c.candidate_message_id)
       and a.right_message_id = greatest(c.source_message_id,c.candidate_message_id)
      join ${menaWhatsAppMessages} m on m.workspace_id=c.workspace_id and m.id=c.source_message_id
        and m.group_id=c.group_id and m.instance_name=c.instance_name
      where c.workspace_id = ${scope.workspaceId} and c.instance_name = ${scope.instanceName}
        and c.group_id = ${scope.groupId} and c.engine_version = ${WHATSAPP_LINK_CANDIDATE_ENGINE_VERSION}
        and c.status in ('accepted','dismissed') and a.decided_by not like 'whatsapp-%'
        and a.decision in ('accepted','rejected') and c.evidence->>'note' is null
      group by grouping sets ((c.rule,m.sender_id),(c.rule)) having count(*) >= 20`);
    for (const row of result.rows) counts.set(`${row.rule}\0${row.sender_id ?? ""}`, {total: Number(row.total), accepted: Number(row.accepted)});
  } catch {
    // Optional calibration must not prevent persisting review candidates.
    return counts;
  }
  return counts;
}

const LINK_CANDIDATE_UPSERT_BATCH_SIZE = 50;

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

export async function persistWhatsAppLinkCandidates(input: {
  workspaceId: string;
  instanceName: string;
  groupId: string;
  suggestionsByMessage: ReadonlyMap<string, readonly WhatsAppAssociationSuggestion[]>;
  messagesById: ReadonlyMap<string, WhatsAppSuggestionMessage>;
  decisions: ReadonlyMap<string, WhatsAppContentAssociationDecisionLike>;
  decidedPairs?: ReadonlySet<string>;
  policies?: ReadonlyMap<string, SenderPolicy>;
}): Promise<{ upserted: number }> {
  if (typeof (db as { insert?: unknown }).insert !== "function") return { upserted: 0 };
  if (!(await isWhatsAppLinkCandidateTableAvailable())) return { upserted: 0 };
  const records = selectLinkCandidatesToPersist(input);
  if (records.length === 0) return { upserted: 0 };

  try {
    const policies =
      input.policies ??
      await getWhatsAppSenderPolicies(input.workspaceId, input.instanceName, input.groupId);
    const eligible = records.filter(
      ({ sourceMessage }) => !senderPolicyBlocksAutoLink(sourceMessage.senderId, policies),
    );
    if (eligible.length === 0) return { upserted: 0 };

    const history = await reviewHistory(input);
    for (const { row, sourceMessage } of eligible) {
      const sample = history.get(`${row.rule}\0${sourceMessage.senderId ?? ""}`) ?? history.get(`${row.rule}\0`);
      if (!sample || row.evidence.note || row.autoAcceptable) continue;
      row.confidence = calibratedReviewConfidence(row.confidence, sample.accepted, sample.total);
      row.evidence = { ...row.evidence, confidence: row.confidence, reviewSample: sample.total };
    }
    const sourceIds = [...new Set(eligible.map((item) => item.suggestion.sourceMessageId))];
    const candidateIds = [...new Set(eligible.map((item) => item.row.candidateMessageId))];
    const involvedIds = [...new Set([...sourceIds, ...candidateIds])];
    const [ownerRows, existingRows] = await Promise.all([
      db
        .select({ id: menaWhatsAppMessages.id, ownerId: menaWhatsAppMessages.ownerId })
        .from(menaWhatsAppMessages)
        .where(and(
          eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
          inArray(menaWhatsAppMessages.id, sourceIds),
        )),
      // Check existing non-superseded rows in this group so we never write a
      // mirrored (B -> A) twin alongside an already-stored (A -> B) row, and
      // so unchanged/decided rows can be skipped before taking row locks.
      db
        .select({
          id: menaWhatsAppLinkCandidates.id,
          reason: menaWhatsAppLinkCandidates.reason,
          autoAcceptable: menaWhatsAppLinkCandidates.autoAcceptable,
          sourceMessageId: menaWhatsAppLinkCandidates.sourceMessageId,
          candidateMessageId: menaWhatsAppLinkCandidates.candidateMessageId,
          candidateGroupKey: menaWhatsAppLinkCandidates.candidateGroupKey,
          status: menaWhatsAppLinkCandidates.status,
          evidence: menaWhatsAppLinkCandidates.evidence,
        })
        .from(menaWhatsAppLinkCandidates)
        .where(and(
          eq(menaWhatsAppLinkCandidates.workspaceId, input.workspaceId),
          eq(menaWhatsAppLinkCandidates.instanceName, input.instanceName),
          eq(menaWhatsAppLinkCandidates.groupId, input.groupId),
          eq(menaWhatsAppLinkCandidates.engineVersion, WHATSAPP_LINK_CANDIDATE_ENGINE_VERSION),
          ne(menaWhatsAppLinkCandidates.status, "superseded"),
          or(
            inArray(menaWhatsAppLinkCandidates.sourceMessageId, involvedIds),
            inArray(menaWhatsAppLinkCandidates.candidateMessageId, involvedIds),
          ),
        )),
    ]);
    const ownerId = ownerRows[0]?.ownerId;
    if (!ownerId) return { upserted: 0 };

    const existingDirectedByGroupPair = new Map<string, string>();
    const existingByDirectedKey = new Map<string, (typeof existingRows)[number]>();
    for (const existing of existingRows) {
      const srcMsg = input.messagesById.get(existing.sourceMessageId);
      const srcGroupKey = srcMsg
        ? whatsAppSuggestionGroupKey(srcMsg)
        : `message:${existing.sourceMessageId}`;
      const normalizedCandKey = normalizeWhatsAppCandidateGroupKey(
        existing.candidateGroupKey,
      );
      const undirected = whatsappAssociationPairKey(srcGroupKey, normalizedCandKey);
      const directed = `${existing.sourceMessageId}\u0000${existing.candidateGroupKey}`;
      existingDirectedByGroupPair.set(undirected, directed);
      existingByDirectedKey.set(directed, existing);
    }

    const now = new Date();
    const rowsToUpsert: Array<typeof menaWhatsAppLinkCandidates.$inferInsert> = [];
    const bursts = new Map<string, Set<string>>();
    for (const { suggestion, undirectedGroupPairKey, row, sourceMessage, candidateMessage } of eligible) {
      const directedKey = `${suggestion.sourceMessageId}\u0000${row.candidateGroupKey}`;
      const storedDirectedKey = existingDirectedByGroupPair.get(undirectedGroupPairKey);
      if (storedDirectedKey && storedDirectedKey !== directedKey) {
        // The same undirected pair/album link is already persisted in the opposite direction.
        continue;
      }
      const existing = existingByDirectedKey.get(directedKey);
      // Never let a weaker pass (e.g. proximity rules) overwrite a stronger
      // pending candidate (e.g. a vision match). Both passes run back to back
      // on the same group, so without this guard they bounce the same row back
      // and forth on every worker tick and wipe visual evidence.
      // Exception: a vision match may refresh an `incomplete_album`
      // `unambiguousProductAlbum` placeholder (and that placeholder cannot
      // overwrite the vision match back).
      const existingStronger =
        existing !== undefined &&
        existing.status === "pending" &&
        !canReplacePendingLinkCandidate(row, existing);
      const unchangedOrDecided =
        existing !== undefined &&
        (existing.status !== "pending" ||
          existingStronger ||
          (existing.candidateMessageId === row.candidateMessageId &&
            existing.reason === row.reason &&
            canonicalJson(existing.evidence) === canonicalJson(row.evidence)));
      if (!unchangedOrDecided) {
        rowsToUpsert.push({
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
        });
      }
      existingDirectedByGroupPair.set(undirectedGroupPairKey, directedKey);
      if (suggestion.sourceText && !suggestion.candidateText && !row.candidateMediaGroupId &&
          (row.reason === WHATSAPP_BUNDLE_REASON.ambiguousMedia ||
           row.reason === WHATSAPP_BUNDLE_REASON.mediaAfterProduct)) {
        const photos = bursts.get(sourceMessage.id) ?? new Set<string>();
        photos.add(candidateMessage.id);
        bursts.set(sourceMessage.id, photos);
      }
    }
    let upserted = 0;
    for (let i = 0; i < rowsToUpsert.length; i += LINK_CANDIDATE_UPSERT_BATCH_SIZE) {
      const batch = rowsToUpsert.slice(i, i + LINK_CANDIDATE_UPSERT_BATCH_SIZE);
      await db
        .insert(menaWhatsAppLinkCandidates)
        .values(batch)
        .onConflictDoUpdate({
          target: [
            menaWhatsAppLinkCandidates.workspaceId,
            menaWhatsAppLinkCandidates.instanceName,
            menaWhatsAppLinkCandidates.groupId,
            menaWhatsAppLinkCandidates.sourceMessageId,
            menaWhatsAppLinkCandidates.candidateGroupKey,
            menaWhatsAppLinkCandidates.engineVersion,
          ],
          // A cached pass must not move unchanged rows to the front of the
          // inbox, overwrite a decision made while vision was in flight, or
          // downgrade a stronger pending candidate in a concurrent race.
          setWhere: sql`${menaWhatsAppLinkCandidates.status} in ('pending','superseded') and (
            ${menaWhatsAppLinkCandidates.status} = 'superseded' or (
              ${canReplacePendingLinkCandidateSql()} and (
                ${menaWhatsAppLinkCandidates.candidateMessageId} is distinct from excluded.candidate_message_id or
                ${menaWhatsAppLinkCandidates.reason} is distinct from excluded.reason or
                ${menaWhatsAppLinkCandidates.evidence} is distinct from excluded.evidence
              )
            ))`,
          set: {
            candidateMessageId: sql`excluded.candidate_message_id`,
            candidateMediaGroupId: sql`excluded.candidate_media_group_id`,
            reason: sql`excluded.reason`,
            rule: sql`excluded.rule`,
            confidence: sql`excluded.confidence`,
            autoAcceptable: sql`excluded.auto_acceptable`,
            evidence: sql`excluded.evidence`,
            status: sql`case when ${menaWhatsAppLinkCandidates.status} = 'superseded' then 'pending' else ${menaWhatsAppLinkCandidates.status} end`,
            updatedAt: now,
          },
        });
      upserted += batch.length;
    }
    // A previous pass may have seen just the photos. Retire the tentative
    // photo → photo pair only after both text → photo replacements exist.
    const replaced = existingRows.filter((old) =>
      old.status === "pending" && old.reason === WHATSAPP_BUNDLE_REASON.ambiguousMedia &&
      [...bursts.values()].some((photos) =>
        photos.has(old.sourceMessageId) && photos.has(old.candidateMessageId)),
    );
    if (replaced.length) {
      await db.update(menaWhatsAppLinkCandidates).set({ status: "superseded", updatedAt: now })
        .where(and(
          eq(menaWhatsAppLinkCandidates.workspaceId, input.workspaceId),
          eq(menaWhatsAppLinkCandidates.status, "pending"),
          eq(menaWhatsAppLinkCandidates.reason, WHATSAPP_BUNDLE_REASON.ambiguousMedia),
          inArray(menaWhatsAppLinkCandidates.id, replaced.map((old) => old.id)),
        ));
    }
    return { upserted };
  } catch (error) {
    if (!isOptionalWhatsAppTableUnavailable(error)) throw error;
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
 * (accepted -> accepted; rejected/dismissed -> dismissed; reset -> superseded so
 * a later queue pass can re-surface it cleanly).
 */
export async function syncWhatsAppLinkCandidatesForDecision(input: {
  workspaceId: string;
  instanceName: string;
  groupId: string;
  firstMessageId: string;
  secondMessageId: string;
  decision: WhatsAppContentAssociationDecisionLike | "reset";
  acceptedEvidence?: WhatsAppLinkEvidence;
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
  const reader =
    input.transaction && "select" in input.transaction
      ? (input.transaction as Pick<typeof db, "select">)
      : db;
  try {
    // Linking a text to ANY confirmed member of an album decides every candidate
    // row touching that album in either direction (`text -> album` and `sibling -> text`).
    const albumRows = await reader
      .select({
        mediaGroupId: menaWhatsAppMessages.mediaGroupId,
        mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
      })
      .from(menaWhatsAppMessages)
      .where(and(
        eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
        inArray(menaWhatsAppMessages.id, endpoints),
      ));
    const albumIds = [...new Set(albumRows.flatMap((row) =>
      row.mediaGroupId && isConfirmedWhatsAppMediaGroupSource(row.mediaGroupSource)
        ? [row.mediaGroupId]
        : [],
    ))];
    const siblingRows = albumIds.length > 0
      ? await reader
          .select({ id: menaWhatsAppMessages.id })
          .from(menaWhatsAppMessages)
          .where(and(
            eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
            eq(menaWhatsAppMessages.instanceName, input.instanceName),
            eq(menaWhatsAppMessages.groupId, input.groupId),
            inArray(menaWhatsAppMessages.mediaGroupId, albumIds),
            inArray(menaWhatsAppMessages.mediaGroupSource, [...WHATSAPP_MEDIA_GROUP_SOURCES]),
          ))
      : [];
    const allEndpoints = [...new Set([...endpoints, ...siblingRows.map((row) => row.id)])];
    const candidateTarget = albumIds.length > 0
      ? or(
          inArray(menaWhatsAppLinkCandidates.candidateMessageId, allEndpoints),
          inArray(menaWhatsAppLinkCandidates.candidateMediaGroupId, albumIds),
        )
      : inArray(menaWhatsAppLinkCandidates.candidateMessageId, allEndpoints);
    const now = new Date();
    await writer
      .update(menaWhatsAppLinkCandidates)
      .set({ status, updatedAt: now,
        ...(status === "accepted" && input.acceptedEvidence ? {
          rule: input.acceptedEvidence.rule,
          reason: input.acceptedEvidence.rule === "vision" ? WHATSAPP_BUNDLE_REASON.visionMatch :
            input.acceptedEvidence.rule === "reply" ? WHATSAPP_BUNDLE_REASON.reply : WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum,
          confidence: input.acceptedEvidence.confidence,
          autoAcceptable: true,
          // Keep preview/member IDs but discard stale coverage and conflict flags.
          evidence: sql`(${menaWhatsAppLinkCandidates.evidence} - ARRAY['note','analysisPaused','analyzedImages','expectedImages','matchedWords','visionScore','visionBrand','visionModel','imageRoles','coverId','specifications','similarPhotos','reviewSample','sharedTokens','sharedSkus','sharedModels']::text[]) || ${JSON.stringify(input.acceptedEvidence)}::jsonb`,
        } : {}),
      })
      .where(and(
        eq(menaWhatsAppLinkCandidates.workspaceId, input.workspaceId),
        eq(menaWhatsAppLinkCandidates.instanceName, input.instanceName),
        eq(menaWhatsAppLinkCandidates.groupId, input.groupId),
        inArray(menaWhatsAppLinkCandidates.sourceMessageId, allEndpoints),
        candidateTarget,
      ));

    // When a pair is accepted into a text-bearing bundle, supersede other
    // competing pending non-reply candidates touching the claimed media-only
    // photo(s) or confirmed album(s). Text anchors themselves stay open so
    // additional unlinked loose photos can still be suggested to them.
    if (input.decision === "accepted" && menaWhatsAppContentAssociations) {
      const acceptedEdges = await reader
        .select({
          leftMessageId: menaWhatsAppContentAssociations.leftMessageId,
          rightMessageId: menaWhatsAppContentAssociations.rightMessageId,
          decision: menaWhatsAppContentAssociations.decision,
        })
        .from(menaWhatsAppContentAssociations)
        .where(and(
          eq(menaWhatsAppContentAssociations.workspaceId, input.workspaceId),
          eq(menaWhatsAppContentAssociations.instanceName, input.instanceName),
          eq(menaWhatsAppContentAssociations.groupId, input.groupId),
          eq(menaWhatsAppContentAssociations.decision, "accepted"),
        ));
      const typedEdges = acceptedEdges.map((edge) => ({
        leftMessageId: edge.leftMessageId,
        rightMessageId: edge.rightMessageId,
        decision: "accepted" as const,
      }));
      const componentSet = new Set<string>(allEndpoints);
      for (const seed of allEndpoints) {
        for (const id of connectedWhatsAppMessageIds(seed, typedEdges)) {
          componentSet.add(id);
        }
      }
      const componentIds = [...componentSet];
      if (componentIds.length >= 2) {
        const componentRows = await reader
          .select({
            id: menaWhatsAppMessages.id,
            textBody: menaWhatsAppMessages.textBody,
            caption: menaWhatsAppMessages.caption,
            mediaGroupId: menaWhatsAppMessages.mediaGroupId,
            mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
          })
          .from(menaWhatsAppMessages)
          .where(and(
            eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
            inArray(menaWhatsAppMessages.id, componentIds),
          ));
        const componentAlbumIds = [...new Set(componentRows.flatMap((row) =>
          row.mediaGroupId && isConfirmedWhatsAppMediaGroupSource(row.mediaGroupSource)
            ? [row.mediaGroupId]
            : [],
        ))];
        const extraAlbumIds = componentAlbumIds.filter((id) => !albumIds.includes(id));
        const extraSiblingRows = extraAlbumIds.length > 0
          ? await reader
              .select({
                id: menaWhatsAppMessages.id,
                textBody: menaWhatsAppMessages.textBody,
                caption: menaWhatsAppMessages.caption,
                mediaGroupId: menaWhatsAppMessages.mediaGroupId,
                mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
              })
              .from(menaWhatsAppMessages)
              .where(and(
                eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
                eq(menaWhatsAppMessages.instanceName, input.instanceName),
                eq(menaWhatsAppMessages.groupId, input.groupId),
                inArray(menaWhatsAppMessages.mediaGroupId, extraAlbumIds),
                inArray(menaWhatsAppMessages.mediaGroupSource, [...WHATSAPP_MEDIA_GROUP_SOURCES]),
              ))
          : [];
        const allComponentRows = [
          ...new Map(
            [...componentRows, ...extraSiblingRows].map((row) => [row.id, row]),
          ).values(),
        ];
        const hasText = (row: { textBody: string | null; caption: string | null }) =>
          Boolean(row.textBody?.trim() || row.caption?.trim());
        const textRows = allComponentRows.filter(hasText);
        if (textRows.length > 0) {
          const claimedMessageIds = new Set<string>();
          const claimedAlbumIds = new Set<string>();
          for (const albId of componentAlbumIds) {
            const hasExternalText = textRows.some(
              (row) =>
                !(
                  row.mediaGroupId === albId &&
                  isConfirmedWhatsAppMediaGroupSource(row.mediaGroupSource)
                ),
            );
            if (!hasExternalText) continue;
            claimedAlbumIds.add(albId);
            for (const row of allComponentRows) {
              if (
                row.mediaGroupId === albId &&
                isConfirmedWhatsAppMediaGroupSource(row.mediaGroupSource)
              ) {
                claimedMessageIds.add(row.id);
              }
            }
          }
          for (const row of allComponentRows) {
            const inAlbum = Boolean(
              row.mediaGroupId &&
              isConfirmedWhatsAppMediaGroupSource(row.mediaGroupSource),
            );
            if (!inAlbum && !hasText(row)) {
              claimedMessageIds.add(row.id);
            }
          }
          const claimedMsgList = [...claimedMessageIds];
          const claimedAlbList = [...claimedAlbumIds];
          const competingPredicates = [
            ...(claimedMsgList.length > 0
              ? [
                  inArray(menaWhatsAppLinkCandidates.sourceMessageId, claimedMsgList),
                  inArray(menaWhatsAppLinkCandidates.candidateMessageId, claimedMsgList),
                ]
              : []),
            ...(claimedAlbList.length > 0
              ? [inArray(menaWhatsAppLinkCandidates.candidateMediaGroupId, claimedAlbList)]
              : []),
          ];
          const competingMatch = competingPredicates.length > 0
            ? or(...competingPredicates)
            : undefined;
          if (competingMatch) {
            await writer
              .update(menaWhatsAppLinkCandidates)
              .set({ status: "superseded", updatedAt: now })
              .where(and(
                eq(menaWhatsAppLinkCandidates.workspaceId, input.workspaceId),
                eq(menaWhatsAppLinkCandidates.instanceName, input.instanceName),
                eq(menaWhatsAppLinkCandidates.groupId, input.groupId),
                eq(menaWhatsAppLinkCandidates.status, "pending"),
                ne(menaWhatsAppLinkCandidates.rule, "reply"),
                competingMatch,
              ));
          }
        }
      }
    }
  } catch (error) {
    if (!isOptionalWhatsAppTableUnavailable(error)) throw error;
  }
}
