/**
 * whatsapp-media-expiry-policy.ts
 *
 * How many download attempts a WhatsApp message is worth, given its age.
 *
 * WhatsApp stops serving a message's media a few weeks after it was sent. The
 * live workspace measures the window: every media row whose message was six to
 * twelve days old when the history sync imported it downloaded on the first
 * attempt, while every row whose message was twenty-four to twenty-five days old
 * burned all five attempts on `EVOLUTION_API_REQUEST_FAILED` and ended `failed`
 * anyway. Five retries against a server that no longer has the object are four
 * wasted calls, four log lines, and — worst of all — a merchant-facing «فشل
 * التحميل» that reads as "try again later" when later cannot help.
 *
 * So an old message gets one attempt, and when it fails the row records a reason
 * that says what actually happened. The reason is deliberately outside the
 * retryable list in `whatsapp-media-download.ts`, so nothing schedules another
 * attempt on its own; a human re-queue can still spend one more.
 *
 * Pure: no database, no network, unit-testable.
 */

/**
 * Age past which WhatsApp is assumed to no longer serve a message's media.
 *
 * A heuristic by necessity — Meta publishes no window — set between the oldest
 * observed success (twelve days) and the youngest observed permanent failure
 * (twenty-four days). The mobile app carries the same number for its copy, and a
 * drift test pins the two together.
 */
export const MEDIA_UPSTREAM_EXPIRY_AGE_MS = 21 * 24 * 60 * 60 * 1000;

/**
 * Recorded when an old message's single attempt fails. Not in the retryable
 * list, so the download worker will not schedule another attempt by itself.
 */
export const MEDIA_UPSTREAM_EXPIRED_REASON = "WHATSAPP_MEDIA_EXPIRED_UPSTREAM";

/**
 * Policy rejection codes that describe the file itself rather than an upstream
 * fetch failure; they must never be overwritten as `WHATSAPP_MEDIA_EXPIRED_UPSTREAM`.
 */
export const PRESERVED_MEDIA_POLICY_REASONS = new Set([
  "WHATSAPP_MEDIA_UNSUPPORTED_TYPE",
  "WHATSAPP_MEDIA_UNSUPPORTED_MIME_TYPE",
  "WHATSAPP_MEDIA_SIGNATURE_MISMATCH",
  "WHATSAPP_MEDIA_SIZE_LIMIT_EXCEEDED",
]);

/** Failure codes that represent terminal expiry or policy rejection and must not be reset on re-import. */
export const PRESERVED_MEDIA_DOWNLOAD_ERRORS = [
  MEDIA_UPSTREAM_EXPIRED_REASON,
  ...PRESERVED_MEDIA_POLICY_REASONS,
] as const;

/**
 * How long ago the message was sent, or `null` when that is unknown.
 *
 * Unknown age must behave exactly like a fresh message: guessing "old" from a
 * missing timestamp would refuse downloads that might well succeed.
 */
export function messageAgeMs(
  messageTimestamp: Date | string | null | undefined,
  now: Date = new Date(),
): number | null {
  if (messageTimestamp === null || messageTimestamp === undefined) return null;
  const sent =
    messageTimestamp instanceof Date
      ? messageTimestamp
      : new Date(messageTimestamp);
  if (Number.isNaN(sent.getTime())) return null;
  return Math.max(0, now.getTime() - sent.getTime());
}

/**
 * Attempts worth spending on a message of this age.
 *
 * One for a message past the expiry window — enough to confirm the object is
 * really gone, not enough to pretend otherwise four more times.
 */
export function mediaDownloadAttemptLimit(input: {
  messageAgeMs: number | null;
  defaultLimit: number;
}): number {
  if (input.messageAgeMs === null) return input.defaultLimit;
  return input.messageAgeMs > MEDIA_UPSTREAM_EXPIRY_AGE_MS
    ? 1
    : input.defaultLimit;
}

/**
 * Whether a message is already past the point where WhatsApp still serves its
 * media — i.e. whether asking at all can succeed.
 *
 * `null` age (no timestamp, or an unparseable one) answers `false`: refusing to
 * ask on the strength of a missing timestamp would drop media that is still
 * there. The same rule governs `mediaDownloadAttemptLimit`; this is the same
 * judgement made *before* the first request instead of after it.
 */
export function isWhatsAppMediaOutsideServingWindow(
  messageTimestamp: Date | string | null | undefined,
  now: Date = new Date(),
): boolean {
  const age = messageAgeMs(messageTimestamp, now);
  return age !== null && age > MEDIA_UPSTREAM_EXPIRY_AGE_MS;
}

