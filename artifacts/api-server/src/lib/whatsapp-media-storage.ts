import { rm } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import sharp from "sharp";

const DEFAULT_BUCKET = "whatsapp-media";
const MAX_THUMBNAIL_EDGE = 640;

/**
 * Ceiling on decoded pixels for any inbound media buffer (≈5000×5000).
 *
 * sharp's own default is 268402689 and this file used 100_000_000 — far above
 * anything a phone camera or a WhatsApp attachment produces, which makes a
 * small crafted file expand into a very large allocation before the resize
 * happens (a decompression bomb). Real inputs are well under this cap: the
 * thumbnail target is 640px and Instagram publishing resizes to the platform's
 * own limits, so legitimate media is unaffected while the worst-case decode
 * cost is bounded.
 */
const MAX_MEDIA_INPUT_PIXELS = 25_000_000;

type SupabaseStorageConfig = {
  baseUrl: string;
  serviceRoleKey: string;
  bucket: string;
};

function storageConfig(): SupabaseStorageConfig | null {
  const baseUrl = process.env.SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const bucket = process.env.SUPABASE_STORAGE_BUCKET?.trim() || DEFAULT_BUCKET;
  if (!baseUrl && !serviceRoleKey) return null;
  if (!baseUrl || !serviceRoleKey) {
    throw new Error("SUPABASE_STORAGE_CONFIGURATION_INCOMPLETE");
  }
  const parsed = new URL(baseUrl);
  if (parsed.username || parsed.password || !/^[A-Za-z0-9._-]+$/.test(bucket)) {
    throw new Error("SUPABASE_STORAGE_CONFIGURATION_INVALID");
  }
  if (parsed.protocol !== "https:" && process.env.NODE_ENV !== "development") {
    throw new Error("SUPABASE_STORAGE_REQUIRES_HTTPS");
  }
  return { baseUrl: parsed.origin, serviceRoleKey, bucket };
}

/**
 * Whether Supabase Storage is configured well enough to hold media.
 *
 * Publishes the same decision `storeMediaObject` makes internally, so startup
 * validation can refuse to boot a production process that would otherwise accept
 * traffic and then fail the first upload — with the local-disk fallback disabled
 * at request time, that failure looked to a merchant like a broken image and to
 * an operator like nothing at all (BUG-009).
 */
export function mediaStorageConfigurationStatus():
  | { configured: true }
  | { configured: false; reason: "missing" | "incomplete" | "invalid" | "insecure" } {
  const baseUrl = process.env.SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const bucket = process.env.SUPABASE_STORAGE_BUCKET?.trim() || DEFAULT_BUCKET;
  if (!baseUrl && !serviceRoleKey) return { configured: false, reason: "missing" };
  if (!baseUrl || !serviceRoleKey) return { configured: false, reason: "incomplete" };
  try {
    const parsed = new URL(baseUrl);
    if (parsed.username || parsed.password || !/^[A-Za-z0-9._-]+$/.test(bucket)) {
      return { configured: false, reason: "invalid" };
    }
    if (parsed.protocol !== "https:") return { configured: false, reason: "insecure" };
  } catch {
    return { configured: false, reason: "invalid" };
  }
  return { configured: true };
}

export function resolveWhatsAppMediaStorageRoot(): string {
  const configured = process.env.WHATSAPP_MEDIA_STORAGE_DIR?.trim();
  if (configured) return path.resolve(configured);

  const cwd = process.cwd();
  if (path.basename(cwd) === "api-server" || cwd.endsWith(path.join("artifacts", "api-server"))) {
    return path.resolve(cwd, "storage", "whatsapp");
  }
  return path.resolve(cwd, "artifacts", "api-server", "storage", "whatsapp");
}

export function assertMediaObjectPath(objectPath: string): void {
  if (
    !objectPath ||
    objectPath.startsWith("/") ||
    objectPath.split("/").some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new Error("INVALID_MEDIA_OBJECT_PATH");
  }
}

function objectUrl(config: SupabaseStorageConfig, objectPath: string): string {
  assertMediaObjectPath(objectPath);
  const encodedPath = objectPath.split("/").map(encodeURIComponent).join("/");
  return `${config.baseUrl}/storage/v1/object/${encodeURIComponent(config.bucket)}/${encodedPath}`;
}

