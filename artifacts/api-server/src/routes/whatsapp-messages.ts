import { and, asc, desc, eq, gte, ilike, inArray, lte, notInArray, or, sql } from "drizzle-orm";
import { readFile, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import {
  db,
  menaWhatsAppConnections,
  menaWhatsAppGroupJids,
  menaWhatsAppGroups,
  menaWhatsAppGroupSelections,
  menaWhatsAppMessageMedia,
  menaWhatsAppMessages,
  productExtractionSources,
  productExtractionSuggestions,
  whatsappProductExtractionJobs,
  posts,
} from "@workspace/db";

import { Router, type IRouter } from "express";
import { requestOwnerId } from "../lib/owner-access";
import { requireWorkspace, requestWorkspaceId } from "../lib/workspace-context";

import {
  PublicMediaUrlError,
  signedWhatsAppMediaUrl,
  verifySignedMediaRequest,
} from "../lib/public-media-url";
import {
  assertMediaObjectPath,
  createMediaJpeg,
  hasMediaObject,
  readMediaObject,
  resolveWhatsAppMediaStorageRoot,
  streamMediaObject,
} from "../lib/whatsapp-media-storage";
import {
  findWhatsAppProductBundleSuggestions,
  isAutoAcceptableProductBundleReason,
  WHATSAPP_BUNDLE_REASON,
  WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS,
  type WhatsAppSuggestionMessage,
} from "../lib/whatsapp-association-suggestions";
import { summarizeWhatsAppAssociationMediaRows } from "../lib/whatsapp-association-media-summary.ts";
import {
  expandWhatsAppSenderIds,
  resolveWhatsAppSenderWithAliases,
} from "../lib/whatsapp-message-sender.ts";
import { getWhatsAppSenderAliasMap } from "../lib/whatsapp-sender-registry.ts";
import { loadWhatsAppVisionReviewSuggestions } from "../lib/whatsapp-vision-review-suggestions.ts";
import {
  getWhatsAppPageAssociations,
  whatsappAssociationPairKey,
  type WhatsAppContentAssociationDecision,
} from "../lib/whatsapp-content-associations";
import {
  isConfirmedWhatsAppMediaGroupSource,
  whatsappScopedAlbumKey,
} from "../lib/whatsapp-album-relations";
import { canAttachWhatsAppAlbumMember, expandWhatsAppAlbumBundles, groupWhatsAppContentAssociations } from "../lib/whatsapp-content-association-logic.ts";
import { findStoredDirectAttachmentForServing } from "../lib/whatsapp-direct-media-serving";
import { logger } from "../lib/logger.ts";
import { whatsappExtractionCoverage, whatsappGroupJobDisplay } from "../lib/whatsapp-extraction-coverage.ts";

const router: IRouter = Router();

const WHATSAPP_MEDIA_STORAGE_ROOT = resolveWhatsAppMediaStorageRoot();

type WhatsAppAcceptedContentAssociationSummary = {
  firstMessageId: string;
  secondMessageId: string;
  firstText: string | null;
  secondText: string | null;
  firstHasMedia: boolean;
  secondHasMedia: boolean;
  firstTimestamp: string | null;
  secondTimestamp: string | null;
};

/** Fields shared by group media and direct-message media. */
type ServableWhatsAppMedia = {
  id: string;
  storagePath: string | null;
  storageProvider: string | null;
  mimeType: string | null;
  fileName: string | null;
  thumbnailPath: string | null;
  mediaType: string;
  downloadStatus: string;
};

function buildMediaUrl(
  mediaId: string,
  requestOrigin?: string,
  variant: "original" | "thumbnail" = "original",
): {
  url: string | null;
  accessError: string | null;
} {
  try {
    return {
      url: signedWhatsAppMediaUrl(mediaId, true, variant, requestOrigin),
      accessError: null,
    };
  } catch (error) {
    if (!(error instanceof PublicMediaUrlError)) throw error;
    return { url: null, accessError: error.reason };
  }
}

function serializeWhatsAppMessageMedia(
  media: typeof menaWhatsAppMessageMedia.$inferSelect,
  requestOrigin?: string,
) {
  const publicUrl =
    media.downloadStatus === "stored"
      ? buildMediaUrl(media.id, requestOrigin)
      : { url: null, accessError: null };
  const thumbnailUrl =
    media.downloadStatus === "stored" &&
    media.thumbnailPath &&
    !["failed", "unavailable"].includes(media.thumbnailPath)
      ? buildMediaUrl(media.id, requestOrigin, "thumbnail")
      : publicUrl;
  return {
    id: media.id,
    mediaIndex: media.mediaIndex,
    mediaType: media.mediaType,
    fileName: media.fileName,
    mimeType: media.mimeType,
    sizeBytes: media.sizeBytes,
    storageKey: media.storageKey,
    downloadStatus: media.downloadStatus,
    failureReason: media.failureReason,
    url: publicUrl.url,
    thumbnailUrl: thumbnailUrl.url,
    accessError: publicUrl.accessError,
    createdAt: media.createdAt.toISOString(),
  };
}

async function mediaResponse(
  media: ServableWhatsAppMedia,
  variant: "original" | "thumbnail" | "instagram-jpeg",
) {
  if (!media.storagePath) throw new Error("MEDIA_FILE_MISSING");
  const thumbnailPath =
    variant === "thumbnail" &&
    media.thumbnailPath &&
    !["failed", "unavailable"].includes(media.thumbnailPath)
      ? media.thumbnailPath
      : null;
  const useThumbnail = Boolean(thumbnailPath);
  const storagePath = thumbnailPath ?? media.storagePath;
  if (variant === "instagram-jpeg") {
    let buffer: Buffer;
    if (media.storageProvider === "supabase") {
      buffer = await readMediaObject(storagePath);
    } else {
      const rootPath = path.resolve(WHATSAPP_MEDIA_STORAGE_ROOT);
      const resolvedPath = path.resolve(storagePath);
      if (!resolvedPath.startsWith(`${rootPath}${path.sep}`)) {
        throw new Error("INVALID_MEDIA_STORAGE_PATH");
      }
      const file = await stat(resolvedPath);
      if (!file.isFile() || file.size === 0) throw new Error("MEDIA_FILE_MISSING");
      buffer = await readFile(resolvedPath);
    }
    const jpeg = await createMediaJpeg(buffer);
    return {
      stream: Readable.from([jpeg]),
      contentLength: String(jpeg.length),
      mimeType: "image/jpeg",
      fileName: `${media.id}.jpg`,
    };
  }
  if (media.storageProvider === "supabase") {
    assertMediaObjectPath(storagePath);
    const storedObject = await streamMediaObject(storagePath);
    return {
      stream: storedObject.stream,
      contentLength: storedObject.contentLength,
      mimeType: useThumbnail
        ? "image/webp"
        : media.mimeType || "application/octet-stream",
      fileName: useThumbnail
        ? `${media.id}.webp`
        : media.fileName || "attachment",
    };
  }
  const rootPath = path.resolve(WHATSAPP_MEDIA_STORAGE_ROOT);
  const resolvedPath = path.resolve(storagePath);
  if (!resolvedPath.startsWith(`${rootPath}${path.sep}`)) {
    throw new Error("INVALID_MEDIA_STORAGE_PATH");
  }
  const file = await stat(resolvedPath);
  if (!file.isFile() || file.size === 0) throw new Error("MEDIA_FILE_MISSING");
  return {
    stream: createReadStream(resolvedPath),
    contentLength: String(file.size),
    mimeType: useThumbnail
      ? "image/webp"
      : media.mimeType || "application/octet-stream",
    fileName: useThumbnail
      ? `${media.id}.webp`
      : media.fileName || "attachment",
  };
}

async function sendMediaResponse(
  res: import("express").Response,
  file: Awaited<ReturnType<typeof mediaResponse>>,
) {
  res.setHeader("Content-Type", file.mimeType);
  const safeFileName = file.fileName.replace(/[\r\n"\\]/g, "_").slice(0, 200);
  res.setHeader(
    "Content-Disposition",
    `inline; filename="${safeFileName || "attachment"}"`,
  );
  if (file.contentLength) res.setHeader("Content-Length", file.contentLength);
  await pipeline(file.stream, res);
}

async function storedMediaExists(
  media: ServableWhatsAppMedia,
  variant: "original" | "thumbnail",
): Promise<boolean> {
  if (!media.storagePath) return false;
  const thumbnailPath = variant === "thumbnail" ? media.thumbnailPath : null;
  const storagePath = thumbnailPath ?? media.storagePath;
  if (media.storageProvider === "supabase") return hasMediaObject(storagePath);
  const rootPath = path.resolve(WHATSAPP_MEDIA_STORAGE_ROOT);
  const resolvedPath = path.resolve(storagePath);
  if (!resolvedPath.startsWith(`${rootPath}${path.sep}`)) {
    throw new Error("INVALID_MEDIA_STORAGE_PATH");
  }

  try {
    const file = await stat(resolvedPath);
    return file.isFile() && file.size > 0;
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return false;
    }
    throw error;
  }
}

async function getWhatsAppMediaRecord(
  mediaId: string,
  workspaceId?: string,
): Promise<ServableWhatsAppMedia | null> {
  const groupPredicates = [
    eq(menaWhatsAppMessageMedia.id, mediaId),
    eq(menaWhatsAppMessages.id, menaWhatsAppMessageMedia.messageId),
    eq(menaWhatsAppMessages.workspaceId, menaWhatsAppMessageMedia.workspaceId),
    eq(
      menaWhatsAppMessages.instanceName,
      menaWhatsAppMessageMedia.instanceName,
    ),
    eq(menaWhatsAppMessages.groupId, menaWhatsAppMessageMedia.groupId),
    eq(menaWhatsAppMessageMedia.downloadStatus, "stored"),
  ];
  if (workspaceId) {
    groupPredicates.push(eq(menaWhatsAppMessageMedia.workspaceId, workspaceId));
  }
  const [group] = await db
    .select({ media: menaWhatsAppMessageMedia })
    .from(menaWhatsAppMessageMedia)
    .innerJoin(
      menaWhatsAppMessages,
      and(
        eq(menaWhatsAppMessages.id, menaWhatsAppMessageMedia.messageId),
        eq(
          menaWhatsAppMessages.workspaceId,
          menaWhatsAppMessageMedia.workspaceId,
        ),
        eq(
          menaWhatsAppMessages.instanceName,
          menaWhatsAppMessageMedia.instanceName,
        ),
        eq(menaWhatsAppMessages.groupId, menaWhatsAppMessageMedia.groupId),
      ),
    )
    .where(and(...groupPredicates))
    .limit(1);
  if (group) return group.media;

  // One-to-one attachments are owned by a separate helper/table; the group
  // lookup above is unchanged and always wins if an id overlaps.
  return findStoredDirectAttachmentForServing(mediaId, workspaceId);
}

router.get(
  "/social/whatsapp/groups/:groupJid/messages",
  requireWorkspace,
  async (req, res) => {
    const ownerId = requestOwnerId(req);
    const workspaceId = requestWorkspaceId(req);
    const groupJid = Array.isArray(req.params.groupJid)
      ? req.params.groupJid[0]
      : req.params.groupJid;
    if (!ownerId) {
      res.status(401).json({ error: "سجّل الدخول أولاً." });
      return;
    }
    const requestHost = req.get("host");
    const requestOrigin = requestHost
      ? `${req.protocol}://${requestHost}`
      : undefined;

    try {
      const [connection] = await db
        .select()
        .from(menaWhatsAppConnections)
        .where(and(eq(menaWhatsAppConnections.workspaceId, workspaceId)))
        .limit(1);

      if (!connection) {
        res.status(404).json({ error: "حساب واتساب غير موجود." });
        return;
      }

      let [selection] = await db
        .select()
        .from(menaWhatsAppGroupSelections)
        .where(
          and(
            eq(menaWhatsAppGroupSelections.workspaceId, workspaceId),
            eq(
              menaWhatsAppGroupSelections.instanceName,
              connection.instanceName,
            ),
            eq(menaWhatsAppGroupSelections.groupJid, groupJid),
            eq(menaWhatsAppGroupSelections.selected, true),
          ),
        )
        .limit(1);

      let selectedIdentity:
        | { id: string; kind: string; name: string }
        | undefined;

      if (!selection) {
        // Community selections expand to child announcement group JIDs in
        // sync-status. Allow opening those child group JIDs when their own
        // identity or parent community is selected.
        const [jidRow] = await db
          .select({ groupId: menaWhatsAppGroupJids.groupId })
          .from(menaWhatsAppGroupJids)
          .where(
            and(
              eq(menaWhatsAppGroupJids.workspaceId, workspaceId),
              eq(menaWhatsAppGroupJids.instanceName, connection.instanceName),
              eq(menaWhatsAppGroupJids.groupJid, groupJid),
            ),
          )
          .limit(1);
        if (jidRow) {
          const [resolvedGroup] = await db
            .select({
              id: menaWhatsAppGroups.id,
              kind: menaWhatsAppGroups.kind,
              name: menaWhatsAppGroups.name,
              parentGroupId: menaWhatsAppGroups.parentGroupId,
            })
            .from(menaWhatsAppGroups)
            .where(
              and(
                eq(menaWhatsAppGroups.id, jidRow.groupId),
                eq(menaWhatsAppGroups.workspaceId, workspaceId),
                eq(menaWhatsAppGroups.instanceName, connection.instanceName),
              ),
            )
            .limit(1);
          if (resolvedGroup) {
            const candidateSelectionGroupIds = [
              resolvedGroup.id,
              resolvedGroup.parentGroupId,
            ].filter((id): id is string => Boolean(id));
            const [parentOrDirectSelection] = await db
              .select()
              .from(menaWhatsAppGroupSelections)
              .where(
                and(
                  eq(menaWhatsAppGroupSelections.workspaceId, workspaceId),
                  eq(
                    menaWhatsAppGroupSelections.instanceName,
                    connection.instanceName,
                  ),
                  eq(menaWhatsAppGroupSelections.selected, true),
                  inArray(
                    menaWhatsAppGroupSelections.groupId,
                    candidateSelectionGroupIds,
                  ),
                ),
              )
              .limit(1);
            if (parentOrDirectSelection) {
              selection = {
                ...parentOrDirectSelection,
                groupId: resolvedGroup.id,
                groupJid,
                groupName:
                  resolvedGroup.name || parentOrDirectSelection.groupName,
              };
              selectedIdentity = {
                id: resolvedGroup.id,
                kind: resolvedGroup.kind,
                name: resolvedGroup.name,
              };
            }
          }
        }
      }

      if (!selection) {
        res
          .status(404)
          .json({ error: "المجموعة المحددة غير مرتبطة بهذا الحساب." });
        return;
      }
      if (!selection.groupId) {
        res.status(409).json({
          error: "هوية المجموعة تحتاج إلى مراجعة قبل عرض رسائلها.",
        });
        return;
      }
      if (!selectedIdentity) {
        const [lookedUpIdentity] = await db
          .select({
            id: menaWhatsAppGroups.id,
            kind: menaWhatsAppGroups.kind,
            name: menaWhatsAppGroups.name,
          })
          .from(menaWhatsAppGroups)
          .where(
            and(
              eq(menaWhatsAppGroups.id, selection.groupId),
              eq(menaWhatsAppGroups.workspaceId, workspaceId),
              eq(menaWhatsAppGroups.instanceName, connection.instanceName),
            ),
          )
          .limit(1);
        selectedIdentity = lookedUpIdentity;
      }
      if (!selectedIdentity) {
        res.status(409).json({ error: "هوية المجموعة غير متاحة لهذا الاتصال." });
        return;
      }
      const childGroups = selectedIdentity.kind === "community"
        ? await db
            .select({ id: menaWhatsAppGroups.id })
            .from(menaWhatsAppGroups)
            .where(
              and(
                eq(menaWhatsAppGroups.workspaceId, workspaceId),
                eq(menaWhatsAppGroups.instanceName, connection.instanceName),
                eq(menaWhatsAppGroups.parentGroupId, selectedIdentity.id),
              ),
            )
        : [{ id: selectedIdentity.id }];
      const messageGroupIds = childGroups.map(({ id }) => id);

      const rawPage = Array.isArray(req.query.page)
        ? req.query.page[0]
        : req.query.page;
      const rawLimit = Array.isArray(req.query.limit)
        ? req.query.limit[0]
        : req.query.limit;
      const rawSort = Array.isArray(req.query.sort)
        ? req.query.sort[0]
        : req.query.sort;
      const rawQuery = Array.isArray(req.query.q)
        ? req.query.q[0]
        : req.query.q;
      const rawFilter = Array.isArray(req.query.filter)
        ? req.query.filter[0]
        : req.query.filter;
      const rawSender = Array.isArray(req.query.sender)
        ? req.query.sender[0]
        : req.query.sender;
      const page = Math.max(1, Number(rawPage ?? 1));
      const limit = Math.min(50, Math.max(1, Number(rawLimit ?? 25)));
      const sort = rawSort === "asc" ? "asc" : "desc";
      const searchQuery =
        typeof rawQuery === "string" ? rawQuery.trim().slice(0, 120) : "";
      const filter =
        rawFilter === "actionable" ||
        rawFilter === "media" ||
        rawFilter === "processed" ||
        rawFilter === "issues"
          ? rawFilter
          : "all";
      const sender =
        rawSender === "merchant" || rawSender === "customer"
          ? rawSender
          : "all";
      const offset = (page - 1) * limit;

      const messagePredicates = [
        eq(menaWhatsAppMessages.workspaceId, workspaceId),
        eq(menaWhatsAppMessages.instanceName, connection.instanceName),
        inArray(menaWhatsAppMessages.groupId, messageGroupIds),
      ];
      if (searchQuery) {
        const escaped = searchQuery.replace(/[%_\\]/g, (ch) => `\\${ch}`);
        const pattern = `%${escaped}%`;
        const searchMatch = or(
          ilike(menaWhatsAppMessages.textBody, pattern),
          ilike(menaWhatsAppMessages.caption, pattern),
          ilike(menaWhatsAppMessages.senderName, pattern),
        );
        if (searchMatch) messagePredicates.push(searchMatch);
      }
      if (sender === "merchant") {
        messagePredicates.push(eq(menaWhatsAppMessages.fromMe, true));
      } else if (sender === "customer") {
        messagePredicates.push(eq(menaWhatsAppMessages.fromMe, false));
      }
      if (filter === "media") {
        messagePredicates.push(eq(menaWhatsAppMessages.mediaAvailable, true));
      } else if (filter === "issues") {
        const attentionJobs = await db
          .select({ messageId: whatsappProductExtractionJobs.messageId })
          .from(whatsappProductExtractionJobs)
          .where(
            and(
              eq(whatsappProductExtractionJobs.workspaceId, workspaceId),
              or(
                inArray(whatsappProductExtractionJobs.status, [
                  "failed",
                  "waiting_association",
                ]),
                and(
                  eq(whatsappProductExtractionJobs.status, "pending"),
                  eq(whatsappProductExtractionJobs.lastError, "PAUSED_AI_QUOTA"),
                ),
              ),
            ),
          );
        const attentionJobMessageIds = [
          ...new Set(
            attentionJobs.flatMap((row) =>
              row.messageId ? [row.messageId] : [],
            ),
          ),
        ];
        const issueMatch =
          attentionJobMessageIds.length > 0
            ? or(
                inArray(menaWhatsAppMessages.mediaDownloadStatus, [
                  "failed",
                  "pending",
                  "expired",
                ]),
                inArray(menaWhatsAppMessages.id, attentionJobMessageIds),
              )
            : inArray(menaWhatsAppMessages.mediaDownloadStatus, [
                "failed",
                "pending",
                "expired",
              ]);
        if (issueMatch) messagePredicates.push(issueMatch);
      } else if (filter === "processed" || filter === "actionable") {
        const [linkedGroupPosts, extractedMessageSources] = await Promise.all([
          db
            .select({ sourceMessageId: posts.sourceMessageId })
            .from(posts)
            .where(
              and(
                eq(posts.workspaceId, workspaceId),
                eq(posts.sourceType, "whatsapp"),
                eq(posts.sourceGroupJid, groupJid),
              ),
            ),
          db
            .select({ messageId: productExtractionSources.messageId })
            .from(productExtractionSources)
            .where(eq(productExtractionSources.workspaceId, workspaceId)),
        ]);
        const processedIds = [
          ...new Set([
            ...linkedGroupPosts.flatMap((row) =>
              row.sourceMessageId ? [row.sourceMessageId] : [],
            ),
            ...extractedMessageSources.flatMap((row) =>
              row.messageId ? [row.messageId] : [],
            ),
          ]),
        ];
        if (filter === "processed") {
          if (processedIds.length === 0) {
            res.json({
              groupJid,
              groupName: selection.groupName,
              page,
              limit,
              totalCount: 0,
              hasNextPage: false,
              messages: [],
            });
            return;
          }
          messagePredicates.push(inArray(menaWhatsAppMessages.id, processedIds));
        } else if (processedIds.length > 0) {
          messagePredicates.push(
            notInArray(menaWhatsAppMessages.id, processedIds),
          );
        }
      }

      const [totalRow] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(menaWhatsAppMessages)
        .where(and(...messagePredicates));

      const effectiveTimestamp = sql<Date>`coalesce(${menaWhatsAppMessages.messageTimestamp}, ${menaWhatsAppMessages.createdAt})`;
      const rows = await db
        .select()
        .from(menaWhatsAppMessages)
        .where(and(...messagePredicates))
        .orderBy(
          sort === "asc"
            ? asc(effectiveTimestamp)
            : desc(effectiveTimestamp),
          sort === "asc"
            ? asc(menaWhatsAppMessages.createdAt)
            : desc(menaWhatsAppMessages.createdAt),
          sort === "asc"
            ? asc(menaWhatsAppMessages.id)
            : desc(menaWhatsAppMessages.id),
        )
        .limit(limit)
        .offset(offset);

      const pageMessageIds = rows.map((message) => message.id);
      const mediaRows =
        pageMessageIds.length > 0
          ? await db
              .select()
              .from(menaWhatsAppMessageMedia)
              .where(
                and(
                  eq(menaWhatsAppMessageMedia.workspaceId, workspaceId),
                  eq(
                    menaWhatsAppMessageMedia.instanceName,
                    connection.instanceName,
                  ),
                  inArray(menaWhatsAppMessageMedia.groupId, messageGroupIds),
                  inArray(menaWhatsAppMessageMedia.messageId, pageMessageIds),
                ),
              )
          : [];

      const mediaByMessage = new Map<string, typeof mediaRows>();
      for (const media of mediaRows) {
        const current = mediaByMessage.get(media.messageId) ?? [];
        current.push(media);
        current.sort((left, right) => left.mediaIndex - right.mediaIndex);
        mediaByMessage.set(media.messageId, current);
      }

      const messageIdsByGroup = new Map<string, string[]>();
      const groupIdByMessage = new Map<string, string>();
      for (const message of rows) {
        if (!message.groupId) continue;
        groupIdByMessage.set(message.id, message.groupId);
        const ids = messageIdsByGroup.get(message.groupId) ?? [];
        ids.push(message.id);
        messageIdsByGroup.set(message.groupId, ids);
      }
      // A page may contain an album sibling while the accepted relation points
      // at another member on a different page. Load those siblings in one query
      // before resolving the existing association graph.
      const pageAlbumKeys = new Set<string>();
      const pageAlbumIds = new Set<string>();
      for (const message of rows) {
        if (!message.groupId || !message.mediaGroupId ||
          !isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource)) continue;
        pageAlbumKeys.add(whatsappScopedAlbumKey(message.groupId, message.mediaGroupId));
        pageAlbumIds.add(message.mediaGroupId);
      }
      const pageAlbumMembers = pageAlbumIds.size > 0
        ? await db.select({
            id: menaWhatsAppMessages.id,
            groupId: menaWhatsAppMessages.groupId,
            mediaGroupId: menaWhatsAppMessages.mediaGroupId,
            mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
          }).from(menaWhatsAppMessages).where(and(
            eq(menaWhatsAppMessages.workspaceId, workspaceId),
            eq(menaWhatsAppMessages.instanceName, connection.instanceName),
            inArray(menaWhatsAppMessages.groupId, messageGroupIds),
            inArray(menaWhatsAppMessages.mediaGroupId, [...pageAlbumIds]),
            inArray(menaWhatsAppMessages.mediaGroupSource, ["protocol_association", "provider_album_container"]),
          ))
        : [];
      const scopedAlbumMembers = pageAlbumMembers.filter((member) =>
        member.groupId && member.mediaGroupId &&
        pageAlbumKeys.has(whatsappScopedAlbumKey(member.groupId, member.mediaGroupId)),
      );
      const albumMemberCountByKey = new Map<string, number>();
      for (const member of scopedAlbumMembers) {
        if (!member.groupId || !member.mediaGroupId) continue;
        const key = whatsappScopedAlbumKey(member.groupId, member.mediaGroupId);
        albumMemberCountByKey.set(key, (albumMemberCountByKey.get(key) ?? 0) + 1);
      }
      for (const member of scopedAlbumMembers) {
        if (!member.groupId) continue;
        const ids = messageIdsByGroup.get(member.groupId) ?? [];
        ids.push(member.id);
        messageIdsByGroup.set(member.groupId, ids);
      }
      // This GET only reads decisions. The background worker owns writes.
      const associations = await getWhatsAppPageAssociations(
        { workspaceId, instanceName: connection.instanceName },
        messageIdsByGroup,
      );
      const decisionsByGroup = associations.decisionsByGroup;
      const bundlesByMessage = expandWhatsAppAlbumBundles(
        scopedAlbumMembers, associations.bundlesByMessage, decisionsByGroup,
      );

      const bundlesById = new Map(
        [...bundlesByMessage.values()].map((bundle) => [bundle.id, bundle]),
      );
      const bundleMessageIds = [
        ...new Set([...bundlesById.values()].flatMap((bundle) => bundle.messageIds)),
      ];
      const bundleMembers = bundleMessageIds.length > 0
        ? await db
            .select({
              id: menaWhatsAppMessages.id,
              groupId: menaWhatsAppMessages.groupId,
              mediaGroupId: menaWhatsAppMessages.mediaGroupId,
              mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
              textBody: menaWhatsAppMessages.textBody,
              caption: menaWhatsAppMessages.caption,
            })
            .from(menaWhatsAppMessages)
            .where(and(
              eq(menaWhatsAppMessages.workspaceId, workspaceId),
              eq(menaWhatsAppMessages.instanceName, connection.instanceName),
              inArray(menaWhatsAppMessages.groupId, messageGroupIds),
              inArray(menaWhatsAppMessages.id, bundleMessageIds),
            ))
        : [];
      const albumIdsByBundleId = new Map<string, Set<string>>();
      const rawBundleAlbumIds = new Set<string>();
      const bundleIdsByMediaMessageId = new Map<string, Set<string>>();
      const bundleIdsWithText = new Set<string>();
      for (const member of bundleMembers) {
        const bundle = bundlesByMessage.get(member.id);
        if (!bundle) continue;
        if (member.textBody?.trim() || member.caption?.trim()) {
          bundleIdsWithText.add(bundle.id);
        }
        const memberBundleIds =
          bundleIdsByMediaMessageId.get(member.id) ?? new Set<string>();
        memberBundleIds.add(bundle.id);
        bundleIdsByMediaMessageId.set(member.id, memberBundleIds);
        if (
          !member.groupId ||
          !member.mediaGroupId ||
          !isConfirmedWhatsAppMediaGroupSource(member.mediaGroupSource)
        ) continue;
        const albumIds = albumIdsByBundleId.get(bundle.id) ?? new Set<string>();
        rawBundleAlbumIds.add(member.mediaGroupId);
        albumIds.add(whatsappScopedAlbumKey(member.groupId, member.mediaGroupId));
        albumIdsByBundleId.set(bundle.id, albumIds);
      }
      const bundleIdsByAlbumId = new Map<string, string[]>();
      for (const [bundleId, albumIds] of albumIdsByBundleId) {
        for (const albumId of albumIds) {
          const bundleIds = bundleIdsByAlbumId.get(albumId) ?? [];
          bundleIds.push(bundleId);
          bundleIdsByAlbumId.set(albumId, bundleIds);
        }
      }
      const bundleAlbumIds = [...rawBundleAlbumIds];
      const associatedAlbumMembers = bundleAlbumIds.length > 0
        ? await db
            .select({
              id: menaWhatsAppMessages.id,
              groupId: menaWhatsAppMessages.groupId,
              mediaGroupId: menaWhatsAppMessages.mediaGroupId,
            })
            .from(menaWhatsAppMessages)
            .where(and(
              eq(menaWhatsAppMessages.workspaceId, workspaceId),
              eq(menaWhatsAppMessages.instanceName, connection.instanceName),
              inArray(menaWhatsAppMessages.groupId, messageGroupIds),
              inArray(menaWhatsAppMessages.mediaGroupId, bundleAlbumIds),
              inArray(menaWhatsAppMessages.mediaGroupSource, [
                "protocol_association",
                "provider_album_container",
              ]),
            ))
        : [];
      // A text-only page can discover an album only after loading its accepted
      // component. Inspect every sibling's already-loaded edges before expanding;
      // another off-page component may own a different bundle on this album.
      const associatedIdsByGroup = new Map<string, string[]>();
      for (const member of associatedAlbumMembers) {
        if (!member.groupId) continue;
        const ids = associatedIdsByGroup.get(member.groupId) ?? [];
        ids.push(member.id);
        associatedIdsByGroup.set(member.groupId, ids);
      }
      const explicitAlbumBundles = new Map<string, { id: string; messageIds: string[] }>();
      for (const [groupId, ids] of associatedIdsByGroup) {
        const edges = associations.associationRowsByGroup.get(groupId) ?? [];
        for (const [id, bundle] of groupWhatsAppContentAssociations(ids, edges)) {
          explicitAlbumBundles.set(id, bundle);
        }
      }
      for (const member of associatedAlbumMembers) {
        if (!member.groupId || !member.mediaGroupId) continue;
        const key = whatsappScopedAlbumKey(member.groupId, member.mediaGroupId);
        const explicit = explicitAlbumBundles.get(member.id);
        const bundleIds = bundleIdsByAlbumId.get(key);
        if (explicit && bundleIds && !bundleIds.includes(explicit.id)) bundleIds.push(explicit.id);
      }
      for (const member of associatedAlbumMembers) {
        if (!member.groupId || !member.mediaGroupId) continue;
        const albumKey = whatsappScopedAlbumKey(member.groupId, member.mediaGroupId);
        const bundleIds = bundleIdsByAlbumId.get(albumKey) ?? [];
        if (bundleIds.length !== 1) continue;
        const bundleId = bundleIds[0];
        const bundle = bundlesById.get(bundleId);
        if (!bundle ||
          (bundlesByMessage.has(member.id) && bundlesByMessage.get(member.id)?.id !== bundleId) ||
          !canAttachWhatsAppAlbumMember(member.id, bundle, decisionsByGroup.get(member.groupId))) continue;
        bundlesByMessage.set(member.id, bundle);
        const memberBundleIds = bundleIdsByMediaMessageId.get(member.id) ?? new Set<string>();
        memberBundleIds.add(bundleId);
        bundleIdsByMediaMessageId.set(member.id, memberBundleIds);
      }
      const associatedMediaMessageIds = [...bundleIdsByMediaMessageId.keys()];
      const associatedMediaRows = associatedMediaMessageIds.length > 0
        ? await db
            .select()
            .from(menaWhatsAppMessageMedia)
            .where(and(
              eq(menaWhatsAppMessageMedia.workspaceId, workspaceId),
              eq(menaWhatsAppMessageMedia.instanceName, connection.instanceName),
              inArray(menaWhatsAppMessageMedia.groupId, messageGroupIds),
              inArray(
                menaWhatsAppMessageMedia.messageId,
                associatedMediaMessageIds,
              ),
            ))
        : [];
      const associatedMediaByBundle = new Map<
        string,
        typeof associatedMediaRows
      >();
      for (const media of associatedMediaRows) {
        for (const bundleId of bundleIdsByMediaMessageId.get(media.messageId) ?? []) {
          const bundleMedia = associatedMediaByBundle.get(bundleId) ?? [];
          bundleMedia.push(media);
          associatedMediaByBundle.set(bundleId, bundleMedia);
        }
      }

      // Resolve each visible card against the whole confirmed component, not
      // just this page. Keep conflicting album components explicitly unknown.
      const membersByMessage = new Map<string, string[]>();
      const ambiguousMessages = new Set<string>();
      for (const message of rows) {
        const bundle = bundlesByMessage.get(message.id);
        if (bundle) {
          const members = new Set(bundle.messageIds);
          for (const [id, attached] of bundlesByMessage) {
            if (attached.id === bundle.id) members.add(id);
          }
          membersByMessage.set(message.id, [...members]);
          for (const albumKey of albumIdsByBundleId.get(bundle.id) ?? []) {
            if ((bundleIdsByAlbumId.get(albumKey)?.length ?? 0) > 1) ambiguousMessages.add(message.id);
          }
        } else if (message.groupId && message.mediaGroupId && isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource)) {
          const key = whatsappScopedAlbumKey(message.groupId, message.mediaGroupId);
          const album = scopedAlbumMembers.filter((item) => item.groupId && item.mediaGroupId &&
            whatsappScopedAlbumKey(item.groupId, item.mediaGroupId) === key);
          membersByMessage.set(message.id, album.map((item) => item.id));
          if (album.some((item) => bundlesByMessage.has(item.id))) ambiguousMessages.add(message.id);
        } else {
          membersByMessage.set(message.id, [message.id]);
        }
      }
      const coverageMemberIds = [...new Set([...membersByMessage.values()].flat())];
      const coverageSources = coverageMemberIds.length ? await db.select({
        messageId: productExtractionSources.messageId,
        suggestionId: productExtractionSources.suggestionId,
      }).from(productExtractionSources).where(and(
        eq(productExtractionSources.workspaceId, workspaceId),
        inArray(productExtractionSources.messageId, coverageMemberIds),
      )) : [];
      const coverageSuggestionIds = [...new Set(coverageSources.flatMap((item) => item.suggestionId ? [item.suggestionId] : []))];
      const coverageSuggestions = coverageSuggestionIds.length ? await db.select({
        id: productExtractionSuggestions.id,
        createdAt: productExtractionSuggestions.createdAt,
        extractedData: productExtractionSuggestions.extractedData,
      }).from(productExtractionSuggestions).where(and(
        eq(productExtractionSuggestions.workspaceId, workspaceId),
        inArray(productExtractionSuggestions.id, coverageSuggestionIds),
      )) : [];
      const coverageJobs = coverageMemberIds.length ? await db.select({
        messageId: whatsappProductExtractionJobs.messageId,
        status: whatsappProductExtractionJobs.status,
        lastError: whatsappProductExtractionJobs.lastError,
        updatedAt: whatsappProductExtractionJobs.updatedAt,
      }).from(whatsappProductExtractionJobs).where(and(
        eq(whatsappProductExtractionJobs.workspaceId, workspaceId),
        inArray(whatsappProductExtractionJobs.messageId, coverageMemberIds),
      )) : [];
      const sourceIds = [
        ...new Set(
          rows.flatMap((message) => [
            message.id,
            ...(isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource) &&
            message.mediaGroupId
              ? [message.mediaGroupId]
              : []),
            ...(bundlesByMessage.get(message.id)
              ? [bundlesByMessage.get(message.id)!.id]
              : []),
          ]),
        ),
      ];
      const messageGroupJids = [...new Set(rows.map((message) => message.groupJid))];
      const linkedPosts =
        sourceIds.length > 0
          ? await db
              .select({
                id: posts.id,
                sourceMessageId: posts.sourceMessageId,
                sourceGroupJid: posts.sourceGroupJid,
                status: posts.status,
              })
              .from(posts)
              .where(
                and(
                  eq(posts.workspaceId, workspaceId),
                  eq(posts.sourceType, "whatsapp"),
                  inArray(posts.sourceGroupJid, messageGroupJids),
                  inArray(posts.sourceMessageId, sourceIds),
                ),
              )
          : [];
      const linkedPostBySourceId = new Map(
        linkedPosts.map((post) => [JSON.stringify([post.sourceGroupJid, post.sourceMessageId]), post]),
      );
      const visibleBundleIds = new Set(rows.flatMap((message) => {
        const bundle = bundlesByMessage.get(message.id);
        return bundle ? [bundle.id] : [];
      }));
      const acceptedAssociationRows = [
        ...associations.associationRowsByGroup.values(),
      ].flat().filter((edge) =>
        edge.decision === "accepted" &&
        edge.contentBundleId !== null &&
        visibleBundleIds.has(edge.contentBundleId),
      );
      const associationEndpointIds = [...new Set(acceptedAssociationRows.flatMap((edge) => [
        edge.leftMessageId,
        edge.rightMessageId,
      ]))];
      const associationPreviewRows = associationEndpointIds.length > 0
        ? await db.select({
            id: menaWhatsAppMessages.id,
            textBody: menaWhatsAppMessages.textBody,
            caption: menaWhatsAppMessages.caption,
            mediaAvailable: menaWhatsAppMessages.mediaAvailable,
            messageTimestamp: menaWhatsAppMessages.messageTimestamp,
            createdAt: menaWhatsAppMessages.createdAt,
          }).from(menaWhatsAppMessages).where(and(
            eq(menaWhatsAppMessages.workspaceId, workspaceId),
            eq(menaWhatsAppMessages.instanceName, connection.instanceName),
            inArray(menaWhatsAppMessages.groupId, messageGroupIds),
            inArray(menaWhatsAppMessages.id, associationEndpointIds),
          ))
        : [];
      const associationPreviewById = new Map(
        associationPreviewRows.map((message) => [message.id, message]),
      );
      const acceptedAssociationsByBundleId = new Map<
        string,
        WhatsAppAcceptedContentAssociationSummary[]
      >();
      for (const edge of acceptedAssociationRows) {
        if (!edge.contentBundleId) continue;
        const first = associationPreviewById.get(edge.leftMessageId);
        const second = associationPreviewById.get(edge.rightMessageId);
        if (!first || !second) continue;
        const textPreview = (message: typeof first) => {
          const text = message.textBody?.trim() || message.caption?.trim() || "";
          return text ? text.slice(0, 240) : null;
        };
        const timestamp = (message: typeof first) =>
          (message.messageTimestamp ?? message.createdAt)?.toISOString() ?? null;
        const summaries = acceptedAssociationsByBundleId.get(edge.contentBundleId) ?? [];
        summaries.push({
          firstMessageId: edge.leftMessageId,
          secondMessageId: edge.rightMessageId,
          firstText: textPreview(first),
          secondText: textPreview(second),
          firstHasMedia: first.mediaAvailable,
          secondHasMedia: second.mediaAvailable,
          firstTimestamp: timestamp(first),
          secondTimestamp: timestamp(second),
        });
        acceptedAssociationsByBundleId.set(edge.contentBundleId, summaries);
      }
      for (const summaries of acceptedAssociationsByBundleId.values()) {
        summaries.sort((left, right) =>
          left.firstMessageId.localeCompare(right.firstMessageId) ||
          left.secondMessageId.localeCompare(right.secondMessageId),
        );
      }
      const associationAnchorByBundleId = new Map<string, string>();
      for (const message of rows) {
        const bundleId = bundlesByMessage.get(message.id)?.id;
        if (bundleId && !associationAnchorByBundleId.has(bundleId)) {
          associationAnchorByBundleId.set(bundleId, message.id);
        }
      }

      const messages = rows.map((message) => {
        const contentBundle = bundlesByMessage.get(message.id) ?? null;
        const linkedSourceId =
          contentBundle?.id ??
          (isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource)
            ? message.mediaGroupId
            : null) ??
          message.id;
        const linkedPost = linkedPostBySourceId.get(JSON.stringify([message.groupJid, linkedSourceId]));
        const extractionJob = whatsappGroupJobDisplay(membersByMessage.get(message.id) ?? [message.id], coverageJobs);
        return {
          id: message.id,
          remoteMessageId: message.remoteMessageId,
          senderId: message.senderId,
          senderName: message.senderName,
          fromMe: message.fromMe,
          messageType: message.messageType,
          textBody: message.textBody,
          caption: message.caption,
          mediaAvailable: message.mediaAvailable,
          mediaGroupId: message.mediaGroupId,
          mediaGroupSource: message.mediaGroupSource,
          mediaGroupMemberCount:
            message.groupId &&
            message.mediaGroupId &&
            isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource)
              ? albumMemberCountByKey.get(
                  whatsappScopedAlbumKey(message.groupId, message.mediaGroupId),
                ) ?? 1
              : null,
          contentBundleId: contentBundle?.id ?? null,
          extractionCoverage: whatsappExtractionCoverage(
            membersByMessage.get(message.id) ?? [message.id],
            coverageSources,
            coverageSuggestions,
            ambiguousMessages.has(message.id),
          ),
          extractionJobStatus: extractionJob.status,
          extractionJobOutcome: extractionJob.outcome,
          contentBundleMedia: [] as ReturnType<
            typeof serializeWhatsAppMessageMedia
          >[],
          mediaGroupIndex: message.mediaGroupIndex,
          mediaGroupExpectedCount: message.mediaGroupExpectedCount,
          mediaDownloadStatus: message.mediaDownloadStatus,
          mediaDownloadError: message.mediaDownloadError,
          messageStatus: message.messageStatus,
          source: message.source,
          messageTimestamp: message.messageTimestamp?.toISOString() ?? null,
          createdAt: message.createdAt.toISOString(),
          replyToRemoteId: message.replyToRemoteId,
          linkedPostId: linkedPost?.id ?? null,
          linkedPostStatus: linkedPost?.status ?? null,
          associationSuggestions: [] as Array<{
            sourceMessageId: string;
            candidateMessageId: string;
            candidateGroupKey: string;
            sourceText: string | null;
            candidateMediaGroupId: string | null;
            candidateText: string | null;
            candidateMediaCount: number;
            reason: string;
            decision: WhatsAppContentAssociationDecision | null;
          }>,
          acceptedContentAssociations: [] as WhatsAppAcceptedContentAssociationSummary[],
          media: (mediaByMessage.get(message.id) ?? []).map((media) =>
            serializeWhatsAppMessageMedia(media, requestOrigin),
          ),
        };
      });
      for (const message of messages) {
        const bundleId = message.contentBundleId;
        if (
          bundleId &&
          associationAnchorByBundleId.get(bundleId) === message.id
        ) {
          message.acceptedContentAssociations =
            acceptedAssociationsByBundleId.get(bundleId) ?? [];
        }
      }
      const bundlesWithAttachedMedia = new Set<string>();
      for (const message of messages) {
        if (!message.contentBundleId) continue;
        if (bundlesWithAttachedMedia.has(message.contentBundleId)) continue;
        const bundleMedia = associatedMediaByBundle.get(message.contentBundleId) ?? [];
        if (bundleMedia.length === 0) continue;
        bundlesWithAttachedMedia.add(message.contentBundleId);
        message.contentBundleMedia = bundleMedia.map((media) =>
          serializeWhatsAppMessageMedia(media, requestOrigin),
        );
      }
      const senderAliases = await getWhatsAppSenderAliasMap(workspaceId, connection.instanceName);
      const associationContextConditions = messages.flatMap((message) => {
        if (message.messageStatus !== "received") return [];
        const timestamp = message.messageTimestamp
          ? new Date(message.messageTimestamp)
          : new Date(message.createdAt);
        const groupId = groupIdByMessage.get(message.id);
        if (!groupId || !Number.isFinite(timestamp.getTime())) return [];
        const rangeStart = new Date(timestamp.getTime() - WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS);
        const rangeEnd = new Date(timestamp.getTime() + WHATSAPP_PRODUCT_BUNDLE_WINDOW_MS);
        const senderSpellings = expandWhatsAppSenderIds(message.senderId, senderAliases);
        const conditions = [
          ...(senderSpellings.length > 0
            ? [and(
                eq(menaWhatsAppMessages.groupId, groupId),
                inArray(menaWhatsAppMessages.senderId, senderSpellings),
                gte(effectiveTimestamp, rangeStart),
                lte(effectiveTimestamp, rangeEnd),
              )]
            : []),
          ...(message.remoteMessageId
            ? [eq(menaWhatsAppMessages.replyToRemoteId, message.remoteMessageId)]
            : []),
          ...(message.replyToRemoteId
            ? [eq(menaWhatsAppMessages.remoteMessageId, message.replyToRemoteId)]
            : []),
        ];
        return conditions.length > 0 ? [or(...conditions)] : [];
      });
      const associationContextRows = associationContextConditions.length > 0
        ? await db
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
              eq(menaWhatsAppMessages.workspaceId, workspaceId),
              eq(menaWhatsAppMessages.instanceName, connection.instanceName),
              eq(menaWhatsAppMessages.messageStatus, "received"),
              inArray(menaWhatsAppMessages.groupId, messageGroupIds),
              or(...associationContextConditions),
            ))
        : [];
      const pageMessageIdSet = new Set(messages.map((message) => message.id));
      const externalContextRows = associationContextRows.filter(
        (message) => !pageMessageIdSet.has(message.id),
      );
      for (const message of externalContextRows) {
        if (message.groupId) groupIdByMessage.set(message.id, message.groupId);
      }
      const contextMediaRows = externalContextRows.length > 0
        ? await db
            .select({
              messageId: menaWhatsAppMessageMedia.messageId,
              downloadStatus: menaWhatsAppMessageMedia.downloadStatus,
              failureReason: menaWhatsAppMessageMedia.failureReason,
            })
            .from(menaWhatsAppMessageMedia)
            .where(and(
              eq(menaWhatsAppMessageMedia.workspaceId, workspaceId),
              eq(menaWhatsAppMessageMedia.instanceName, connection.instanceName),
              inArray(menaWhatsAppMessageMedia.groupId, messageGroupIds),
              inArray(
                menaWhatsAppMessageMedia.messageId,
                externalContextRows.map((message) => message.id),
              ),
            ))
        : [];
      const contextMediaByMessageId = new Map<string, typeof contextMediaRows>();
      for (const media of contextMediaRows) {
        const mediaForMessage = contextMediaByMessageId.get(media.messageId) ?? [];
        mediaForMessage.push(media);
        contextMediaByMessageId.set(media.messageId, mediaForMessage);
      }
      const suggestionMessagesByGroup = new Map<
        string,
        WhatsAppSuggestionMessage[]
      >();
      const appendSuggestionMessage = (
        messageGroupId: string | undefined,
        suggestionMessage: WhatsAppSuggestionMessage,
      ) => {
        if (!messageGroupId) return;
        const groupMessages = suggestionMessagesByGroup.get(messageGroupId) ?? [];
        groupMessages.push(suggestionMessage);
        suggestionMessagesByGroup.set(messageGroupId, groupMessages);
      };
      for (const message of messages) {
        const row = rows.find((item) => item.id === message.id)!;
        // Deleted rows remain visible for history, but are not valid source or
        // context messages and cannot accept a later association decision.
        if (row.messageStatus !== "received") continue;
        const mediaSummary = summarizeWhatsAppAssociationMediaRows(
          mediaByMessage.get(message.id) ?? [],
          message.messageTimestamp,
        );
        appendSuggestionMessage(groupIdByMessage.get(message.id), {
          id: message.id,
          remoteMessageId: message.remoteMessageId,
          senderId: resolveWhatsAppSenderWithAliases(message.senderId, senderAliases),
          textBody: message.textBody,
          caption: message.caption,
          mediaAvailable: message.mediaAvailable,
          mediaGroupId: message.mediaGroupId,
          mediaGroupSource: message.mediaGroupSource,
          messageTimestamp: message.messageTimestamp,
          createdAt: message.createdAt,
          replyToRemoteId: message.replyToRemoteId,
          mediaCount: mediaSummary.mediaCount,
          storedMediaCount: mediaSummary.storedMediaCount,
          pendingMediaCount: mediaSummary.pendingMediaCount,
          failedMediaCount: mediaSummary.failedMediaCount,
          expiredMediaCount: mediaSummary.expiredMediaCount,
          workspaceId: row.workspaceId,
          instanceName: row.instanceName,
          groupId: row.groupId,
          groupJid: row.groupJid,
        });
      }
      for (const message of externalContextRows) {
        const mediaSummary = summarizeWhatsAppAssociationMediaRows(
          contextMediaByMessageId.get(message.id) ?? [],
          message.messageTimestamp,
        );
        appendSuggestionMessage(message.groupId ?? undefined, {
          id: message.id,
          remoteMessageId: message.remoteMessageId,
          senderId: resolveWhatsAppSenderWithAliases(message.senderId, senderAliases),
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
        });
      }
      const suggestionsByMessage = new Map<
        string,
        Array<(typeof messages)[number]["associationSuggestions"][number]>
      >();
      for (const [suggestionGroupId, groupMessages] of suggestionMessagesByGroup.entries()) {
        for (const [messageId, suggestions] of
          findWhatsAppProductBundleSuggestions(groupMessages)) {
          const current = suggestionsByMessage.get(messageId) ?? [];
          current.push(...suggestions.map((suggestion) => ({
            ...suggestion,
            decision: null,
          })));
          suggestionsByMessage.set(messageId, current);
        }
        // Vision `review` matches are recomputed from stored fingerprints
        // (read-only, no model call) and override a weaker suggestion for the
        // same candidate. Preserve established auto-acceptable evidence: a
        // review score must never downgrade an explicit reply or a guarded
        // single-product album match.
        const groupEdges = (associations.associationRowsByGroup.get(suggestionGroupId) ?? [])
          .map((row) => ({
            leftMessageId: row.leftMessageId,
            rightMessageId: row.rightMessageId,
            decision: row.decision,
          }));
        const existingGroupMessageIds = new Set(
          groupMessages.map((message) => message.id),
        );
        const groupTimestamps = groupMessages
          .map((message) =>
            Date.parse(message.messageTimestamp ?? message.createdAt),
          )
          .filter((value) => Number.isFinite(value));
        const visionWindowStart = groupTimestamps.length > 0
          ? new Date(Math.min(...groupTimestamps) - 24 * 60 * 60_000)
          : null;
        const visionWindowEnd = groupTimestamps.length > 0
          ? new Date(Math.max(...groupTimestamps) + 24 * 60 * 60_000)
          : null;
        const hasGroupImages = groupMessages.some(
          (message) => (message.storedMediaCount ?? 0) > 0,
        );
        const extraVisionTextRows =
          hasGroupImages && visionWindowStart && visionWindowEnd
            ? await db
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
                  eq(menaWhatsAppMessages.workspaceId, workspaceId),
                  eq(menaWhatsAppMessages.instanceName, connection.instanceName),
                  eq(menaWhatsAppMessages.groupId, suggestionGroupId),
                  eq(menaWhatsAppMessages.messageStatus, "received"),
                  eq(menaWhatsAppMessages.mediaAvailable, false),
                  gte(effectiveTimestamp, visionWindowStart),
                  lte(effectiveTimestamp, visionWindowEnd),
                ))
                .orderBy(desc(effectiveTimestamp), desc(menaWhatsAppMessages.id))
                .limit(240)
            : [];
        const extraVisionTexts: WhatsAppSuggestionMessage[] = extraVisionTextRows
          .filter((row) =>
            !existingGroupMessageIds.has(row.id) &&
            Boolean(row.textBody?.trim() || row.caption?.trim()),
          )
          .map((row) => ({
            id: row.id,
            remoteMessageId: row.remoteMessageId,
            senderId: resolveWhatsAppSenderWithAliases(row.senderId, senderAliases),
            textBody: row.textBody,
            caption: row.caption,
            mediaAvailable: row.mediaAvailable,
            mediaGroupId: row.mediaGroupId,
            mediaGroupSource: row.mediaGroupSource,
            messageTimestamp: row.messageTimestamp?.toISOString() ?? null,
            createdAt: row.createdAt.toISOString(),
            replyToRemoteId: row.replyToRemoteId,
            mediaCount: 0,
            storedMediaCount: 0,
            pendingMediaCount: 0,
            failedMediaCount: 0,
            expiredMediaCount: 0,
            workspaceId: row.workspaceId,
            instanceName: row.instanceName,
            groupId: row.groupId,
            groupJid: row.groupJid,
          }));
        const visionSuggestions = await loadWhatsAppVisionReviewSuggestions(
          { workspaceId, instanceName: connection.instanceName, groupId: suggestionGroupId },
          [...groupMessages, ...extraVisionTexts],
          groupEdges,
        );
        for (const visionSuggestion of visionSuggestions) {
          const current = suggestionsByMessage.get(visionSuggestion.sourceMessageId) ?? [];
          const existing = current.find((suggestion) =>
            suggestion.candidateGroupKey === visionSuggestion.candidateGroupKey,
          );
          if (existing && isAutoAcceptableProductBundleReason(existing.reason)) continue;
          suggestionsByMessage.set(visionSuggestion.sourceMessageId, [
            ...current.filter((suggestion) =>
              suggestion.candidateGroupKey !== visionSuggestion.candidateGroupKey,
            ),
            { ...visionSuggestion, decision: null },
          ]);
        }
      }
      const messagesById = new Map(messages.map((message) => [message.id, message]));
      for (const [messageId, suggestions] of suggestionsByMessage) {
        for (const suggestion of suggestions) {
          if (suggestion.sourceMessageId === suggestion.candidateMessageId) continue;
          const sourceBundle = bundlesByMessage.get(suggestion.sourceMessageId);
          const candidateBundle = bundlesByMessage.get(suggestion.candidateMessageId);
          if (sourceBundle && candidateBundle && sourceBundle.id === candidateBundle.id) {
            // Both messages already render in the same accepted content card;
            // asking the merchant to link that card to itself is redundant.
            continue;
          }
          // Confirmed album siblings already render together in one card; do
          // not expose an interactive "link" review button between two photos
          // inside the same album.
          if (suggestion.reason === WHATSAPP_BUNDLE_REASON.album) continue;
          const currentCandidateAlbumMessage = suggestion.candidateMediaGroupId
            ? messages.find((message) =>
                message.mediaGroupId === suggestion.candidateMediaGroupId &&
                groupIdByMessage.get(message.id) === groupIdByMessage.get(messageId) &&
                isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource),
              )
            : undefined;
          const resolvedCandidateBundle = candidateBundle ??
            (currentCandidateAlbumMessage
              ? bundlesByMessage.get(currentCandidateAlbumMessage.id)
              : undefined);
          const isExplicitReplySuggestion =
            suggestion.reason === WHATSAPP_BUNDLE_REASON.reply;
          if (
            !isExplicitReplySuggestion &&
            resolvedCandidateBundle &&
            resolvedCandidateBundle.id !== sourceBundle?.id &&
            bundleIdsWithText.has(resolvedCandidateBundle.id)
          ) {
            // Candidate media already belongs to an accepted bundle that has its
            // own product text; do not suggest merging a second offer onto it.
            continue;
          }
          const message = messagesById.get(messageId) ??
            messagesById.get(suggestion.candidateMessageId) ??
            currentCandidateAlbumMessage;
          if (!message) continue;
          const messageGroupId = groupIdByMessage.get(message.id);
          if (!messageGroupId) continue;
          const decisions = decisionsByGroup.get(messageGroupId) ?? new Map();
          message.associationSuggestions.push({
            ...suggestion,
            decision: decisions.get(whatsappAssociationPairKey(
              suggestion.sourceMessageId,
              suggestion.candidateMessageId,
            )) ?? null,
          });
        }
      }

      res.json({
        groupJid,
        groupName: selection.groupName,
        page,
        limit,
        totalCount: Number(totalRow?.count ?? 0),
        hasNextPage: offset + rows.length < Number(totalRow?.count ?? 0),
        messages,
      });
    } catch (error) {
      logger.error({ error }, "Error fetching WhatsApp group messages");
      res.status(500).json({ error: "تعذّر جلب رسائل المجموعة." });
    }
  },
);