/**
 * The download fields of a message whose group is not selected.
 *
 * Nothing is queued for a dormant message, so the expiry reason decided for a
 * queue entry does not apply to it yet: it returns to `pending` the day the
 * merchant selects the group, and the worker is the one that decides then.
 */
export const DORMANT_MEDIA_DOWNLOAD_FIELDS = {
  mediaDownloadStatus: "not_required",
  mediaDownloadError: null,
} as const;

export type UpfrontWhatsAppMediaDownloadState = {
  mediaDownloadStatus: "pending" | "failed" | "not_required";
  mediaDownloadError: string | null;
};

/**
 * The download state a message should be imported with, decided before anything
 * is queued.
 *
 * A history import routinely brings messages that are months old — the live
 * workspace measured a median ingestion lag of about eighty-five days — and
 * every one of their attachments was queued `pending` so the worker could spend
 * an attempt discovering what the age already said: 952 rows ended `failed`,
 * 937 of them upstream-expired. The attempt itself is cheap but not free, and
 * the queue it occupies is the one that serves photos that *can* still be read.
 *
 * So a message past the window is imported terminal — `failed` with a reason
 * that names the cause rather than `pending` — and nothing is ever requested for
 * it. The state is still honest and reversible: the payload is kept, the row
 * shows as expired rather than as a failed download (the merchant copy reads
 * «لم تعد متاحة من واتساب»), and an explicit re-download still spends its one
 * attempt through `resetWhatsAppMediaForRedownload`.
 *
 * A message with no media is `not_required`, which is what the caller already
 * wrote by hand everywhere.
 */
export function upfrontWhatsAppMediaDownloadState(input: {
  hasMedia: boolean;
  messageTimestamp: Date | string | null | undefined;
  now?: Date;
}): UpfrontWhatsAppMediaDownloadState {
  if (!input.hasMedia) {
    return { mediaDownloadStatus: "not_required", mediaDownloadError: null };
  }
  if (
    isWhatsAppMediaOutsideServingWindow(
      input.messageTimestamp,
      input.now ?? new Date(),
    )
  ) {
    return {
      mediaDownloadStatus: "failed",
      mediaDownloadError: MEDIA_UPSTREAM_EXPIRED_REASON,
    };
  }
  return { mediaDownloadStatus: "pending", mediaDownloadError: null };
}

/**
 * The reason to record when an attempt fails.
 *
 * Old messages get the expiry reason whatever the transport said, because the
 * transport error (`EVOLUTION_API_REQUEST_FAILED`) describes the symptom while
 * the age describes the cause — and only the cause tells the merchant anything
 * actionable.
 */
export function mediaDownloadFailureReason(input: {
  messageAgeMs: number | null;
  errorCode: string;
}): string {
  if (PRESERVED_MEDIA_POLICY_REASONS.has(input.errorCode)) {
    return input.errorCode;
  }
  if (
    input.messageAgeMs !== null &&
    input.messageAgeMs > MEDIA_UPSTREAM_EXPIRY_AGE_MS
  ) {
    return MEDIA_UPSTREAM_EXPIRED_REASON;
  }
  return input.errorCode;
}

/**
 * Whether a media item is gone from WhatsApp for good.
 *
 * The recorded reason wins: a merchant can re-queue an old row, and the retry
 * writes a fresh transport error over `failure_reason`'s predecessor. A row
 * written before the reason existed falls back to the message's age, which is
 * the same evidence the original download attempt used.
 */
/** How long a failed download rests before the worker may revive it. */
export const FAILED_MEDIA_REVIVAL_COOLDOWN_MS = 6 * 60 * 60_000;

/**
 * Whether a permanently-failed download earns one more bounded cycle.
 *
 * A download that exhausted its attempts during a transient outage (the
 * connection down for an afternoon) used to stay `failed` forever: the worker
 * only selects `pending` messages, so 408 live media rows never revived even
 * though their recorded reason was retryable and WhatsApp still served the
 * object. Revival is bounded three ways: the recorded reason must be
 * retryable, the message must still be inside the upstream serving window
 * (past it, the object is gone and revival is five wasted calls), and the
 * failure must have rested for the cooldown (which also spaces revivals of
 * the same message, since a revival stamps `updated_at`).
 */
