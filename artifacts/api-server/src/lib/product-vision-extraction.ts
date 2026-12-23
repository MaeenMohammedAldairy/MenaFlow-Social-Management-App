/**
 * product-vision-extraction.ts
 *
 * The image half of product extraction: which messages are worth opening, which
 * stored rows may be sent, and how a phone photo becomes a byte string a model
 * accepts.
 *
 * There is deliberately no vision *call* here. Photos used to be read by a
 * second request whose answer was pasted onto the first one's, and the two
 * readings disagreed in ways the merchant had to untangle: a caption said one
 * price, a photo said another, and each call could only see its own half. Now
 * the group's text and its images go to `extractWhatsAppProductCandidates` as
 * one request, and the grounding contract is unchanged — a value still has to be
 * quoted from what the model reported as visible, whether that came from a
 * message body or from the text inside a photo.
 *
 * Vision stays opt-in (`PRODUCT_VISION_EXTRACTION_ENABLED`) because it spends AI
 * quota on messages that previously cost nothing, and a candidate that came from
 * an image is never auto-published: the caller forces a manual review, so the
 * first product read off a picture is always confirmed by a person.
 */

import path from "node:path";

import sharp from "sharp";

import {
  MAX_AI_IMAGE_BASE64_LENGTH,
  type AiImage,
} from "./ai-image-validation.ts";
import { logger } from "./logger.ts";

/**
 * Images sent to the model per extraction. The provider accepts four per call
 * (`MAX_AI_IMAGES_PER_CALL`), and a four-photo ad — the front, the back, the
 * label and the size chart — was being read with one photo left out, which is
 * how a size or a capacity written on the fourth photo went missing.
 */
export const MAX_VISION_IMAGES = 4;

/** Source objects larger than this are skipped rather than decoded. */
export const MAX_VISION_SOURCE_BYTES = 12 * 1024 * 1024;

/** Longest edge after re-encoding; enough for label text, cheap to upload. */
export const VISION_IMAGE_EDGE = 1024;

/** Same decode ceiling the media storage layer uses (decompression bombs). */
const MAX_VISION_INPUT_PIXELS = 25_000_000;

/** A small PNG or WebP is sent as-is; everything else is re-encoded to JPEG. */
const PASSTHROUGH_MIME_TYPES = new Set(["image/png", "image/webp"]);
const PASSTHROUGH_MAX_BYTES = 1_500_000;

export type StoredVisionMediaRow = {
  id: string;
  /**
   * The message the row belongs to. Text and images of one bundle are now read
   * by the same call, so an image has to be attributable to the message it came
   * with — otherwise a fact read off a photo cannot name its photo.
   */
  messageId?: string;
  mediaType: string;
  mimeType: string | null;
  sizeBytes: number | null;
  downloadStatus: string;
  storageProvider: string;
  storageKey: string;
  storagePath: string;
  thumbnailPath?: string | null;
  mediaIndex: number;
  /**
   * Content fingerprint of the stored object, when the download pipeline
   * has computed it. Used to never pay to send the same photo twice in one
   * analysis (strict plan Phase 3). Absent on legacy rows.
   */
  sha256?: string | null;
};

/**
 * Vision extraction is off unless the deployment asks for it: it spends AI
 * quota on messages that previously cost nothing.
 */
export function visionProductExtractionEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const value = env.PRODUCT_VISION_EXTRACTION_ENABLED?.trim().toLowerCase();
  return value === "true" || value === "1" || value === "yes";
}

/** Storage locator for a row, or null when the object cannot be read back. */
export function visionMediaStorageLocator(
  row: StoredVisionMediaRow,
): { provider: "supabase" | "r2" | "local"; locator: string } | null {
  if (row.storageProvider === "supabase" || row.storageProvider === "r2") {
    const key = row.storageKey?.trim();
    return key
      ? {
          provider: row.storageProvider === "r2" ? "r2" : "supabase",
          locator: key,
        }
      : null;
  }
  if (row.storageProvider === "local") {
    const localPath = row.storagePath?.trim();
    return localPath && path.isAbsolute(localPath)
      ? { provider: "local", locator: localPath }
      : null;
  }
  return null;
}

/** Storage locator for a stored thumbnail object, or null when unavailable. */
export function visionThumbnailStorageLocator(
  row: StoredVisionMediaRow,
): { provider: "supabase" | "r2" | "local"; locator: string } | null {
  const thumbnailPath = row.thumbnailPath?.trim() ?? "";
  if (!thumbnailPath) return null;
  if (row.storageProvider === "supabase" || row.storageProvider === "r2") {
    return {
      provider: row.storageProvider === "r2" ? "r2" : "supabase",
      locator: thumbnailPath,
    };
  }
  if (row.storageProvider === "local" && path.isAbsolute(thumbnailPath)) {
    return { provider: "local", locator: thumbnailPath };
  }
  return null;
}