router.get(
  "/social/whatsapp/media/:mediaId/url",
  requireWorkspace,
  async (req, res) => {
    const ownerId = requestOwnerId(req);
    const workspaceId = requestWorkspaceId(req);
    const mediaId = Array.isArray(req.params.mediaId)
      ? req.params.mediaId[0]
      : req.params.mediaId;
    if (!ownerId) {
      res.status(401).json({ error: "سجّل الدخول أولاً." });
      return;
    }

    try {
      const media = await getWhatsAppMediaRecord(mediaId, workspaceId);
      if (!media) {
        res.status(404).json({ error: "الوسيط غير موجود." });
        return;
      }

      const variant =
        req.query.variant === "thumbnail" ? "thumbnail" : "original";
      if (!(await storedMediaExists(media, variant))) {
        res.status(404).json({ error: "ملف الوسائط غير متاح." });
        return;
      }
      res.json({
        url: signedWhatsAppMediaUrl(
          media.id,
          true,
          variant,
          req.get("host") ? `${req.protocol}://${req.get("host")}` : undefined,
        ),
      });
    } catch (error) {
      logger.error({ error }, "Error refreshing signed WhatsApp media URL");
      res.status(500).json({ error: "تعذّر تحديث رابط الوسائط." });
    }
  },
);

