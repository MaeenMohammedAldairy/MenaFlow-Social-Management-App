/**
 * whatsapp-link-review-queries.ts
 *
 * Dumb cursor-paginated reads for `GET /social/whatsapp/link-reviews`.
 * Never runs pairing rules or vision — only joins persisted candidate rows
 * with message text, stored media previews and group names.
 */

import { visionGroupingMode, WHATSAPP_IMAGE_FINGERPRINT_PROMPT_VERSION } from "./whatsapp-image-fingerprint.ts";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import {
  db,
  menaProductExtractionEvents,
  menaWhatsAppGroups,
  menaWhatsAppGroupSelections,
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
import { onlyMarketingWords, VISION_AUTO_LINK_MAX_AFTER_MS } from "./whatsapp-vision-matching.ts";
import { MAX_PROXIMITY_REVIEW_MS, WHATSAPP_BUNDLE_REASON } from "./whatsapp-association-suggestions.ts";
import { normalizeWhatsAppCandidateGroupKey } from "./whatsapp-album-relations.ts";
import { isEmptyWhatsAppAlbumContainer } from "./whatsapp-product-bundle-settle.ts";
import { sameWhatsAppSender } from "./whatsapp-message-sender.ts";
import {
  getWhatsAppSenderAliasMap,
  getWhatsAppSenderPolicies,
  senderPolicyBlocksAutoLink,
  type SenderPolicy,
} from "./whatsapp-sender-registry.ts";
import { linkReviewOverdueCutoff } from "./whatsapp-link-review-sla.ts";

// Hide distant time-only suggestions (including unconflicted album/non-conflict
// notes); never suppress an explicit conflict review. Mirrors
// `PROXIMITY_CONFLICT_NOTES` in `whatsapp-association-suggestions.ts`.
function usefulCandidate() {
  const c = menaWhatsAppLinkCandidates;
  return sql`case when ${c.rule} = 'proximity'
    and (${c.evidence}->>'note' is null or ${c.evidence}->>'note' not in ('price_conflict','model_conflict','category_conflict','vision_conflict','mixed_album','separate_offers'))
    and jsonb_typeof(${c.evidence}->'gapMs') = 'number'
    then abs((${c.evidence}->>'gapMs')::numeric) <= ${MAX_PROXIMITY_REVIEW_MS} else true end`;
}

export const LINK_REVIEW_PAGE_MAX = 50;

export type PendingCandidatePolicyEndpoint = {
  senderId: string | null;
  messageStatus?: string | null;
};

/**
 * Single read-path eligibility predicate shared by `listWhatsAppLinkReviews`
 * (`status === "pending"`) and `loadPendingWhatsAppLinkCandidatesForPage`.
 * Enforces manual-mode opt-out, non-self/non-album guards, received-only status,
 * alias-aware same-sender ownership, and buyer/muted sender policies.
 */
export function isActivePendingLinkCandidate(input: {
  sourceMessageId: string;
  candidateMessageId: string;
  reason: string;
  linkAutomation?: string | null;
  evidence?: Record<string, unknown> | null;
  source: PendingCandidatePolicyEndpoint | null | undefined;
  candidate: PendingCandidatePolicyEndpoint | null | undefined;
  senderAliases?: ReadonlyMap<string, string>;
  senderPolicies?: ReadonlyMap<string, SenderPolicy>;
}): boolean {
  if (input.linkAutomation === "manual") return false;
  // Older pending rows predate OCR filtering. Do not touch decisions or hide
  // a conflict review that a machine link was explicitly reopened for.
  const evidence = input.evidence;
  if (input.reason === WHATSAPP_BUNDLE_REASON.visionMatch && evidence && !evidence.note &&
      typeof evidence.gapMs === "number" && Math.abs(evidence.gapMs) > VISION_AUTO_LINK_MAX_AFTER_MS &&
      typeof evidence.visionScore === "number" && evidence.visionScore < 3 &&
      onlyMarketingWords(evidence.matchedWords)) return false;
  if (input.sourceMessageId === input.candidateMessageId) return false;
  if (input.reason === WHATSAPP_BUNDLE_REASON.album) return false;
  if (!input.source || !input.candidate) return false;
  if (
    input.source.messageStatus !== "received" ||
    input.candidate.messageStatus !== "received"
  ) {
    return false;
  }
  if (
    !sameWhatsAppSender(
      input.source.senderId,
      input.candidate.senderId,
      input.senderAliases,
    )
  ) {
    return false;
  }
  if (
    senderPolicyBlocksAutoLink(input.source.senderId, input.senderPolicies) ||
    senderPolicyBlocksAutoLink(input.candidate.senderId, input.senderPolicies)
  ) {
    return false;
  }
  return true;
}

async function loadSenderPoliciesByGroup(
  workspaceId: string,
  scopes: ReadonlyArray<{ instanceName: string; groupId: string }>,
): Promise<Map<string, Map<string, SenderPolicy>>> {
  const uniqueScopes = new Map<string, { instanceName: string; groupId: string }>();
  for (const scope of scopes) {
    if (!scope.instanceName || !scope.groupId) continue;
    uniqueScopes.set(`${scope.instanceName}\u0000${scope.groupId}`, scope);
  }
  const entries = await Promise.all(
    [...uniqueScopes.entries()].map(async ([key, scope]) => [
      key,
      await getWhatsAppSenderPolicies(workspaceId, scope.instanceName, scope.groupId),
    ] as const),
  );
  return new Map(entries);
}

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
  summary: Awaited<ReturnType<typeof getWhatsAppLinkReviewSummary>>;
}> {
  const limit = Math.max(1, Math.min(LINK_REVIEW_PAGE_MAX, input.limit ?? 25));
  const status = input.status ?? "pending";
  const filters: SQL[] = [
    eq(menaWhatsAppLinkCandidates.workspaceId, input.workspaceId),
    eq(menaWhatsAppLinkCandidates.status, status),
  ];
  if (input.groupId) filters.push(eq(menaWhatsAppLinkCandidates.groupId, input.groupId));
  if (status === "pending") {
    filters.push(usefulCandidate(), eq(menaWhatsAppMessages.messageStatus, "received"));
    const notManual = or(
      isNull(menaWhatsAppGroupSelections.linkAutomation),
      ne(menaWhatsAppGroupSelections.linkAutomation, "manual"),
    );
    if (notManual) filters.push(notManual);
  }
  // The client cursor stores milliseconds; use exactly that precision for
  // ordering and comparison, including rows written in one PostgreSQL batch.
  const updatedMs = sql`date_trunc('milliseconds', ${menaWhatsAppLinkCandidates.updatedAt})`;
  if (input.cursor) {
    const [rawTime, rawId, rawScore] = input.cursor.split("|");
    const cursorTime = new Date(Number(rawTime));
    if (Number.isFinite(cursorTime.getTime()) && rawId) {
      const pagination = or(
        sql`${updatedMs} < ${cursorTime.toISOString()}::timestamptz`,
        and(
          sql`${updatedMs} = ${cursorTime.toISOString()}::timestamptz`,
          lt(menaWhatsAppLinkCandidates.id, rawId),
        ),
      );
      if (pagination) {
        const score = Number(rawScore);
        const ranked = status === "pending" && Number.isFinite(score)
          ? or(lt(menaWhatsAppLinkCandidates.confidence, score),
              and(eq(menaWhatsAppLinkCandidates.confidence, score), pagination)) : pagination;
        if (ranked) filters.push(ranked);
      }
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
        messageStatus: source.messageStatus,
        messageTimestamp: source.messageTimestamp,
        createdAt: source.createdAt,
      },
      groupSubject: menaWhatsAppGroups.name,
      linkAutomation: menaWhatsAppGroupSelections.linkAutomation,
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
    .leftJoin(menaWhatsAppGroupSelections, and(
      eq(menaWhatsAppGroupSelections.groupId, menaWhatsAppLinkCandidates.groupId),
      eq(menaWhatsAppGroupSelections.workspaceId, menaWhatsAppLinkCandidates.workspaceId),
      eq(menaWhatsAppGroupSelections.instanceName, menaWhatsAppLinkCandidates.instanceName),
    ))
    .where(and(...filters))
    .orderBy(...(status === "pending" ? [desc(menaWhatsAppLinkCandidates.confidence)] : []), desc(updatedMs), desc(menaWhatsAppLinkCandidates.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const candidateMessageIds = [...new Set(page.map((row) => row.candidate.candidateMessageId))];
  const sourceMessageIds = page.map((row) => row.sourceMessage.id);
  const albumMemberIds = page.flatMap((row) => {
    const ids = (row.candidate.evidence as Record<string, unknown> | null)?.candidateMessageIds;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  });
  const candidateAndAlbumIds = [...new Set([...candidateMessageIds, ...albumMemberIds])];
  const allMessageIds = [...new Set([...sourceMessageIds, ...candidateAndAlbumIds])];

  const [candidateMessages, mediaRows, senderPoliciesByGroup, senderAliasesByGroup, summary] = await Promise.all([
    candidateAndAlbumIds.length > 0
      ? db
          .select({
            id: menaWhatsAppMessages.id,
            senderId: menaWhatsAppMessages.senderId,
            senderName: menaWhatsAppMessages.senderName,
            messageType: menaWhatsAppMessages.messageType,
            textBody: menaWhatsAppMessages.textBody,
            caption: menaWhatsAppMessages.caption,
            mediaAvailable: menaWhatsAppMessages.mediaAvailable,
            mediaGroupId: menaWhatsAppMessages.mediaGroupId,
            mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
            messageStatus: menaWhatsAppMessages.messageStatus,
            messageTimestamp: menaWhatsAppMessages.messageTimestamp,
            createdAt: menaWhatsAppMessages.createdAt,
          })
          .from(menaWhatsAppMessages)
          .where(and(
            eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
            inArray(menaWhatsAppMessages.id, candidateAndAlbumIds),
          ))
      : Promise.resolve([]),
    allMessageIds.length > 0
      ? db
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
      : Promise.resolve([]),
    status === "pending" && page.length > 0
      ? loadSenderPoliciesByGroup(
          input.workspaceId,
          page.map((row) => ({
            instanceName: row.candidate.instanceName,
            groupId: row.candidate.groupId,
          })),
        )
      : Promise.resolve(new Map<string, Map<string, SenderPolicy>>()),
    status === "pending" && page.length > 0
      ? (async () => {
          const scopes = new Map<string, { instanceName: string; groupId: string }>();
          for (const row of page) {
            scopes.set(`${row.candidate.instanceName}\u0000${row.candidate.groupId}`, {
              instanceName: row.candidate.instanceName,
              groupId: row.candidate.groupId,
            });
          }
          const resolved = await Promise.all(
            [...scopes.entries()].map(async ([key, scope]) => [
              key,
              await getWhatsAppSenderAliasMap(input.workspaceId, scope.instanceName, scope.groupId),
            ] as const),
          );
          return new Map(resolved);
        })()
      : Promise.resolve(new Map<string, Map<string, string>>()),
    getWhatsAppLinkReviewSummary(input.workspaceId, input.groupId),
  ]);
  const candidateById = new Map(candidateMessages.map((row) => [row.id, row]));
  const mediaByMessage = new Map<string, typeof mediaRows>();
  for (const media of mediaRows) {
    const list = mediaByMessage.get(media.messageId) ?? [];
    list.push(media);
    mediaByMessage.set(media.messageId, list);
  }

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
    const candMsg = candidateById.get(row.candidate.candidateMessageId) ?? null;
    if (status === "pending") {
      const scopeKey = `${row.candidate.instanceName}\u0000${row.candidate.groupId}`;
      if (
        !isActivePendingLinkCandidate({
          sourceMessageId: row.sourceMessage.id,
          candidateMessageId: row.candidate.candidateMessageId,
          reason: row.candidate.reason,
          evidence: row.candidate.evidence as Record<string, unknown> | null,
          linkAutomation: row.linkAutomation,
          source: row.sourceMessage,
          candidate: candMsg,
          senderAliases: senderAliasesByGroup.get(scopeKey),
          senderPolicies: senderPoliciesByGroup.get(scopeKey),
        })
      ) {
        continue;
      }
    }
    const pairKey = whatsappAssociationPairKey(
      row.sourceMessage.id,
      row.candidate.candidateMessageId,
    );
    // Collapse any legacy mirrored (B -> A) candidate row already in storage.
    if (seenUndirectedPairs.has(pairKey)) continue;
    seenUndirectedPairs.add(pairKey);
    const rawEvidence = (row.candidate.evidence ?? {}) as Record<string, unknown>;
    const rawCandidateGroupMessageIds = Array.isArray(rawEvidence.candidateMessageIds)
      ? rawEvidence.candidateMessageIds.filter((id): id is string => typeof id === "string")
      : [row.candidate.candidateMessageId];
    const filteredCandidateGroupMessageIds = rawCandidateGroupMessageIds.filter((id) => {
      const member = candidateById.get(id);
      if (!member) return true;
      if (isEmptyWhatsAppAlbumContainer(member)) return false;
      const memberText = member.textBody?.trim() || member.caption?.trim() || "";
      if (member.messageType?.toLowerCase() === "albummessage" && !member.mediaAvailable && !memberText) {
        return false;
      }
      return true;
    });
    const candidateGroupMessageIds = filteredCandidateGroupMessageIds.length > 0
      ? filteredCandidateGroupMessageIds
      : [row.candidate.candidateMessageId];
    const evidence: Record<string, unknown> = {
      ...rawEvidence,
      candidateMessageIds: candidateGroupMessageIds,
      ...(row.candidate.candidateMediaGroupId
        ? { candidateMediaGroupId: row.candidate.candidateMediaGroupId }
        : {}),
    };
    items.push({
      id: row.candidate.id,
      instanceName: row.candidate.instanceName,
      groupId: row.candidate.groupId,
      groupSubject: row.groupSubject ?? null,
      sourceMessage: {
        id: row.sourceMessage.id,
        // The product review card expands the full source without another fetch.
        text: status === "pending"
          ? row.sourceMessage.textBody?.trim() || row.sourceMessage.caption?.trim() || null
          : messagePreviewText(row.sourceMessage),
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
            media: candidateGroupMessageIds.flatMap(serializeMedia),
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
  const nextCursor = hasMore && last ? `${last.updatedAt.getTime()}|${last.id}|${last.confidence}` : null;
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
        usefulCandidate(), targetMatch,
      ))
      .orderBy(desc(menaWhatsAppLinkCandidates.confidence), desc(menaWhatsAppLinkCandidates.updatedAt), desc(menaWhatsAppLinkCandidates.id));
  } catch (error) {
    if (isOptionalWhatsAppTableUnavailable(error)) return [];
    throw error;
  }
  if (candidateRows.length === 0) return [];

  const peerMessageIds = [...new Set(
    candidateRows.flatMap((row) => [row.sourceMessageId, row.candidateMessageId]),
  )];
  const [peerRows, senderAliases, senderPoliciesByGroup] = await Promise.all([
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
    loadSenderPoliciesByGroup(
      input.workspaceId,
      groupIds.map((groupId) => ({ instanceName: input.instanceName, groupId })),
    ),
  ]);
  const peerById = new Map(peerRows.map((row) => [row.id, row]));

  const seenPairs = new Set<string>();
  const results: PagePersistedLinkSuggestion[] = [];
  for (const row of candidateRows) {
    const source = peerById.get(row.sourceMessageId);
    const candidate = peerById.get(row.candidateMessageId);
    if (
      !source ||
      !candidate ||
      !isActivePendingLinkCandidate({
        sourceMessageId: row.sourceMessageId,
        candidateMessageId: row.candidateMessageId,
        reason: row.reason,
        evidence: row.evidence,
        source,
        candidate,
        senderAliases,
        senderPolicies: senderPoliciesByGroup.get(
          `${input.instanceName}\u0000${row.groupId}`,
        ),
      })
    ) {
      continue;
    }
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
      candidateGroupKey: normalizeWhatsAppCandidateGroupKey(row.candidateGroupKey),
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
  groupId?: string,
  includeWorkspaceProcessing = false,
) {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const notManual = or(
    isNull(menaWhatsAppGroupSelections.linkAutomation),
    ne(menaWhatsAppGroupSelections.linkAutomation, "manual"),
  );
  const pendingFilters: SQL[] = [
    usefulCandidate(),
    eq(menaWhatsAppLinkCandidates.workspaceId, workspaceId),
    eq(menaWhatsAppLinkCandidates.status, "pending"),
    eq(menaWhatsAppMessages.messageStatus, "received"),
    ne(menaWhatsAppLinkCandidates.reason, WHATSAPP_BUNDLE_REASON.album),
    ne(
      menaWhatsAppLinkCandidates.sourceMessageId,
      menaWhatsAppLinkCandidates.candidateMessageId,
    ),
    sql`exists (
      select 1 from mena_whatsapp_messages cm
      where cm.id = ${menaWhatsAppLinkCandidates.candidateMessageId}
        and cm.workspace_id = ${menaWhatsAppLinkCandidates.workspaceId}
        and cm.message_status = 'received'
    )`,
  ];
  if (groupId) {
    pendingFilters.push(eq(menaWhatsAppLinkCandidates.groupId, groupId));
  }
  if (notManual) {
    pendingFilters.push(notManual);
  }
  // The same question, split by age: how many of those cards have been waiting
  // longer than the SLA. Nothing is decided for them — an unanswered question
  // stays unanswered — but a backlog the merchant can see as a number is
  // triageable, while three hundred identical-looking rows are not.
  const overdueCutoff = linkReviewOverdueCutoff().toISOString();
  const [pending] = await db
    .select({
      count: sql<number>`count(*)::int`,
      overdue: sql<number>`count(*) filter (
        where ${menaWhatsAppLinkCandidates.updatedAt} < ${overdueCutoff}::timestamptz
      )::int`,
    })
    .from(menaWhatsAppLinkCandidates)
    .innerJoin(menaWhatsAppMessages, and(
      eq(menaWhatsAppMessages.id, menaWhatsAppLinkCandidates.sourceMessageId),
      eq(menaWhatsAppMessages.workspaceId, menaWhatsAppLinkCandidates.workspaceId),
    ))
    .leftJoin(menaWhatsAppGroupSelections, and(
      eq(menaWhatsAppGroupSelections.groupId, menaWhatsAppLinkCandidates.groupId),
      eq(menaWhatsAppGroupSelections.workspaceId, menaWhatsAppLinkCandidates.workspaceId),
      eq(menaWhatsAppGroupSelections.instanceName, menaWhatsAppLinkCandidates.instanceName),
    ))
    .where(and(...pendingFilters));
  // KPI: how many automatic links were undone by a human within 24h of being
  // written. Guarded by event type + context flag recorded on undo.
  let undone24h = 0;
  let recentAutoLinkUndoPercent: number | null = null;
  if (menaProductExtractionEvents) {
    try {
      // Compare the same creation cohort, not yesterday's writes with today's undos.
      const [cohort] = await db.select({
        count: sql<number>`count(*)::int`,
        undone: sql<number>`count(*) filter (where ${menaProductExtractionEvents.createdAt} -
          ((${menaProductExtractionEvents.context}->>'ageMs')::bigint * interval '1 millisecond') >= ${since.toISOString()}::timestamptz)::int`,
        retained: sql<number>`(select count(*)::int from mena_whatsapp_content_associations
          where workspace_id = ${workspaceId} and decision = 'accepted' and created_at >= ${since.toISOString()}::timestamptz
          and decided_by in ('whatsapp-auto-association','whatsapp-vision-match')
          ${groupId ? sql`and group_id = ${groupId}` : sql``})`,
      }).from(menaProductExtractionEvents).where(and(
        eq(menaProductExtractionEvents.workspaceId, workspaceId),
        eq(menaProductExtractionEvents.event, "whatsapp_auto_link_undone_within_24h"),
        gte(menaProductExtractionEvents.createdAt, since),
        groupId ? sql`${menaProductExtractionEvents.context}->>'groupId' = ${groupId}` : undefined,
      ));
      undone24h = cohort?.count ?? 0;
      if (cohort && cohort.retained + cohort.undone > 0) {
        recentAutoLinkUndoPercent = Math.round(1000 * cohort.undone / (cohort.retained + cohort.undone)) / 10;
      }
    } catch (error) {
      if (!isOptionalWhatsAppTableUnavailable(error)) throw error;
    }
  }
  // A rolling, tenant-scoped snapshot; no pairing or media downloads on GET.
  // Count *recorded* fingerprints, not chargeable AI calls (hash reuse counts).
  const processing = groupId || includeWorkspaceProcessing ? await groupProcessingSummary(workspaceId, groupId, since) : undefined;
  return {
    ...(includeWorkspaceProcessing && !groupId && processing ? {
      sources: await topReadingSources(workspaceId, since),
    } : {}),
    processing,
    pendingCount: pending?.count ?? 0,
    overdueCount: pending?.overdue ?? 0,
    autoLinksUndoneWithin24h: undone24h,
    recentAutoLinkUndoPercent,
  };
}

// Owner-only attribution. Never expose phone numbers, JIDs or raw message
// content. A batch has a single unit split over its submitted images, not
// one unit per supplier. Missing results must not inflate anyone else's share.
async function topReadingSources(workspaceId: string, since: Date) {
  const {rows} = await db.execute(sql`
    with readings as (
      select left(md5(jsonb_build_array(r.workspace_id,r.instance_name,r.group_id)::text),10) as channel,
        case when r.sender_id is not null then left(md5(jsonb_build_array(
          r.workspace_id,r.instance_name,r.group_id,r.sender_id)::text),10) end as supplier,
        f.fingerprint->>'origin' as origin,
        case when f.fingerprint->>'origin'='provider' and f.fingerprint->>'batchId' is not null
          and f.fingerprint->>'batchSize' ~ '^[1-9][0-9]?$'
          then 1.0 / (f.fingerprint->>'batchSize')::int end as share
      from mena_whatsapp_messages r
      join mena_whatsapp_message_media m on m.workspace_id=r.workspace_id and m.message_id=r.id
      join mena_whatsapp_image_fingerprints f on f.workspace_id=m.workspace_id and f.media_id=m.id
        and f.prompt_version=${WHATSAPP_IMAGE_FINGERPRINT_PROMPT_VERSION}
        and (m.sha256 is null or f.image_sha256=lower(m.sha256))
      where r.workspace_id=${workspaceId} and r.group_id is not null and r.message_status='received'
        and r.created_at>=${since.toISOString()}::timestamptz and m.media_type='image' and m.download_status='stored'
        and f.fingerprint->>'origin' in ('provider','cache')
    ) select channel,supplier,count(*) filter(where origin='provider')::int as fresh,
        count(*) filter(where origin='cache')::int as reused,round(sum(share),3) as units
      from readings group by channel,supplier order by sum(share) desc nulls last, fresh desc, reused desc, channel,supplier limit 10`);
  return rows.map(row => ({
    channel: String(row.channel), supplier: row.supplier == null ? null : String(row.supplier),
    fresh: Number(row.fresh), reused: Number(row.reused), units: row.units == null ? null : Number(row.units),
  }));
}

async function groupProcessingSummary(workspaceId:string, groupId:string | undefined, since:Date) {
  if (typeof db.execute !== "function") return undefined;
  const scope = groupId ? sql`and group_id = ${groupId}` : sql`and group_id is not null`;
  try {
    const {rows:[row]} = await db.execute(sql`
      with recent as (
        select id, workspace_id, created_at, message_type, media_download_status,
          (media_available and source_media_payload is not null) as downloadable
        from mena_whatsapp_messages
        where workspace_id = ${workspaceId} ${scope}
          and message_status = 'received' and created_at >= ${since.toISOString()}::timestamptz
      ), awaiting_tracking as (
        select r.created_at from recent r where r.media_download_status='pending' and r.downloadable
          and r.message_type in ('imageMessage','image') and not exists (
            select from mena_whatsapp_message_media x where x.workspace_id=r.workspace_id and x.message_id=r.id
          )
      )
      select (select count(*)::int from recent) as received,
        (select count(*)::int from awaiting_tracking) as awaiting_tracking,
        (select extract(epoch from now()-min(created_at)) from awaiting_tracking) as oldest_untracked,
        percentile_cont(0.95) within group (order by extract(epoch from m.created_at-r.created_at))
          filter(where m.created_at>=r.created_at) as tracking_wait,
        (select count(*)::int from mena_whatsapp_content_associations where workspace_id=${workspaceId}
          ${scope} and decision='accepted' and decided_by in ('whatsapp-vision-match','whatsapp-auto-association')
          and created_at >= ${since.toISOString()}::timestamptz) as automatic,
        (select count(*)::int from mena_whatsapp_link_candidates where workspace_id=${workspaceId}
          ${scope} and status='pending' and evidence->>'note' in ('mixed_album','model_conflict','category_conflict','price_conflict','separate_offers')
          and updated_at >= ${since.toISOString()}::timestamptz) as conflicts,
        count(*) filter(where m.download_status='stored' and f.fingerprint->>'origin'='cache')::int as reused,
        count(*) filter(where m.download_status='stored' and f.fingerprint->>'origin'='provider')::int as fresh,
        count(distinct f.fingerprint->>'batchId') filter(where m.download_status='stored' and f.fingerprint->>'origin'='provider')::int as batches,
        count(*) filter(where m.download_status='pending' and m.download_attempts>0)::int as retrying,
        count(*) filter(where m.download_status='stored' and m.last_attempt_at > r.created_at + interval '15 seconds')::int as delayed_attempt,
        count(*) filter(where m.download_status='stored' and f.updated_at > m.updated_at + interval '120 seconds')::int as delayed_reading,
        percentile_cont(0.95) within group (order by extract(epoch from m.last_attempt_at-r.created_at))
          filter(where m.download_status='stored' and m.last_attempt_at >= r.created_at) as attempt,
        percentile_cont(0.95) within group (order by extract(epoch from f.updated_at-m.last_attempt_at))
          filter(where m.download_status='stored' and m.last_attempt_at >= r.created_at and f.updated_at >= m.last_attempt_at) as after_attempt,
        count(*) filter(where m.download_status='failed' and m.failure_reason='WHATSAPP_MEDIA_EXPIRED_UPSTREAM')::int as expired,
        avg(extract(epoch from f.updated_at-r.created_at)) filter(where f.id is not null and m.download_status='stored') as mean,
        count(*) filter(where m.download_status='stored')::int as stored,
        count(*) filter(where m.download_status='failed')::int as failed,
        count(*) filter(where m.download_status='pending')::int as pending,
        count(*) filter(where m.download_status='stored' and f.id is not null)::int as analyzed,
        max(extract(epoch from now()-r.created_at)) filter(where m.download_status='stored' and f.id is null) as oldest,
        percentile_cont(0.95) within group (order by extract(epoch from f.updated_at-r.created_at))
          filter(where f.id is not null and m.download_status='stored') as p95
      from recent r join mena_whatsapp_message_media m on m.workspace_id=r.workspace_id and m.message_id=r.id
      left join mena_whatsapp_image_fingerprints f on f.workspace_id=m.workspace_id and f.media_id=m.id
        and f.prompt_version = ${WHATSAPP_IMAGE_FINGERPRINT_PROMPT_VERSION}
        and (m.sha256 is null or lower(m.sha256)=f.image_sha256)
      where m.media_type='image'`);
    if (!row) return undefined;
    const seconds = (value: unknown) => value == null ? null : Math.max(0,Math.round(Number(value)));
    return {awaitingTracking:Number(row.awaiting_tracking),oldestUntrackedSeconds:seconds(row.oldest_untracked),
      trackingP95Seconds:seconds(row.tracking_wait),
      delayedAttempt:Number(row.delayed_attempt),delayedReading:Number(row.delayed_reading),
      reused:Number(row.reused),fresh:Number(row.fresh),batches:Number(row.batches),retrying:Number(row.retrying),
      attemptP95Seconds:seconds(row.attempt),afterAttemptP95Seconds:seconds(row.after_attempt),
      visionMode:visionGroupingMode(), automatic:Number(row.automatic),conflicts:Number(row.conflicts),expired:Number(row.expired),
      meanSeconds:seconds(row.mean),
      received:Number(row.received),stored:Number(row.stored),failed:Number(row.failed),pending:Number(row.pending),
      analyzed:Number(row.analyzed),oldestSeconds:seconds(row.oldest),
      p95Seconds:seconds(row.p95)};
  } catch(error) {
    if (!isOptionalWhatsAppTableUnavailable(error)) throw error;
    return undefined;
  }
}
