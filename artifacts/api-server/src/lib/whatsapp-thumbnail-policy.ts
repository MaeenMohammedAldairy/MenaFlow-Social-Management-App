/**
 * Thumbnail queue retry & classification rules (Finding 6).
 * Pure so transient vs permanent failure handling is unit-testable.
 */

export const THUMBNAIL_MAX_ATTEMPTS = 3;
export const THUMBNAIL_LEASE_MS = 90_000;

/** Terminal failure codes: retrying cannot turn a missing/corrupt image into a thumbnail. */
const PERMANENT_THUMBNAIL_CODES = new Set([
  "MEDIA_SOURCE_UNAVAILABLE",
  "ENOENT",
  "INVALID_MEDIA_STORAGE_PATH",
  "SUPABASE_STORAGE_CONFIGURATION_REQUIRED",
  "SUPABASE_STORAGE_CONFIGURATION_INCOMPLETE",
  "SUPABASE_STORAGE_CONFIGURATION_INVALID",
  "MEDIA_THUMBNAIL_DECODE_FAILED",
]);

export function thumbnailErrorCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "ENOENT") return "ENOENT";
  const name = (error as { name?: unknown } | null)?.name;
  if (name === "TimeoutError" || name === "AbortError") return "THUMBNAIL_TIMEOUT";
  if (error instanceof TypeError) return "THUMBNAIL_NETWORK_ERROR";
  const message = error instanceof Error ? error.message : String(error ?? "UNKNOWN");
  if (/Input buffer|unsupported image format|Vips|corrupt|bad seek|heif:|pngload|jpegload|webpload/i.test(message)) {
    return "MEDIA_THUMBNAIL_DECODE_FAILED";
  }
  const httpMatch = message.match(/^SUPABASE_STORAGE_(?:READ|UPLOAD)_HTTP_(\d{3})$/);
  if (httpMatch) return `SUPABASE_HTTP_${httpMatch[1]}`;
  if (PERMANENT_THUMBNAIL_CODES.has(message)) return message;
  return message.slice(0, 80) || "THUMBNAIL_UNKNOWN_ERROR";
}

export function isRetryableThumbnailError(error: unknown): boolean {
  const code = thumbnailErrorCode(error);
  if (PERMANENT_THUMBNAIL_CODES.has(code)) return false;
  const httpMatch = code.match(/^SUPABASE_HTTP_(\d{3})$/);
  if (httpMatch) {
    const status = Number(httpMatch[1]);
    return status === 408 || status === 429 || status >= 500;
  }
  return (
    code === "THUMBNAIL_TIMEOUT" ||
    code === "THUMBNAIL_NETWORK_ERROR" ||
    code.startsWith("ECONN") ||
    code.startsWith("ETIMEDOUT") ||
    code.startsWith("EAI_AGAIN") ||
    code === "EMFILE" ||
    code === "ENOMEM" ||
    code === "THUMBNAIL_UNKNOWN_ERROR"
  );
}

/** Backoff after attempt 1, 2: 30s, 5m. */
export function thumbnailRetryDelayMs(attempts: number): number {
  return attempts <= 1 ? 30_000 : 5 * 60_000;
}

export function thumbnailNextState(input: {
  attempts: number;
  error: unknown;
  now?: Date;
}):
  | { done: true; thumbnailPath: "failed"; nextAttemptAt: null }
  | { done: false; thumbnailPath: null; nextAttemptAt: Date } {
  const retry =
    input.attempts < THUMBNAIL_MAX_ATTEMPTS &&
    isRetryableThumbnailError(input.error);
  if (!retry) {
    return { done: true, thumbnailPath: "failed", nextAttemptAt: null };
  }
  const now = input.now ?? new Date();
  return {
    done: false,
    thumbnailPath: null,
    nextAttemptAt: new Date(now.getTime() + thumbnailRetryDelayMs(input.attempts)),
  };
}
