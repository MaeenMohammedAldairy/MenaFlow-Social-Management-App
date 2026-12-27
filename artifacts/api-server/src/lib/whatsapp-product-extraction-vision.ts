import { readFile } from "node:fs/promises";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db, menaWhatsAppMessageMedia, workspaces } from "@workspace/db";
import type { AiImage } from "./ai-image-validation.ts";
import { logger } from "./logger.ts";
import type {
  ProductExtractionContext,
  ProductExtractionSource,
} from "./product-extraction.ts";
import { isSettledWhatsAppMediaDownloadStatus } from "./product-extraction-media-policy.ts";
import {
  MAX_VISION_SOURCE_BYTES,
  prepareStoredVisionEntry,
  selectVisionMediaEntries,
  visionProductExtractionEnabled,
} from "./product-vision-extraction.ts";
import { readMediaObject } from "./whatsapp-media-storage.ts";

async function readStoredVisionObject(locator: {
  provider: "supabase" | "r2" | "local";
  locator: string;
}): Promise<Buffer> {
  return locator.provider === "supabase" || locator.provider === "r2"
    ? readMediaObject(locator.locator, undefined, MAX_VISION_SOURCE_BYTES)
    : readFile(locator.locator);
}

/** What a vision read of a group reports, including the nothing-was-read case. */
export interface StoredVisionImages {
  images: AiImage[];
  /** One message id per image, in the same order, including repeated ids. */
  sourceIds: string[];
  mediaIds: string[];
  sent: number;
  stored: number;
  used: number;
  pending: number;
  /** Stored media not fully read, including thumbnail-only videos. */
  unread: number;
  /** Video rows represented to the model by a persisted thumbnail. */
  videoThumbnails: number;
  /** Selected images whose read or preparation failed and were skipped. */
  readFailures: number;
  /** The first skipped image's failure message, when one was skipped. */
  firstReadFailureReason: string | null;
}

/**
 * The report of a reading that sent no image at all.
 *
 * Exported for the one caller that decides *not* to read a group's photos: a
 * bundle whose photos conflict is read from its text alone (see
 * `whatsapp-association-fallback.ts`), and it must go on to record the same
 * fields as any other reading — `sent: 0, stored: 0, used: 0` — rather than skip
 * the report entirely and leave the suggestion unable to say what it looked at.
 * A fresh object each call, so one caller cannot mutate another's counts.
 */
export function emptyStoredVisionImages(): StoredVisionImages {
  return {
    images: [],
    sourceIds: [],
    mediaIds: [],
    sent: 0,
    stored: 0,
    used: 0,
    pending: 0,
    unread: 0,
    videoThumbnails: 0,
    readFailures: 0,
    firstReadFailureReason: null,
  };
}

/**
 * The images of a group, read for the same call that reads its text.
 *
 * Reports what was available as well as what was used: a suggestion written from
 * two of thirteen photos has to be able to say so, or a reviewer cannot tell
 * «the photos had nothing to read» from «we never opened them».
 */
export async function collectStoredVisionImages(
  workspaceId: string,
  sources: readonly ProductExtractionSource[],
): Promise<StoredVisionImages> {
  if (!visionProductExtractionEnabled()) return emptyStoredVisionImages();
  const rows = await db
    .select({
      id: menaWhatsAppMessageMedia.id,
      messageId: menaWhatsAppMessageMedia.messageId,
      mediaType: menaWhatsAppMessageMedia.mediaType,
      mimeType: menaWhatsAppMessageMedia.mimeType,
      sizeBytes: menaWhatsAppMessageMedia.sizeBytes,
      downloadStatus: menaWhatsAppMessageMedia.downloadStatus,
      storageProvider: menaWhatsAppMessageMedia.storageProvider,
      storageKey: menaWhatsAppMessageMedia.storageKey,
      storagePath: menaWhatsAppMessageMedia.storagePath,
      thumbnailPath: menaWhatsAppMessageMedia.thumbnailPath,
      mediaIndex: menaWhatsAppMessageMedia.mediaIndex,
      sha256: menaWhatsAppMessageMedia.sha256,
    })
    .from(menaWhatsAppMessageMedia)
    .where(
      and(
        eq(menaWhatsAppMessageMedia.workspaceId, workspaceId),
        inArray(
          menaWhatsAppMessageMedia.messageId,
          sources.map((source) => source.id),
        ),
      ),
    )
    .orderBy(
      asc(menaWhatsAppMessageMedia.messageId),
      asc(menaWhatsAppMessageMedia.mediaIndex),
    );
  // Coverage is over every media row in the group, not only still images.
  // A stored video whose thumbnail was sent is `used` as a representation but
  // still counted in `unread` below; a stored video with no thumbnail is
  // unread outright. Nothing is fabricated to fill those gaps.
  const allRows = rows;
  const storedRows = allRows.filter((row) => row.downloadStatus === "stored");
  const pending = allRows.filter(
    (row) => !isSettledWhatsAppMediaDownloadStatus(row.downloadStatus),
  ).length;
  if (storedRows.length === 0) {
    return { ...emptyStoredVisionImages(), sent: allRows.length, pending };
  }
  const images: AiImage[] = [];
  const sourceIds: string[] = [];
  const mediaIds: string[] = [];
  let videoThumbnails = 0;
  let readFailures = 0;
  let firstReadFailureReason: string | null = null;
  for (const entry of selectVisionMediaEntries(storedRows)) {
    const row = entry.row;
    if (!row.messageId) continue;
    try {
      images.push(await prepareStoredVisionEntry(entry, readStoredVisionObject));
      sourceIds.push(row.messageId);
      mediaIds.push(row.id);
      if (entry.kind === "video_thumbnail") videoThumbnails += 1;
    } catch (error) {
      readFailures += 1;
      const reason =
        error instanceof Error
          ? error.message
          : "PRODUCT_VISION_MEDIA_FAILED";
      if (firstReadFailureReason === null) {
        firstReadFailureReason = reason.slice(0, 160);
      }
      logger.warn(
        {
          workspaceId,
          mediaId: row.id,
          reason,
        },
        "Skipping image for product extraction",
      );
    }
  }
  const representedIds = new Set(mediaIds);
  const unreadStored = storedRows.filter(
    (row) => !representedIds.has(row.id),
  ).length;
  return {
    images,
    sourceIds,
    mediaIds,
    sent: allRows.length,
    stored: storedRows.length,
    used: images.length,
    pending,
    // A thumbnail shows one frame, not the video. It is used above so the
    // model can see the product cover, and counted here so the media state
    // stays `partial` instead of claiming the whole video was read.
    unread: unreadStored + videoThumbnails,
    videoThumbnails,
    readFailures,
    firstReadFailureReason,
  };
}

/**
 * The workspace's business country, used only to settle an ambiguous currency
 * word («45 ريال»). A missing or unknown country leaves extraction exactly as
 * strict as it was, so this lookup is allowed to fail quietly.
 */
export async function workspaceExtractionContext(
  workspaceId: string,
): Promise<ProductExtractionContext> {
  try {
    const [workspace] = await db
      .select({ country: workspaces.country })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1);
    return { workspaceCountry: workspace?.country ?? null };
  } catch (error) {
    logger.warn(
      { workspaceId, error },
      "PRODUCT_EXTRACTION_WORKSPACE_COUNTRY_UNAVAILABLE",
    );
    return { workspaceCountry: null };
  }
}
