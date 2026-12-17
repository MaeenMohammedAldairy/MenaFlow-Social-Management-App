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
  prepareVisionImage,
  readStoredVisionMedia,
  selectVisionMedia,
  visionProductExtractionEnabled,
} from "./product-vision-extraction.ts";
import { readMediaObject } from "./whatsapp-media-storage.ts";

async function readStoredVisionObject(locator: {
  provider: "supabase" | "local";
  locator: string;
}): Promise<Buffer> {
  return locator.provider === "supabase"
    ? readMediaObject(locator.locator)
    : readFile(locator.locator);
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
): Promise<{
  images: AiImage[];
  /** One message id per image, in the same order, including repeated ids. */
  sourceIds: string[];
  mediaIds: string[];
  sent: number;
  stored: number;
  used: number;
  pending: number;
}> {
  const empty = {
    images: [] as AiImage[],
    sourceIds: [] as string[],
    mediaIds: [] as string[],
    sent: 0,
    stored: 0,
    used: 0,
    pending: 0,
  };
  if (!visionProductExtractionEnabled()) return empty;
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
      mediaIndex: menaWhatsAppMessageMedia.mediaIndex,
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
  const visualRows = rows.filter((row) => {
    const type = row.mediaType?.toLowerCase() ?? "";
    const mime = row.mimeType?.toLowerCase() ?? "";
    return type === "image" || mime.startsWith("image/");
  });
  const storedRows = visualRows.filter(
    (row) => row.downloadStatus === "stored",
  );
  const pending = visualRows.filter(
    (row) => !isSettledWhatsAppMediaDownloadStatus(row.downloadStatus),
  ).length;
  if (storedRows.length === 0) {
    return { ...empty, sent: visualRows.length, pending };
  }
  const images: AiImage[] = [];
  const sourceIds: string[] = [];
  const mediaIds: string[] = [];
  for (const row of selectVisionMedia(storedRows)) {
    if (!row.messageId) continue;
    try {
      const buffer = await readStoredVisionMedia(row, readStoredVisionObject);
      images.push(await prepareVisionImage(buffer, row.mimeType));
      sourceIds.push(row.messageId);
      mediaIds.push(row.id);
    } catch (error) {
      logger.warn(
        {
          workspaceId,
          mediaId: row.id,
          reason:
            error instanceof Error
              ? error.message
              : "PRODUCT_VISION_MEDIA_FAILED",
        },
        "Skipping image for product extraction",
      );
    }
  }
  return {
    images,
    sourceIds,
    mediaIds,
    sent: visualRows.length,
    stored: storedRows.length,
    used: images.length,
    pending,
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
