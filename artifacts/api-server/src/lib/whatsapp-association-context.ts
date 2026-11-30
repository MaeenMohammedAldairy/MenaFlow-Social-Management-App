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
 * The ±window is a caller choice; explicit-reply peers are always read
 * regardless of age (an old reply is still answerable to its sender). The
 * review screen owns its own batched page-level query (a page of the selected
 * conversation) but runs the same bundle engine, scoped to the same 10-minute
 * window, as the extraction worker.
 */
import { and, asc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import {
  db,
  menaWhatsAppMessageMedia,
  menaWhatsAppMessages,
} from "@workspace/db";
import type { WhatsAppSuggestionMessage } from "./whatsapp-association-suggestions.ts";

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

/** Count of media rows per message, batched. */
export async function countWhatsAppMediaByMessage(
  workspaceId: string,
  instanceName: string,
  groupId: string,
  messageIds: readonly string[],
): Promise<Map<string, number>> {
  if (messageIds.length === 0) return new Map();
  const rows = await db
    .select({
      messageId: menaWhatsAppMessageMedia.messageId,
    })
    .from(menaWhatsAppMessageMedia)
    .where(and(
      eq(menaWhatsAppMessageMedia.workspaceId, workspaceId),
      eq(menaWhatsAppMessageMedia.instanceName, instanceName),
      eq(menaWhatsAppMessageMedia.groupId, groupId),
      inArray(menaWhatsAppMessageMedia.messageId, [...messageIds]),
    ));
  const counts = new Map<string, number>();
  for (const row of rows) {
    counts.set(row.messageId, (counts.get(row.messageId) ?? 0) + 1);
  }
  return counts;
}

/** Suggestion-ready view of one stored message. */
export function toWhatsAppSuggestionMessage(
  message: WhatsAppSuggestionContextSource,
  mediaCount: number,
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
    mediaCount,
    workspaceId: message.workspaceId,
    instanceName: message.instanceName,
    groupId: message.groupId,
    groupJid: message.groupJid,
  };
}

/**
 * Explicit reply peers (either side of an explicit reply edge) regardless of
 * age. The gate already reads single-anchor peers inline; this is the same
 * union for a batched pass (auto-accept's window picks recent messages, then
 * asks for any peer that an explicit reply names, however old it is).
 *
 * The caller merges this with its window rows (dedupe by id). Bounded so a
 * viral reply cannot turn one pass into a full table scan.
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
      eq(menaWhatsAppMessages.workspaceId, scope.workspaceId),
      eq(menaWhatsAppMessages.instanceName, scope.instanceName),
      eq(menaWhatsAppMessages.groupId, scope.groupId),
      eq(menaWhatsAppMessages.messageStatus, "received"),
      or(
        ...(referencedParentIds.length > 0
          ? [inArray(menaWhatsAppMessages.remoteMessageId, referencedParentIds)]
          : []),
        ...(referencedLocalIds.length > 0
          ? [inArray(menaWhatsAppMessages.replyToRemoteId, referencedLocalIds)]
          : []),
      ),
    ))
    .orderBy(asc(menaWhatsAppMessages.messageTimestamp))
    .limit(500);
  if (rows.length === 0) return [];
  const mediaCounts = await countWhatsAppMediaByMessage(
    scope.workspaceId,
    scope.instanceName,
    scope.groupId,
    rows.map((row) => row.id),
  );
  return rows.map((row) => toWhatsAppSuggestionMessage(row, mediaCounts.get(row.id) ?? 0));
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
  const mediaCounts = await countWhatsAppMediaByMessage(
    anchor.workspaceId,
    anchor.instanceName,
    anchor.groupId,
    rows.map((row) => row.id),
  );
  return rows.map((row) => toWhatsAppSuggestionMessage(row, mediaCounts.get(row.id) ?? 0));
}
