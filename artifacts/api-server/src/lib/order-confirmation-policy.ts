/**
 * The numbers and the one pure decision both order-confirmation queues share.
 *
 * `mena_orders` runs a confirmation state machine per channel family
 * (`whatsapp_confirmation_*` and `meta_confirmation_*`): `queued` → `processing`
 * under a lease → `sending` → `sent`, or `unknown` / `manual_followup` /
 * `failed`. Both families count attempts the same way and both stop at the same
 * ceiling; what differs is how long a lease runs before a dead worker's row is
 * reaped. Those values used to be three literals per queue file, with nothing
 * tying them to the database check that caps the counter. They live here, and
 * `order-confirmation-policy.test.mjs` ties the ceiling to that check.
 *
 * Pure and dependency-free, in the style of `auto-reply-policy.ts`.
 */

/**
 * Attempts before a confirmation stops retrying.
 *
 * `mena_orders_whatsapp_confirmation_attempts_check` caps the WhatsApp counter
 * at `BETWEEN 0 AND 3`; a higher value here would make the claim fail on the
 * check instead of marking the row exhausted.
 */
export const ORDER_CONFIRMATION_MAX_ATTEMPTS = 3;

/** WhatsApp sends through the Evolution API; a stale lease is reaped after a minute. */
export const WHATSAPP_CONFIRMATION_LEASE_MS = 60_000;

/** Meta's Graph call includes a token refresh; its lease runs ninety seconds. */
export const META_CONFIRMATION_LEASE_MS = 90_000;

/** A row that has used every attempt ends in the queue's terminal status instead of being claimed again. */
export function confirmationAttemptsExhausted(attempts: number): boolean {
  return attempts >= ORDER_CONFIRMATION_MAX_ATTEMPTS;
}

/** Backoff after attempt 1, 2, 3 for a retryable transient send failure. */
export function orderConfirmationRetryDelayMs(attempts: number): number {
  return attempts <= 1 ? 10_000 : attempts === 2 ? 30_000 : 60_000;
}

/**
 * WhatsApp (Evolution API) failure that happened on the transport/server side
 * (429, 408, 5xx, network/timeout before any HTTP status) rather than a
 * permanent 4xx rejection such as an invalid recipient.
 */
export function isTransientWhatsAppSendError(error: unknown): boolean {
  const statusCode = (error as { statusCode?: unknown } | null)?.statusCode;
  if (typeof statusCode === "number") {
    return statusCode === 408 || statusCode === 429 || statusCode >= 500;
  }
  const name = (error as { name?: unknown } | null)?.name;
  if (name === "AbortError" || name === "TimeoutError") return true;
  return error instanceof TypeError;
}

/** Graph codes that mean "try again later", not "fix permissions/recipient". */
const META_TRANSIENT_CODES = new Set([1, 2, 4, 17, 32, 613]);

export function isMetaPermissionSendError(error: {
  code?: number | undefined;
}): boolean {
  return error.code === 10 || error.code === 200;
}

export function isTransientMetaSendError(error: {
  status?: number | undefined;
  code?: number | undefined;
  networkFailure?: boolean;
}): boolean {
  if (isMetaPermissionSendError(error) || error.code === 190) return false;
  if (error.networkFailure) return true;
  if (error.status === 408 || error.status === 429 || (error.status !== undefined && error.status >= 500)) {
    return true;
  }
  return error.code !== undefined && META_TRANSIENT_CODES.has(error.code);
}

/** A delayed confirmation is still valid after preparation or shipment. */
export function isOrderConfirmationDeliverable(status: string): boolean {
  return status === "confirmed" || status === "preparing" || status === "shipped" || status === "completed";
}