export function shouldReviveFailedMedia(input: {
  retryable: boolean;
  messageAgeMs: number | null;
  failedForMs: number;
  cooldownMs?: number;
}): boolean {
  if (!input.retryable) return false;
  if (
    input.messageAgeMs !== null &&
    input.messageAgeMs > MEDIA_UPSTREAM_EXPIRY_AGE_MS
  ) {
    return false;
  }
  return (
    input.failedForMs >= (input.cooldownMs ?? FAILED_MEDIA_REVIVAL_COOLDOWN_MS)
  );
}

export function isExpiredWhatsAppMediaFailure(input: {
  downloadStatus?: string | null;
  failureReason?: string | null;
  messageTimestamp?: Date | string | null;
  now?: Date;
}): boolean {
  if (input.downloadStatus && input.downloadStatus !== "failed") return false;
  if (
    input.failureReason &&
    PRESERVED_MEDIA_POLICY_REASONS.has(input.failureReason)
  ) {
    return false;
  }
  if (input.failureReason === MEDIA_UPSTREAM_EXPIRED_REASON) return true;
  const age = messageAgeMs(input.messageTimestamp, input.now ?? new Date());
  return age !== null && age > MEDIA_UPSTREAM_EXPIRY_AGE_MS;
}

/**
 * The download outcome of one media row, as the extraction gate sees it.
 *
 * Deliberately narrower than the row: only the two fields that carry evidence of
 * *why* a download ended, so a caller cannot decide this question from anything
 * else and a future column cannot silently change the answer.
 */
export interface TerminalMediaEvidenceRow {
  downloadStatus: string | null;
  failureReason: string | null;
}

/**
 * Why a bundle reached the terminal media gate — upstream expiry, or an
 * unexplained failure of ours.
 *
 * The gate answers one question ("is anything in this bundle readable?"). It does
 * not answer *why* nothing is, and the two answers need different words: a photo
 * WhatsApp no longer serves is a fact about the message's age, while a download
 * that gave up is a fact about us. The live workspace showed the cost of the
 * single label — all 136 jobs recorded as `FAILED_MEDIA_UNRECOVERABLE` read as one
 * hundred and thirty-six machine faults, while 133 of them were messages imported
 * eighty-nine to ninety-seven days after they were sent, whose media was written
 * terminal at import and never requested at all (`WHATSAPP_MEDIA_EXPIRED_UPSTREAM`).
 *
 * The rule is evidence, never age alone for the bundle as a whole: a message
 * counts as expired only when it has at least one media row and *every* row is
 * evidence of expiry (`isExpiredWhatsAppMediaFailure`, which already refuses to
 * call a stored row, a policy rejection, or a retryable failure expired). One
 * unexplained message and the whole bundle stays `FAILED_MEDIA_UNRECOVERABLE`,
 * because "we do not know" must never be reported as "WhatsApp deleted it".
 */
export function classifyTerminalMediaExpiry(input: {
  /** The messages the gate found unreadable. */
  unreadableMessageIds: readonly string[];
  mediaRowsByMessageId: ReadonlyMap<
    string,
    readonly TerminalMediaEvidenceRow[]
  >;
  /** `message_timestamp` per message: the age is the fallback evidence. */
  messageTimestamps: ReadonlyMap<string, Date | string | null | undefined>;
  now?: Date;
}): {
  /** True only when every unreadable message is explained by expiry. */
  expired: boolean;
  expiredMessageIds: string[];
  unexplainedMessageIds: string[];
} {
  const seen = new Set<string>();
  const expiredMessageIds: string[] = [];
  const unexplainedMessageIds: string[] = [];
  for (const listed of input.unreadableMessageIds) {
    // A blank id is a caller bug, not a message: skipping it keeps one bad entry
    // from turning an explained bundle into an unexplained one.
    const id = typeof listed === "string" ? listed.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const rows = input.mediaRowsByMessageId.get(id) ?? [];
    const explained =
      rows.length > 0 &&
      rows.every((row) =>
        isExpiredWhatsAppMediaFailure({
          downloadStatus: row.downloadStatus,
          failureReason: row.failureReason,
          messageTimestamp: input.messageTimestamps.get(id),
          now: input.now,
        }),
      );
    (explained ? expiredMessageIds : unexplainedMessageIds).push(id);
  }
  return {
    expired: expiredMessageIds.length > 0 && unexplainedMessageIds.length === 0,
    expiredMessageIds,
    unexplainedMessageIds,
  };
}

/** Base delay before the first retry, doubled per attempt. */
export const MEDIA_DOWNLOAD_RETRY_BASE_MS = 30_000;
/** Hard cap on the exponential part of a retry delay. */
export const MEDIA_DOWNLOAD_RETRY_MAX_MS = 15 * 60_000;
/** Reserved jitter is added on top of the exponential delay. */
export const MEDIA_DOWNLOAD_RETRY_JITTER_RATIO = 0.25;
/** One batch never spreads by more than this per row. */
export const MEDIA_DOWNLOAD_RETRY_JITTER_MAX_MS = 60_000;

