import { readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { and, asc, eq, inArray, isNotNull, lt, ne, notInArray, or, sql } from "drizzle-orm";
import {
  db,
  menaWhatsAppDirectMessageMedia,
  menaWhatsAppMessageMedia,
  menaWhatsAppMessages,
  posts,
  productExtractionSources,
  products,
  whatsappProductExtractionJobs,
} from "@workspace/db";
import { logger } from "./logger.ts";
import {
  deleteMediaObject,
  instagramJpegObjectPath,
  resolveWhatsAppMediaStorageRoot,
  thumbnailObjectPath,
} from "./whatsapp-media-storage.ts";
import {
  MEDIA_RETENTION_ERROR,
  mediaRowHasPurgeableBinary,
  resolveGroupMediaRetentionDays,
  unreferencedStoragePaths,
} from "./whatsapp-media-retention-policy.ts";

type StoredMediaRef = {
  storageProvider: string | null;
  storagePath: string | null;
  thumbnailPath: string | null;
};

type RetentionTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function deleteOneStoredFile(
  storageProvider: string | null,
  storagePath: string,
): Promise<void> {
  if (storageProvider === "supabase" || storageProvider === "r2") {
    await deleteMediaObject(storagePath);
    return;
  }
  const root = resolveWhatsAppMediaStorageRoot();
  const resolved = path.resolve(storagePath);
  if (!resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error("INVALID_MEDIA_STORAGE_PATH");
  }
  await rm(resolved, { force: true });
}

/**
 * Deletes stored binaries + thumbnails only when no remaining media row in
 * either table points at the same `storagePath`.
 */
export async function deleteUnreferencedMediaObjects(
  refs: readonly StoredMediaRef[],
): Promise<number> {
  const paths = new Set<string>();
  for (const ref of refs) {
    // A failed row can still own a thumbnail even when its main path was
    // cleared; both objects belong to the same purge.
    if (ref.storagePath) paths.add(ref.storagePath);
    if (ref.thumbnailPath) paths.add(ref.thumbnailPath);
  }
  if (paths.size === 0) return 0;
  const wanted = [...paths];

  const [groupSurvivors, directSurvivors] = await Promise.all([
    db
      .select({ storagePath: menaWhatsAppMessageMedia.storagePath })
      .from(menaWhatsAppMessageMedia)
      .where(inArray(menaWhatsAppMessageMedia.storagePath, wanted)),
    db
      .select({ storagePath: menaWhatsAppDirectMessageMedia.storagePath })
      .from(menaWhatsAppDirectMessageMedia)
      .where(
        and(
          inArray(menaWhatsAppDirectMessageMedia.storagePath, wanted),
          ne(menaWhatsAppDirectMessageMedia.storagePath, ""),
        ),
      ),
  ]);
  const surviving = new Set<string>(
    [...groupSurvivors, ...directSurvivors]
      .map((row) => row.storagePath)
      .filter((value): value is string => Boolean(value)),
  );
  const toDelete = unreferencedStoragePaths(wanted, surviving);
  // Provider for every path we are about to delete, including thumbnail-only
  // rows whose main path was already cleared when they failed.
  const providerByPath = new Map<string, string | null>();
  for (const ref of refs) {
    if (ref.storagePath) providerByPath.set(ref.storagePath, ref.storageProvider);
    if (ref.thumbnailPath) providerByPath.set(ref.thumbnailPath, ref.storageProvider);
  }

  let deleted = 0;
  for (const storagePath of toDelete) {
    const provider = providerByPath.get(storagePath) ?? null;
    // A path that IS a thumbnail object is deleted on its own; deriving
    // thumbnail/derivative names from it would invent objects that never
    // existed. Main objects get their derived pair as before.
    const baseName = path.basename(storagePath);
    const isThumbnailObject = baseName.startsWith("thumb_");
    if (isThumbnailObject) {
      try {
        await deleteOneStoredFile(provider, storagePath);
        deleted += 1;
      } catch (error) {
        logger.warn(
          {
            error: error instanceof Error ? error.message : "MEDIA_DELETE_FAILED",
          },
          "WhatsApp media retention could not delete stored object",
        );
      }
      continue;
    }
    const thumb =
      provider === "supabase" || provider === "r2"
        ? thumbnailObjectPath(storagePath)
        : path.join(path.dirname(storagePath), path.basename(thumbnailObjectPath(storagePath)));
    const igJpeg =
      provider === "supabase" || provider === "r2"
        ? instagramJpegObjectPath(storagePath)
        : path.join(
            path.dirname(storagePath),
            path.basename(instagramJpegObjectPath(storagePath)),
          );
    for (const target of [storagePath, thumb, igJpeg]) {
      try {
        await deleteOneStoredFile(provider, target);
        deleted += 1;
      } catch (error) {
        logger.warn(
          {
            error: error instanceof Error ? error.message : "MEDIA_DELETE_FAILED",
          },
          "WhatsApp media retention could not delete stored object",
        );
      }
    }
  }
  return deleted;
}

/** Snapshot direct-message media BEFORE deleting the parent DM rows. */
export async function collectDirectMessageMediaRefs(
  directMessageIds: readonly string[],
): Promise<StoredMediaRef[]> {
  if (directMessageIds.length === 0) return [];
  return db
    .select({
      storageProvider: menaWhatsAppDirectMessageMedia.storageProvider,
      storagePath: menaWhatsAppDirectMessageMedia.storagePath,
      thumbnailPath: menaWhatsAppDirectMessageMedia.thumbnailPath,
    })
    .from(menaWhatsAppDirectMessageMedia)
    .where(
      and(
        inArray(menaWhatsAppDirectMessageMedia.directMessageId, [...directMessageIds]),
        ne(menaWhatsAppDirectMessageMedia.storagePath, ""),
      ),
    );
}

async function findPinnedMediaIds(
  tx: RetentionTx,
  candidates: readonly { id: string; workspaceId: string; messageId: string }[],
): Promise<Set<string>> {
  const messageIds = [...new Set(candidates.map((row) => row.messageId))];
  const mediaIds = candidates.map((row) => row.id);
  const workspaceIds = [...new Set(candidates.map((row) => row.workspaceId))];
  const pinnedMessages = new Set<string>();
  const pinnedMedia = new Set<string>();

  const [sources, jobs, sourcePosts] = await Promise.all([
    tx
      .selectDistinct({ messageId: productExtractionSources.messageId })
      .from(productExtractionSources)
      .where(inArray(productExtractionSources.messageId, messageIds)),
    tx
      .selectDistinct({ messageId: whatsappProductExtractionJobs.messageId })
      .from(whatsappProductExtractionJobs)
      .where(
        and(
          inArray(whatsappProductExtractionJobs.messageId, messageIds),
          ne(whatsappProductExtractionJobs.status, "failed"),
        ),
      ),
    tx
      .selectDistinct({ messageId: posts.sourceMessageId })
      .from(posts)
      .where(inArray(posts.sourceMessageId, messageIds)),
  ]);
  for (const row of [...sources, ...jobs]) {
    if (row.messageId) pinnedMessages.add(row.messageId);
  }
  for (const row of sourcePosts) {
    if (row.messageId) pinnedMessages.add(row.messageId);
  }

  // Newer association/review tables are probed with to_regclass so a partially
  // migrated database never aborts the retention transaction.
  const optionalPins = await tx.execute(sql`
    SELECT DISTINCT m.id AS media_id
    FROM mena_whatsapp_message_media m
    WHERE m.id IN (${sql.join(mediaIds.map((id) => sql`${id}`), sql`, `)})
      AND (
        (to_regclass('mena_whatsapp_content_associations') IS NOT NULL AND EXISTS (
          SELECT 1 FROM mena_whatsapp_content_associations a
          WHERE a.left_message_id = m.message_id OR a.right_message_id = m.message_id
        ))
        OR (to_regclass('mena_whatsapp_bundle_member_overrides') IS NOT NULL AND EXISTS (
          SELECT 1 FROM mena_whatsapp_bundle_member_overrides o
          WHERE o.message_id = m.message_id
        ))
        OR (to_regclass('mena_whatsapp_link_candidates') IS NOT NULL AND EXISTS (
          SELECT 1 FROM mena_whatsapp_link_candidates c
          WHERE c.source_message_id = m.message_id
             OR c.candidate_message_id = m.message_id
             OR c.evidence::text LIKE '%' || m.message_id || '%'
        ))
      )
  `);
  for (const row of (optionalPins as unknown as { rows?: Array<{ media_id: string }> }).rows ?? []) {
    pinnedMedia.add(row.media_id);
  }

  const mediaIdLike = or(
    ...mediaIds.map((id) => sql`${products.mediaUrls}::text LIKE ${`%${id}%`}`),
  );
  const postMediaLike = or(
    ...mediaIds.map((id) => sql`${posts.mediaUrls}::text LIKE ${`%${id}%`}`),
  );
  const [productHits, postHits] = await Promise.all([
    tx
      .select({ mediaUrls: products.mediaUrls })
      .from(products)
      .where(and(inArray(products.workspaceId, workspaceIds), mediaIdLike)),
    tx
      .select({ mediaUrls: posts.mediaUrls })
      .from(posts)
      .where(and(inArray(posts.workspaceId, workspaceIds), postMediaLike)),
  ]);
  const referencedUrls = JSON.stringify([
    ...productHits.map((row) => row.mediaUrls),
    ...postHits.map((row) => row.mediaUrls),
  ]);

  for (const candidate of candidates) {
    if (
      pinnedMessages.has(candidate.messageId) ||
      pinnedMedia.has(candidate.id) ||
      referencedUrls.includes(candidate.id)
    ) {
      pinnedMedia.add(candidate.id);
    }
  }
  return pinnedMedia;
}

/**
 * Expires binaries of old, completely unreferenced WhatsApp group media while
 * keeping the message row, media ID, and vision fingerprint intact (`storagePath`
 * becomes `""`, `downloadStatus = 'failed'` with a clear retention reason).
 */
export async function purgeExpiredWhatsAppGroupMedia(
  now = new Date(),
): Promise<number> {
  const retentionDays = resolveGroupMediaRetentionDays();
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
  let purged = 0;

  for (let batch = 0; batch < 3; batch += 1) {
    const result = await db.transaction(async (tx) => {
      const candidates = await tx
        .select({
          id: menaWhatsAppMessageMedia.id,
          workspaceId: menaWhatsAppMessageMedia.workspaceId,
          messageId: menaWhatsAppMessageMedia.messageId,
          storageProvider: menaWhatsAppMessageMedia.storageProvider,
          storagePath: menaWhatsAppMessageMedia.storagePath,
          thumbnailPath: menaWhatsAppMessageMedia.thumbnailPath,
        })
        .from(menaWhatsAppMessageMedia)
        .innerJoin(
          menaWhatsAppMessages,
          eq(menaWhatsAppMessages.id, menaWhatsAppMessageMedia.messageId),
        )
        .where(
          and(
            notInArray(menaWhatsAppMessageMedia.downloadStatus, [
              "pending",
              "downloading",
            ]),
            or(
              ne(menaWhatsAppMessageMedia.storagePath, ""),
              isNotNull(menaWhatsAppMessageMedia.thumbnailPath),
            ),
            lt(menaWhatsAppMessages.messageTimestamp, cutoff),
          ),
        )
        .orderBy(asc(menaWhatsAppMessages.messageTimestamp))
        .limit(50)
        .for("update", { of: menaWhatsAppMessageMedia, skipLocked: true });

      if (candidates.length === 0) return [] as StoredMediaRef[];
      const pinnedIds = await findPinnedMediaIds(tx, candidates);
      const expiring = candidates.filter((row) => !pinnedIds.has(row.id));
      if (expiring.length === 0) return [] as StoredMediaRef[];

      await tx
        .update(menaWhatsAppMessageMedia)
        .set({
          storagePath: "",
          thumbnailPath: null,
          downloadStatus: "failed",
          failureReason: MEDIA_RETENTION_ERROR,
          updatedAt: now,
        })
        .where(
          inArray(
            menaWhatsAppMessageMedia.id,
            expiring.map((row) => row.id),
          ),
        );
      return expiring as StoredMediaRef[];
    });

    if (result.length === 0) break;
    await deleteUnreferencedMediaObjects(result);
    purged += result.length;
  }

  if (purged > 0) {
    logger.info({ purged, retentionDays }, "Expired unreferenced WhatsApp group media");
  }
  return purged;
}

const LOCAL_ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;

/**
 * Dev/self-hosted local disk sweep: removes files under MEDIA_ROOT older than
 * 24h that no media row references (e.g. an upload whose DB insert rolled back).
 */
export async function purgeOrphanLocalMediaFiles(now = new Date()): Promise<number> {
  const root = resolveWhatsAppMediaStorageRoot();
  let rootStat;
  try {
    rootStat = await stat(root);
  } catch {
    return 0;
  }
  if (!rootStat.isDirectory()) return 0;

  const files: string[] = [];
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 8 || files.length >= 500) return;
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (files.length >= 500) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, depth + 1);
      else if (entry.isFile()) files.push(full);
    }
  }
  await walk(root, 0);
  if (files.length === 0) return 0;

  const [groupRefs, directRefs] = await Promise.all([
    db
      .selectDistinct({ storagePath: menaWhatsAppMessageMedia.storagePath })
      .from(menaWhatsAppMessageMedia)
      .where(eq(menaWhatsAppMessageMedia.storageProvider, "local")),
    db
      .selectDistinct({ storagePath: menaWhatsAppDirectMessageMedia.storagePath })
      .from(menaWhatsAppDirectMessageMedia)
      .where(eq(menaWhatsAppDirectMessageMedia.storageProvider, "local")),
  ]);
  const referenced = new Set<string>();
  for (const row of [...groupRefs, ...directRefs]) {
    if (row.storagePath) {
      referenced.add(path.resolve(row.storagePath));
      referenced.add(
        path.resolve(
          path.join(
            path.dirname(row.storagePath),
            path.basename(thumbnailObjectPath(row.storagePath)),
          ),
        ),
      );
      referenced.add(
        path.resolve(
          path.join(
            path.dirname(row.storagePath),
            path.basename(instagramJpegObjectPath(row.storagePath)),
          ),
        ),
      );
    }
  }

  let removed = 0;
  for (const file of files) {
    if (referenced.has(path.resolve(file))) continue;
    try {
      const info = await stat(file);
      if (now.getTime() - info.mtimeMs < LOCAL_ORPHAN_GRACE_MS) continue;
      await rm(file, { force: true });
      removed += 1;
    } catch {
      // File vanished concurrently; nothing to do.
    }
  }
  return removed;
}

