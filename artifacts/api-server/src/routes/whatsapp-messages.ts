import { SUGGESTION_CONTEXT_PROJECTION } from "../lib/whatsapp-association-context.ts";
import { storedPhotoEvidence, bundleConflict } from "../lib/whatsapp-bundle-quality.ts";
import { and, asc, desc, eq, ilike, inArray, like, ne, notInArray, or, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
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
import { requireOwnerId } from "../lib/owner-access";
import { requireWorkspace, requestWorkspaceId } from "../lib/workspace-context";

import {
  hasReadyWhatsAppThumbnail,
  resolveSignedWhatsAppMediaUrl,
  signedMediaCacheMaxAgeSeconds,
  signedWhatsAppMediaUrl,
  verifySignedMediaRequest,
} from "../lib/public-media-url";
import {
  assertMediaObjectPath,
  createMediaJpeg,
  createSignedMediaUrl,
  hasMediaObject,
  instagramJpegObjectPath,
  readMediaObject,
  resolveWhatsAppMediaStorageRoot,
  storeMediaObject,
} from "../lib/whatsapp-media-storage";
import { WHATSAPP_BUNDLE_REASON } from "../lib/whatsapp-association-suggestions";
import { getWhatsAppBundleMemberOverrides } from "../lib/whatsapp-bundle-member-overrides.ts";
import { loadPendingWhatsAppLinkCandidatesForPage } from "../lib/whatsapp-link-review-queries.ts";
import {
  getWhatsAppPageAssociations,
  whatsappAssociationPairKey,
  type WhatsAppContentAssociationDecision,
} from "../lib/whatsapp-content-associations";
import {
  WHATSAPP_MEDIA_GROUP_SOURCES,
  isConfirmedWhatsAppMediaGroupSource,
  whatsappScopedAlbumKey,
} from "../lib/whatsapp-album-relations";
import { canAttachWhatsAppAlbumMember, expandWhatsAppAlbumBundles, groupWhatsAppContentAssociations } from "../lib/whatsapp-content-association-logic.ts";
import { findStoredDirectAttachmentForServing } from "../lib/whatsapp-direct-media-serving";
import { logger } from "../lib/logger.ts";
import { whatsappExtractionCoverage, whatsappGroupJobDisplay } from "../lib/whatsapp-extraction-coverage.ts";
import { computeWhatsAppContentKey } from "../lib/whatsapp-content-identity.ts";

const router: IRouter = Router();

const WHATSAPP_MEDIA_STORAGE_ROOT = resolveWhatsAppMediaStorageRoot();

/**
 * Ceiling on the numbered-page path, in rows.
 *
 * Deep navigation uses `cursor` (`nextCursor` from the previous response), so
 * the numbered path only needs to reach the first screenfuls. An unbounded
 * `offset` is the expensive kind of pagination — PostgreSQL walks and discards
 * every skipped row — and the old ceiling of ten million pages at a limit of 50
 * allowed an offset of five hundred million rows. Ten thousand rows is four
 * hundred pages at the maximum limit, which is where a client should switch to
 * the cursor.
 */
const WHATSAPP_MESSAGES_MAX_OFFSET = 10_000;

type WhatsAppAcceptedContentAssociationSummary = {
  linkOrigin: "automatic" | "manual" | "vision" | "reply" | "album";
  reviewReason?: string;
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

function serializeWhatsAppMessageMedia(
  media: typeof menaWhatsAppMessageMedia.$inferSelect,
  requestOrigin?: string,
) {
  const publicUrl =
    media.downloadStatus === "stored"
      ? resolveSignedWhatsAppMediaUrl(media.id, requestOrigin)
      : { url: null, accessError: null };
  const thumbnailUrl =
    media.downloadStatus === "stored" && hasReadyWhatsAppThumbnail(media.thumbnailPath)
      ? resolveSignedWhatsAppMediaUrl(media.id, requestOrigin, "thumbnail")
      : publicUrl;
  return {
    id: media.id,
    messageId: media.messageId,
    mediaIndex: media.mediaIndex,
    mediaType: media.mediaType,
    fileName: media.fileName,
    mimeType: media.mimeType,
    sizeBytes: media.sizeBytes,
    storageKey: media.storageKey,
    downloadStatus: media.downloadStatus,
    failureReason: media.failureReason,
    // Content fingerprint (strict plan Phase 2): lets the client recognize
    // re-posted photos across albums without downloading them. Null until
    // the download pipeline has hashed the stored object.
    sha256: media.sha256 ?? null,
    url: publicUrl.url,
    // A video URL is not a poster: loading it as an image wastes the entire download.
    thumbnailUrl: media.mediaType === "video" && thumbnailUrl === publicUrl ? null : thumbnailUrl.url,
    accessError: publicUrl.accessError,
    createdAt: media.createdAt.toISOString(),
  };
}

async function mediaResponse(
  media: ServableWhatsAppMedia,
  variant: "original" | "thumbnail" | "instagram-jpeg",
  req: import("express").Request,
  signal: AbortSignal,
) {
  // Video players (especially AVPlayer) probe a few bytes before starting playback.
  const range = variant === "original" && media.mediaType === "video" &&
    /^bytes=(?:\d{1,16}-\d{0,16}|-\d{1,16})$/.test(req.headers.range ?? "")
    ? req.headers.range : undefined;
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
    if (media.storageProvider === "supabase" || media.storageProvider === "r2") {
      const cachedPath = instagramJpegObjectPath(storagePath);
      assertMediaObjectPath(cachedPath);
      try {
        const redirectUrl = await createSignedMediaUrl(cachedPath, 3600, signal);
        return { kind: "redirect" as const, redirectUrl };
      } catch (cacheError) {
        if (
          !(
            cacheError instanceof Error &&
            (cacheError.message === "SUPABASE_STORAGE_READ_HTTP_404" ||
              cacheError.message === "SUPABASE_STORAGE_READ_HTTP_400")
          )
        ) {
          throw cacheError;
        }
      }
      buffer = await readMediaObject(storagePath, signal);
      signal.throwIfAborted();
      const jpeg = await createMediaJpeg(buffer);
      void storeMediaObject(cachedPath, jpeg, "image/jpeg").catch(
        (storeError) => {
          logger.warn(
            { err: storeError, mediaId: media.id },
            "Failed to cache derived instagram-jpeg WhatsApp image",
          );
        },
      );
      return {
        kind: "stream" as const,
        stream: Readable.from([jpeg]),
        contentLength: String(jpeg.length),
        mimeType: "image/jpeg",
        fileName: `${media.id}.jpg`,
      };
    } else {
      const rootPath = path.resolve(WHATSAPP_MEDIA_STORAGE_ROOT);
      const resolvedPath = path.resolve(storagePath);
      if (!resolvedPath.startsWith(`${rootPath}${path.sep}`)) {
        throw new Error("INVALID_MEDIA_STORAGE_PATH");
      }
      const cachedPath = path.resolve(
        path.dirname(resolvedPath),
        path.basename(instagramJpegObjectPath(resolvedPath)),
      );
      if (!cachedPath.startsWith(`${rootPath}${path.sep}`)) {
        throw new Error("INVALID_MEDIA_STORAGE_PATH");
      }
      try {
        const cachedFile = await stat(cachedPath);
        if (cachedFile.isFile() && cachedFile.size > 0) {
          return {
            kind: "stream" as const,
            stream: createReadStream(cachedPath),
            contentLength: String(cachedFile.size),
            mimeType: "image/jpeg",
            fileName: `${media.id}.jpg`,
          };
        }
      } catch (cacheError) {
        if (
          !(
            cacheError &&
            typeof cacheError === "object" &&
            "code" in cacheError &&
            cacheError.code === "ENOENT"
          )
        ) {
          throw cacheError;
        }
      }
      const file = await stat(resolvedPath);
      if (!file.isFile() || file.size === 0) throw new Error("MEDIA_FILE_MISSING");
      buffer = await readFile(resolvedPath, { signal });
      signal.throwIfAborted();
      const jpeg = await createMediaJpeg(buffer);
      void writeFile(cachedPath, jpeg).catch((writeError) => {
        logger.warn(
          { err: writeError, mediaId: media.id },
          "Failed to cache local instagram-jpeg WhatsApp image",
        );
      });
      return {
        kind: "stream" as const,
        stream: Readable.from([jpeg]),
        contentLength: String(jpeg.length),
        mimeType: "image/jpeg",
        fileName: `${media.id}.jpg`,
      };
    }
  }
  if (media.storageProvider === "supabase" || media.storageProvider === "r2") {
    assertMediaObjectPath(storagePath);
    const redirectUrl = await createSignedMediaUrl(
      storagePath,
      variant === "thumbnail" ? 86_400 : 3600,
      signal,
    );
    return { kind: "redirect" as const, redirectUrl };
  }
  const rootPath = path.resolve(WHATSAPP_MEDIA_STORAGE_ROOT);
  const resolvedPath = path.resolve(storagePath);
  if (!resolvedPath.startsWith(`${rootPath}${path.sep}`)) {
    throw new Error("INVALID_MEDIA_STORAGE_PATH");
  }
  const file = await stat(resolvedPath);
  if (!file.isFile() || file.size === 0) throw new Error("MEDIA_FILE_MISSING");
  const ranges = range ? req.range(file.size) : undefined;
  const part = Array.isArray(ranges) ? ranges[0] : undefined;
  const unsatisfied = ranges === -1;
  return {
    kind: "stream" as const,
    unsatisfied,
    stream: unsatisfied ? Readable.from([]) : createReadStream(resolvedPath, part),
    contentLength: unsatisfied ? "0" : String(part ? part.end - part.start + 1 : file.size),
    contentRange: unsatisfied ? `bytes */${file.size}` : part ? `bytes ${part.start}-${part.end}/${file.size}` : null,
    mimeType: useThumbnail
      ? "image/webp"
      : media.mimeType || "application/octet-stream",
    fileName: useThumbnail
      ? `${media.id}.webp`
      : media.fileName || "attachment",
  };
}

// The browser may release many thumbnails at once on navigation. Stop a
// pending storage request too, not just the outgoing response. If the source
// itself fails first, pipeline destroys the response: keep that error visible.
async function serveMedia(
  req: import("express").Request,
  res: import("express").Response,
  media: ServableWhatsAppMedia,
  variant: Parameters<typeof mediaResponse>[1],
  signed: boolean,
) {
  if (res.destroyed) return;
  const client = new AbortController();
  let source: Readable | undefined;
  const onClose = () => {
    if (!res.writableFinished && !source?.destroyed) client.abort();
  };
  res.once("close", onClose);
  try {
    const file = await mediaResponse(media, variant, req, client.signal);
    if (client.signal.aborted) {
      if (file.kind === "stream") file.stream.destroy();
      return;
    }
    if (file.kind === "redirect") {
      res.setHeader(
        "Cache-Control",
        `private, max-age=${signedMediaCacheMaxAgeSeconds(variant)}`,
      );
      res.setHeader("Location", file.redirectUrl);
      res.status(302).end();
      return;
    }
    source = file.stream;
    if (signed)
      res.setHeader(
        "Cache-Control",
        `private, max-age=${signedMediaCacheMaxAgeSeconds(variant)}`,
      );
    await sendMediaResponse(res, file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (client.signal.aborted && (error === client.signal.reason ||
      code === "ERR_STREAM_PREMATURE_CLOSE" || code === "ECONNRESET" ||
      (error instanceof Error && error.name === "AbortError"))) return;
    if (
      error instanceof Error &&
      (error.message === "SUPABASE_STORAGE_READ_HTTP_404" ||
        error.message === "SUPABASE_STORAGE_READ_HTTP_400") &&
      !res.headersSent
    ) {
      res.status(404).json({ error: "ملف الوسائط غير متاح." });
      return;
    }
    throw error;
  } finally {
    res.off("close", onClose);
  }
}

async function sendMediaResponse(
  res: import("express").Response,
  file: Extract<Awaited<ReturnType<typeof mediaResponse>>, { kind: "stream" }>,
) {
  if (file.mimeType.startsWith("video/")) res.setHeader("Accept-Ranges", "bytes");
  if (file.unsatisfied) res.status(416);
  else if (file.contentRange) res.status(206);
  if (file.contentRange) res.setHeader("Content-Range", file.contentRange);
  res.setHeader("Content-Type", file.mimeType);
  const safeFileName = file.fileName.replace(/[^ -~]/g, "_").replace(/[\r\n"\\]/g, "_").slice(0, 200);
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
  if (media.storageProvider === "supabase" || media.storageProvider === "r2")
    return hasMediaObject(storagePath);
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
    const ownerId = requireOwnerId(req, res);
    if (!ownerId) return;
    const workspaceId = requestWorkspaceId(req);
    const groupJid = Array.isArray(req.params.groupJid)
      ? req.params.groupJid[0]
      : req.params.groupJid;
    const requestHost = req.get("host");
    const requestOrigin = requestHost
      ? `${req.protocol}://${requestHost}`
      : undefined;

    const startedAt = performance.now();
    let stage = "page";
    res.once("close", () => {
      const elapsedMs = Math.round(performance.now() - startedAt);
      if (!res.writableEnded && elapsedMs >= 3000) {
        logger.warn({ stage, elapsedMs }, "WHATSAPP_GROUP_MESSAGES_DISCONNECTED");
      }
    });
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
      const limit = Math.min(50, Math.max(1, Math.trunc(Number(rawLimit)) || 25));
      // Derived from the offset ceiling, so `page` and the offset it produces
      // cannot disagree: at the maximum limit this allows page 201.
      const maxPage = Math.floor(WHATSAPP_MESSAGES_MAX_OFFSET / limit) + 1;
      const page = Math.min(
        Math.max(1, Math.trunc(Number(rawPage)) || 1),
        maxPage,
      );
      const sort = rawSort === "asc" ? "asc" : "desc";
      const searchQuery =
        typeof rawQuery === "string" ? rawQuery.trim().slice(0, 120) : "";
      const allowedFilters = new Set([
        "actionable", "media", "image", "video", "album", "text", "processing",
        "processed", "offers", "unlinked", "text_only", "extracted", "unanalyzed",
        "failed", "paused", "waiting", "issues",
      ]);
      const primaryFilter = typeof rawFilter === "string" && allowedFilters.has(rawFilter) ? rawFilter : "all";
      const extra = req.query.additionalFilters;
      const additional = typeof extra === "string" && extra.length <= 40 ? extra.split(",") : [];
      if (extra !== undefined && (!additional.length || additional.length > 2 ||
          additional.some(key => !allowedFilters.has(key)))) {
        res.status(400).json({ error: "خيارات التصفية غير صالحة." });
        return;
      }
      const filters = new Set([primaryFilter, ...additional]);
      const sender =
        rawSender === "merchant" || rawSender === "customer"
          ? rawSender
          : "all";
      const cursor = req.query.cursor;
      const offset = cursor ? 0 : (page - 1) * limit;
      const { from, until, senderId, messageIds } = req.query;
      const validTime = (value: unknown) => value === undefined ||
        (typeof value === "string" && value.length <= 32 && Number.isFinite(Date.parse(value)));
      const requestedIds = typeof messageIds === "string" ? messageIds.split(",") : [];
      if (!validTime(from) || !validTime(until) ||
          (from && until && Date.parse(String(from)) >= Date.parse(String(until))) ||
          (senderId !== undefined && (typeof senderId !== "string" || senderId.length > 200)) ||
          (messageIds !== undefined && (!requestedIds.length || requestedIds.length > 50 || requestedIds.some(id => !id || id.length > 200)))) {
        res.status(400).json({ error: "نطاق الرسائل غير صالح." });
        return;
      }
      const m = menaWhatsAppMessages;
      const effectiveTimestamp = sql<Date>`coalesce(${m.messageTimestamp}, ${m.createdAt})`;
      // PostgreSQL stores microseconds; JS Dates round-trip only milliseconds.
      // Apply the same precision to BOTH ordering and seek comparisons.
      const timeKey = cursor ? sql<Date>`date_trunc('milliseconds', ${effectiveTimestamp})` : effectiveTimestamp;
      const createdKey = cursor ? sql<Date>`date_trunc('milliseconds', ${m.createdAt})` : m.createdAt;
      const scope = createHash("sha256").update(JSON.stringify([
        workspaceId, connection.instanceName, groupJid, sort, searchQuery, primaryFilter, sender, from, until, senderId, ...additional,
      ])).digest("base64url");
      let seek;
      if (cursor !== undefined && cursor !== "start") {
        try {
          if (typeof cursor !== "string" || cursor.length > 800) throw new Error();
          const [key, time, created, id] = JSON.parse(Buffer.from(cursor, "base64url").toString());
          if (key !== scope || typeof id !== "string" || !id || id.includes("\0") ||
              !Number.isSafeInteger(time) || !Number.isSafeInteger(created)) throw new Error();
          const boundary = sql`(${new Date(time).toISOString()}::timestamptz, ${new Date(created).toISOString()}::timestamptz, ${id})`;
          seek = sort === "desc" ? sql`(${timeKey}, ${createdKey}, ${m.id}) < ${boundary}`
            : sql`(${timeKey}, ${createdKey}, ${m.id}) > ${boundary}`;
        } catch {
          res.status(400).json({error: "تغيّرت التصفية. حدّث قائمة الرسائل."});
          return;
        }
      }

      const messagePredicates = [
        eq(menaWhatsAppMessages.workspaceId, workspaceId),
        eq(menaWhatsAppMessages.instanceName, connection.instanceName),
        inArray(menaWhatsAppMessages.groupId, messageGroupIds),
        // Deleted-message tombstones occupy the remote id so a late upsert
        // cannot resurrect the message; they are bookkeeping, never list rows.
        ne(menaWhatsAppMessages.messageType, "deletedTombstone"),
      ];
      if (from) messagePredicates.push(sql`${effectiveTimestamp} >= ${String(from)}::timestamptz`);
      if (until) messagePredicates.push(sql`${effectiveTimestamp} < ${String(until)}::timestamptz`);
      if (typeof senderId === "string" && senderId) messagePredicates.push(eq(m.senderId, senderId));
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
      // Intersect on the message row, before counting, seeking and expanding card context.
      for (const filter of filters) {
        if (filter === "paused" || filter === "failed" || filter === "waiting" || filter === "unanalyzed") {
          const job = whatsappProductExtractionJobs;
          const state = filter === "paused" ? sql`${job.status} = 'pending' and (${job.reasonCode} = 'PAUSED_AI_QUOTA' or ${job.lastError} = 'PAUSED_AI_QUOTA' or ${job.lastError} like 'SUBSCRIPTION_LIMIT_REACHED%')`
            : filter === "failed" ? eq(job.status, "failed") : filter === "waiting" ? eq(job.status, "waiting_association") : sql`true`;
          const match = sql`exists (select 1 from ${job} where ${job.workspaceId} = ${workspaceId} and ${job.messageId} = ${m.id} and ${state})`;
          messagePredicates.push(filter === "unanalyzed" ? sql`not ${match}` : match);
        }
        if (filter === "extracted" || filter === "unanalyzed") {
          const source = productExtractionSources;
          const match = sql`exists (select 1 from ${source} where ${source.workspaceId} = ${workspaceId} and ${source.messageId} = ${m.id})`;
          messagePredicates.push(filter === "extracted" ? match : sql`not ${match}`);
        }
        if (["offers", "unlinked", "text_only", "unanalyzed"].includes(filter)) {
          messagePredicates.push(eq(m.messageStatus, "received"));
          const text = sql`trim(concat_ws(' ', ${m.textBody}, ${m.caption}))`;
          if (filter === "unlinked" || filter === "text_only") {
            messagePredicates.push(sql`not exists (select 1 from mena_whatsapp_content_associations a
              where a.workspace_id = ${workspaceId} and a.instance_name = ${connection.instanceName}
              and a.group_id = ${m.groupId} and a.decision = 'accepted'
              and (${m.id} = a.left_message_id or ${m.id} = a.right_message_id))`);
            messagePredicates.push(sql`${m.mediaGroupSource} is null`);
          }
          if (filter === "unlinked") messagePredicates.push(sql`${m.mediaAvailable} and lower(${m.messageType}) like 'image%' and ${text} = ''`);
          else if (filter === "unanalyzed") messagePredicates.push(sql`(${m.mediaAvailable} or length(${text}) >= 8)`);
          else {
            if (filter === "text_only") messagePredicates.push(eq(m.mediaAvailable, false));
            messagePredicates.push(sql`length(${text}) >= 8 and ${text} ~* '(سعر|عرض|ريال|ر.س|دولار|درهم|متوفر|[0-9٠-٩]{3,})'`);
          }
        }
        if (filter === "album") {
          messagePredicates.push(sql`${m.mediaGroupId} is not null`, inArray(m.mediaGroupSource, [...WHATSAPP_MEDIA_GROUP_SOURCES]));
        } else if (filter === "image" || filter === "video") {
          messagePredicates.push(ilike(m.messageType, `${filter}%`));
        } else if (filter === "text") {
          messagePredicates.push(eq(m.mediaAvailable, false), sql`length(trim(concat_ws(' ', ${m.textBody}, ${m.caption}))) > 0`);
        } else if (filter === "processing") {
          const job = whatsappProductExtractionJobs;
          messagePredicates.push(sql`exists (select 1 from ${job} where ${job.workspaceId} = ${workspaceId} and ${job.messageId} = ${m.id} and ${job.status} = 'processing')`);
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
                    or(
                      eq(whatsappProductExtractionJobs.reasonCode, "PAUSED_AI_QUOTA"),
                      eq(whatsappProductExtractionJobs.lastError, "PAUSED_AI_QUOTA"),
                      like(
                        whatsappProductExtractionJobs.lastError,
                        "SUBSCRIPTION_LIMIT_REACHED%",
                      ),
                    ),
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
      }

      // Never fetch provider payloads (which can include encoded media) on
      // a list read, including the off-page members of a confirmed album.
      const pageFields = {
        ...SUGGESTION_CONTEXT_PROJECTION,
        senderName: m.senderName,
        fromMe: m.fromMe,
        messageType: m.messageType,
        messageStatus: m.messageStatus,
        mediaGroupIndex: m.mediaGroupIndex,
        mediaDownloadStatus: m.mediaDownloadStatus,
        mediaDownloadError: m.mediaDownloadError,
      };
      const order = sort === "asc" ? asc : desc;
      // Continuation cursor pages do not need a full filtered COUNT(*); page 1
      // ("start") and legacy page-number requests still compute the exact total.
      const [[totalRow], rows] = await Promise.all([
        seek
          ? Promise.resolve([] as Array<{ count: number }>)
          : db
              .select({ count: sql<number>`count(*)::int` })
              .from(m)
              .where(and(...messagePredicates)),
        db.select(pageFields).from(m)
          .where(and(...messagePredicates, seek, requestedIds.length ? inArray(m.id, requestedIds) : undefined))
          .orderBy(order(timeKey), order(createdKey), order(m.id))
          .limit(limit + 1).offset(offset),
      ]);
      const pageAt = performance.now();
      if (res.destroyed) return;
      stage = "bundles";
      const hasNextPage = rows.length > limit;
      if (hasNextPage) rows.pop();
      const last = rows.at(-1);
      const nextCursor = cursor && last && hasNextPage ? Buffer.from(JSON.stringify([
        scope, (last.messageTimestamp ?? last.createdAt).getTime(), last.createdAt.getTime(), last.id,
      ])).toString("base64url") : null;

      const pageMessageIds = rows.map((message) => message.id);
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
      type PageAlbumMember = Pick<(typeof rows)[number],
        "id" | "groupId" | "mediaGroupId" | "mediaGroupSource">;
      const [mediaRows, pageAlbumMembers] = await Promise.all([
        pageMessageIds.length > 0
          ? db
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
          : [],
        pageAlbumIds.size > 0
          ? db
              .select({
                id: menaWhatsAppMessages.id,
                groupId: menaWhatsAppMessages.groupId,
                mediaGroupId: menaWhatsAppMessages.mediaGroupId,
                mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
              })
              .from(menaWhatsAppMessages)
              .where(
                and(
                  eq(menaWhatsAppMessages.workspaceId, workspaceId),
                  eq(
                    menaWhatsAppMessages.instanceName,
                    connection.instanceName,
                  ),
                  inArray(menaWhatsAppMessages.groupId, messageGroupIds),
                  inArray(menaWhatsAppMessages.mediaGroupId, [...pageAlbumIds]),
                  inArray(menaWhatsAppMessages.mediaGroupSource, [
                    ...WHATSAPP_MEDIA_GROUP_SOURCES,
                  ]),
                ),
              )
          : ([] as PageAlbumMember[]),
      ]);
      const mediaByMessage = new Map<string, typeof mediaRows>();
      for (const media of mediaRows) {
        const current = mediaByMessage.get(media.messageId) ?? [];
        current.push(media);
        current.sort((left, right) => left.mediaIndex - right.mediaIndex);
        mediaByMessage.set(media.messageId, current);
      }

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

      const edges = [...associations.associationRowsByGroup.values()].flat();
      const choices = await getWhatsAppBundleMemberOverrides(workspaceId,
        edges.flatMap(edge => edge.decision === "accepted" && edge.contentBundleId ? [edge.contentBundleId] : []));
      const bundleOverridesByBundleId = choices.members;
      // A page containing only the transferred photo still needs the target's
      // album expansion and media. Do not attach its original siblings there.
      const visibleIds = new Set(rows.map(row=>row.id));
      for (const [id,move] of choices.moves) {
        if(!visibleIds.has(id)) continue;
        const edge = edges.find(row=>row.contentBundleId===move.to && row.decision==="accepted");
        if(!edge) continue;
        for(const [member,component] of groupWhatsAppContentAssociations([edge.leftMessageId],edges)) {
          if(component.id===move.to) bundlesByMessage.set(member,component);
        }
      }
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
              inArray(menaWhatsAppMessages.mediaGroupSource, [...WHATSAPP_MEDIA_GROUP_SOURCES]),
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
      // Respect A7 per-photo bundle member overrides (`included = false`) so the
      // message page shows the same membership as `resolveProductGroup`.
      const detachedFromBundleByMessage = new Map<string, string>();
      for (const [msgId, bundle] of [...bundlesByMessage.entries()]) {
        if (bundleOverridesByBundleId.get(bundle.id)?.get(msgId) === false) {
          detachedFromBundleByMessage.set(msgId, bundle.id);
          bundlesByMessage.delete(msgId);
          bundleIdsByMediaMessageId.get(msgId)?.delete(bundle.id);
        }
      }
      for (const [msgId, bundleIds] of [...bundleIdsByMediaMessageId.entries()]) {
        if (bundleIds.size === 0) bundleIdsByMediaMessageId.delete(msgId);
      }

      for (const [id, move] of choices.moves) {
        const destination = bundlesById.get(move.to);
        if (!destination) continue;
        bundlesByMessage.set(id,destination);
        bundleIdsByMediaMessageId.set(id,new Set([move.to]));
        detachedFromBundleByMessage.delete(id);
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
          const overrides = bundleOverridesByBundleId.get(bundle.id);
          const members = new Set(
            bundle.messageIds.filter((id) => overrides?.get(id) !== false),
          );
          for (const [id, attached] of bundlesByMessage) {
            if (attached.id === bundle.id && overrides?.get(id) !== false) members.add(id);
          }
          membersByMessage.set(message.id, members.size > 0 ? [...members] : [message.id]);
          for (const albumKey of albumIdsByBundleId.get(bundle.id) ?? []) {
            if ((bundleIdsByAlbumId.get(albumKey)?.length ?? 0) > 1) ambiguousMessages.add(message.id);
          }
        } else if (message.groupId && message.mediaGroupId && isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource)) {
          const key = whatsappScopedAlbumKey(message.groupId, message.mediaGroupId);
          const album = scopedAlbumMembers.filter((item) => item.groupId && item.mediaGroupId &&
            whatsappScopedAlbumKey(item.groupId, item.mediaGroupId) === key);
          const siblingBundleIds = [...new Set(
            album.flatMap((item) => {
              const attached = bundlesByMessage.get(item.id);
              return attached ? [attached.id] : [];
            }),
          )];
          const detachedFromBundleId = detachedFromBundleByMessage.get(message.id) ?? (siblingBundleIds.length === 1 &&
            bundleOverridesByBundleId.get(siblingBundleIds[0])?.get(message.id) === false
            ? siblingBundleIds[0]
            : null);
          if (detachedFromBundleId) {
            const overrides = bundleOverridesByBundleId.get(detachedFromBundleId)!;
            const detachedIds = album
              .filter((item) => overrides.get(item.id) === false && !choices.moves.has(item.id))
              .map((item) => item.id);
            membersByMessage.set(
              message.id,
              detachedIds.includes(message.id) ? detachedIds : [message.id],
            );
          } else {
            membersByMessage.set(message.id, album.map((item) => item.id));
            if (siblingBundleIds.length > 0) ambiguousMessages.add(message.id);
          }
        } else {
          membersByMessage.set(message.id, [message.id]);
        }
      }
      const coverageMemberIds = [...new Set([...membersByMessage.values()].flat())];
      // Complete only confirmed, unambiguous components. Context is not a
      // page hit and must never advance the cursor or inflate the total.
      if (cursor) {
        const owners = new Map<string, typeof rows[number]>();
        for (const row of rows) {
          if (ambiguousMessages.has(row.id)) continue;
          for (const id of membersByMessage.get(row.id) ?? []) {
            if (!pageMessageIds.includes(id)) owners.set(id, row);
          }
        }
        if (owners.size) {
          const context = await db.select(pageFields).from(m).where(and(
            eq(m.workspaceId, workspaceId), eq(m.instanceName, connection.instanceName),
            inArray(m.groupId, messageGroupIds), inArray(m.id, [...owners.keys()]), eq(m.messageStatus, "received"),
          )).limit(200);
          const ids: string[] = [];
          for (const row of context) {
            const owner = owners.get(row.id);
            if (!owner || owner.groupId !== row.groupId || owner.fromMe !== row.fromMe ||
                (!row.fromMe && (!row.senderId || owner.senderId !== row.senderId))) continue;
            membersByMessage.set(row.id, membersByMessage.get(owner.id)!);
            rows.push(row);
            ids.push(row.id);
          }
          if (ids.length) {
            const extra = await db.select().from(menaWhatsAppMessageMedia).where(and(
              eq(menaWhatsAppMessageMedia.workspaceId, workspaceId), eq(menaWhatsAppMessageMedia.instanceName, connection.instanceName),
              inArray(menaWhatsAppMessageMedia.groupId, messageGroupIds), inArray(menaWhatsAppMessageMedia.messageId, ids),
            )).orderBy(asc(menaWhatsAppMessageMedia.mediaIndex));
            for (const media of extra) mediaByMessage.set(media.messageId, [...(mediaByMessage.get(media.messageId) ?? []), media]);
          }
        }
      }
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
      const bundlesAt = performance.now();
      if (res.destroyed) return;
      stage = "enrichment";
      const [coverageSources, coverageJobs, linkedPosts] = await Promise.all([
        coverageMemberIds.length
          ? db
              .select({
                messageId: productExtractionSources.messageId,
                suggestionId: productExtractionSources.suggestionId,
              })
              .from(productExtractionSources)
              .where(
                and(
                  eq(productExtractionSources.workspaceId, workspaceId),
                  inArray(
                    productExtractionSources.messageId,
                    coverageMemberIds,
                  ),
                ),
              )
          : [],
        coverageMemberIds.length
          ? db
              .select({
                messageId: whatsappProductExtractionJobs.messageId,
                status: whatsappProductExtractionJobs.status,
                reasonCode: whatsappProductExtractionJobs.reasonCode,
                lastError: whatsappProductExtractionJobs.lastError,
                updatedAt: whatsappProductExtractionJobs.updatedAt,
              })
              .from(whatsappProductExtractionJobs)
              .where(
                and(
                  eq(whatsappProductExtractionJobs.workspaceId, workspaceId),
                  inArray(
                    whatsappProductExtractionJobs.messageId,
                    coverageMemberIds,
                  ),
                ),
              )
          : [],
        sourceIds.length > 0
          ? db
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
          : [],
      ]);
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
      const qualityIds = [...new Set([...associationEndpointIds, ...[...bundlesByMessage]
        .filter(([, bundle]) => visibleBundleIds.has(bundle.id)).map(([id]) => id)])];
      const coverageSuggestionIds = [...new Set(coverageSources.flatMap((item) => item.suggestionId ? [item.suggestionId] : []))];
      const [coverageSuggestions, associationPreviewRows, categories] =
        await Promise.all([
          coverageSuggestionIds.length
            ? db
                .select({
                  id: productExtractionSuggestions.id,
                  createdAt: productExtractionSuggestions.createdAt,
                  extractedData: productExtractionSuggestions.extractedData,
                })
                .from(productExtractionSuggestions)
                .where(
                  and(
                    eq(productExtractionSuggestions.workspaceId, workspaceId),
                    inArray(
                      productExtractionSuggestions.id,
                      coverageSuggestionIds,
                    ),
                  ),
                )
            : [],
          associationEndpointIds.length > 0
            ? db
                .select({
                  id: menaWhatsAppMessages.id,
                  remoteMessageId: menaWhatsAppMessages.remoteMessageId,
                  replyToRemoteId: menaWhatsAppMessages.replyToRemoteId,
                  mediaGroupSource: menaWhatsAppMessages.mediaGroupSource,
                  textBody: menaWhatsAppMessages.textBody,
                  caption: menaWhatsAppMessages.caption,
                  mediaAvailable: menaWhatsAppMessages.mediaAvailable,
                  messageTimestamp: menaWhatsAppMessages.messageTimestamp,
                  createdAt: menaWhatsAppMessages.createdAt,
                })
                .from(menaWhatsAppMessages)
                .where(
                  and(
                    eq(menaWhatsAppMessages.workspaceId, workspaceId),
                    eq(
                      menaWhatsAppMessages.instanceName,
                      connection.instanceName,
                    ),
                    inArray(menaWhatsAppMessages.groupId, messageGroupIds),
                    inArray(menaWhatsAppMessages.id, qualityIds),
                  ),
                )
            : [],
          storedPhotoEvidence(db, workspaceId, qualityIds),
        ]);
      const associationPreviewById = new Map(
        associationPreviewRows.map((message) => [message.id, message]),
      );
      const qualityByBundle = new Map<string, string | null>();
      const membersByBundle = new Map<string, typeof associationPreviewRows>();
      for (const row of associationPreviewRows) {
        const id = bundlesByMessage.get(row.id)?.id;
        if (id) membersByBundle.set(id, [...(membersByBundle.get(id) ?? []), row]);
      }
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
        const linkOrigin = edge.decidedBy === "whatsapp-vision-match" ? "vision" :
          !edge.decidedBy?.startsWith("whatsapp-") ? "manual" :
          (first.replyToRemoteId && first.replyToRemoteId === second.remoteMessageId) ||
          (second.replyToRemoteId && second.replyToRemoteId === first.remoteMessageId) ? "reply" :
          isConfirmedWhatsAppMediaGroupSource(first.mediaGroupSource) ||
          isConfirmedWhatsAppMediaGroupSource(second.mediaGroupSource) ? "album" : "automatic";
        const directIssue = bundleConflict([first, second], categories, linkOrigin !== "manual");
        if (!qualityByBundle.has(edge.contentBundleId)) {
          qualityByBundle.set(edge.contentBundleId, bundleConflict(membersByBundle.get(edge.contentBundleId) ?? [], categories, false));
        }
        const reviewReason = directIssue ?? (qualityByBundle.get(edge.contentBundleId) ? "bundle_conflict" : undefined);
        summaries.push({
          linkOrigin, reviewReason,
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
        if (bundleId && (!associationAnchorByBundleId.has(bundleId) || choices.ads.get(bundleId)===message.id)) {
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
          // Content identity (strict plan Phase 2): stable key for re-posted
          // offers, from this message's stored-image fingerprints + text.
          // The client groups occurrences by it; null means no strong
          // identity and the message stands alone.
          contentKey: computeWhatsAppContentKey({
            text: message.caption?.trim() ? message.caption : message.textBody,
            imageSha256s: (mediaByMessage.get(message.id) ?? [])
              .filter(
                (media) =>
                  media.downloadStatus === "stored" &&
                  media.mediaType === "image",
              )
              .map((media) => media.sha256),
          }),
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
          bundleCoverMediaId: contentBundle ? choices.covers.get(contentBundle.id) ?? null : null,
          bundlePrimaryAdId: contentBundle ? choices.ads.get(contentBundle.id) ?? null : null,
          movedFromBundleId: choices.moves.get(message.id)?.from ?? null,
          detachedFromBundleId:
            contentBundle === null
              ? detachedFromBundleByMessage.get(message.id) ?? null
              : null,
          extractionCoverage: whatsappExtractionCoverage(
            membersByMessage.get(message.id) ?? [message.id],
            coverageSources,
            coverageSuggestions,
            ambiguousMessages.has(message.id),
          ),
          extractionJobStatus: extractionJob.status,
          extractionJobOutcome: extractionJob.outcome,
          extractionFailureHint: extractionJob.failureHint ?? null,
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
      // Read persisted pending link candidates generated by the background worker
      // (`mena_whatsapp_link_candidates`) — single source of truth shared with
      // `GET /social/whatsapp/link-reviews`. Never recompute heuristics or vision
      // matching during GET, and hide suggestions when `linkAutomation === "manual"`.
      const linkAutomation =
        (selection as { linkAutomation?: string | null }).linkAutomation ?? "auto";
      const enrichedAt = performance.now();
      if (res.destroyed) return;
      stage = "suggestions";
      if (linkAutomation !== "manual" && messages.length) {
        const receivedPageMessages = messages.filter((message) => message.messageStatus === "received");
        const visibleAlbumIds = [
          ...new Set(
            receivedPageMessages.flatMap((message) =>
              message.mediaGroupId && isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource)
                ? [message.mediaGroupId]
                : [],
            ),
          ),
        ];
        const persistedSuggestions = await loadPendingWhatsAppLinkCandidatesForPage({
          workspaceId,
          instanceName: connection.instanceName,
          groupIds: messageGroupIds,
          messageIds: receivedPageMessages.map((message) => message.id),
          confirmedAlbumIds: visibleAlbumIds,
        });
        const messagesById = new Map(messages.map((message) => [message.id, message]));
        for (const suggestion of persistedSuggestions) {
          const sourceBundle = bundlesByMessage.get(suggestion.sourceMessageId);
          const candidateBundle = bundlesByMessage.get(suggestion.candidateMessageId);
          if (sourceBundle && candidateBundle && sourceBundle.id === candidateBundle.id) {
            continue;
          }
          const currentCandidateAlbumMessage = suggestion.candidateMediaGroupId
            ? receivedPageMessages.find((message) =>
                message.mediaGroupId === suggestion.candidateMediaGroupId &&
                groupIdByMessage.get(message.id) === suggestion.groupId &&
                isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource),
              )
            : undefined;
          const resolvedCandidateBundle = candidateBundle ??
            (currentCandidateAlbumMessage
              ? bundlesByMessage.get(currentCandidateAlbumMessage.id)
              : undefined);
          if (
            suggestion.reason !== WHATSAPP_BUNDLE_REASON.reply &&
            resolvedCandidateBundle &&
            resolvedCandidateBundle.id !== sourceBundle?.id &&
            bundleIdsWithText.has(resolvedCandidateBundle.id)
          ) {
            continue;
          }
          const decisions = decisionsByGroup.get(suggestion.groupId) ?? new Map();
          const decision = decisions.get(whatsappAssociationPairKey(
            suggestion.sourceMessageId,
            suggestion.candidateMessageId,
          )) ?? null;
          if (decision !== null) continue;
          const message =
            messagesById.get(suggestion.sourceMessageId) ??
            messagesById.get(suggestion.candidateMessageId) ??
            currentCandidateAlbumMessage;
          if (!message || message.messageStatus !== "received") continue;
          message.associationSuggestions.push({
            sourceMessageId: suggestion.sourceMessageId,
            candidateMessageId: suggestion.candidateMessageId,
            candidateGroupKey: suggestion.candidateGroupKey,
            sourceText: suggestion.sourceText,
            candidateMediaGroupId: suggestion.candidateMediaGroupId,
            candidateText: suggestion.candidateText,
            candidateMediaCount: suggestion.candidateMediaCount,
            reason: suggestion.reason,
            decision: null,
          });
        }
      }

      const finishedAt = performance.now();
      if (finishedAt - startedAt >= 3000) {
        logger.warn({
          pageMs: Math.round(pageAt - startedAt),
          bundlesMs: Math.round(bundlesAt - pageAt),
          enrichmentMs: Math.round(enrichedAt - bundlesAt),
          suggestionsMs: Math.round(finishedAt - enrichedAt),
          hits: pageMessageIds.length,
          context: messages.length - pageMessageIds.length,
        }, "WHATSAPP_GROUP_MESSAGES_SLOW");
      }
      res.json({
        groupJid,
        groupName: selection.groupName,
        page,
        limit,
        totalCount: seek
          ? pageMessageIds.length + (hasNextPage ? 1 : 0)
          : Number(totalRow?.count ?? 0),
        hasNextPage,
        nextCursor,
        historyImportAvailable: true,
        messages: messages.slice(0, pageMessageIds.length),
        contextMessages: messages.slice(pageMessageIds.length),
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
    const ownerId = requireOwnerId(req, res);
    if (!ownerId) return;
    const workspaceId = requestWorkspaceId(req);
    const mediaId = Array.isArray(req.params.mediaId)
      ? req.params.mediaId[0]
      : req.params.mediaId;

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
  if (!verifySignedMediaRequest(mediaId, expires, signature, variant, "whatsapp")) {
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
    await serveMedia(req, res, media, variant, true);
  } catch (error) {
    logger.error({ error }, "Error serving signed WhatsApp media");
    if (res.destroyed) return;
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
    const ownerId = requireOwnerId(req, res);
    if (!ownerId) return;
    const workspaceId = requestWorkspaceId(req);
    const mediaId = Array.isArray(req.params.mediaId)
      ? req.params.mediaId[0]
      : req.params.mediaId;

    try {
      const media = await getWhatsAppMediaRecord(mediaId, workspaceId);

      if (!media) {
        res.status(404).json({ error: "المرفق غير موجود." });
        return;
      }

      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      await serveMedia(req, res, media, "original", false);
    } catch (error) {
      logger.error({ error }, "Error serving WhatsApp media");
      if (res.destroyed) return;
      if (res.headersSent) {
        res.destroy(error instanceof Error ? error : undefined);
        return;
      }
      res.status(500).json({ error: "تعذّر فتح المرفق." });
    }
  },
);

export default router;