/**
 * Exponential retry delay with bounded reserved jitter.
 *
 * Production passes `Math.random`; tests may omit it for exact schedules. The
 * jitter only delays, never advances, a retry, and is capped both as a ratio
 * of the exponential delay and in absolute milliseconds so a long backoff does
 * not become an unbounded second schedule.
 */
export function mediaDownloadRetryDelayMs(
  attempt: number,
  random?: () => number,
): number {
  const exponent = Math.max(
    0,
    Math.floor(Number.isFinite(attempt) ? attempt : 0) - 1,
  );
  const exponential = Math.min(
    MEDIA_DOWNLOAD_RETRY_MAX_MS,
    MEDIA_DOWNLOAD_RETRY_BASE_MS * 2 ** exponent,
  );
  if (!random) return exponential;
  const roll = random();
  const unit = Number.isFinite(roll) ? Math.min(1, Math.max(0, roll)) : 0;
  const spread = Math.min(
    MEDIA_DOWNLOAD_RETRY_JITTER_MAX_MS,
    exponential * MEDIA_DOWNLOAD_RETRY_JITTER_RATIO,
  );
  return exponential + Math.floor(unit * spread);
}

export function mediaDownloadRetryAt(
  attempt: number,
  now: Date = new Date(),
  random?: () => number,
): Date {
  return new Date(now.getTime() + mediaDownloadRetryDelayMs(attempt, random));
}

/**
 * Storage org-quota refusal on upload (HTTP 402). The bytes were downloaded
 * from the provider fine; only the store was refused, and it stays refused
 * until the billing cycle resets. Parking the row for hours with the attempt
 * refunded keeps the media pending across the restriction instead of
 * failing it terminally — a terminal failure here discards bytes WhatsApp
 * may not serve again later.
 */
export const MEDIA_STORAGE_QUOTA_RETRY_DELAY_MS = 6 * 60 * 60_000;

export function isStorageQuotaUploadError(
  errorCode: string | null | undefined,
): boolean {
  const code = errorCode?.trim();
  return (
    code === "SUPABASE_STORAGE_UPLOAD_HTTP_402" ||
    code === "R2_STORAGE_UPLOAD_HTTP_402"
  );
}

export function mediaStorageQuotaRetryAt(now: Date = new Date()): Date {
  return new Date(now.getTime() + MEDIA_STORAGE_QUOTA_RETRY_DELAY_MS);
}

export type WhatsAppMediaUrgencyRow = {
  id: string;
  messageTimestamp?: Date | string | null;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;
};

function urgencyTime(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const time =
    value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

/**
 * Orders pending media by upstream expiry urgency.
 *
 * The oldest known message timestamp goes first because WhatsApp stops serving
 * it soonest. Unknown timestamps keep import order (`updatedAt`, then
 * `createdAt`) after every known-age row; without that, a just-imported
 * twenty-day-old photo could wait behind a day of newly imported history.
 */
export function compareWhatsAppMediaUrgency(
  a: WhatsAppMediaUrgencyRow,
  b: WhatsAppMediaUrgencyRow,
): number {
  const aSent = urgencyTime(a.messageTimestamp);
  const bSent = urgencyTime(b.messageTimestamp);
  if (aSent !== null && bSent !== null && aSent !== bSent) return aSent - bSent;
  if (aSent !== null && bSent === null) return -1;
  if (aSent === null && bSent !== null) return 1;
  const aTouched = urgencyTime(a.updatedAt) ?? urgencyTime(a.createdAt);
  const bTouched = urgencyTime(b.updatedAt) ?? urgencyTime(b.createdAt);
  if (aTouched !== null && bTouched !== null && aTouched !== bTouched) {
    return aTouched - bTouched;
  }
  if (aTouched !== null && bTouched === null) return -1;
  if (aTouched === null && bTouched !== null) return 1;
  // Equal keys keep the caller's DB/import order: Array.prototype.sort is
  // stable, and an id tiebreak would lexicographically reorder old-2 after
  // old-10, defeating the oldest-first backlog the caller already selected.
  return 0;
}

export function sortWhatsAppMediaByUrgency<T extends WhatsAppMediaUrgencyRow>(
  rows: readonly T[],
): T[] {
  return [...rows].sort(compareWhatsAppMediaUrgency);
}
