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
 * once over the complete offer. Explicit manual requests and complete
 * standalone messages bypass the wait immediately; a captioned album member
 * uses the shorter album quiet window because its siblings arrive separately.
 */

import { createHash } from "node:crypto";
import { isConfirmedWhatsAppMediaGroupSource } from "./whatsapp-album-relations.ts";

/** Allow the five-minute album window and one worker pass for incomplete offers. */
export const DEFAULT_PRODUCT_BUNDLE_SETTLE_MS = 6 * 60_000;

/** Upper cap so a misconfigured env variable cannot stall the queue for hours. */
export const MAX_PRODUCT_BUNDLE_SETTLE_MS = 10 * 60_000;

/**
 * Default quiet window for a provider album whose first photo carries the
 * caption. Album siblings arrive as separate webhooks a few seconds apart, so
 * the captioned photo must not be treated as a complete standalone offer.
 */
export const DEFAULT_WHATSAPP_ALBUM_SETTLE_MS = 15_000;

/** Upper cap so a misconfigured album window cannot stall the queue for hours. */
export const MAX_WHATSAPP_ALBUM_SETTLE_MS = 2 * 60_000;

export function resolveWhatsAppAlbumSettleMs(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.WHATSAPP_ALBUM_SETTLE_MS?.trim();
  if (!raw) return DEFAULT_WHATSAPP_ALBUM_SETTLE_MS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_WHATSAPP_ALBUM_SETTLE_MS;
  }
  return Math.min(MAX_WHATSAPP_ALBUM_SETTLE_MS, parsed);
}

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
 * B5 — approved decision #3 (2026-12-17): `window_settled` = 90 minutes,
 * configurable. The settle window bounds how long an unsettled offer (a
 * caption without its photos, photos without their caption) keeps WAITING for
 * an automatic link. Its end is a review card — never an automatic link:
 * a settled pair belongs to the merchant's decision forever, and the half is
 * read on its own so it files a review card instead of waiting in silence.
 */
export const DEFAULT_WHATSAPP_WINDOW_SETTLED_MS = 90 * 60_000;

/** Upper cap so a misconfigured env cannot park offers for a week. */
export const MAX_WHATSAPP_WINDOW_SETTLED_MS = 24 * 60 * 60_000;

export function resolveWhatsAppWindowSettledMs(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.WHATSAPP_WINDOW_SETTLED_MINUTES?.trim();
  if (!raw) return DEFAULT_WHATSAPP_WINDOW_SETTLED_MS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_WHATSAPP_WINDOW_SETTLED_MS;
  }
  return Math.min(MAX_WHATSAPP_WINDOW_SETTLED_MS, parsed * 60_000);
}

export type WindowSettledGate =
  | { settled: false; settleAt: Date }
  | { settled: true };

/**
 * Whether an offer has been unsettled past its settlement horizon.
 *
 * The clock runs from the OLDEST side of the pair (the offer as the merchant
 * sent it). A timestamp we cannot read is treated as an active offer — we only
 * settle what we can age, so the default path stays "keep waiting" and the
 * review-card outcome is reserved for offers we can prove are stale.
 */
export function resolveWhatsAppWindowSettledGate(input: {
  oldestArrivedAt: Date | string | null | undefined;
  now?: Date;
  windowSettledMs?: number;
}): WindowSettledGate {
  const now = input.now ?? new Date();
  const requested = input.windowSettledMs ?? resolveWhatsAppWindowSettledMs();
  const windowMs = Number.isFinite(requested)
    ? Math.max(0, Math.min(MAX_WHATSAPP_WINDOW_SETTLED_MS, requested))
    : DEFAULT_WHATSAPP_WINDOW_SETTLED_MS;
  const arrivedAt =
    input.oldestArrivedAt instanceof Date
      ? input.oldestArrivedAt
      : input.oldestArrivedAt
        ? new Date(input.oldestArrivedAt)
        : null;
  if (!arrivedAt || Number.isNaN(arrivedAt.getTime())) {
    return { settled: false, settleAt: new Date(now.getTime() + windowMs) };
  }
  const settleAt = new Date(arrivedAt.getTime() + windowMs);
  return now.getTime() >= settleAt.getTime()
    ? { settled: true }
    : { settled: false, settleAt };
}

/**
 * B5 at the auto-link side: a pair may be automatically linked only while its
 * settle window is open — the clock runs from the pair's OLDEST side. A pair
 * whose age cannot be read counts as settled HERE: "never auto-link what could
 * be settled" — an unprovable offer goes to the merchant's review like a stale
 * one, which is the safe direction for a link that writes a decision row.
 */
export function isWhatsAppPairWindowSettled(input: {
  sourceArrivedAt: Date | string | null | undefined;
  candidateArrivedAt: Date | string | null | undefined;
  now?: Date;
  windowSettledMs?: number;
}): boolean {
  const parse = (value: Date | string | null | undefined): Date | null => {
    const date =
      value instanceof Date ? value : value ? new Date(value) : null;
    return date && !Number.isNaN(date.getTime()) ? date : null;
  };
  const sourceAt = parse(input.sourceArrivedAt);
  const candidateAt = parse(input.candidateArrivedAt);
  if (!sourceAt || !candidateAt) return true;
  const oldest = sourceAt.getTime() <= candidateAt.getTime() ? sourceAt : candidateAt;
  return resolveWhatsAppWindowSettledGate({
    oldestArrivedAt: oldest,
    now: input.now,
    windowSettledMs: input.windowSettledMs,
  }).settled;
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
  /** Live callers use the readable count so expired/pending rows stay empty. */
  storedMediaCount?: number | null;
  mediaGroupId?: string | null;
  mediaGroupSource?: string | null;
}): boolean {
  const hasText = Boolean(message.textBody?.trim() || message.caption?.trim());
  const hasMedia = message.storedMediaCount !== undefined && message.storedMediaCount !== null
    ? message.storedMediaCount > 0
    : Boolean(message.mediaAvailable) || (message.mediaCount ?? 0) > 0;
  return (
    !hasText &&
    !hasMedia &&
    Boolean(message.mediaGroupId) &&
    isConfirmedWhatsAppMediaGroupSource(message.mediaGroupSource)
  );
}