function storageHeaders(config: SupabaseStorageConfig, contentType?: string) {
  return {
    apikey: config.serviceRoleKey,
    Authorization: `Bearer ${config.serviceRoleKey}`,
    ...(contentType ? { "Content-Type": contentType } : {}),
  };
}

export async function storeMediaObject(
  objectPath: string,
  buffer: Buffer,
  contentType: string,
): Promise<"supabase" | "local"> {
  assertMediaObjectPath(objectPath);
  const config = storageConfig();
  if (!config) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("SUPABASE_STORAGE_CONFIGURATION_REQUIRED");
    }
    return "local";
  }

  const response = await fetch(objectUrl(config, objectPath), {
    method: "POST",
    headers: {
      ...storageHeaders(config, contentType),
      "x-upsert": "true",
      "cache-control": "31536000",
    },
    body: buffer,
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) {
    throw new Error(`SUPABASE_STORAGE_UPLOAD_HTTP_${response.status}`);
  }
  return "supabase";
}

function signedObjectUrl(config: SupabaseStorageConfig, objectPath: string): string {
  assertMediaObjectPath(objectPath);
  const encodedPath = objectPath.split("/").map(encodeURIComponent).join("/");
  return `${config.baseUrl}/storage/v1/object/sign/${encodeURIComponent(config.bucket)}/${encodedPath}`;
}

const SIGNED_URL_CACHE_MAX_ENTRIES = 5_000;
const signedUrlCache = new Map<string, { url: string; expiresAtMs: number }>();

/**
 * Generates a Supabase Storage signed URL for direct client delivery (302
 * redirect), caching it in-process for half its lifetime so repeated requests
 * skip the signing round-trip while guaranteeing plenty of remaining TTL.
 */
