/**
 * Shared "who might pair with this message" context for association rules.
 *
 * The extraction gate (`hasUnresolvedAssociation`), the auto-accept pass and the
 * review screen all ask the same question before running the suggestion engines:
 * which received messages in this group are worth considering as partners for
 * this one? This module is the single place that loads them and maps them to
 * the engine's input shape — the engines are called on what it returns.
 *
 * It reads; it never decides. Pairing policy lives in
 * `findWhatsAppProductBundleSuggestions` / `findWhatsAppAssociationSuggestions`,
 * and accepting/rejecting a pair lives in `decideWhatsAppContentAssociation`.
 *
 * The ±window is a caller choice; exact parents named by explicit replies are
 * loaded regardless of age, while replies to seeds use a bounded newest-first
 * context query. The review screen owns a batched page-level query for the
 * selected conversation but runs the same bundle engine, scoped to the same
 * 10-minute window as the extraction worker.
 */
import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import {
  db,
  menaWhatsAppMessageMedia,
  menaWhatsAppMessages,
} from "@workspace/db";
import type { WhatsAppSuggestionMessage } from "./whatsapp-association-suggestions.ts";
import { resolveWhatsAppSenderWithAliases } from "./whatsapp-message-sender.ts";
import { getWhatsAppSenderAliasMap } from "./whatsapp-sender-registry.ts";
import {
  EMPTY_WHATSAPP_ASSOCIATION_MEDIA_SUMMARY,
  summarizeWhatsAppAssociationMediaRows,
  type WhatsAppAssociationMediaSummary,
} from "./whatsapp-association-media-summary.ts";
import { computeWhatsAppContentKey } from "./whatsapp-content-identity.ts";

export type WhatsAppSuggestionContextSource = {
  id: string;
  workspaceId: string;
  instanceName: string;
  groupId: string | null;
  groupJid: string | null;
  remoteMessageId: string;
  senderId: string | null;
  replyToRemoteId: string | null;
  textBody: string | null;
  caption: string | null;
  mediaAvailable: boolean;
  mediaGroupId: string | null;
  mediaGroupSource: string | null;
  mediaGroupExpectedCount?: number | null;
  messageType?: string | null;
  mediaDownloadStatus?: string | null;
  messageTimestamp: Date | null;
  createdAt: Date;
};

/** Status-aware media counts per message, batched for an association context. */
export async function summarizeWhatsAppMediaByMessage(
  workspaceId: string,
  instanceName: string,
  groupId: string,
  messages: readonly Pick<WhatsAppSuggestionContextSource, "id" | "messageTimestamp">[],
): Promise<Map<string, WhatsAppAssociationMediaSummary>> {
  const timestampsById = new Map(messages.map((message) => [message.id, message.messageTimestamp]));
  const messageIds = [...timestampsById.keys()];
  if (messageIds.length === 0) return new Map();

  const rows = await db
    .select({
      messageId: menaWhatsAppMessageMedia.messageId,
      downloadStatus: menaWhatsAppMessageMedia.downloadStatus,
      failureReason: menaWhatsAppMessageMedia.failureReason,
      sha256: menaWhatsAppMessageMedia.sha256,
      mediaType: menaWhatsAppMessageMedia.mediaType,
    })
    .from(menaWhatsAppMessageMedia)
    .where(and(
      eq(menaWhatsAppMessageMedia.workspaceId, workspaceId),
      eq(menaWhatsAppMessageMedia.instanceName, instanceName),
      eq(menaWhatsAppMessageMedia.groupId, groupId),
      inArray(menaWhatsAppMessageMedia.messageId, messageIds),
    ));

  const rowsByMessage = new Map<string, typeof rows>();
  for (const row of rows) {
    const current = rowsByMessage.get(row.messageId) ?? [];
    current.push(row);
    rowsByMessage.set(row.messageId, current);
  }
  return new Map(messageIds.map((messageId) => [
    messageId,
    summarizeWhatsAppAssociationMediaRows(
      rowsByMessage.get(messageId) ?? [],
      timestampsById.get(messageId),
    ),
  ]));
}