router.get("/social/whatsapp/public-media/:mediaId", async (req, res) => {
  const mediaId = Array.isArray(req.params.mediaId)
    ? req.params.mediaId[0]
    : req.params.mediaId;
  const expires =
    typeof req.query.expires === "string" ? req.query.expires : "";
  const signature =
    typeof req.query.signature === "string" ? req.query.signature : "";
  const variant = req.query.variant === "thumbnail" ||
      req.query.variant === "instagram-jpeg"
    ? req.query.variant
    : "original";
  if (!verifySignedMediaRequest(mediaId, expires, signature, variant)) {
    res.status(403).json({ error: "رابط الوسائط غير صالح أو منتهي الصلاحية." });
    return;
  }

  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");

  try {
    const media = await getWhatsAppMediaRecord(mediaId);
    if (!media) {
      res.status(404).json({ error: "الوسيط غير موجود." });
      return;
    }
    if (variant === "instagram-jpeg" && media.mediaType !== "image") {
      res.status(400).json({ error: "تحويل JPEG متاح للصور فقط." });
      return;
    }
    const file = await mediaResponse(media, variant);
    res.setHeader("Cache-Control", "private, max-age=300");
    await sendMediaResponse(res, file);
  } catch (error) {
    logger.error({ error }, "Error serving signed WhatsApp media");
    if (res.headersSent) {
      res.destroy(error instanceof Error ? error : undefined);
      return;
    }
    res.status(500).json({ error: "تعذّر فتح الوسائط." });
  }
});

router.get(
  "/social/whatsapp/media/:mediaId",
  requireWorkspace,
  async (req, res) => {
    const ownerId = requestOwnerId(req);
    const workspaceId = requestWorkspaceId(req);
    const mediaId = Array.isArray(req.params.mediaId)
      ? req.params.mediaId[0]
      : req.params.mediaId;
    if (!ownerId) {
      res.status(401).json({ error: "سجّل الدخول أولاً." });
      return;
    }

    try {
      const media = await getWhatsAppMediaRecord(mediaId, workspaceId);

      if (!media) {
        res.status(404).json({ error: "المرفق غير موجود." });
        return;
      }

      const file = await mediaResponse(media, "original");
      await sendMediaResponse(res, file);
    } catch (error) {
      logger.error({ error }, "Error serving WhatsApp media");
      if (res.headersSent) {
        res.destroy(error instanceof Error ? error : undefined);
        return;
      }
      res.status(500).json({ error: "تعذّر فتح المرفق." });
    }
  },
);

export default router;