export type AlbumArrivalQuietGate =
  | { action: "ready" }
  | {
      action: "wait";
      reason: "WHATSAPP_ALBUM_SETTLING";
      nextRunAt: Date;
    };

/**
 * Whether a confirmed album has stopped growing long enough to be read.
 *
 * Scheduling alone cannot close this race: a sibling can arrive after the
 * first job became eligible but before the worker calls the model. The worker
 * therefore re-checks the newest album activity and parks the job until the
 * album has been quiet for `quietMs`. A missing activity timestamp is treated
 * as "active now" — an album we cannot prove stable must not be read early.
 */
export function resolveAlbumArrivalQuietGate(input: {
  now?: Date;
  isAlbum: boolean;
  latestActivityAt?: Date | string | null;
  quietMs?: number;
}): AlbumArrivalQuietGate {
  if (!input.isAlbum) return { action: "ready" };
  const now = input.now ?? new Date();
  const requestedQuietMs = input.quietMs ?? DEFAULT_WHATSAPP_ALBUM_SETTLE_MS;
  const quietMs = Number.isFinite(requestedQuietMs)
    ? Math.max(0, Math.min(MAX_WHATSAPP_ALBUM_SETTLE_MS, requestedQuietMs))
    : DEFAULT_WHATSAPP_ALBUM_SETTLE_MS;
  if (quietMs === 0) return { action: "ready" };

  const nowMs = now.getTime();
  const parsedActivity = input.latestActivityAt instanceof Date
    ? input.latestActivityAt.getTime()
    : typeof input.latestActivityAt === "string"
      ? Date.parse(input.latestActivityAt)
      : Number.NaN;
  const latestActivityMs = Number.isFinite(parsedActivity)
    ? Math.min(parsedActivity, nowMs)
    : nowMs;
  const readyAt = latestActivityMs + quietMs;
  return readyAt > nowMs
    ? {
        action: "wait",
        reason: "WHATSAPP_ALBUM_SETTLING",
        nextRunAt: new Date(readyAt),
      }
    : { action: "ready" };
}

/**
 * Computes `nextRunAt` when queueing an extraction job.
 *
 * - Manual intent (`"manual"`): always runs immediately (`now`).
 * - Complete standalone message (has BOTH text AND media, not an album member):
 *   runs immediately (`now`).
 * - Captioned album member: waits the short album settle window even though it
 *   has text and media, because its siblings arrive as separate webhooks.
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
  isAlbumMember?: boolean;
  settleMs?: number;
  albumSettleMs?: number;
}): Date {
  const now = input.now ?? new Date();
  if (input.intent === "manual") return now;
  const captionedAlbumMember = input.isAlbumMember === true &&
    input.hasText &&
    input.mediaAvailable;
  if (input.hasText && input.mediaAvailable && !captionedAlbumMember) return now;
  const settleMs = captionedAlbumMember
    ? Math.max(
        0,
        Math.min(
          MAX_WHATSAPP_ALBUM_SETTLE_MS,
          input.albumSettleMs ?? DEFAULT_WHATSAPP_ALBUM_SETTLE_MS,
        ),
      )
    : Math.max(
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

/** Deterministic primary key / initial idempotency key for a message's extraction job. */
export function whatsappProductExtractionJobId(
  workspaceId: string,
  messageId: string,
): string {
  return createHash("sha256")
    .update(`whatsapp-product:${workspaceId}:${messageId}`)
    .digest("hex");
}

/** Shared initial pending job row used by both webhook/history ingestion and batch queuing. */
export function buildInitialWhatsAppProductExtractionJobValues(input: {
  ownerId: string;
  workspaceId: string;
  messageId: string;
  intent: "automatic" | "manual";
  now: Date;
  messageTimestamp?: Date | string | null;
  hasText: boolean;
  mediaAvailable: boolean;
  mediaGroupId?: string | null;
  mediaGroupSource?: string | null;
  settleMs?: number;
  albumSettleMs?: number;
}) {
  const jobId = whatsappProductExtractionJobId(input.workspaceId, input.messageId);
  const isAlbumMember = Boolean(input.mediaGroupId) &&
    isConfirmedWhatsAppMediaGroupSource(input.mediaGroupSource);
  return {
    id: jobId,
    ownerId: input.ownerId,
    workspaceId: input.workspaceId,
    messageId: input.messageId,
    status: "pending" as const,
    stage: "received" as const,
    attempts: 0,
    dedupeKey: input.messageId,
    idempotencyKey: jobId,
    nextRunAt: resolveInitialExtractionNextRunAt({
      intent: input.intent,
      now: input.now,
      messageTimestamp: input.messageTimestamp,
      hasText: input.hasText,
      mediaAvailable: input.mediaAvailable,
      isAlbumMember,
      settleMs: input.settleMs,
      albumSettleMs: input.albumSettleMs,
    }),
    createdAt: input.now,
    updatedAt: input.now,
  };
}
