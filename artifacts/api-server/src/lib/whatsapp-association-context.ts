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
  menaWhatsAppImageFingerprints,
  menaWhatsAppMessageMedia,
  menaWhatsAppMessages,
} from "@workspace/db";
import type {
  WhatsAppAssociationSuggestion,
  WhatsAppSuggestionMessage,
} from "./whatsapp-association-suggestions.ts";
import {
  EMPTY_WHATSAPP_ASSOCIATION_MEDIA_SUMMARY,
  summarizeWhatsAppAssociationMediaRows,
  type WhatsAppAssociationMediaSummary,
} from "./whatsapp-association-media-summary.ts";
import { parseStoredWhatsAppImageFingerprint, visionGroupingMode } from "./whatsapp-image-fingerprint.ts";
import {
  buildVisionMatchInputs,
  groupVisionMatchDecisions,
  matchWhatsAppImagesToTexts,
  visionReviewSuggestions,
  type VisionFingerprintRow,
  type VisionLinkEdge,
} from "./whatsapp-vision-matching.ts";
import { logger } from "./logger.ts";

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
): WhatsAppSuggestionMessage {
  return {
    id: message.id,
    remoteMessageId: message.remoteMessageId,
    senderId: message.senderId,
    textBody: message.textBody,
    caption: message.caption,
    mediaAvailable: message.mediaAvailable,
    mediaGroupId: message.mediaGroupId,
    mediaGroupSource: message.mediaGroupSource,
    messageTimestamp: message.messageTimestamp?.toISOString() ?? null,
    createdAt: message.createdAt.toISOString(),
    replyToRemoteId: message.replyToRemoteId,
    mediaCount: mediaSummary.mediaCount,
    storedMediaCount: mediaSummary.storedMediaCount,
    pendingMediaCount: mediaSummary.pendingMediaCount,
    failedMediaCount: mediaSummary.failedMediaCount,
    expiredMediaCount: mediaSummary.expiredMediaCount,
    workspaceId: message.workspaceId,
    instanceName: message.instanceName,
    groupId: message.groupId,
    groupJid: message.groupJid,
  };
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
): Promise<WhatsAppSuggestionMessage[]> {
  const referencedParentIds = [...new Set(seedMessages.flatMap((message) =>
    message.replyToRemoteId ? [message.replyToRemoteId] : [],
  ))];
  const referencedLocalIds = [...new Set(seedMessages.map((message) => message.remoteMessageId))];
  if (referencedParentIds.length === 0 && referencedLocalIds.length === 0) return [];
  const peerProjection = {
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
    messageTimestamp: menaWhatsAppMessages.messageTimestamp,
    createdAt: menaWhatsAppMessages.createdAt,
    replyToRemoteId: menaWhatsAppMessages.replyToRemoteId,
  };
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
          .select(peerProjection)
          .from(menaWhatsAppMessages)
          .where(and(
            peerScope,
            inArray(menaWhatsAppMessages.remoteMessageId, referencedParentIds),
          ))
      : Promise.resolve([]),
    referencedLocalIds.length > 0
      ? db
          .select(peerProjection)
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
  if (rows.length === 0) return [];
  const mediaSummaries = await summarizeWhatsAppMediaByMessage(
    scope.workspaceId,
    scope.instanceName,
    scope.groupId,
    rows.map((row) => ({ id: row.id, messageTimestamp: row.messageTimestamp })),
  );
  return rows.map((row) => toWhatsAppSuggestionMessage(
    row,
    mediaSummaries.get(row.id) ?? EMPTY_WHATSAPP_ASSOCIATION_MEDIA_SUMMARY,
  ));
}

/**
 * Vision `review` suggestions recomputed from stored fingerprints.
 *
 * Read-only by design: this never calls a model and never writes an
 * association. The worker already persisted one fingerprint per readable
 * photo; the pure matcher turns those rows back into the same decisions it
 * made, and only the `review` ones become suggestions for the merchant.
 * `auto` decisions stay in the worker's guarded auto-link path, while
 * `orphan` decisions are offered to nobody. A missing fingerprint table, or
 * grouping switched off/shadow, yields no suggestions — never a failed page.
 */