export async function createSignedMediaUrl(
  objectPath: string,
  expiresInSeconds = 3600,
  signal?: AbortSignal,
): Promise<string> {
  assertMediaObjectPath(objectPath);
  const config = storageConfig();
  if (!config) throw new Error("SUPABASE_STORAGE_CONFIGURATION_REQUIRED");

  const safeExpiresIn = Math.max(60, Math.trunc(expiresInSeconds));
  const cacheKey = `${config.baseUrl}:${config.bucket}:${safeExpiresIn}:${objectPath}`;
  const now = Date.now();
  const cached = signedUrlCache.get(cacheKey);
  if (cached && cached.expiresAtMs > now) {
    return cached.url;
  }

  const deadline = AbortSignal.timeout(10_000);
  const response = await fetch(signedObjectUrl(config, objectPath), {
    method: "POST",
    headers: storageHeaders(config, "application/json"),
    body: JSON.stringify({ expiresIn: safeExpiresIn }),
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  if (response.status === 404 || response.status === 400) {
    throw new Error(`SUPABASE_STORAGE_READ_HTTP_${response.status}`);
  }
  if (!response.ok) {
    throw new Error(`SUPABASE_STORAGE_SIGN_HTTP_${response.status}`);
  }
  const payload = (await response.json()) as {
    signedURL?: unknown;
    signedUrl?: unknown;
  };
  const rawSigned =
    typeof payload.signedURL === "string"
      ? payload.signedURL
      : typeof payload.signedUrl === "string"
        ? payload.signedUrl
        : "";
  if (!rawSigned) {
    throw new Error("SUPABASE_STORAGE_SIGN_RESPONSE_INVALID");
  }

  let resolvedUrl: string;
  if (rawSigned.startsWith("/storage/v1/")) {
    resolvedUrl = `${config.baseUrl}${rawSigned}`;
  } else if (rawSigned.startsWith("/")) {
    resolvedUrl = `${config.baseUrl}/storage/v1${rawSigned}`;
  } else {
    const parsed = new URL(rawSigned);
    if (parsed.origin !== config.baseUrl) {
      throw new Error("SUPABASE_STORAGE_SIGN_ORIGIN_MISMATCH");
    }
    resolvedUrl = parsed.toString();
  }

  // Half the signed lifetime, capped at 12h: a 24h thumbnail signature stays
  // cached for 12h instead of re-signing every 30 minutes.
  const cacheTtlMs = Math.min(Math.floor(safeExpiresIn / 2), 43_200) * 1000;
  if (signedUrlCache.size >= SIGNED_URL_CACHE_MAX_ENTRIES) {
    const oldestKey = signedUrlCache.keys().next().value;
    if (oldestKey !== undefined) signedUrlCache.delete(oldestKey);
  }
  signedUrlCache.set(cacheKey, {
    url: resolvedUrl,
    expiresAtMs: now + cacheTtlMs,
  });
  return resolvedUrl;
}

export const MAX_READ_MEDIA_BYTES = 25 * 1024 * 1024;

export async function readMediaObject(
  objectPath: string,
  signal?: AbortSignal,
  maxBytes: number = MAX_READ_MEDIA_BYTES,
): Promise<Buffer> {
  const { stream, contentLength } = await streamMediaObject(
    objectPath,
    undefined,
    signal,
  );
  const declared = contentLength ? Number(contentLength) : NaN;
  if (Number.isFinite(declared) && declared > maxBytes) {
    stream.destroy();
    throw new Error("MEDIA_OBJECT_TOO_LARGE");
  }
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      stream.destroy();
      throw new Error("MEDIA_OBJECT_TOO_LARGE");
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export async function streamMediaObject(
  objectPath: string,
  range?: string,
  signal?: AbortSignal,
): Promise<{ stream: Readable; contentLength: string | null; contentRange?: string | null; unsatisfied?: boolean }> {
  const config = storageConfig();
  if (!config) throw new Error("SUPABASE_STORAGE_CONFIGURATION_REQUIRED");
  const deadline = AbortSignal.timeout(120_000);
  const response = await fetch(objectUrl(config, objectPath), {
    headers: { ...storageHeaders(config), ...(range ? { Range: range } : {}) },
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  if (range && response.status === 416) {
    await response.body?.cancel();
    return {
      stream: Readable.from([]),
      contentLength: "0",
      contentRange: response.headers.get("content-range"),
      unsatisfied: true,
    };
  }
  if (!response.ok) {
    throw new Error(`SUPABASE_STORAGE_READ_HTTP_${response.status}`);
  }
  if (!response.body) throw new Error("SUPABASE_STORAGE_RESPONSE_BODY_MISSING");
  return {
    stream: Readable.fromWeb(response.body),
    contentRange: response.status === 206 ? response.headers.get("content-range") : null,
    contentLength: response.headers.get("content-length"),
  };
}

export async function hasMediaObject(objectPath: string): Promise<boolean> {
  const config = storageConfig();
  if (!config) throw new Error("SUPABASE_STORAGE_CONFIGURATION_REQUIRED");
  const response = await fetch(objectUrl(config, objectPath), {
    method: "HEAD",
    headers: storageHeaders(config),
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 404) return false;
  if (!response.ok) {
    throw new Error(`SUPABASE_STORAGE_CHECK_HTTP_${response.status}`);
  }
  return true;
}

export async function createMediaThumbnail(buffer: Buffer): Promise<Buffer> {
  return sharp(buffer, { failOn: "error", limitInputPixels: MAX_MEDIA_INPUT_PIXELS })
    .rotate()
    .resize({
      width: MAX_THUMBNAIL_EDGE,
      height: MAX_THUMBNAIL_EDGE,
      fit: "inside",
      withoutEnlargement: true,
    })
    .webp({ quality: 76, effort: 3 })
    .toBuffer();
}

export async function createMediaJpeg(buffer: Buffer): Promise<Buffer> {
  const options = { failOn: "error" as const, limitInputPixels: MAX_MEDIA_INPUT_PIXELS };
  const metadata = await sharp(buffer, options).metadata();
  if (!metadata.width || !metadata.height) throw new Error("MEDIA_DIMENSIONS_UNAVAILABLE");
  const rotated = metadata.orientation && metadata.orientation >= 5 && metadata.orientation <= 8;
  const width = rotated ? metadata.height : metadata.width;
  const height = rotated ? metadata.width : metadata.height;
  // Bound the padded canvas even for extreme panoramas. Never enlarge the source.
  const scale = Math.min(1, 4096 / Math.max(width, height));
  const scaledWidth = Math.max(1, Math.round(width * scale));
  const scaledHeight = Math.max(1, Math.round(height * scale));
  // Leave a small margin inside Instagram's 4:5–1.91:1 range for rounding.
  const canvasWidth = Math.max(scaledWidth, Math.ceil(scaledHeight * 0.81));
  const canvasHeight = Math.max(scaledHeight, Math.ceil(scaledWidth / 1.9));
  return sharp(buffer, options)
    .rotate()
    .resize(canvasWidth, canvasHeight, { fit: "contain", background: "#ffffff", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 90 })
    .toBuffer();
}

export function thumbnailObjectPath(objectPath: string): string {
  const extension = path.posix.extname(objectPath);
  const base = extension ? objectPath.slice(0, -extension.length) : objectPath;
  return `${base}.thumb.webp`;
}

export function instagramJpegObjectPath(objectPath: string): string {
  const extension = path.posix.extname(objectPath);
  const base = extension ? objectPath.slice(0, -extension.length) : objectPath;
  return `${base}.ig.jpg`;
}

/**
 * Deletes ONE exact Supabase object (content-addressed media or thumbnail).
 * Missing objects (404/400) are treated as already gone so retention is
 * idempotent. Never deletes by prefix: sibling messages can share a hash.
 */
export async function deleteMediaObject(objectPath: string): Promise<void> {
  assertMediaObjectPath(objectPath);
  const config = storageConfig();
  if (!config) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("SUPABASE_STORAGE_CONFIGURATION_REQUIRED");
    }
    const root = resolveWhatsAppMediaStorageRoot();
    const resolved = path.resolve(root, objectPath);
    if (!resolved.startsWith(`${root}${path.sep}`)) {
      throw new Error("INVALID_MEDIA_DELETE_PREFIX");
    }
    await rm(resolved, { force: true });
    return;
  }
  const response = await fetch(objectUrl(config, objectPath), {
    method: "DELETE",
    headers: storageHeaders(config),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok && response.status !== 404 && response.status !== 400) {
    throw new Error(`SUPABASE_STORAGE_DELETE_HTTP_${response.status}`);
  }
}

/**
 * Bulk-deletes every stored object under the given prefixes (workspace
 * teardown, §3.4). Mirrors `storeMediaObject`'s provider selection: Supabase
 * Storage's bulk delete endpoint when configured, the local disk root
 * otherwise (development).
 *
 * Prefixes are validated hard — an empty or root prefix would erase the whole
 * bucket, and traversal segments would escape the local root. A missing local
 * directory is not an error (idempotent teardown); a failing Supabase call is
 * (the deletion worker retries rather than dropping rows while media lives).
 */
export async function deleteMediaObjectsByPrefixes(
  prefixes: string[],
): Promise<"supabase" | "local"> {
  // Trailing slashes are normalized away: both providers treat a prefix as a
  // folder path, and an empty trailing segment would fail validation.
  const cleaned = prefixes
    .map((prefix) => prefix.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  if (cleaned.length === 0) throw new Error("EMPTY_MEDIA_DELETE_PREFIXES");
  for (const prefix of cleaned) {
    if (
      prefix.startsWith("/") ||
      prefix.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
    ) {
      throw new Error("INVALID_MEDIA_DELETE_PREFIX");
    }
  }

  const config = storageConfig();
  if (!config) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("SUPABASE_STORAGE_CONFIGURATION_REQUIRED");
    }
    const root = resolveWhatsAppMediaStorageRoot();
    for (const prefix of cleaned) {
      const resolved = path.resolve(root, prefix);
      if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
        throw new Error("INVALID_MEDIA_DELETE_PREFIX");
      }
      await rm(resolved, { recursive: true, force: true });
    }
    return "local";
  }

  const response = await fetch(
    `${config.baseUrl}/storage/v1/object/${encodeURIComponent(config.bucket)}`,
    {
      method: "DELETE",
      headers: storageHeaders(config, "application/json"),
      body: JSON.stringify({ prefixes: cleaned }),
      signal: AbortSignal.timeout(120_000),
    },
  );
  if (!response.ok) {
    throw new Error(`SUPABASE_STORAGE_DELETE_HTTP_${response.status}`);
  }
  return "supabase";
}
