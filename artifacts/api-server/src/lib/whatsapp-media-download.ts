import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  and,
  eq,
  gte,
  isNull,
  isNotNull,
  like,
  asc,
  gt,
  lt,
  lte,
  ne,
  notExists,
  notLike,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import {
  db,
  menaWhatsAppConnections,
  menaWhatsAppDirectMessageMedia,
  menaWhatsAppMessageMedia,
  menaWhatsAppMessages,
} from "@workspace/db";
import { menaWhatsAppMessages as WhatsAppMessageTable } from "@workspace/db";
import {
  extractMediaItemsFromMessage,
  type WhatsAppMediaDetails,
} from "./whatsapp-message-scope";
import { evolutionRequest } from "./whatsapp-evolution";
import {
  filterWhatsAppMediaItems,
  type WhatsAppMediaScope,
} from "./whatsapp-sync-options";
import { assertWorkspaceContext } from "./workspace-record-access";
import {
  FAILED_MEDIA_REVIVAL_COOLDOWN_MS,
  MEDIA_UPSTREAM_EXPIRY_AGE_MS,
  isStorageQuotaUploadError,
  mediaDownloadAttemptLimit,
  mediaDownloadFailureReason,
  mediaDownloadRetryAt,
  mediaStorageQuotaRetryAt,
  messageAgeMs,
  shouldReviveFailedMedia,
  sortWhatsAppMediaByUrgency,
} from "./whatsapp-media-expiry-policy.ts";
import {
  createMediaThumbnail,
  hasMediaObject,
  readMediaObject,
  resolveWhatsAppMediaStorageRoot,
  storeMediaObject,
  thumbnailObjectPath,
} from "./whatsapp-media-storage";
import { requeueWhatsAppProductBundle } from "./whatsapp-product-extraction";
import { asRecord } from "./value-utils.ts";
import { logger } from "./logger.ts";
import {
  THUMBNAIL_LEASE_MS,
  THUMBNAIL_MAX_ATTEMPTS,
  thumbnailErrorCode,
  thumbnailNextState,
} from "./whatsapp-thumbnail-policy.ts";

const MEDIA_ROOT = resolveWhatsAppMediaStorageRoot();
const MAX_DOWNLOAD_ATTEMPTS = 5;
const MAX_WHATSAPP_MEDIA_BYTES = 20 * 1024 * 1024;
const MAX_EVOLUTION_MEDIA_RESPONSE_BYTES = 32 * 1024 * 1024;

export const ALLOWED_WHATSAPP_MIME_BY_TYPE: Readonly<
  Record<string, ReadonlySet<string>>
> = {
  image: new Set([
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp",
    "image/gif",
    "image/heic",
    "image/heif",
    "image/avif",
  ]),
  video: new Set(["video/mp4", "video/3gpp", "video/quicktime", "video/webm"]),
  audio: new Set([
    "audio/ogg",
    "audio/opus",
    "audio/mpeg",
    "audio/mp4",
    "audio/aac",
    "audio/amr",
    "audio/wav",
    "audio/webm",
    "audio/x-m4a",
  ]),
  document: new Set(["application/pdf"]),
};

const ALLOWED_MEDIA_TYPES_BY_SCOPE: Readonly<
  Record<WhatsAppMediaScope, ReadonlySet<string>>
> = {
  group: new Set(["image", "video"]),
  direct: new Set(["image", "video", "audio", "document"]),
};

export const ALLOWED_WHATSAPP_MEDIA_MIME_TYPES = new Set([
  ...ALLOWED_WHATSAPP_MIME_BY_TYPE.image,
  ...ALLOWED_WHATSAPP_MIME_BY_TYPE.video,
]);

export function isAllowedWhatsAppMediaType(
  mediaType: unknown,
  scope: WhatsAppMediaScope = "group",
): boolean {
  if (typeof mediaType !== "string") return false;
  return ALLOWED_MEDIA_TYPES_BY_SCOPE[scope].has(
    mediaType.trim().toLowerCase(),
  );
}

export function isAllowedWhatsAppMediaMimeType(
  value: unknown,
  mediaType?: unknown,
  scope: WhatsAppMediaScope = "group",
): boolean {
  const normalized = normalizeMimeType(value);
  if (normalized === null) return false;
  if (mediaType !== undefined) {
    if (typeof mediaType !== "string") return false;
    const kind = mediaType.trim().toLowerCase();
    if (!ALLOWED_MEDIA_TYPES_BY_SCOPE[scope].has(kind)) return false;
    return ALLOWED_WHATSAPP_MIME_BY_TYPE[kind]?.has(normalized) ?? false;
  }
  for (const kind of ALLOWED_MEDIA_TYPES_BY_SCOPE[scope]) {
    if (ALLOWED_WHATSAPP_MIME_BY_TYPE[kind]?.has(normalized)) return true;
  }
  return false;
}

/** Verifies binary magic bytes match the claimed allowlisted MIME type before storing. */
export function matchesWhatsAppMediaSignature(
  buffer: Buffer,
  mimeType: string,
): boolean {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return false;
  const ascii = (start: number, end: number) =>
    buffer.length >= end ? buffer.toString("ascii", start, end) : "";
  switch (mimeType) {
    case "image/jpeg":
    case "image/jpg":
      return (
        buffer.length >= 3 &&
        buffer[0] === 0xff &&
        buffer[1] === 0xd8 &&
        buffer[2] === 0xff
      );
    case "image/png":
      return (
        buffer.length >= 8 &&
        buffer[0] === 0x89 &&
        ascii(1, 4) === "PNG" &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a
      );
    case "image/gif": {
      const head = ascii(0, 6);
      return head === "GIF87a" || head === "GIF89a";
    }
    case "image/webp":
      return ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP";
    case "image/heic":
    case "image/heif":
    case "image/avif":
    case "video/mp4":
    case "video/3gpp":
    case "audio/mp4":
    case "audio/x-m4a":
      return ascii(4, 8) === "ftyp";
    case "video/quicktime": {
      const box = ascii(4, 8);
      return (
        box === "ftyp" ||
        box === "moov" ||
        box === "mdat" ||
        box === "wide" ||
        box === "free"
      );
    }
    case "video/webm":
    case "audio/webm":
      return (
        buffer.length >= 4 &&
        buffer[0] === 0x1a &&
        buffer[1] === 0x45 &&
        buffer[2] === 0xdf &&
        buffer[3] === 0xa3
      );
    case "audio/ogg":
    case "audio/opus":
      return ascii(0, 4) === "OggS";
    case "audio/mpeg":
      return (
        ascii(0, 3) === "ID3" ||
        (buffer.length >= 2 &&
          buffer[0] === 0xff &&
          (buffer[1] & 0xe0) === 0xe0)
      );
    case "audio/aac":
      return (
        ascii(0, 4) === "ADIF" ||
        (buffer.length >= 2 &&
          buffer[0] === 0xff &&
          (buffer[1] & 0xf6) === 0xf0)
      );
    case "audio/amr":
      return ascii(0, 5) === "#!AMR";
    case "audio/wav":
      return ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE";
    case "application/pdf":
      return ascii(0, 5) === "%PDF-";
    default:
      return false;
  }
}

const UNSUPPORTED_MEDIA_REASONS = new Set([
  "WHATSAPP_MEDIA_UNSUPPORTED_TYPE",
  "WHATSAPP_MEDIA_UNSUPPORTED_MIME_TYPE",
  "WHATSAPP_MEDIA_SIGNATURE_MISMATCH",
]);

type WhatsAppMessage = typeof WhatsAppMessageTable.$inferSelect;
type MediaEntry = Record<string, unknown>;