/** Suggestion-ready view of one stored message. */
export function toWhatsAppSuggestionMessage(
  message: WhatsAppSuggestionContextSource,
  mediaSummary: WhatsAppAssociationMediaSummary = EMPTY_WHATSAPP_ASSOCIATION_MEDIA_SUMMARY,
  senderAliases?: ReadonlyMap<string, string>,
): WhatsAppSuggestionMessage {
  return {
    id: message.id,
    remoteMessageId: message.remoteMessageId,
    senderId: resolveWhatsAppSenderWithAliases(message.senderId, senderAliases),
    textBody: message.textBody,
    caption: message.caption,
    mediaAvailable: message.mediaAvailable,
    mediaGroupId: message.mediaGroupId,
    mediaGroupSource: message.mediaGroupSource,
    mediaGroupExpectedCount: message.mediaGroupExpectedCount,
    messageType: message.messageType ?? null,
    mediaDownloadStatus: message.mediaDownloadStatus ?? null,
    messageTimestamp: message.messageTimestamp?.toISOString() ?? null,
    createdAt: message.createdAt.toISOString(),
    replyToRemoteId: message.replyToRemoteId,
    mediaCount: mediaSummary.mediaCount,
    storedMediaCount: mediaSummary.storedMediaCount,
    pendingMediaCount: mediaSummary.pendingMediaCount,
    failedMediaCount: mediaSummary.failedMediaCount,
    expiredMediaCount: mediaSummary.expiredMediaCount,
    imageSha256s: mediaSummary.imageSha256s,
    contentKey: computeWhatsAppContentKey({
      text: message.caption?.trim() ? message.caption : message.textBody,
      imageSha256s: mediaSummary.imageSha256s,
    }),
    workspaceId: message.workspaceId,
    instanceName: message.instanceName,
    groupId: message.groupId,
    groupJid: message.groupJid,
  };
}

export const SUGGESTION_CONTEXT_PROJECTION = {
  source: menaWhatsAppMessages.source,
  id: menaWhatsAppMessages.id,
  workspaceId: menaWhatsAppMessages.workspaceId,
  instanceName: menaWhatsAppMessages.instanceName,
  groupId: menaWhatsAppMessages.groupId,
  groupJid: menaWhatsAppMessages.groupJid,
  remoteMessageId: menaWhatsAppMessages.remoteMessageId,
  senderId: menaWhatsAppMessages.senderId,
  textBody: menaWhatsAppMessages.textBody,
  caption: menaWhatsAppMessages.caption,
  mediaAvailable: menaWhatsAppMessages.mediaAvailable,
  mediaGroupId: menaWhatsAppMessages.mediaGroupId,
  mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
  mediaGroupExpectedCount: menaWhatsAppMessages.mediaGroupExpectedCount,
  messageType: menaWhatsAppMessages.messageType,
  mediaDownloadStatus: menaWhatsAppMessages.mediaDownloadStatus,
  messageTimestamp: menaWhatsAppMessages.messageTimestamp,
  createdAt: menaWhatsAppMessages.createdAt,
  replyToRemoteId: menaWhatsAppMessages.replyToRemoteId,
};

async function hydrateSuggestionContextRows(
  scope: { workspaceId: string; instanceName: string; groupId: string },
  rows: readonly WhatsAppSuggestionContextSource[],
  preloadedSenderAliases?: ReadonlyMap<string, string>,
): Promise<WhatsAppSuggestionMessage[]> {
  if (rows.length === 0) return [];
  const [mediaSummaries, senderAliases] = await Promise.all([
    summarizeWhatsAppMediaByMessage(
      scope.workspaceId,
      scope.instanceName,
      scope.groupId,
      rows.map((row) => ({ id: row.id, messageTimestamp: row.messageTimestamp })),
    ),
    preloadedSenderAliases !== undefined
      ? Promise.resolve(preloadedSenderAliases)
      : getWhatsAppSenderAliasMap(scope.workspaceId, scope.instanceName, scope.groupId),
  ]);
  return rows.map((row) => toWhatsAppSuggestionMessage(
    row,
    mediaSummaries.get(row.id) ?? EMPTY_WHATSAPP_ASSOCIATION_MEDIA_SUMMARY,
    senderAliases,
  ));
}

/**
 * Explicit reply peers regardless of age. Exact parent rows named by the seeds
 * are fetched separately from child replies, so high reply volume cannot evict
 * the message a reply actually references. Child replies are capped at 500 and
 * ordered newest-first with a createdAt fallback.
 *
 * The caller merges this with its window rows (dedupe by id), keeping a viral
 * thread from turning one pass into a full table scan.
 */