/** True for video rows whose only model-readable representation is a thumbnail. */
export function isVideoVisionMediaRow(row: StoredVisionMediaRow): boolean {
  const type = row.mediaType?.trim().toLowerCase() ?? "";
  const mime = row.mimeType?.trim().toLowerCase() ?? "";
  return (
    type === "video" ||
    type === "videomessage" ||
    type === "ptv" ||
    type === "ptvmessage" ||
    mime.startsWith("video/")
  );
}

export type SelectedVisionMediaEntry = {
  row: StoredVisionMediaRow;
  kind: "image" | "video_thumbnail";
};

/**
 * Visual representations worth sending within the per-call cap.
 *
 * Stored images win first because they are the media itself. A stored video
 * thumbnail may fill a remaining slot, but no frame is ever invented here:
 * without a persisted thumbnail the video simply stays unread and is counted
 * by the caller instead of being silently dropped.
 */
export function selectVisionMediaEntries(
  rows: readonly StoredVisionMediaRow[],
): SelectedVisionMediaEntry[] {
  const stored = rows.filter((row) => row.downloadStatus === "stored");
  const images = selectVisionMedia(stored).map(
    (row): SelectedVisionMediaEntry => ({ row, kind: "image" }),
  );
  if (images.length >= MAX_VISION_IMAGES) return images;
  const thumbnails = stored
    .filter((row) => isVideoVisionMediaRow(row))
    .filter((row) => visionThumbnailStorageLocator(row) !== null)
    .sort((a, b) => a.mediaIndex - b.mediaIndex || a.id.localeCompare(b.id))
    .slice(0, MAX_VISION_IMAGES - images.length)
    .map((row): SelectedVisionMediaEntry => ({ row, kind: "video_thumbnail" }));
  return [...images, ...thumbnails];
}

/**
 * Images worth sending: stored, image kind, readable locator, within the size
 * cap, in album order, capped at `MAX_VISION_IMAGES`.
 */
export function selectVisionMedia(
  rows: readonly StoredVisionMediaRow[],
): StoredVisionMediaRow[] {
  const sorted = rows
    .filter((row) => row.downloadStatus === "stored")
    .filter((row) => row.mediaType === "image")
    .filter((row) => visionMediaStorageLocator(row) !== null)
    .filter(
      (row) =>
        row.sizeBytes === null ||
        (row.sizeBytes > 0 && row.sizeBytes <= MAX_VISION_SOURCE_BYTES),
    )
    .sort((a, b) => a.mediaIndex - b.mediaIndex || a.id.localeCompare(b.id));
  // Never pay twice for the same photo in one analysis: a re-posted album
  // (or one album listing the same image twice) would otherwise send
  // byte-identical images under different source labels. Rows without a
  // fingerprint cannot be proven identical, so they are always kept.
  const seenSha256 = new Set<string>();
  return sorted
    .filter((row) => {
      const sha = row.sha256?.trim().toLowerCase();
      if (!sha) return true;
      if (seenSha256.has(sha)) return false;
      seenSha256.add(sha);
      return true;
    })
    .slice(0, MAX_VISION_IMAGES);
}

/**
 * The coarse subsystem behind one failed vision read, safe to store on a job
 * record. Raw transport errors carry status codes, socket text and driver
 * phrasing nobody should have to parse at 3 a.m.; what operations need is
 * which layer failed — configuration, the storage gateway, the network to
 * it, or preparing the bytes once they arrived.
 */
export function visionReadFailureKind(
  reason: string | null | undefined,
): string {
  const text = (reason ?? "").trim();
  if (
    text.includes("SUPABASE_STORAGE_CONFIGURATION") ||
    text.includes("R2_STORAGE_CONFIGURATION")
  )
    return "CONFIGURATION";
  const http = /(?:SUPABASE|R2)_STORAGE_READ_HTTP_(\d{3})/.exec(text);
  if (http) return `READ_HTTP_${http[1]}`;
  if (text === "PRODUCT_VISION_MEDIA_UNAVAILABLE") return "UNAVAILABLE";
  if (/fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket|aborted/i.test(text)) {
    return "NETWORK";
  }
  if (
    text.startsWith("AI_IMAGE_") ||
    text === "MEDIA_OBJECT_TOO_LARGE" ||
    /sharp|unsupported image|input file/i.test(text)
  ) {
    return "PREPARE";
  }
  return "UNKNOWN";
}

