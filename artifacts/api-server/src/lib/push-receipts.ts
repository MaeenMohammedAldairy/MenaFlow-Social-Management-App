import { pool } from "@workspace/db";
import { fetchPushReceipts } from "./expo-push-client.ts";
import { logger } from "./logger.ts";

/** Check accepted Expo tickets independently from the send outbox. Receipt
 * fetching is safe to retry; it never sends another notification. */
export async function processPushReceiptQueue(): Promise<number> {
  const accessToken = process.env.EXPO_PUSH_ACCESS_TOKEN?.trim();
  if (!accessToken) return 0;
  const claimed = await pool.query(`
    WITH due AS (
      SELECT ticket_id FROM public.mena_push_receipts
      WHERE status = 'pending' AND next_run_at <= now()
        AND (lease_expires_at IS NULL OR lease_expires_at < now())
      ORDER BY next_run_at LIMIT 1000 FOR UPDATE SKIP LOCKED
    )
    UPDATE public.mena_push_receipts r SET lease_expires_at = date_trunc('milliseconds', now() + interval '2 minutes'),
      attempts = attempts + 1, updated_at = now()
    FROM due WHERE r.ticket_id = due.ticket_id
    RETURNING r.ticket_id, r.token, r.created_at, r.lease_expires_at`);
  if (claimed.rows.length === 0) return 0;
  const ids: string[] = claimed.rows.map((row) => row.ticket_id);
  let receipts: Record<string, unknown>;
  try {
    receipts = await fetchPushReceipts(ids, { accessToken });
  } catch (error) {
    logger.warn(
      { err: error, count: ids.length },
      "Expo receipt lookup failed",
    );
    // Only release our own leases; another process may have reclaimed expired
    // work while this request was stalled.
    for (const row of claimed.rows) {
      await pool.query(
        `UPDATE public.mena_push_receipts SET lease_expires_at = NULL,
        status = CASE WHEN created_at < now() - interval '24 hours' THEN 'expired' ELSE 'pending' END,
        next_run_at = now() + interval '15 minutes', last_error = 'EXPO_RECEIPT_LOOKUP_FAILED', updated_at = now()
        WHERE ticket_id = $1 AND status = 'pending' AND lease_expires_at = $2`,
        [row.ticket_id, row.lease_expires_at],
      );
    }
    return claimed.rows.length;
  }
  for (const row of claimed.rows) {
    const value = receipts[row.ticket_id];
    const receipt =
      value && typeof value === "object"
        ? (value as {
            status?: unknown;
            message?: unknown;
            details?: { error?: unknown };
          })
        : null;
    if (receipt?.status === "ok" || receipt?.status === "error") {
      const code =
        typeof receipt.details?.error === "string"
          ? receipt.details.error.slice(0, 100)
          : "EXPO_RECEIPT_ERROR";
      // Disable only tokens not re-registered since this ticket was created.
      // A user reinstalling the app must not be disabled by an old receipt.
      await pool.query(
        `WITH settled AS (
        UPDATE public.mena_push_receipts SET status = $3, last_error = $4,
          lease_expires_at = NULL, updated_at = now()
        WHERE ticket_id = $1 AND status = 'pending' AND lease_expires_at = $2
        RETURNING token, created_at
      ) UPDATE public.mena_push_notification_tokens t SET enabled = false, updated_at = now()
        FROM settled s WHERE $5::boolean AND t.token = s.token AND t.last_seen_at <= s.created_at`,
        [
          row.ticket_id,
          row.lease_expires_at,
          receipt.status,
          receipt.status === "error" ? code : null,
          receipt.status === "error" && code === "DeviceNotRegistered",
        ],
      );
    } else {
      await pool.query(
        `UPDATE public.mena_push_receipts SET
        status = CASE WHEN created_at < now() - interval '24 hours' THEN 'expired' ELSE 'pending' END,
        next_run_at = now() + interval '15 minutes', lease_expires_at = NULL,
        last_error = CASE WHEN created_at < now() - interval '24 hours' THEN 'EXPO_RECEIPT_EXPIRED' ELSE NULL END,
        updated_at = now() WHERE ticket_id = $1 AND status = 'pending' AND lease_expires_at = $2`,
        [row.ticket_id, row.lease_expires_at],
      );
    }
  }
  return claimed.rows.length;
}