export async function loadExplicitReplyPeerRows(
  scope: { workspaceId: string; instanceName: string; groupId: string },
  seedMessages: readonly { remoteMessageId: string; replyToRemoteId: string | null }[],
  preloadedSenderAliases?: ReadonlyMap<string, string>,
): Promise<WhatsAppSuggestionMessage[]> {
  const referencedParentIds = [...new Set(seedMessages.flatMap((message) =>
    message.replyToRemoteId ? [message.replyToRemoteId] : [],
  ))];
  const referencedLocalIds = [...new Set(seedMessages.map((message) => message.remoteMessageId))];
  if (referencedParentIds.length === 0 && referencedLocalIds.length === 0) return [];
  const peerScope = and(
    eq(menaWhatsAppMessages.workspaceId, scope.workspaceId),
    eq(menaWhatsAppMessages.instanceName, scope.instanceName),
    eq(menaWhatsAppMessages.groupId, scope.groupId),
    eq(menaWhatsAppMessages.messageStatus, "received"),
  );
  const effectiveTimestamp = sql<Date>`coalesce(${menaWhatsAppMessages.messageTimestamp}, ${menaWhatsAppMessages.createdAt})`;
  const [parents, replies] = await Promise.all([
    referencedParentIds.length > 0
      ? db
          .select(SUGGESTION_CONTEXT_PROJECTION)
          .from(menaWhatsAppMessages)
          .where(and(
            peerScope,
            inArray(menaWhatsAppMessages.remoteMessageId, referencedParentIds),
          ))
      : Promise.resolve([]),
    referencedLocalIds.length > 0
      ? db
          .select(SUGGESTION_CONTEXT_PROJECTION)
          .from(menaWhatsAppMessages)
          .where(and(
            peerScope,
            inArray(menaWhatsAppMessages.replyToRemoteId, referencedLocalIds),
          ))
          .orderBy(
            desc(effectiveTimestamp),
            desc(menaWhatsAppMessages.createdAt),
            desc(menaWhatsAppMessages.id),
          )
          .limit(500)
      : Promise.resolve([]),
  ]);
  // Keep named parents out of the bounded replies query: a busy announcement
  // can have hundreds of replies and must not evict the exact message a reply
  // pointed to. Newest-first plus createdAt fallback makes the remaining cap
  // deterministic even when the provider omitted its timestamp.
  const rows = [...new Map(
    [...parents, ...replies].map((row) => [row.id, row]),
  ).values()];
  return hydrateSuggestionContextRows(scope, rows.filter(row => row.source !== "archive"), preloadedSenderAliases);
}

export type AssociationAnchor = {
  id: string;
  workspaceId: string;
  instanceName: string;
  groupId: string | null;
  remoteMessageId: string;
  replyToRemoteId: string | null;
  messageTimestamp: Date | null;
  createdAt: Date;
};

/**
 * The received messages of one group whose pairing with `anchor` is worth
 * asking the suggestion engines about: everything within ±`windowMs` of the
 * anchor, plus whatever sits on either side of an explicit reply edge,
 * regardless of age. Mirrors the extraction gate's previous inline query —
 * semantics preserved, call sites unified.
 */
export async function loadAssociationContextRows(
  anchor: AssociationAnchor,
  windowMs: number,
  preloadedSenderAliases?: ReadonlyMap<string, string>,
): Promise<WhatsAppSuggestionMessage[]> {
  if (!anchor.groupId) return [];
  const timestamp = anchor.messageTimestamp ?? anchor.createdAt;
  const start = new Date(timestamp.getTime() - windowMs);
  const end = new Date(timestamp.getTime() + windowMs);
  const rows = await db
    .select(SUGGESTION_CONTEXT_PROJECTION)
    .from(menaWhatsAppMessages)
    .where(and(
      eq(menaWhatsAppMessages.workspaceId, anchor.workspaceId),
      eq(menaWhatsAppMessages.instanceName, anchor.instanceName),
      eq(menaWhatsAppMessages.groupId, anchor.groupId),
      eq(menaWhatsAppMessages.messageStatus, "received"),
      // Center the context on the anchor, not on the oldest messages in the group.
      // Explicit replies can be older than the time window and must still be seen.
      or(
        eq(menaWhatsAppMessages.id, anchor.id),
        and(gte(menaWhatsAppMessages.messageTimestamp, start), lte(menaWhatsAppMessages.messageTimestamp, end)),
        and(isNull(menaWhatsAppMessages.messageTimestamp), gte(menaWhatsAppMessages.createdAt, start), lte(menaWhatsAppMessages.createdAt, end)),
        ...(anchor.replyToRemoteId ? [eq(menaWhatsAppMessages.remoteMessageId, anchor.replyToRemoteId)] : []),
        eq(menaWhatsAppMessages.replyToRemoteId, anchor.remoteMessageId),
      ),
    ))
    // A stable order for the same reason the extraction uses one: the context
    // window is assembled from neighbours, and a neighbour list that reshuffles
    // between reads produces different suggestions from identical data.
    .orderBy(
      asc(menaWhatsAppMessages.messageTimestamp),
      asc(menaWhatsAppMessages.mediaGroupIndex),
      asc(menaWhatsAppMessages.id),
    );
  return hydrateSuggestionContextRows(
    { workspaceId: anchor.workspaceId, instanceName: anchor.instanceName, groupId: anchor.groupId },
    rows,
    preloadedSenderAliases,
  );
}