export async function loadWhatsAppVisionReviewSuggestions(
  scope: { workspaceId: string; instanceName: string; groupId: string },
  messages: readonly WhatsAppSuggestionMessage[],
  edges: readonly VisionLinkEdge[] = [],
): Promise<WhatsAppAssociationSuggestion[]> {
  if (visionGroupingMode() !== "live" || messages.length < 2) return [];
  const messageIds = [...new Set(messages.map((message) => message.id))];
  if (messageIds.length === 0) return [];
  try {
    const rows = await db
      .select({
        messageId: menaWhatsAppImageFingerprints.messageId,
        mediaId: menaWhatsAppImageFingerprints.mediaId,
        mediaIndex: menaWhatsAppMessageMedia.mediaIndex,
        fingerprint: menaWhatsAppImageFingerprints.fingerprint,
      })
      .from(menaWhatsAppImageFingerprints)
      .innerJoin(
        menaWhatsAppMessageMedia,
        eq(menaWhatsAppImageFingerprints.mediaId, menaWhatsAppMessageMedia.id),
      )
      .where(and(
        eq(menaWhatsAppImageFingerprints.workspaceId, scope.workspaceId),
        eq(menaWhatsAppMessageMedia.workspaceId, scope.workspaceId),
        eq(menaWhatsAppMessageMedia.instanceName, scope.instanceName),
        eq(menaWhatsAppMessageMedia.groupId, scope.groupId),
        inArray(menaWhatsAppImageFingerprints.messageId, messageIds),
      ));
    const messageOrder = new Map(messages.map((message, index) => [message.id, index]));
    const fingerprintRows: VisionFingerprintRow[] = [...rows]
      .sort((left, right) =>
        (messageOrder.get(left.messageId) ?? Number.MAX_SAFE_INTEGER) -
          (messageOrder.get(right.messageId) ?? Number.MAX_SAFE_INTEGER) ||
        (left.mediaIndex ?? 0) - (right.mediaIndex ?? 0) ||
        left.mediaId.localeCompare(right.mediaId),
      )
      .flatMap((row) => {
        const fingerprint = parseStoredWhatsAppImageFingerprint(row.fingerprint);
        return fingerprint ? [{ messageId: row.messageId, fingerprint }] : [];
      });
    if (fingerprintRows.length === 0) return [];
    const { texts, images } = buildVisionMatchInputs(messages, fingerprintRows);
    if (texts.length === 0 || images.length === 0) return [];
    const groups = groupVisionMatchDecisions(
      matchWhatsAppImagesToTexts(texts, images),
      messages,
    );
    return visionReviewSuggestions({
      groups,
      messagesById: new Map(messages.map((message) => [message.id, message])),
      edges,
    });
  } catch (error) {
    logger.warn(
      { error, workspaceId: scope.workspaceId, groupId: scope.groupId },
      "WHATSAPP_VISION_REVIEW_SUGGESTIONS_UNAVAILABLE",
    );
    return [];
  }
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
): Promise<WhatsAppSuggestionMessage[]> {
  if (!anchor.groupId) return [];
  const timestamp = anchor.messageTimestamp ?? anchor.createdAt;
  const start = new Date(timestamp.getTime() - windowMs);
  const end = new Date(timestamp.getTime() + windowMs);
  const rows = await db
    .select({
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
      messageTimestamp: menaWhatsAppMessages.messageTimestamp,
      createdAt: menaWhatsAppMessages.createdAt,
      replyToRemoteId: menaWhatsAppMessages.replyToRemoteId,
    })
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
    .orderBy(asc(menaWhatsAppMessages.messageTimestamp));
  const mediaSummaries = await summarizeWhatsAppMediaByMessage(
    anchor.workspaceId,
    anchor.instanceName,
    anchor.groupId,
    rows.map((row) => ({ id: row.id, messageTimestamp: row.messageTimestamp })),
  );
  return rows.map((row) => toWhatsAppSuggestionMessage(
    row,
    mediaSummaries.get(row.id) ?? EMPTY_WHATSAPP_ASSOCIATION_MEDIA_SUMMARY,
  ));
}