function pathSegment(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function normalizeMimeType(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const baseType = value.split(";", 1)[0].trim().toLowerCase();
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(baseType)
    ? baseType
    : null;
}

function sourceMediaHash(value: string | null): string | null {
  if (!value) return null;
  const normalized = value.trim();
  if (/^[a-f0-9]{64}$/i.test(normalized)) return normalized.toLowerCase();
  if (!/^[a-z0-9+/_-]+={0,2}$/i.test(normalized)) return null;
  const bytes = Buffer.from(
    normalized.replace(/-/g, "+").replace(/_/g, "/"),
    "base64",
  );
  return bytes.length === 32 ? bytes.toString("hex") : null;
}

function mediaBuffer(payload: Record<string, unknown>): Buffer | null {
  const nested = asRecord(payload.data) ?? payload;
  if (typeof nested.base64 === "string" && nested.base64.length > 0) {
    const encoded = nested.base64.includes(",")
      ? nested.base64.slice(nested.base64.indexOf(",") + 1)
      : nested.base64;
    // Metadata can understate the size. Avoid allocating an oversized decode;
    // byteLength alone overestimates wrapped Base64, so bound that case too.
    if (Buffer.byteLength(encoded, "base64") > MAX_WHATSAPP_MEDIA_BYTES) {
      if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(encoded)) {
        throw new Error("WHATSAPP_MEDIA_SIZE_LIMIT_EXCEEDED");
      }
      const bounded = Buffer.allocUnsafe(MAX_WHATSAPP_MEDIA_BYTES + 1);
      const written = bounded.write(encoded, "base64");
      if (written > MAX_WHATSAPP_MEDIA_BYTES) {
        throw new Error("WHATSAPP_MEDIA_SIZE_LIMIT_EXCEEDED");
      }
      return written ? bounded.subarray(0, written) : null;
    }
    const buffer = Buffer.from(encoded, "base64");
    return buffer.length > 0 ? buffer : null;
  }
  const serialized = asRecord(nested.buffer);
  if (
    serialized?.type === "Buffer" &&
    Array.isArray(serialized.data)
  ) {
    if (serialized.data.length > MAX_WHATSAPP_MEDIA_BYTES) {
      throw new Error("WHATSAPP_MEDIA_SIZE_LIMIT_EXCEEDED");
    }
    if (!serialized.data.every(
      (byte) =>
        typeof byte === "number" &&
        Number.isInteger(byte) &&
        byte >= 0 &&
        byte <= 255,
    )) return null;
    const buffer = Buffer.from(serialized.data);
    return buffer.length > 0 ? buffer : null;
  }
  return null;
}

function mediaErrorCode(error: unknown): string {
  if (!(error instanceof Error)) return "MEDIA_DOWNLOAD_FAILED";
  if (/^[A-Z0-9_]{1,80}$/.test(error.message)) return error.message;
  const code = (error as Error & { code?: unknown }).code;
  return typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code)
    ? code
    : error.name === "TimeoutError" || error.name === "AbortError"
      ? "MEDIA_DOWNLOAD_TIMEOUT"
      : "MEDIA_DOWNLOAD_FAILED";
}

export function isRetryableMediaError(errorCode: string): boolean {
  if (
    [
      "MEDIA_DOWNLOAD_TIMEOUT",
      "EVOLUTION_API_TIMEOUT",
      "EVOLUTION_API_UNREACHABLE",
      "EVOLUTION_API_REQUEST_FAILED",
      "ECONNRESET",
      "ECONNREFUSED",
      "ETIMEDOUT",
      "EAI_AGAIN",
      "EIO",
      "EBUSY",
    ].includes(errorCode)
  ) {
    return true;
  }
  const status = errorCode.match(
    /^(?:EVOLUTION_MEDIA|SUPABASE_STORAGE_UPLOAD)_HTTP_(\d{3})$/,
  )?.[1];
  return Boolean(
    status && [408, 425, 429, 500, 502, 503, 504].includes(Number(status)),
  );
}

function nextRetryAt(attempt: number, now: Date): Date {
  return mediaDownloadRetryAt(attempt, now, Math.random);
}