const UNSELECTED_MEDIA_PAYLOAD_RETENTION_DAYS = 30;
const UNSELECTED_MEDIA_PAYLOAD_BATCH_SIZE = 500;
const UNSELECTED_MEDIA_PAYLOAD_MAX_BATCHES = 20;

/**
 * Clears `source_media_payload` on unselected (`not_required`) messages past
 * the 21-day group-selection backfill window (`whatsapp-group-selection-save.ts`).
 * Keeps a 9-day safety margin so late group selections can still fetch media.
 */
export async function purgeExpiredUnselectedMediaPayloads(
  now = new Date(),
  retentionDays = UNSELECTED_MEDIA_PAYLOAD_RETENTION_DAYS,
): Promise<number> {
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
  let cleared = 0;

  for (let batch = 0; batch < UNSELECTED_MEDIA_PAYLOAD_MAX_BATCHES; batch += 1) {
    const count = await db.transaction(async (tx) => {
      const candidates = await tx
        .select({ id: menaWhatsAppMessages.id })
        .from(menaWhatsAppMessages)
        .where(
          and(
            eq(menaWhatsAppMessages.mediaDownloadStatus, "not_required"),
            isNotNull(menaWhatsAppMessages.sourceMediaPayload),
            sql`coalesce(${menaWhatsAppMessages.messageTimestamp}, ${menaWhatsAppMessages.createdAt}) < ${cutoff}`,
          ),
        )
        .limit(UNSELECTED_MEDIA_PAYLOAD_BATCH_SIZE)
        .for("update", { skipLocked: true });
      if (candidates.length === 0) return 0;

      await tx
        .update(menaWhatsAppMessages)
        .set({ sourceMediaPayload: null, updatedAt: now })
        .where(
          inArray(
            menaWhatsAppMessages.id,
            candidates.map((row) => row.id),
          ),
        );
      return candidates.length;
    });
    cleared += count;
    if (count < UNSELECTED_MEDIA_PAYLOAD_BATCH_SIZE) break;
  }

  if (cleared > 0) {
    logger.info(
      { cleared, retentionDays },
      "Cleared stale unselected WhatsApp media payloads",
    );
  }
  return cleared;
}

export async function runWhatsAppMediaRetention(): Promise<number> {
  const groupPurged = await purgeExpiredWhatsAppGroupMedia();
  const payloadsCleared = await purgeExpiredUnselectedMediaPayloads();
  const orphansRemoved = await purgeOrphanLocalMediaFiles();
  return groupPurged + payloadsCleared + orphansRemoved;
}
