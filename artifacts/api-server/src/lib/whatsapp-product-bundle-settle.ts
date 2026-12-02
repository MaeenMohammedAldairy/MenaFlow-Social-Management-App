/**
 * whatsapp-product-bundle-settle.ts
 *
 * Pure policy controlling when newly-arrived WhatsApp product messages become
 * eligible for AI extraction.
 *
 * Merchants rarely publish an offer in one message: they send a formatted text
 * description and follow it 1–3 minutes later with an album of product photos
 * (or vice versa). Extracting the text immediately upon arrival forces a second
 * AI call once the album lands—or worse, leaves the text extracted without any
 * photos while the album is extracted alone as a separate broken card.
 *
 * Waiting a short settle window on single-half automatic messages lets the
 * companion half arrive, download, and auto-link into one bundle so the AI runs
 * once over the complete offer. Explicit manual requests and messages that
 * already contain both text and media bypass the wait immediately.
 */

import { isConfirmedWhatsAppMediaGroupSource } from "./whatsapp-album-relations.ts";

/** Default settle window (3 minutes) for single-half automatic messages. */
export const DEFAULT_PRODUCT_BUNDLE_SETTLE_MS = 180_000;

/** Upper cap so a misconfigured env variable cannot stall the queue for hours. */
export const MAX_PRODUCT_BUNDLE_SETTLE_MS = 10 * 60_000;

export function resolveProductBundleSettleMs(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.PRODUCT_EXTRACTION_BUNDLE_SETTLE_MS?.trim();
  if (!raw) return DEFAULT_PRODUCT_BUNDLE_SETTLE_MS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_PRODUCT_BUNDLE_SETTLE_MS;
  }
  return Math.min(MAX_PRODUCT_BUNDLE_SETTLE_MS, parsed);
}

/**
 * True when a row is a bare WhatsApp album container (`albumMessage`) carrying
 * neither text nor downloadable media. Container rows provide album metadata
 * only; they must never break a product run or be queued as standalone
 * extraction jobs.
 */
export function isEmptyWhatsAppAlbumContainer(message: {
  textBody?: string | null;
  caption?: string | null;
  mediaAvailable?: boolean | null;
  mediaCount?: number | null;
  mediaGroupId?: string | null;
  mediaGroupSource?: string | null;
}): boolean {
  const hasText = Boolean(message.textBody?.trim() || message.caption?.trim());
  const hasMedia = Boolean(message.mediaAvailable) || (message.mediaCount ?? 0) > 0;
  return (
    !hasText &&
    !hasMedia &&
    Boolean(message.mediaGroupId) &&
    isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource)
  );
}

/**
 * Computes `nextRunAt` when queueing an extraction job.
 *
 * - Manual intent (`"manual"`): always runs immediately (`now`).
 * - Complete message (has BOTH text AND media): runs immediately (`now`).
 * - Single-half automatic message (text-only or media-only): waits until
 *   `messageTimestamp + settleMs` (bounded to `[now, now + settleMs]`) so a
 *   companion album or caption can arrive and auto-bundle before the AI call.
 *   Historical messages older than `settleMs` run immediately.
 */
export function resolveInitialExtractionNextRunAt(input: {
  intent: "automatic" | "manual";
  now?: Date;
  messageTimestamp?: Date | string | null;
  hasText: boolean;
  mediaAvailable: boolean;
  settleMs?: number;
}): Date {
  const now = input.now ?? new Date();
  if (input.intent === "manual") return now;
  if (input.hasText && input.mediaAvailable) return now;
  const settleMs = Math.max(
    0,
    Math.min(
      MAX_PRODUCT_BUNDLE_SETTLE_MS,
      input.settleMs ?? DEFAULT_PRODUCT_BUNDLE_SETTLE_MS,
    ),
  );
  if (settleMs === 0) return now;

  const nowMs = now.getTime();
  const parsedTimestamp = input.messageTimestamp instanceof Date
    ? input.messageTimestamp.getTime()
    : typeof input.messageTimestamp === "string"
      ? Date.parse(input.messageTimestamp)
      : Number.NaN;
  const referenceMs = Number.isFinite(parsedTimestamp)
    ? Math.min(parsedTimestamp, nowMs)
    : nowMs;
  const settleUntil = referenceMs + settleMs;
  return settleUntil > nowMs ? new Date(settleUntil) : now;
}