async function hasUsableFile(
  filePath: string | null,
  provider: string,
): Promise<boolean> {
  if (!filePath) return false;
  if (provider === "supabase" || provider === "r2")
    return hasMediaObject(filePath);
  try {
    const file = await stat(filePath);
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

async function fetchMedia(
  instanceName: string,
  sourceMessage: Record<string, unknown>,
  messageKey: Record<string, unknown>,
) {
  const keyFromMessage = asRecord(sourceMessage.key) ?? {};
  const key = {
    ...messageKey,
    ...keyFromMessage,
    id: keyFromMessage.id ?? messageKey.id,
    remoteJid: keyFromMessage.remoteJid ?? messageKey.remoteJid,
  };
  const payload = asRecord(
    await evolutionRequest(
      `chat/getBase64FromMediaMessage/${encodeURIComponent(instanceName)}`,
      {
        method: "POST",
        body: JSON.stringify({
          message: { ...sourceMessage, key },
          convertToMp4: false,
        }),
      },
      30_000,
      MAX_EVOLUTION_MEDIA_RESPONSE_BYTES,
    ),
  );
  const buffer = payload ? mediaBuffer(payload) : null;
  if (!buffer) throw new Error("MEDIA_DOWNLOAD_FAILED");
  const data = asRecord(payload?.data);
  return {
    buffer,
    mimeType:
      typeof data?.mimetype === "string"
        ? data.mimetype
        : typeof payload?.mimetype === "string"
          ? payload.mimetype
          : null,
  };
}

type StoredMediaLike = {
  storageKey: string | null;
  storagePath: string | null;
  storageProvider: string | null;
  thumbnailPath: string | null;
  mimeType: string | null;
  fileName: string | null;
  sizeBytes: number | null;
};

type ReusableMedia = StoredMediaLike & { id: string; hash: string };

type AcquiredMedia =
  | { kind: "reuse"; reusable: ReusableMedia }
  | {
      kind: "downloaded";
      mimeType: string | null;
      hash: string;
      storageKey: string;
      storagePath: string;
      thumbnailPath: string | null;
      provider: "supabase" | "r2" | "local";
      fileName: string;
      sizeBytes: number;
      downloadMs: number;
      uploadMs: number;
      localWriteMs: number;
      bytes: number;
    };

/**
 * The binary half of the media pipeline, shared by group and direct messages.
 * Both callers keep their own row identity and retry policy; only downloading,
 * verifying and storing the bytes lives here.
 */
async function acquireAndStoreMediaBuffer(input: {
  instanceName: string;
  workspaceId: string;
  ownerId: string;
  storageScope: string;
  scope: WhatsAppMediaScope;
  details: WhatsAppMediaDetails;
  sourceMessage: Record<string, unknown>;
  messageKey: Record<string, unknown>;
  findReusable?: (hash: string) => Promise<ReusableMedia | null>;
}): Promise<AcquiredMedia> {
  const normalizedMediaType = input.details.mediaType.trim().toLowerCase();
  if (!isAllowedWhatsAppMediaType(normalizedMediaType, input.scope)) {
    throw new Error("WHATSAPP_MEDIA_UNSUPPORTED_TYPE");
  }
  if (
    input.details.mimeType !== null &&
    input.details.mimeType.trim().length > 0 &&
    !isAllowedWhatsAppMediaMimeType(
      input.details.mimeType,
      normalizedMediaType,
      input.scope,
    )
  ) {
    throw new Error("WHATSAPP_MEDIA_UNSUPPORTED_MIME_TYPE");
  }
  if (
    input.details.sizeBytes !== null &&
    input.details.sizeBytes > MAX_WHATSAPP_MEDIA_BYTES
  ) {
    throw new Error("WHATSAPP_MEDIA_SIZE_LIMIT_EXCEEDED");
  }

  const advertisedHash = sourceMediaHash(input.details.sourceSha256);
  if (advertisedHash && input.findReusable) {
    const reusable = await input.findReusable(advertisedHash);
    if (
      reusable &&
      isAllowedWhatsAppMediaMimeType(
        reusable.mimeType,
        normalizedMediaType,
        input.scope,
      ) &&
      (!input.details.sizeBytes ||
        !reusable.sizeBytes ||
        input.details.sizeBytes === reusable.sizeBytes) &&
      reusable.storagePath &&
      (await hasUsableFile(
        reusable.storagePath,
        reusable.storageProvider ?? "local",
      ))
    ) {
      return { kind: "reuse", reusable };
    }
  }

  const inlineData = input.details.base64Data
    ? mediaBuffer({ base64: input.details.base64Data })
    : null;
  const downloadStartedAt = performance.now();
  const downloaded = inlineData
    ? { buffer: inlineData, mimeType: input.details.mimeType }
    : await fetchMedia(
        input.instanceName,
        input.sourceMessage,
        input.messageKey,
      );
  const downloadMs = Math.round(performance.now() - downloadStartedAt);
  const bytes = downloaded.buffer.length;
  if (bytes > MAX_WHATSAPP_MEDIA_BYTES) {
    throw new Error("WHATSAPP_MEDIA_SIZE_LIMIT_EXCEEDED");
  }
  const mimeType = normalizeMimeType(
    downloaded.mimeType ?? input.details.mimeType,
  );
  if (
    !mimeType ||
    !isAllowedWhatsAppMediaMimeType(mimeType, normalizedMediaType, input.scope)
  ) {
    throw new Error("WHATSAPP_MEDIA_UNSUPPORTED_MIME_TYPE");
  }
  if (!matchesWhatsAppMediaSignature(downloaded.buffer, mimeType)) {
    throw new Error("WHATSAPP_MEDIA_SIGNATURE_MISMATCH");
  }
  const mimeExtension = mimeType.split("/")[1];
  const extension = `.${mimeExtension}`;
  const hash = createHash("sha256").update(downloaded.buffer).digest("hex");
  if (advertisedHash && hash !== advertisedHash) {
    throw new Error("MEDIA_SOURCE_HASH_MISMATCH");
  }
  const fileName = input.details.fileName ?? `${hash}${extension}`;
  const objectPath = [
    pathSegment(input.workspaceId),
    "objects",
    `${hash}${extension}`,
  ].join("/");
  const storageKey = objectPath;
  const uploadStartedAt = performance.now();
  const provider = await storeMediaObject(
    objectPath,
    downloaded.buffer,
    mimeType,
  );
  const uploadMs = Math.round(performance.now() - uploadStartedAt);
  const storagePath =
    provider === "supabase" || provider === "r2"
      ? objectPath
      : path.join(
          MEDIA_ROOT,
          pathSegment(input.workspaceId),
          pathSegment(input.ownerId),
          pathSegment(input.instanceName),
          pathSegment(input.storageScope),
          `${hash}${extension}`,
        );
  let localWriteMs = 0;
  if (provider === "local") {
    const localWriteStartedAt = performance.now();
    await mkdir(path.dirname(storagePath), { recursive: true });
    await writeFile(storagePath, downloaded.buffer);
    localWriteMs = Math.round(performance.now() - localWriteStartedAt);
  }
  let thumbnailPath: string | null = null;
  if (mimeType && mimeType.startsWith("image/") && !mimeType.includes("svg")) {
    try {
      const thumbnail = await createMediaThumbnail(downloaded.buffer);
      const thumbObjectPath = thumbnailObjectPath(objectPath);
      if (provider === "supabase" || provider === "r2") {
        await storeMediaObject(thumbObjectPath, thumbnail, "image/webp");
        thumbnailPath = thumbObjectPath;
      } else {
        const localThumbPath = path.join(
          path.dirname(storagePath),
          path.basename(thumbObjectPath),
        );
        await mkdir(path.dirname(localThumbPath), { recursive: true });
        await writeFile(localThumbPath, thumbnail);
        thumbnailPath = localThumbPath;
      }
    } catch (error) {
      // Never fail or re-download the original media just because thumbnailing failed;
      // the background thumbnail worker will retry rows with thumbnailPath = null.
      logger.warn(
        {
          workspaceId: input.workspaceId,
          provider,
          reason: thumbnailErrorCode(error),
        },
        "Inline WhatsApp thumbnail generation skipped",
      );
    }
  }
  return {
    kind: "downloaded",
    mimeType,
    hash,
    storageKey,
    storagePath,
    thumbnailPath,
    provider,
    fileName,
    sizeBytes: input.details.sizeBytes ?? bytes,
    downloadMs,
    uploadMs,
    localWriteMs,
    bytes,
  };
}

type MediaWriteTransaction = Parameters<
  Parameters<typeof db.transaction>[0]
>[0];

/**
 * Locks the parent message row in `SHARE` mode inside a short transaction
 * before inserting or updating `mena_whatsapp_message_media` (matching the
 * deletion lock order `messages -> message_media`). Unlike a plain `EXISTS`
 * subquery under `READ COMMITTED`, `FOR SHARE` blocks on any uncommitted
 * deletion of the parent row and re-checks `message_status <> 'deleted'` once
 * it commits. Callers MUST keep all network/storage I/O and bundle requeues
 * outside this helper so the row lock is never held across I/O.
 */
async function runWithActiveParentMessageLock<T>(
  workspaceId: string,
  messageId: string,
  work: (tx: MediaWriteTransaction) => Promise<T>,
): Promise<T | null> {
  return db.transaction(async (tx) => {
    const [activeParent] = await tx
      .select({ id: menaWhatsAppMessages.id })
      .from(menaWhatsAppMessages)
      .where(
        and(
          eq(menaWhatsAppMessages.workspaceId, workspaceId),
          eq(menaWhatsAppMessages.id, messageId),
          ne(menaWhatsAppMessages.messageStatus, "deleted"),
        ),
      )
      .limit(1)
      .for("share");
    if (!activeParent) return null;
    return work(tx);
  });
}

async function resolveLostClaimOutcome(
  workspaceId: string,
  messageId: string,
  identity: SQL | undefined,
): Promise<"stored" | "not_required" | "pending"> {
  const [parent] = await db
    .select({ messageStatus: menaWhatsAppMessages.messageStatus })
    .from(menaWhatsAppMessages)
    .where(
      and(
        eq(menaWhatsAppMessages.workspaceId, workspaceId),
        eq(menaWhatsAppMessages.id, messageId),
      ),
    )
    .limit(1);
  if (!parent || parent.messageStatus === "deleted") return "not_required";
  const [current] = await db
    .select({ downloadStatus: menaWhatsAppMessageMedia.downloadStatus })
    .from(menaWhatsAppMessageMedia)
    .where(identity)
    .limit(1);
  if (!current || current.downloadStatus === "not_required")
    return "not_required";
  return current.downloadStatus === "stored" ? "stored" : "pending";
}

async function storeMedia(
  message: WhatsAppMessage,
  entry: MediaEntry,
): Promise<"stored" | "pending" | "failed" | "not_required"> {
  if (!message.groupId) throw new Error("WHATSAPP_GROUP_IDENTITY_REQUIRED");
  const sourceMessage = asRecord(entry.sourceMessage);
  if (!sourceMessage) throw new Error("MEDIA_SOURCE_UNAVAILABLE");
  const details = extractMediaItemsFromMessage(sourceMessage)[0];
  if (!details) throw new Error("MEDIA_SOURCE_UNAVAILABLE");
  const mediaIndex =
    typeof entry.mediaIndex === "number" &&
    Number.isInteger(entry.mediaIndex) &&
    entry.mediaIndex >= 0
      ? entry.mediaIndex
      : 0;
  const sourceKey =
    asRecord(entry.messageKey) ?? asRecord(sourceMessage.key) ?? {};
  const key = {
    ...sourceKey,
    id: sourceKey.id ?? message.remoteMessageId,
    remoteJid: sourceKey.remoteJid ?? message.groupJid,
  };
  const identity = and(
    eq(menaWhatsAppMessageMedia.ownerId, message.ownerId),
    eq(menaWhatsAppMessageMedia.workspaceId, message.workspaceId),
    eq(menaWhatsAppMessageMedia.instanceName, message.instanceName),
    eq(menaWhatsAppMessageMedia.groupId, message.groupId),
    eq(menaWhatsAppMessageMedia.messageId, message.id),
    eq(menaWhatsAppMessageMedia.mediaIndex, mediaIndex),
    eq(menaWhatsAppMessageMedia.mediaType, details.mediaType),
  );

  // Lock the parent message row in SHARE mode while ensuring the tracking row
  // exists (same lock order as deletion: messages -> message_media). Either
  // deletion commits first and we skip inserting an orphan `pending` row, or
  // we commit first and the deletion's sweep neutralizes the new row.
  const existing = await runWithActiveParentMessageLock(
    message.workspaceId,
    message.id,
    async (tx) => {
      await tx
        .insert(menaWhatsAppMessageMedia)
        .values({
          id: randomUUID(),
          ownerId: message.ownerId,
          workspaceId: message.workspaceId,
          instanceName: message.instanceName,
          groupJid: message.groupJid,
          groupId: message.groupId,
          messageId: message.id,
          mediaIndex,
          mediaType: details.mediaType,
          fileName: details.fileName,
          mimeType: details.mimeType,
          sizeBytes: details.sizeBytes,
          storageKey: "",
          storagePath: "",
          downloadStatus: "pending",
          downloadAttempts: 0,
          failureReason: null,
          lastError: null,
        })
        .onConflictDoNothing();

      const [row] = await tx
        .select()
        .from(menaWhatsAppMessageMedia)
        .where(identity)
        .limit(1);
      return row ?? null;
    },
  );
  if (!existing) return "not_required";
  if (existing.downloadStatus === "not_required") return "not_required";
  if (
    existing.downloadStatus === "stored" &&
    (await hasUsableFile(existing.storagePath, existing.storageProvider))
  ) {
    await requeueWhatsAppProductBundle(message.workspaceId, message.id);
    return "stored";
  }

  const now = new Date();
  // A message older than WhatsApp's serving window gets one attempt, not five:
  // the object is gone upstream, and four extra calls only postpone the honest
  // answer. See `whatsapp-media-expiry-policy.ts` for the measured window.
  const attemptLimit = mediaDownloadAttemptLimit({
    messageAgeMs: messageAgeMs(message.messageTimestamp, now),
    defaultLimit: MAX_DOWNLOAD_ATTEMPTS,
  });
  if (existing.downloadAttempts >= attemptLimit) return "failed";
  if (
    existing.downloadStatus === "failed" &&
    !isRetryableMediaError(
      existing.lastError ?? existing.failureReason ?? "",
    ) &&
    existing.failureReason !== "STORED_MEDIA_FILE_MISSING"
  )
    return "failed";
  if (existing.nextAttemptAt && existing.nextAttemptAt > now) return "pending";

  const attempt = await runWithActiveParentMessageLock(
    message.workspaceId,
    message.id,
    async (tx) => {
      const [row] = await tx
        .update(menaWhatsAppMessageMedia)
        .set({
          downloadStatus: "pending",
          downloadAttempts: sql`${menaWhatsAppMessageMedia.downloadAttempts} + 1`,
          lastAttemptAt: now,
          nextAttemptAt: new Date(
            now.getTime() + MEDIA_DOWNLOAD_CLAIM_LEASE_MS,
          ),
          failureReason: null,
          lastError: null,
          updatedAt: now,
        })
        .where(
          and(
            identity,
            eq(
              menaWhatsAppMessageMedia.downloadAttempts,
              existing.downloadAttempts,
            ),
            ne(menaWhatsAppMessageMedia.downloadStatus, "not_required"),
            ne(menaWhatsAppMessageMedia.downloadStatus, "stored"),
            or(
              isNull(menaWhatsAppMessageMedia.nextAttemptAt),
              lte(menaWhatsAppMessageMedia.nextAttemptAt, now),
            ),
          ),
        )
        .returning({
          downloadAttempts: menaWhatsAppMessageMedia.downloadAttempts,
        });
      return row ?? null;
    },
  );
  if (!attempt) {
    return resolveLostClaimOutcome(message.workspaceId, message.id, identity);
  }

  // Only the worker whose claim is still current may settle the row. Combined
  // with `runWithActiveParentMessageLock` (`FOR SHARE` on the parent message),
  // a late write after lease expiry or parent deletion (even an uncommitted
  // deletion under `READ COMMITTED`) is rejected instead of reviving media.
  const claimFence = and(
    identity,
    eq(menaWhatsAppMessageMedia.downloadAttempts, attempt.downloadAttempts),
    ne(menaWhatsAppMessageMedia.downloadStatus, "not_required"),
  );

  const startedAt = performance.now();
  let downloadMs = 0;
  let uploadMs = 0;
  let localWriteMs = 0;
  let downloadedBytes = 0;
  let storageProvider: string | null = null;
  try {
    const acquired = await acquireAndStoreMediaBuffer({
      instanceName: message.instanceName,
      workspaceId: message.workspaceId,
      ownerId: message.ownerId,
      storageScope: message.groupJid,
      scope: "group",
      details,
      sourceMessage,
      messageKey: key,
      findReusable: async (hash) => {
        const [reusable] = await db
          .select()
          .from(menaWhatsAppMessageMedia)
          .where(
            and(
              eq(menaWhatsAppMessageMedia.workspaceId, message.workspaceId),
              eq(menaWhatsAppMessageMedia.sha256, hash),
              eq(menaWhatsAppMessageMedia.downloadStatus, "stored"),
              ne(menaWhatsAppMessageMedia.id, existing.id),
            ),
          )
          .limit(1);
        return reusable ? { ...reusable, hash } : null;
      },
    });

    if (acquired.kind === "reuse") {
      const reusable = acquired.reusable;
      const storedRow = await runWithActiveParentMessageLock(
        message.workspaceId,
        message.id,
        async (tx) => {
          const [row] = await tx
            .update(menaWhatsAppMessageMedia)
            .set({
              fileName: details.fileName ?? reusable.fileName,
              mimeType:
                reusable.mimeType ?? normalizeMimeType(details.mimeType),
              sizeBytes: details.sizeBytes ?? reusable.sizeBytes,
              storageKey: reusable.storageKey ?? "",
              storagePath: reusable.storagePath ?? "",
              storageProvider: reusable.storageProvider ?? "local",
              thumbnailPath: reusable.thumbnailPath,
              sha256: reusable.hash,
              downloadStatus: "stored",
              failureReason: null,
              lastError: null,
              nextAttemptAt: null,
              updatedAt: new Date(),
            })
            .where(claimFence)
            .returning({ id: menaWhatsAppMessageMedia.id });
          return row ?? null;
        },
      );
      if (!storedRow)
        return resolveLostClaimOutcome(
          message.workspaceId,
          message.id,
          identity,
        );
      await requeueWhatsAppProductBundle(message.workspaceId, message.id);
      return "stored";
    }

    downloadMs = acquired.downloadMs;
    uploadMs = acquired.uploadMs;
    localWriteMs = acquired.localWriteMs;
    downloadedBytes = acquired.bytes;
    storageProvider = acquired.provider;
    const storedRow = await runWithActiveParentMessageLock(
      message.workspaceId,
      message.id,
      async (tx) => {
        const [row] = await tx
          .update(menaWhatsAppMessageMedia)
          .set({
            fileName: acquired.fileName,
            mimeType: acquired.mimeType,
            sizeBytes: acquired.sizeBytes,
            storageKey: acquired.storageKey,
            storagePath: acquired.storagePath,
            storageProvider: acquired.provider,
            thumbnailPath: acquired.thumbnailPath,
            sha256: acquired.hash,
            downloadStatus: "stored",
            failureReason: null,
            lastError: null,
            nextAttemptAt: null,
            updatedAt: new Date(),
          })
          .where(claimFence)
          .returning({ id: menaWhatsAppMessageMedia.id });
        return row ?? null;
      },
    );
    if (!storedRow)
      return resolveLostClaimOutcome(message.workspaceId, message.id, identity);
    // The bundle, not just this message: every sibling job parked behind this
    // download has to be re-decided, or it keeps waiting for a photo that landed.
    await requeueWhatsAppProductBundle(message.workspaceId, message.id);
    logger.info(
      {
        messageId: message.id,
        mediaIndex,
        bytes: downloadedBytes,
        provider: storageProvider,
        downloadMs,
        uploadMs,
        localWriteMs,
        totalMs: Math.round(performance.now() - startedAt),
      },
      "WhatsApp media stored",
    );
    return "stored";
  } catch (error) {
    const errorCode = mediaErrorCode(error);
    // For an old message the transport error is the symptom and the age is the
    // cause; recording the cause is what lets the catalog say the media expired
    // upstream instead of a generic «فشل التحميل». The expiry reason is not in
    // the retryable list, so nothing schedules another attempt on its own.
    const failureReason = mediaDownloadFailureReason({
      messageAgeMs: messageAgeMs(message.messageTimestamp, new Date()),
      errorCode,
    });
    const unsupported = UNSUPPORTED_MEDIA_REASONS.has(failureReason);
    const terminalStatus = unsupported ? "not_required" : "failed";
    // A storage-quota refusal (402) parks the row for hours with the attempt
    // refunded below: the bytes came from the provider fine, only the store
    // is refused until the org cycle resets, and failing terminally here
    // would discard media WhatsApp may not serve again.
    const storageQuota = isStorageQuotaUploadError(failureReason);
    const retry =
      !unsupported &&
      (storageQuota ||
        (isRetryableMediaError(failureReason) &&
          attempt.downloadAttempts < attemptLimit));
    const retryAt = retry
      ? storageQuota
        ? mediaStorageQuotaRetryAt(new Date())
        : nextRetryAt(attempt.downloadAttempts, new Date())
      : null;
    const settledRow = await runWithActiveParentMessageLock(
      message.workspaceId,
      message.id,
      async (tx) => {
        const [row] = await tx
          .update(menaWhatsAppMessageMedia)
          .set({
            downloadStatus: retry ? "pending" : terminalStatus,
            failureReason,
            lastError: failureReason,
            nextAttemptAt: retryAt,
            // The quota refusal is not this row's failure: give the attempt
            // back so a long restriction cannot exhaust the limit.
            ...(storageQuota
              ? {
                  downloadAttempts: sql`greatest(${menaWhatsAppMessageMedia.downloadAttempts} - 1, 0)`,
                }
              : {}),
            updatedAt: new Date(),
          })
          .where(claimFence)
          .returning({ id: menaWhatsAppMessageMedia.id });
        return row ?? null;
      },
    );
    if (!settledRow)
      return resolveLostClaimOutcome(message.workspaceId, message.id, identity);
    if (!retry) {
      // Wake any extraction job parked behind this media download immediately
      // so the media gate can re-decide without waiting for the 60s sweep.
      await requeueWhatsAppProductBundle(message.workspaceId, message.id);
    }
    logger.error(
      {
        messageId: message.id,
        mediaIndex,
        attempt: attempt.downloadAttempts,
        retryAt: retryAt?.toISOString() ?? null,
        reason: errorCode,
        bytes: downloadedBytes,
        provider: storageProvider,
        downloadMs,
        uploadMs,
        localWriteMs,
        totalMs: Math.round(performance.now() - startedAt),
      },
      unsupported
        ? "WhatsApp media skipped due to unsupported type or signature"
        : "WhatsApp media download attempt failed",
    );
    return retry ? "pending" : terminalStatus;
  }
}

type WhatsAppDirectMediaRow =
  typeof menaWhatsAppDirectMessageMedia.$inferSelect;

const MEDIA_DOWNLOAD_CLAIM_LEASE_MS = 5 * 60_000;

/**
 * Claim one attachment for a bounded window. `nextAttemptAt` already defines
 * when a row may next be attempted, so using it as the claim lease keeps
 * competing workers from downloading the same file without adding a second
 * lease column. Final writes still fence on the claimed attempt: if a worker
 * stalls past the lease, a newer claim owns the row.
 */
async function storeDirectMedia(
  media: WhatsAppDirectMediaRow,
): Promise<"stored" | "pending" | "failed"> {
  assertWorkspaceContext(media.workspaceId);
  const metadata = asRecord(media.sourceMetadata) ?? {};
  const sourceMessage = asRecord(metadata.sourceMessage);
  if (!sourceMessage) throw new Error("MEDIA_SOURCE_UNAVAILABLE");
  const items = extractMediaItemsFromMessage(sourceMessage);
  // Albums carry several media nodes under one provider message id. The row's
  // mediaIndex selects which one this worker must fetch; falling back to the
  // first item keeps older single-attachment rows compatible.
  const details = items[media.mediaIndex] ?? items[0];
  if (!details) throw new Error("MEDIA_SOURCE_UNAVAILABLE");
  const sourceKey = asRecord(metadata.messageKey) ?? {};
  const key = {
    ...sourceKey,
    id: sourceKey.id ?? media.providerMessageId ?? media.id,
    remoteJid: sourceKey.remoteJid ?? media.remoteJidHash,
  };
  const identity = and(
    eq(menaWhatsAppDirectMessageMedia.id, media.id),
    eq(menaWhatsAppDirectMessageMedia.workspaceId, media.workspaceId),
    eq(menaWhatsAppDirectMessageMedia.instanceName, media.instanceName),
    eq(menaWhatsAppDirectMessageMedia.directMessageId, media.directMessageId),
  );
  if (
    media.downloadStatus === "stored" &&
    (await hasUsableFile(media.storagePath, media.storageProvider))
  )
    return "stored";

  const now = new Date();
  const attemptLimit = mediaDownloadAttemptLimit({
    messageAgeMs: messageAgeMs(media.createdAt, now),
    defaultLimit: MAX_DOWNLOAD_ATTEMPTS,
  });
  if (media.downloadAttempts >= attemptLimit) {
    // A worker can die after claiming its final attempt. Persist the terminal
    // state, or the pending row would be selected forever and starve newer
    // direct media behind the queue's oldest-first limit.
    const exhaustedReason =
      media.lastError ?? media.errorCode ?? "MEDIA_DOWNLOAD_ATTEMPTS_EXHAUSTED";
    await db
      .update(menaWhatsAppDirectMessageMedia)
      .set({
        downloadStatus: "failed",
        errorCode: exhaustedReason,
        lastError: exhaustedReason,
        nextAttemptAt: null,
        updatedAt: now,
      })
      .where(
        and(
          identity,
          eq(
            menaWhatsAppDirectMessageMedia.downloadAttempts,
            media.downloadAttempts,
          ),
        ),
      );
    return "failed";
  }
  if (
    media.downloadStatus === "failed" &&
    !isRetryableMediaError(media.lastError ?? media.errorCode ?? "")
  )
    return "failed";
  if (media.nextAttemptAt && media.nextAttemptAt > now) return "pending";

  const [attempt] = await db
    .update(menaWhatsAppDirectMessageMedia)
    .set({
      downloadStatus: "pending",
      downloadAttempts: sql`${menaWhatsAppDirectMessageMedia.downloadAttempts} + 1`,
      lastAttemptAt: now,
      nextAttemptAt: new Date(now.getTime() + MEDIA_DOWNLOAD_CLAIM_LEASE_MS),
      errorCode: null,
      lastError: null,
      updatedAt: now,
    })
    .where(
      and(
        identity,
        eq(
          menaWhatsAppDirectMessageMedia.downloadAttempts,
          media.downloadAttempts,
        ),
        or(
          isNull(menaWhatsAppDirectMessageMedia.nextAttemptAt),
          lte(menaWhatsAppDirectMessageMedia.nextAttemptAt, now),
        ),
      ),
    )
    .returning({
      downloadAttempts: menaWhatsAppDirectMessageMedia.downloadAttempts,
    });
  if (!attempt) {
    const [current] = await db
      .select({ downloadStatus: menaWhatsAppDirectMessageMedia.downloadStatus })
      .from(menaWhatsAppDirectMessageMedia)
      .where(identity)
      .limit(1);
    return current?.downloadStatus === "stored" ? "stored" : "pending";
  }

  const startedAt = performance.now();
  let downloadMs = 0;
  let uploadMs = 0;
  let downloadedBytes = 0;
  try {
    const acquired = await acquireAndStoreMediaBuffer({
      instanceName: media.instanceName,
      workspaceId: media.workspaceId,
      ownerId: media.ownerId,
      storageScope: media.remoteJidHash,
      scope: "direct",
      details,
      sourceMessage,
      messageKey: key,
      findReusable: async (hash) => {
        const [reusable] = await db
          .select()
          .from(menaWhatsAppDirectMessageMedia)
          .where(
            and(
              eq(menaWhatsAppDirectMessageMedia.workspaceId, media.workspaceId),
              eq(menaWhatsAppDirectMessageMedia.sha256, hash),
              eq(menaWhatsAppDirectMessageMedia.downloadStatus, "stored"),
              ne(menaWhatsAppDirectMessageMedia.id, media.id),
            ),
          )
          .limit(1);
        return reusable ? { ...reusable, hash } : null;
      },
    });

    const stored =
      acquired.kind === "reuse"
        ? {
            mimeType:
              acquired.reusable.mimeType ?? normalizeMimeType(details.mimeType),
            storageKey: acquired.reusable.storageKey,
            storagePath: acquired.reusable.storagePath,
            storageProvider: acquired.reusable.storageProvider ?? "local",
            thumbnailPath: acquired.reusable.thumbnailPath,
            sha256: acquired.reusable.hash,
            fileName: details.fileName ?? acquired.reusable.fileName,
            sizeBytes: details.sizeBytes ?? acquired.reusable.sizeBytes,
          }
        : {
            mimeType: acquired.mimeType,
            storageKey: acquired.storageKey,
            storagePath: acquired.storagePath,
            storageProvider: acquired.provider,
            thumbnailPath: acquired.thumbnailPath,
            sha256: acquired.hash,
            fileName: acquired.fileName,
            sizeBytes: acquired.sizeBytes,
          };
    if (acquired.kind === "downloaded") {
      downloadMs = acquired.downloadMs;
      uploadMs = acquired.uploadMs;
      downloadedBytes = acquired.bytes;
    }
    const [storedRow] = await db
      .update(menaWhatsAppDirectMessageMedia)
      .set({
        ...stored,
        downloadStatus: "stored",
        errorCode: null,
        lastError: null,
        nextAttemptAt: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          identity,
          eq(
            menaWhatsAppDirectMessageMedia.downloadAttempts,
            attempt.downloadAttempts,
          ),
        ),
      )
      .returning({ id: menaWhatsAppDirectMessageMedia.id });
    if (!storedRow) {
      // The claim lease expired and another worker owns the row. Our file may
      // have landed, but we must not mark the newer attempt as settled.
      return "pending";
    }
    logger.info(
      {
        mediaId: media.id,
        providerMessageId: media.providerMessageId,
        mediaIndex: media.mediaIndex,
        bytes: downloadedBytes,
        downloadMs,
        uploadMs,
        totalMs: Math.round(performance.now() - startedAt),
      },
      "WhatsApp direct media stored",
    );
    return "stored";
  } catch (error) {
    const errorCode = mediaErrorCode(error);
    const failureReason = mediaDownloadFailureReason({
      messageAgeMs: messageAgeMs(media.createdAt, new Date()),
      errorCode,
    });
    const storageQuota = isStorageQuotaUploadError(failureReason);
    const retry =
      storageQuota ||
      (isRetryableMediaError(failureReason) &&
        attempt.downloadAttempts < attemptLimit);
    const retryAt = retry
      ? storageQuota
        ? mediaStorageQuotaRetryAt(new Date())
        : nextRetryAt(attempt.downloadAttempts, new Date())
      : null;
    const [settledRow] = await db
      .update(menaWhatsAppDirectMessageMedia)
      .set({
        downloadStatus: retry ? "pending" : "failed",
        errorCode: failureReason,
        lastError: failureReason,
        nextAttemptAt: retryAt,
        // Refund the attempt: the org quota refused the store, and a long
        // restriction must not exhaust this row's attempt limit.
        ...(storageQuota
          ? {
              downloadAttempts: sql`greatest(${menaWhatsAppDirectMessageMedia.downloadAttempts} - 1, 0)`,
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          identity,
          eq(
            menaWhatsAppDirectMessageMedia.downloadAttempts,
            attempt.downloadAttempts,
          ),
        ),
      )
      .returning({ id: menaWhatsAppDirectMessageMedia.id });
    if (!settledRow) return "pending";
    logger.error(
      {
        mediaId: media.id,
        providerMessageId: media.providerMessageId,
        mediaIndex: media.mediaIndex,
        attempt: attempt.downloadAttempts,
        retryAt: retryAt?.toISOString() ?? null,
        reason: failureReason,
        totalMs: Math.round(performance.now() - startedAt),
      },
      "WhatsApp direct media download attempt failed",
    );
    return retry ? "pending" : "failed";
  }
}

export async function retryWhatsAppMediaDownload(
  message: WhatsAppMessage,
): Promise<boolean> {
  assertWorkspaceContext(message.workspaceId);
  if (!message.groupId) throw new Error("WHATSAPP_GROUP_IDENTITY_REQUIRED");
  const [persistedMessage] = await db
    .select()
    .from(menaWhatsAppMessages)
    .where(
      and(
        eq(menaWhatsAppMessages.id, message.id),
        eq(menaWhatsAppMessages.workspaceId, message.workspaceId),
        eq(menaWhatsAppMessages.instanceName, message.instanceName),
        eq(menaWhatsAppMessages.groupId, message.groupId),
      ),
    )
    .limit(1);
  if (!persistedMessage || persistedMessage.messageStatus === "deleted")
    return false;

  const existingMedia = await db
    .select()
    .from(menaWhatsAppMessageMedia)
    .where(
      and(
        eq(menaWhatsAppMessageMedia.workspaceId, message.workspaceId),
        eq(menaWhatsAppMessageMedia.messageId, message.id),
      ),
    );
  let missingStoredFile = false;
  for (const media of existingMedia) {
    if (media.downloadStatus !== "stored") continue;
    if (!(await hasUsableFile(media.storagePath, media.storageProvider))) {
      const markedMissing = await runWithActiveParentMessageLock(
        message.workspaceId,
        message.id,
        async (tx) => {
          const [row] = await tx
            .update(menaWhatsAppMessageMedia)
            .set({
              downloadStatus: "failed",
              failureReason: "STORED_MEDIA_FILE_MISSING",
              lastError: "STORED_MEDIA_FILE_MISSING",
              nextAttemptAt: null,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(menaWhatsAppMessageMedia.workspaceId, message.workspaceId),
                eq(menaWhatsAppMessageMedia.id, media.id),
                eq(menaWhatsAppMessageMedia.downloadStatus, "stored"),
              ),
            )
            .returning({ id: menaWhatsAppMessageMedia.id });
          return row ?? null;
        },
      );
      if (markedMissing) {
        missingStoredFile = true;
      } else {
        const [parent] = await db
          .select({ messageStatus: menaWhatsAppMessages.messageStatus })
          .from(menaWhatsAppMessages)
          .where(
            and(
              eq(menaWhatsAppMessages.workspaceId, message.workspaceId),
              eq(menaWhatsAppMessages.id, message.id),
            ),
          )
          .limit(1);
        if (!parent || parent.messageStatus === "deleted") return false;
      }
    }
  }
  if (
    persistedMessage.mediaDownloadStatus === "not_required" &&
    existingMedia.length === 0
  )
    return true;
  if (
    persistedMessage.mediaDownloadStatus === "stored" &&
    !missingStoredFile &&
    existingMedia.length > 0 &&
    existingMedia.every((media) => media.downloadStatus === "stored") &&
    (!Array.isArray(persistedMessage.sourceMediaPayload) ||
      existingMedia.length >= persistedMessage.sourceMediaPayload.length)
  )
    return true;

  if (
    persistedMessage.mediaDownloadStatus === "not_required" &&
    existingMedia.length === 0 &&
    !persistedMessage.mediaAvailable
  )
    return true;

  const [connection] = await db
    .select({
      syncMessagesEnabled: menaWhatsAppConnections.syncMessagesEnabled,
      syncImagesEnabled: menaWhatsAppConnections.syncImagesEnabled,
      syncVideosEnabled: menaWhatsAppConnections.syncVideosEnabled,
    })
    .from(menaWhatsAppConnections)
    .where(
      and(
        eq(menaWhatsAppConnections.workspaceId, persistedMessage.workspaceId),
        eq(menaWhatsAppConnections.instanceName, persistedMessage.instanceName),
      ),
    )
    .limit(1);
  if (!connection) {
    await db
      .update(menaWhatsAppMessages)
      .set({
        mediaDownloadStatus: "failed",
        mediaDownloadError: "WHATSAPP_CONNECTION_NOT_FOUND",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(menaWhatsAppMessages.workspaceId, message.workspaceId),
          eq(menaWhatsAppMessages.id, message.id),
          ne(menaWhatsAppMessages.messageStatus, "deleted"),
        ),
      );
    return false;
  }
  if (
    !Array.isArray(persistedMessage.sourceMediaPayload) ||
    persistedMessage.sourceMediaPayload.length === 0
  ) {
    const reason = missingStoredFile
      ? "STORED_MEDIA_FILE_MISSING_SOURCE_UNAVAILABLE"
      : "MEDIA_SOURCE_PAYLOAD_UNAVAILABLE";
    await db
      .update(menaWhatsAppMessages)
      .set({
        mediaDownloadStatus: "failed",
        mediaDownloadError: reason,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(menaWhatsAppMessages.workspaceId, message.workspaceId),
          eq(menaWhatsAppMessages.id, message.id),
          ne(menaWhatsAppMessages.messageStatus, "deleted"),
        ),
      );
    return false;
  }

  const selected = filterWhatsAppMediaItems(
    persistedMessage.sourceMediaPayload,
    connection,
  );
  if (selected.length === 0) {
    const [transitioned] = await db
      .update(menaWhatsAppMessages)
      .set({
        mediaAvailable: false,
        mediaDownloadStatus: "not_required",
        mediaDownloadError: null,
        sourceMediaPayload: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(menaWhatsAppMessages.id, message.id),
          eq(menaWhatsAppMessages.workspaceId, message.workspaceId),
          eq(menaWhatsAppMessages.mediaDownloadStatus, "pending"),
          ne(menaWhatsAppMessages.messageStatus, "deleted"),
        ),
      )
      .returning({ id: menaWhatsAppMessages.id });
    if (!transitioned) return false;
    await requeueWhatsAppProductBundle(message.workspaceId, message.id);
    return true;
  }

  const outcomes: Array<"stored" | "pending" | "failed" | "not_required"> = [];
  for (const value of selected) {
    const entry = asRecord(value);
    if (!entry) {
      outcomes.push("failed");
      logger.error(
        {
          messageId: message.id,
          reason: "MEDIA_SOURCE_INVALID",
        },
        "WhatsApp media source entry is invalid",
      );
      continue;
    }
    outcomes.push(await storeMedia(persistedMessage, entry));
  }
  const status = outcomes.includes("pending")
    ? "pending"
    : outcomes.includes("failed")
      ? "failed"
      : outcomes.every((item) => item === "not_required")
        ? "not_required"
        : "stored";
  const error =
    status === "failed" ? "MEDIA_DOWNLOAD_FAILED_REQUIRES_REVIEW" : null;
  const [updated] = await db
    .update(menaWhatsAppMessages)
    .set({
      ...(status === "not_required" ? { mediaAvailable: false } : {}),
      mediaDownloadStatus: status,
      mediaDownloadError: error,
      sourceMediaPayload:
        status === "stored" || status === "not_required" ? null : selected,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(menaWhatsAppMessages.ownerId, message.ownerId),
        eq(menaWhatsAppMessages.workspaceId, message.workspaceId),
        eq(menaWhatsAppMessages.id, message.id),
        ne(menaWhatsAppMessages.messageStatus, "deleted"),
      ),
    )
    .returning({ id: menaWhatsAppMessages.id });
  return Boolean(updated) && status === "stored";
}

let directMediaDownloadWorkerRunning = false;

/**
 * Downloads attachments created by the direct-message webhook path. It is
 * intentionally part of the same worker tick as group media: no new worker,
 * config or cron is needed, and both queues share the same storage primitives.
 */
export async function processWhatsAppDirectMediaDownloadQueue(): Promise<number> {
  if (directMediaDownloadWorkerRunning) return 0;
  directMediaDownloadWorkerRunning = true;
  try {
    const now = new Date();
    const pending = await db
      .select()
      .from(menaWhatsAppDirectMessageMedia)
      .where(
        and(
          eq(menaWhatsAppDirectMessageMedia.downloadStatus, "pending"),
          or(
            isNull(menaWhatsAppDirectMessageMedia.nextAttemptAt),
            lte(menaWhatsAppDirectMessageMedia.nextAttemptAt, now),
          ),
        ),
      )
      .orderBy(asc(menaWhatsAppDirectMessageMedia.updatedAt))
      .limit(10);

    let completed = 0;
    for (let offset = 0; offset < pending.length; offset += 3) {
      const batch = pending.slice(offset, offset + 3);
      const outcomes = await Promise.all(
        batch.map(async (media) => {
          try {
            const result = await storeDirectMedia(media);
            return result === "stored";
          } catch (error) {
            logger.error(
              {
                mediaId: media.id,
                providerMessageId: media.providerMessageId,
                reason: mediaErrorCode(error),
              },
              "WhatsApp direct media queue item failed",
            );
            return false;
          }
        }),
      );
      completed += outcomes.filter(Boolean).length;
    }
    return completed;
  } finally {
    directMediaDownloadWorkerRunning = false;
  }
}

// Interleave three live starts and one oldest start. Deduplicate overlapping
// pages and backfill spare capacity without increasing peak concurrency.
export function prioritizeMediaBatch<
  T extends {
    id: string;
    messageTimestamp?: Date | string | null;
    createdAt?: Date | string | null;
    updatedAt?: Date | string | null;
  },
>(oldest: T[], live: T[]): T[] {
  const recent = live.slice(0, 18);
  const freshIds = new Set(recent.map((row) => row.id));
  const backlog = sortWhatsAppMediaByUrgency(
    oldest.filter((row) => !freshIds.has(row.id)),
  );
  const selected: T[] = [];
  for (let i = 0; i < recent.length; i += 3) {
    selected.push(...recent.slice(i, i + 3));
    const reserved = backlog.shift();
    if (reserved) selected.push(reserved);
  }
  return [...selected, ...backlog].slice(0, 24);
}

/**
 * One more bounded cycle for downloads that failed permanently on a
 * retryable reason (C4). The worker otherwise only ever selects `pending`
 * messages, so a media row that exhausted its attempts during an outage
 * stayed `failed` forever — and every extraction job waiting on it died with
 * `FAILED_MEDIA_UNRECOVERABLE`. Eligibility is `shouldReviveFailedMedia`:
 * retryable recorded reason, message still inside WhatsApp's serving window,
 * failure rested past the cooldown. A revival stamps `updated_at`, which is
 * what spaces the next revival of the same message.
 */
export async function reviveDueFailedGroupMedia(
  now = new Date(),
  limit = 24,
): Promise<number> {
  const cutoff = new Date(now.getTime() - FAILED_MEDIA_REVIVAL_COOLDOWN_MS);
  const windowStart = new Date(now.getTime() - MEDIA_UPSTREAM_EXPIRY_AGE_MS);
  const candidates = await db
    .select({
      id: menaWhatsAppMessages.id,
      workspaceId: menaWhatsAppMessages.workspaceId,
      messageTimestamp: menaWhatsAppMessages.messageTimestamp,
      mediaDownloadError: menaWhatsAppMessages.mediaDownloadError,
      updatedAt: menaWhatsAppMessages.updatedAt,
    })
    .from(menaWhatsAppMessages)
    .where(
      and(
        ne(menaWhatsAppMessages.messageStatus, "deleted"),
        eq(menaWhatsAppMessages.mediaAvailable, true),
        eq(menaWhatsAppMessages.mediaDownloadStatus, "failed"),
        isNotNull(menaWhatsAppMessages.groupId),
        isNotNull(menaWhatsAppMessages.sourceMediaPayload),
        lt(menaWhatsAppMessages.updatedAt, cutoff),
        or(
          isNull(menaWhatsAppMessages.messageTimestamp),
          gte(menaWhatsAppMessages.messageTimestamp, windowStart),
        ),
      ),
    )
    .orderBy(asc(menaWhatsAppMessages.updatedAt), asc(menaWhatsAppMessages.id))
    .limit(limit * 2);
  let revived = 0;
  for (const message of candidates) {
    if (revived >= limit) break;
    const rows = await db
      .select({
        downloadStatus: menaWhatsAppMessageMedia.downloadStatus,
        failureReason: menaWhatsAppMessageMedia.failureReason,
        lastError: menaWhatsAppMessageMedia.lastError,
      })
      .from(menaWhatsAppMessageMedia)
      .where(
        and(
          eq(menaWhatsAppMessageMedia.workspaceId, message.workspaceId),
          eq(menaWhatsAppMessageMedia.messageId, message.id),
          eq(menaWhatsAppMessageMedia.downloadStatus, "failed"),
        ),
      );
    const retryable =
      rows.some((row) =>
        isRetryableMediaError(row.failureReason ?? row.lastError ?? ""),
      ) || isRetryableMediaError(message.mediaDownloadError ?? "");
    if (
      !retryable ||
      !shouldReviveFailedMedia({
        retryable,
        messageAgeMs: messageAgeMs(message.messageTimestamp, now),
        failedForMs: now.getTime() - message.updatedAt.getTime(),
      })
    ) {
      continue;
    }
    await db
      .update(menaWhatsAppMessageMedia)
      .set({
        downloadStatus: "pending",
        downloadAttempts: 0,
        failureReason: null,
        nextAttemptAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(menaWhatsAppMessageMedia.workspaceId, message.workspaceId),
          eq(menaWhatsAppMessageMedia.messageId, message.id),
          eq(menaWhatsAppMessageMedia.downloadStatus, "failed"),
        ),
      );
    const [updated] = await db
      .update(menaWhatsAppMessages)
      .set({
        mediaDownloadStatus: "pending",
        mediaDownloadError: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(menaWhatsAppMessages.id, message.id),
          eq(menaWhatsAppMessages.workspaceId, message.workspaceId),
          eq(menaWhatsAppMessages.mediaDownloadStatus, "failed"),
        ),
      )
      .returning({ id: menaWhatsAppMessages.id });
    if (updated) {
      revived += 1;
      logger.info(
        { workspaceId: message.workspaceId, messageId: message.id },
        "Revived failed WhatsApp media download for another cycle",
      );
    }
  }
  return revived;
}

export async function selectDueGroupMedia(now = new Date()) {
  const eligible = and(
    ne(menaWhatsAppMessages.messageStatus, "deleted"),
    eq(menaWhatsAppMessages.mediaAvailable, true),
    eq(menaWhatsAppMessages.mediaDownloadStatus, "pending"),
    isNotNull(menaWhatsAppMessages.groupId),
    isNotNull(menaWhatsAppMessages.sourceMediaPayload),
    notExists(
      db
        .select({ id: menaWhatsAppMessageMedia.id })
        .from(menaWhatsAppMessageMedia)
        .where(
          and(
            eq(
              menaWhatsAppMessageMedia.workspaceId,
              menaWhatsAppMessages.workspaceId,
            ),
            eq(menaWhatsAppMessageMedia.messageId, menaWhatsAppMessages.id),
            isNotNull(menaWhatsAppMessageMedia.nextAttemptAt),
            gt(menaWhatsAppMessageMedia.nextAttemptAt, now),
          ),
        ),
    ),
  );
  const oldest = await db
    .select()
    .from(menaWhatsAppMessages)
    .where(eligible)
    .orderBy(
      asc(menaWhatsAppMessages.messageTimestamp),
      asc(menaWhatsAppMessages.updatedAt),
      asc(menaWhatsAppMessages.id),
    )
    .limit(24);
  // Only a full page can hide a live offer behind a history import. Reuse
  // the lease filter for both lanes; never reset an attachment's attempt.
  const cutoff = new Date(now.getTime() - 600_000);
  const live =
    oldest.length < 24
      ? []
      : await db
          .select()
          .from(menaWhatsAppMessages)
          .where(
            and(
              eligible,
              eq(menaWhatsAppMessages.source, "webhook"),
              gt(menaWhatsAppMessages.createdAt, cutoff),
              or(
                isNull(menaWhatsAppMessages.messageTimestamp),
                gt(menaWhatsAppMessages.messageTimestamp, cutoff),
              ),
            ),
          )
          .orderBy(
            sql`case when coalesce(nullif(trim(${menaWhatsAppMessages.caption}),''),nullif(trim(${menaWhatsAppMessages.textBody}),'')) is not null then 0
        when ${menaWhatsAppMessages.mediaGroupId} is not null then 1 else 2 end`,
            asc(menaWhatsAppMessages.createdAt),
            asc(menaWhatsAppMessages.id),
          )
          .limit(18);
  const messages = prioritizeMediaBatch(oldest, live);

  return {
    messages,
    livePriority: live.length,
    oldestPendingMs: Math.max(
      0,
      now.getTime() - (oldest[0]?.updatedAt?.getTime() ?? now.getTime()),
    ),
  };
}

let mediaDownloadWorkerRunning = false;

export async function processWhatsAppMediaDownloadQueue(): Promise<number> {
  if (mediaDownloadWorkerRunning) return 0;
  mediaDownloadWorkerRunning = true;
  const startedAt = performance.now();

  try {
    // Failed-but-retryable downloads earn one more bounded cycle before the
    // pending selection runs; a revival failure must never block the queue.
    try {
      await reviveDueFailedGroupMedia();
    } catch (error) {
      logger.warn({ error }, "WHATSAPP_MEDIA_REVIVAL_FAILED");
    }
    const { messages, livePriority, oldestPendingMs } =
      await selectDueGroupMedia();

    let completed = 0;
    // Refill each of the three slots immediately: one slow object should
    // not block the other two. Keep the same peak storage/network pressure.
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(3, messages.length) }, async () => {
        while (next < messages.length) {
          const message = messages[next++]!;
          try {
            if (await retryWhatsAppMediaDownload(message)) completed++;
          } catch (error) {
            logger.error(
              { messageId: message.id, reason: mediaErrorCode(error) },
              "WhatsApp media queue item failed",
            );
          }
        }
      }),
    );

    const directCompleted = await processWhatsAppDirectMediaDownloadQueue();
    completed += directCompleted;

    if (messages.length > 0 || directCompleted > 0) {
      logger.info(
        {
          selected: messages.length,
          livePriority,
          oldestPendingMs,
          completed,
          directCompleted,
          totalMs: Math.round(performance.now() - startedAt),
        },
        "WhatsApp media queue batch completed",
      );
    }
    return completed;
  } finally {
    mediaDownloadWorkerRunning = false;
  }
}

let thumbnailWorkerRunning = false;

type ThumbnailCandidate = {
  id: string;
  workspaceId: string;
  storagePath: string | null;
  storageProvider: string | null;
  mimeType: string | null;
  attempts: number;
};

async function buildMediaThumbnail(
  candidate: ThumbnailCandidate,
): Promise<string> {
  if (!candidate.mimeType || !candidate.storagePath) {
    throw new Error("MEDIA_SOURCE_UNAVAILABLE");
  }
  const original =
    candidate.storageProvider === "supabase" ||
    candidate.storageProvider === "r2"
      ? await readMediaObject(candidate.storagePath)
      : await readLocalMedia(candidate.storagePath);
  const thumbnail = await createMediaThumbnail(original);
  let thumbnailPath = thumbnailObjectPath(candidate.storagePath);
  if (
    candidate.storageProvider === "supabase" ||
    candidate.storageProvider === "r2"
  ) {
    await storeMediaObject(thumbnailPath, thumbnail, "image/webp");
  } else {
    thumbnailPath = path.join(
      path.dirname(candidate.storagePath),
      path.basename(thumbnailPath),
    );
    await mkdir(path.dirname(thumbnailPath), { recursive: true });
    await writeFile(thumbnailPath, thumbnail);
  }
  return thumbnailPath;
}

const thumbnailDuePredicate = sql`(
  download_status = 'stored'
  AND mime_type LIKE 'image/%'
  AND mime_type NOT LIKE '%svg%'
  AND thumbnail_path IS NULL
  AND thumbnail_attempts < ${THUMBNAIL_MAX_ATTEMPTS}
  AND (thumbnail_next_attempt_at IS NULL OR thumbnail_next_attempt_at <= now())
  AND (thumbnail_lease_expires_at IS NULL OR thumbnail_lease_expires_at <= now())
)`;

async function claimThumbnailBatch(
  tableName:
    "mena_whatsapp_message_media" | "mena_whatsapp_direct_message_media",
  limit = 5,
): Promise<ThumbnailCandidate[]> {
  // Short transaction: lock + lease + increment attempts, then release the DB
  // transaction BEFORE reading storage or running sharp. Other replicas skip
  // leased rows until `thumbnail_lease_expires_at`.
  return db.transaction(async (tx) => {
    const result = await tx.execute(sql`
      WITH candidates AS (
        SELECT id
        FROM ${sql.identifier(tableName)}
        WHERE ${thumbnailDuePredicate}
        ORDER BY updated_at ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE ${sql.identifier(tableName)} AS m
      SET
        thumbnail_attempts = m.thumbnail_attempts + 1,
        thumbnail_lease_expires_at = now() + ${THUMBNAIL_LEASE_MS} * interval '1 millisecond',
        updated_at = now()
      FROM candidates
      WHERE m.id = candidates.id
      RETURNING m.id, m.workspace_id, m.storage_path, m.storage_provider, m.mime_type, m.thumbnail_attempts
    `);
    const rows =
      (result as unknown as { rows?: Record<string, unknown>[] }).rows ?? [];
    return rows.map((row) => ({
      id: String(row.id),
      workspaceId: String(row.workspace_id),
      storagePath: (row.storage_path as string | null) ?? null,
      storageProvider: (row.storage_provider as string | null) ?? null,
      mimeType: (row.mime_type as string | null) ?? null,
      attempts: Number(row.thumbnail_attempts ?? 1),
    }));
  });
}

async function runThumbnailClaim(
  table:
    typeof menaWhatsAppMessageMedia | typeof menaWhatsAppDirectMessageMedia,
  media: ThumbnailCandidate,
  label: string,
): Promise<boolean> {
  const owned = and(
    eq(table.id, media.id),
    eq(table.workspaceId, media.workspaceId),
    isNull(table.thumbnailPath),
  );
  try {
    const thumbnailPath = await buildMediaThumbnail(media);
    await db
      .update(table)
      .set({
        thumbnailPath,
        thumbnailError: null,
        thumbnailNextAttemptAt: null,
        thumbnailLeaseExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(owned);
    return true;
  } catch (error) {
    const code = thumbnailErrorCode(error);
    const next = thumbnailNextState({ attempts: media.attempts, error });
    logger[next.done ? "error" : "warn"](
      {
        mediaId: media.id,
        workspaceId: media.workspaceId,
        attempts: media.attempts,
        error: code,
        willRetry: !next.done,
      },
      label,
    );
    await db
      .update(table)
      .set({
        thumbnailPath: next.thumbnailPath,
        thumbnailError: code,
        thumbnailNextAttemptAt: next.nextAttemptAt,
        thumbnailLeaseExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(owned);
    return false;
  }
}

export async function processWhatsAppMediaThumbnailQueue(): Promise<number> {
  if (thumbnailWorkerRunning) return 0;
  thumbnailWorkerRunning = true;

  try {
    const [groupPending, directPending] = await Promise.all([
      claimThumbnailBatch("mena_whatsapp_message_media"),
      claimThumbnailBatch("mena_whatsapp_direct_message_media"),
    ]);

    let completed = 0;
    for (const media of groupPending) {
      if (
        await runThumbnailClaim(
          menaWhatsAppMessageMedia,
          media,
          "WhatsApp thumbnail job failed",
        )
      )
        completed += 1;
    }
    for (const media of directPending) {
      if (
        await runThumbnailClaim(
          menaWhatsAppDirectMessageMedia,
          media,
          "WhatsApp direct thumbnail job failed",
        )
      )
        completed += 1;
    }
    return completed;
  } finally {
    thumbnailWorkerRunning = false;
  }
}

async function readLocalMedia(storagePath: string): Promise<Buffer> {
  const resolved = path.resolve(storagePath);
  if (!resolved.startsWith(`${MEDIA_ROOT}${path.sep}`)) {
    throw new Error("INVALID_MEDIA_STORAGE_PATH");
  }
  return readFile(resolved);
}
