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
  menaWhatsAppGroups,
  menaWhatsAppMessageMedia,
  menaWhatsAppMessages,
} from "@workspace/db";
import {
  menaProductExtractionEvents,
  menaWhatsAppLinkCandidates,
  type WhatsAppLinkCandidateStatus,
} from "@workspace/db/schema";
import { isOptionalCandidateTableUnavailable } from "./whatsapp-link-candidates.ts";
import { PublicMediaUrlError, signedWhatsAppMediaUrl } from "./public-media-url.ts";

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
      const hasThumbnail = Boolean(
        media.thumbnailPath &&
        !["failed", "unavailable"].includes(media.thumbnailPath),
      );
      let url = `/api/social/whatsapp/media/${encodeURIComponent(media.id)}`;
      const variants: Array<"thumbnail" | "original"> = hasThumbnail
        ? ["thumbnail", "original"]
        : ["original"];
      for (const variant of variants) {
        try {
          url = signedWhatsAppMediaUrl(media.id, true, variant, input.requestOrigin);
          break;
        } catch (error) {
          if (!(error instanceof PublicMediaUrlError)) throw error;
        }
      }
      return { id: media.id, messageId: media.messageId, mimeType: media.mimeType, url };
    });

  const items: LinkReviewItem[] = page.map((row) => {
    const candMsg = candidateById.get(row.candidate.candidateMessageId) ?? null;
    const evidence = (row.candidate.evidence ?? {}) as Record<string, unknown>;
    const candidateGroupMessageIds = Array.isArray(evidence.candidateMessageIds)
      ? evidence.candidateMessageIds.filter((id): id is string => typeof id === "string")
      : [row.candidate.candidateMessageId];
    return {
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
    };
  });
  const last = page[page.length - 1]?.candidate;
  const nextCursor = hasMore && last ? `${last.updatedAt.getTime()}|${last.id}` : null;
  return { items, nextCursor, summary };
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
      if (!isOptionalCandidateTableUnavailable(error)) throw error;
    }
  }
  return {
    pendingCount: pending?.count ?? 0,
    autoLinksUndoneWithin24h: undone24h,
  };
}
