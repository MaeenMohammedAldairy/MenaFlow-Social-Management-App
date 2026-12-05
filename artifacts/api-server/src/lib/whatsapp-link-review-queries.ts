/**
 * whatsapp-link-review-queries.ts
 *
 * Dumb cursor-paginated reads for `GET /social/whatsapp/link-reviews`.
 * Never runs pairing rules or vision — only joins persisted candidate rows
 * with message text, stored media previews and group names.
 */

import { and, asc, desc, eq, gte, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import {
  db,
  menaProductExtractionEvents,
  menaWhatsAppGroups,
  menaWhatsAppLinkCandidates,
  menaWhatsAppMessageMedia,
  menaWhatsAppMessages,
} from "@workspace/db";
import type { WhatsAppLinkCandidateStatus } from "@workspace/db/schema";
import {
  isOptionalWhatsAppTableUnavailable,
  whatsappAssociationPairKey,
} from "./whatsapp-content-association-logic.ts";
import {
  hasReadyWhatsAppThumbnail,
  resolveSignedWhatsAppMediaUrl,
} from "./public-media-url.ts";
import { WHATSAPP_BUNDLE_REASON } from "./whatsapp-association-suggestions.ts";
import { sameWhatsAppSender } from "./whatsapp-message-sender.ts";
import { getWhatsAppSenderAliasMap } from "./whatsapp-sender-registry.ts";

export const LINK_REVIEW_PAGE_MAX = 50;

function messagePreviewText(row: { textBody: string | null; caption: string | null }): string | null {
  const text = row.textBody?.trim() || row.caption?.trim() || "";
  return text ? text.slice(0, 500) : null;
}

export async function listWhatsAppLinkReviews(input: {
  workspaceId: string;
  status?: WhatsAppLinkCandidateStatus;
  groupId?: string;
  limit?: number;
  cursor?: string;
  requestOrigin?: string;
}): Promise<{
  items: LinkReviewItem[];
  nextCursor: string | null;
  summary: { pendingCount: number; autoLinksUndoneWithin24h: number };
}> {
  const limit = Math.max(1, Math.min(LINK_REVIEW_PAGE_MAX, input.limit ?? 25));
  const status = input.status ?? "pending";
  const filters: SQL[] = [
    eq(menaWhatsAppLinkCandidates.workspaceId, input.workspaceId),
    eq(menaWhatsAppLinkCandidates.status, status),
  ];
  if (input.groupId) filters.push(eq(menaWhatsAppLinkCandidates.groupId, input.groupId));
  if (status === "pending") filters.push(eq(menaWhatsAppMessages.messageStatus, "received"));
  if (input.cursor) {
    const [rawTime, rawId] = input.cursor.split("|");
    const cursorTime = new Date(Number(rawTime));
    if (Number.isFinite(cursorTime.getTime()) && rawId) {
      const pagination = or(
        lt(menaWhatsAppLinkCandidates.updatedAt, cursorTime),
        and(
          eq(menaWhatsAppLinkCandidates.updatedAt, cursorTime),
          lt(menaWhatsAppLinkCandidates.id, rawId),
        ),
      );
      if (pagination) filters.push(pagination);
    }
  }

  const source = menaWhatsAppMessages;
  const rows = await db
    .select({
      candidate: menaWhatsAppLinkCandidates,
      sourceMessage: {
        id: source.id,
        senderId: source.senderId,
        senderName: source.senderName,
        textBody: source.textBody,
        caption: source.caption,
        messageTimestamp: source.messageTimestamp,
        createdAt: source.createdAt,
      },
      groupSubject: menaWhatsAppGroups.name,
    })
    .from(menaWhatsAppLinkCandidates)
    .innerJoin(source, and(
      eq(source.id, menaWhatsAppLinkCandidates.sourceMessageId),
      eq(source.workspaceId, menaWhatsAppLinkCandidates.workspaceId),
    ))
    .leftJoin(menaWhatsAppGroups, and(
      eq(menaWhatsAppGroups.id, menaWhatsAppLinkCandidates.groupId),
      eq(menaWhatsAppGroups.workspaceId, menaWhatsAppLinkCandidates.workspaceId),
      eq(menaWhatsAppGroups.instanceName, menaWhatsAppLinkCandidates.instanceName),
    ))
    .where(and(...filters))
    .orderBy(desc(menaWhatsAppLinkCandidates.updatedAt), desc(menaWhatsAppLinkCandidates.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const candidateMessageIds = [...new Set(page.map((row) => row.candidate.candidateMessageId))];
  const sourceMessageIds = page.map((row) => row.sourceMessage.id);
  const albumMemberIds = page.flatMap((row) => {
    const ids = (row.candidate.evidence as Record<string, unknown> | null)?.candidateMessageIds;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  });
  const allMessageIds = [...new Set([...sourceMessageIds, ...candidateMessageIds, ...albumMemberIds])];

  const candidateMessages = candidateMessageIds.length > 0
    ? await db
        .select({
          id: menaWhatsAppMessages.id,
          senderId: menaWhatsAppMessages.senderId,
          senderName: menaWhatsAppMessages.senderName,
          textBody: menaWhatsAppMessages.textBody,
          caption: menaWhatsAppMessages.caption,
          messageTimestamp: menaWhatsAppMessages.messageTimestamp,
          createdAt: menaWhatsAppMessages.createdAt,
        })
        .from(menaWhatsAppMessages)
        .where(and(
          eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
          inArray(menaWhatsAppMessages.id, candidateMessageIds),
        ))
    : [];
  const candidateById = new Map(candidateMessages.map((row) => [row.id, row]));

  const mediaRows = allMessageIds.length > 0
    ? await db
        .select({
          id: menaWhatsAppMessageMedia.id,
          messageId: menaWhatsAppMessageMedia.messageId,
          mimeType: menaWhatsAppMessageMedia.mimeType,
          thumbnailPath: menaWhatsAppMessageMedia.thumbnailPath,
          mediaIndex: menaWhatsAppMessageMedia.mediaIndex,
        })
        .from(menaWhatsAppMessageMedia)
        .where(and(
          eq(menaWhatsAppMessageMedia.workspaceId, input.workspaceId),
          eq(menaWhatsAppMessageMedia.downloadStatus, "stored"),
          inArray(menaWhatsAppMessageMedia.messageId, allMessageIds),
        ))
        .orderBy(asc(menaWhatsAppMessageMedia.mediaIndex), asc(menaWhatsAppMessageMedia.createdAt))
    : [];
  const mediaByMessage = new Map<string, typeof mediaRows>();
  for (const media of mediaRows) {
    const list = mediaByMessage.get(media.messageId) ?? [];
    if (list.length < 4) {
      list.push(media);
      mediaByMessage.set(media.messageId, list);
    }
  }
  const summary = await getWhatsAppLinkReviewSummary(input.workspaceId);

  // Native expo-image cannot attach Clerk/workspace headers: emit time-limited
  // signed public-media URLs (thumbnail when ready, else original) exactly like
  // GET /messages does. Same-origin web deployments without a public base keep
  // the relative authenticated endpoint as fallback.
  const serializeMedia = (messageId: string) =>
    (mediaByMessage.get(messageId) ?? []).map((media) => {
      const preferred = hasReadyWhatsAppThumbnail(media.thumbnailPath)
        ? resolveSignedWhatsAppMediaUrl(media.id, input.requestOrigin, "thumbnail").url
        : null;
      const url =
        preferred ??
        resolveSignedWhatsAppMediaUrl(media.id, input.requestOrigin, "original").url ??
        `/api/social/whatsapp/media/${encodeURIComponent(media.id)}`;
      return { id: media.id, messageId: media.messageId, mimeType: media.mimeType, url };
    });

  const seenUndirectedPairs = new Set<string>();
  const items: LinkReviewItem[] = [];
  for (const row of page) {
    const pairKey = whatsappAssociationPairKey(
      row.sourceMessage.id,
      row.candidate.candidateMessageId,
    );
    // Collapse any legacy mirrored (B -> A) candidate row already in storage.
    if (seenUndirectedPairs.has(pairKey)) continue;
    seenUndirectedPairs.add(pairKey);
    const candMsg = candidateById.get(row.candidate.candidateMessageId) ?? null;
    const evidence = (row.candidate.evidence ?? {}) as Record<string, unknown>;
    const candidateGroupMessageIds = Array.isArray(evidence.candidateMessageIds)
      ? evidence.candidateMessageIds.filter((id): id is string => typeof id === "string")
      : [row.candidate.candidateMessageId];
    items.push({
      id: row.candidate.id,
      instanceName: row.candidate.instanceName,
      groupId: row.candidate.groupId,
      groupSubject: row.groupSubject ?? null,
      sourceMessage: {
        id: row.sourceMessage.id,
        text: messagePreviewText(row.sourceMessage),
        senderId: row.sourceMessage.senderId,
        senderName: row.sourceMessage.senderName,
        timestamp: (row.sourceMessage.messageTimestamp ?? row.sourceMessage.createdAt)?.toISOString() ?? null,
        media: serializeMedia(row.sourceMessage.id),
      },
      candidateMessage: candMsg
        ? {
            id: candMsg.id,
            text: messagePreviewText(candMsg),
            senderId: candMsg.senderId,
            senderName: candMsg.senderName,
            timestamp: (candMsg.messageTimestamp ?? candMsg.createdAt)?.toISOString() ?? null,
            media: candidateGroupMessageIds.flatMap(serializeMedia).slice(0, 6),
          }
        : null,
      candidateMessageIds: candidateGroupMessageIds,
      reason: row.candidate.reason,
      rule: row.candidate.rule,
      confidence: row.candidate.confidence,
      autoAcceptable: row.candidate.autoAcceptable,
      evidence,
      status: row.candidate.status,
      updatedAt: row.candidate.updatedAt.toISOString(),
    });
  }
  const last = page[page.length - 1]?.candidate;
  const nextCursor = hasMore && last ? `${last.updatedAt.getTime()}|${last.id}` : null;
  return { items, nextCursor, summary };
}

export type PagePersistedLinkSuggestion = {
  groupId: string;
  sourceMessageId: string;
  candidateMessageId: string;
  candidateGroupKey: string;
  candidateMediaGroupId: string | null;
  sourceText: string | null;
  candidateText: string | null;
  candidateMediaCount: number;
  reason: string;
  evidence: Record<string, unknown>;
};

/**
 * Single persisted read path shared with `GET /social/whatsapp/groups/:groupJid/messages`.
 * Loads `pending` candidate rows touching any visible page message or confirmed
 * album without recomputing bundling heuristics or vision matching on page load.
 */
export async function loadPendingWhatsAppLinkCandidatesForPage(input: {
  workspaceId: string;
  instanceName: string;
  groupIds: readonly string[];
  messageIds: readonly string[];
  confirmedAlbumIds: readonly string[];
}): Promise<PagePersistedLinkSuggestion[]> {
  const groupIds = [...new Set(input.groupIds.filter(Boolean))];
  const messageIds = [...new Set(input.messageIds.filter(Boolean))];
  const confirmedAlbumIds = [...new Set(input.confirmedAlbumIds.filter(Boolean))];
  if (
    !menaWhatsAppLinkCandidates ||
    groupIds.length === 0 ||
    (messageIds.length === 0 && confirmedAlbumIds.length === 0)
  ) {
    return [];
  }
  const matchPredicates: SQL[] = [];
  if (messageIds.length > 0) {
    matchPredicates.push(
      inArray(menaWhatsAppLinkCandidates.sourceMessageId, messageIds),
      inArray(menaWhatsAppLinkCandidates.candidateMessageId, messageIds),
    );
  }
  if (confirmedAlbumIds.length > 0) {
    matchPredicates.push(
      inArray(menaWhatsAppLinkCandidates.candidateMediaGroupId, confirmedAlbumIds),
    );
  }
  const targetMatch = or(...matchPredicates);
  if (!targetMatch) return [];

  let candidateRows: {
    groupId: string;
    sourceMessageId: string;
    candidateMessageId: string;
    candidateGroupKey: string;
    candidateMediaGroupId: string | null;
    reason: string;
    evidence: Record<string, unknown> | null;
  }[];
  try {
    candidateRows = await db
      .select({
        groupId: menaWhatsAppLinkCandidates.groupId,
        sourceMessageId: menaWhatsAppLinkCandidates.sourceMessageId,
        candidateMessageId: menaWhatsAppLinkCandidates.candidateMessageId,
        candidateGroupKey: menaWhatsAppLinkCandidates.candidateGroupKey,
        candidateMediaGroupId: menaWhatsAppLinkCandidates.candidateMediaGroupId,
        reason: menaWhatsAppLinkCandidates.reason,
        evidence: menaWhatsAppLinkCandidates.evidence,
      })
      .from(menaWhatsAppLinkCandidates)
      .where(and(
        eq(menaWhatsAppLinkCandidates.workspaceId, input.workspaceId),
        eq(menaWhatsAppLinkCandidates.instanceName, input.instanceName),
        inArray(menaWhatsAppLinkCandidates.groupId, groupIds),
        eq(menaWhatsAppLinkCandidates.status, "pending"),
        targetMatch,
      ))
      .orderBy(desc(menaWhatsAppLinkCandidates.updatedAt), desc(menaWhatsAppLinkCandidates.id));
  } catch (error) {
    if (isOptionalWhatsAppTableUnavailable(error)) return [];
    throw error;
  }
  if (candidateRows.length === 0) return [];

  const peerMessageIds = [...new Set(
    candidateRows.flatMap((row) => [row.sourceMessageId, row.candidateMessageId]),
  )];
  const [peerRows, senderAliases] = await Promise.all([
    db
      .select({
        id: menaWhatsAppMessages.id,
        senderId: menaWhatsAppMessages.senderId,
        textBody: menaWhatsAppMessages.textBody,
        caption: menaWhatsAppMessages.caption,
        messageStatus: menaWhatsAppMessages.messageStatus,
      })
      .from(menaWhatsAppMessages)
      .where(and(
        eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
        inArray(menaWhatsAppMessages.id, peerMessageIds),
      )),
    getWhatsAppSenderAliasMap(input.workspaceId, input.instanceName),
  ]);
  const peerById = new Map(peerRows.map((row) => [row.id, row]));

  const seenPairs = new Set<string>();
  const results: PagePersistedLinkSuggestion[] = [];
  for (const row of candidateRows) {
    if (row.sourceMessageId === row.candidateMessageId) continue;
    if (row.reason === WHATSAPP_BUNDLE_REASON.album) continue;
    const source = peerById.get(row.sourceMessageId);
    const candidate = peerById.get(row.candidateMessageId);
    if (!source || !candidate) continue;
    if (source.messageStatus !== "received" || candidate.messageStatus !== "received") continue;
    if (!sameWhatsAppSender(source.senderId, candidate.senderId, senderAliases)) continue;
    const pairKey = whatsappAssociationPairKey(row.sourceMessageId, row.candidateMessageId);
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);
    const evidence = (row.evidence ?? {}) as Record<string, unknown>;
    const candidateMediaCount =
      typeof evidence.candidateMediaCount === "number" && Number.isFinite(evidence.candidateMediaCount)
        ? Math.max(0, evidence.candidateMediaCount)
        : 0;
    results.push({
      groupId: row.groupId,
      sourceMessageId: row.sourceMessageId,
      candidateMessageId: row.candidateMessageId,
      candidateGroupKey: row.candidateGroupKey,
      candidateMediaGroupId: row.candidateMediaGroupId,
      sourceText: messagePreviewText(source),
      candidateText: messagePreviewText(candidate),
      candidateMediaCount,
      reason: row.reason,
      evidence,
    });
  }
  return results;
}

export type LinkReviewItem = {
  id: string;
  instanceName: string;
  groupId: string;
  groupSubject: string | null;
  sourceMessage: {
    id: string;
    text: string | null;
    senderId: string | null;
    senderName: string | null;
    timestamp: string | null;
    media: { id: string; messageId: string; mimeType: string | null; url: string }[];
  };
  candidateMessage: LinkReviewItem["sourceMessage"] | null;
  candidateMessageIds: string[];
  reason: string;
  rule: string;
  confidence: number;
  autoAcceptable: boolean;
  evidence: Record<string, unknown>;
  status: WhatsAppLinkCandidateStatus;
  updatedAt: string;
};

export async function getWhatsAppLinkReviewSummary(
  workspaceId: string,
): Promise<{ pendingCount: number; autoLinksUndoneWithin24h: number }> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [pending] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(menaWhatsAppLinkCandidates)
    .where(and(
      eq(menaWhatsAppLinkCandidates.workspaceId, workspaceId),
      eq(menaWhatsAppLinkCandidates.status, "pending"),
    ));
  // KPI: how many automatic links were undone by a human within 24h of being
  // written. Guarded by event type + context flag recorded on undo.
  let undone24h = 0;
  if (menaProductExtractionEvents) {
    try {
      const [undone] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(menaProductExtractionEvents)
        .where(and(
          eq(menaProductExtractionEvents.workspaceId, workspaceId),
          eq(menaProductExtractionEvents.event, "whatsapp_auto_link_undone_within_24h"),
          gte(menaProductExtractionEvents.createdAt, since),
        ));
      undone24h = undone?.count ?? 0;
    } catch (error) {
      if (!isOptionalWhatsAppTableUnavailable(error)) throw error;
    }
  }
  return {
    pendingCount: pending?.count ?? 0,
    autoLinksUndoneWithin24h: undone24h,
  };
}