export type VisionReadFailure = {
  kind: string;
  /** The first failure's own message, bounded — evidence, not a log line. */
  reason: string;
};

/**
 * Stored photos existed, were selected, and *every* read failed.
 *
 * That state must never be filed as «nothing readable»: the photos are in
 * storage and the failure is ours (storage gateway, network, preparation),
 * so the job retries instead of completing silently — a photo-only group
 * used to end as NEEDS_TEXT with no suggestion and no trace that its photos
 * were ever seen. Partial failure (some images read) is not this: the
 * suggestion already reports the unread count.
 */
export function totalVisionReadFailure(input: {
  stored: number;
  used: number;
  readFailures: number;
  firstReadFailureReason?: string | null;
}): VisionReadFailure | null {
  if (input.stored <= 0 || input.used > 0 || input.readFailures <= 0) {
    return null;
  }
  const reason = (input.firstReadFailureReason ?? "").slice(0, 160);
  return { kind: visionReadFailureKind(reason), reason };
}

/** The extraction event recorded when stored photos could not be read at all. */
export const VISION_READ_FAILED_EVENT = "EXTRACTION_VISION_READ_FAILED";

/**
 * Reads one selected object. `readStoredObject` is injected by the caller
 * (Supabase Storage in production, the local disk in development) so this
 * module stays free of database and storage imports and remains unit testable.
 */
export async function readStoredVisionMedia(
  row: StoredVisionMediaRow,
  readStoredObject: (locator: {
    provider: "supabase" | "r2" | "local";
    locator: string;
  }) => Promise<Buffer>,
): Promise<Buffer> {
  const locator = visionMediaStorageLocator(row);
  if (!locator) throw new Error("PRODUCT_VISION_MEDIA_UNAVAILABLE");
  return readStoredObject(locator);
}

// Limit original buffers across albums, not just within each album. Acquire
// before storage I/O and hand the slot directly to the oldest waiter.
let availablePreparations = 4;
const waitingPreparations: Array<() => void> = [];

export async function prepareStoredVisionEntry(
  entry: SelectedVisionMediaEntry,
  readStoredObject: (locator: {
    provider: "supabase" | "r2" | "local";
    locator: string;
  }) => Promise<Buffer>,
): Promise<AiImage> {
  const locator =
    entry.kind === "video_thumbnail"
      ? visionThumbnailStorageLocator(entry.row)
      : visionMediaStorageLocator(entry.row);
  if (!locator) throw new Error("PRODUCT_VISION_MEDIA_UNAVAILABLE");
  if (availablePreparations > 0) availablePreparations--;
  else await new Promise<void>((resolve) => { waitingPreparations.push(resolve); });
  try {
    const buffer = await readStoredObject(locator);
    if (buffer.length > MAX_VISION_SOURCE_BYTES) throw new Error("AI_IMAGE_TOO_LARGE");
    return await prepareVisionImage(
      buffer,
      entry.kind === "video_thumbnail" ? "image/webp" : entry.row.mimeType,
    );
  } finally {
    const next = waitingPreparations.shift();
    if (next) next();
    else availablePreparations++;
  }
}

/**
 * Normalizes an image into something both providers accept: small PNG/WebP pass
 * through, everything else (HEIC, GIF, huge JPEGs, phone rotations) becomes a
 * bounded JPEG.
 */
export async function prepareVisionImage(
  buffer: Buffer,
  mimeType: string | null,
): Promise<AiImage> {
  const normalizedMime = mimeType?.trim().toLowerCase() ?? "";
  if (
    PASSTHROUGH_MIME_TYPES.has(normalizedMime) &&
    buffer.length <= PASSTHROUGH_MAX_BYTES
  ) {
    const dataBase64 = buffer.toString("base64");
    if (dataBase64.length > MAX_AI_IMAGE_BASE64_LENGTH) {
      throw new Error("AI_IMAGE_TOO_LARGE");
    }
    return { mimeType: normalizedMime, dataBase64 };
  }

  const jpeg = await sharp(buffer, {
    failOn: "error",
    limitInputPixels: MAX_VISION_INPUT_PIXELS,
  })
    .rotate()
    .flatten({ background: "#ffffff" })
    .resize({
      width: VISION_IMAGE_EDGE,
      height: VISION_IMAGE_EDGE,
      fit: "inside",
      withoutEnlargement: true,
    })
    .jpeg({ quality: 82 })
    .toBuffer();
  const dataBase64 = jpeg.toString("base64");
  if (dataBase64.length > MAX_AI_IMAGE_BASE64_LENGTH) {
    throw new Error("AI_IMAGE_TOO_LARGE");
  }
  return { mimeType: "image/jpeg", dataBase64 };
}
