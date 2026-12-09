import { pool } from "@workspace/db";
import {
  ExpoReceiptLookupError,
  fetchPushReceipts,
  MAX_RECEIPTS_PER_REQUEST,
} from "./expo-push-client.ts";
import { logger } from "./logger.ts";

const DEFAULT_RETRY_DELAY_MS = 15 * 60_000;
const MIN_RATE_LIMIT_RETRY_DELAY_MS = 60_000;
const MAX_RATE_LIMIT_RETRY_DELAY_MS = 60 * 60_000;

type ClaimedReceiptRow = {
  ticket_id: string;
  token: string;
  created_at: Date | string;
  lease_expires_at: Date | string;
};

function leaseValue(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function resolveLookupRetryDelayMs(error: unknown): number {
  if (
    error instanceof ExpoReceiptLookupError &&
    typeof error.retryAfterSeconds === "number" &&
    Number.isFinite(error.retryAfterSeconds)
  ) {
    const requestedMs = Math.trunc(error.retryAfterSeconds * 1000);
    return Math.min(
      MAX_RATE_LIMIT_RETRY_DELAY_MS,
      Math.max(MIN_RATE_LIMIT_RETRY_DELAY_MS, requestedMs),
    );
  }
  return DEFAULT_RETRY_DELAY_MS;
}

function resolveLookupErrorCode(error: unknown): string {
  if (error instanceof ExpoReceiptLookupError) {
    return error.code.slice(0, 100);
  }
  return "EXPO_RECEIPT_LOOKUP_FAILED";
}

function receiptErrorCode(receipt: {
  message?: unknown;
  details?: { error?: unknown } | null;
}): { code: string; isDeviceNotRegistered: boolean } {
  const detailError =
    typeof receipt.details?.error === "string"
      ? receipt.details.error.trim()
      : "";
  const message =
    typeof receipt.message === "string" ? receipt.message.trim() : "";
  const code = (detailError || message || "EXPO_RECEIPT_ERROR").slice(0, 100);
  return {
    code,
    isDeviceNotRegistered: detailError === "DeviceNotRegistered",
  };
}

/** Check accepted Expo tickets independently from the send outbox. Receipt
 * fetching is safe to retry; it never sends another notification. */
export async function processPushReceiptQueue(): Promise<number> {
  const accessToken = process.env.EXPO_PUSH_ACCESS_TOKEN?.trim();
  if (!accessToken) return 0;

  const claimed = (await pool.query(
    `WITH due AS (
      SELECT ticket_id FROM public.mena_push_receipts
      WHERE status = 'pending' AND next_run_at <= now()
        AND (lease_expires_at IS NULL OR lease_expires_at < now())
      ORDER BY next_run_at LIMIT $1 FOR UPDATE SKIP LOCKED
    )
    UPDATE public.mena_push_receipts r SET lease_expires_at = date_trunc('milliseconds', now() + interval '2 minutes'),
      attempts = attempts + 1, updated_at = now()
    FROM due WHERE r.ticket_id = due.ticket_id
    RETURNING r.ticket_id, r.token, r.created_at, r.lease_expires_at`,
    [MAX_RECEIPTS_PER_REQUEST],
  )) as { rows: ClaimedReceiptRow[] };

  if (claimed.rows.length === 0) return 0;

  const ids = claimed.rows.map((row) => row.ticket_id);
  let receipts: Record<string, unknown>;
  try {
    receipts = await fetchPushReceipts(ids, { accessToken });
  } catch (error) {
    const errorCode = resolveLookupErrorCode(error);
    const retryDelayMs = resolveLookupRetryDelayMs(error);
    logger.warn(
      { err: error, count: ids.length, errorCode, retryDelayMs },
      "Expo receipt lookup failed",
    );
    // Only release our own leases; another process may have reclaimed expired
    // work while this request was stalled.
    await pool.query(
      `UPDATE public.mena_push_receipts r SET
        lease_expires_at = NULL,
        status = CASE WHEN r.created_at < now() - interval '24 hours' THEN 'expired' ELSE 'pending' END,
        next_run_at = CASE WHEN r.created_at < now() - interval '24 hours' THEN r.next_run_at ELSE now() + ($4 * interval '1 millisecond') END,
        last_error = CASE WHEN r.created_at < now() - interval '24 hours' THEN 'EXPO_RECEIPT_EXPIRED' ELSE $3 END,
        updated_at = now()
      FROM unnest($1::text[], $2::timestamptz[]) AS v(ticket_id, lease_expires_at)
      WHERE r.ticket_id = v.ticket_id AND r.status = 'pending' AND r.lease_expires_at = v.lease_expires_at`,
      [
        claimed.rows.map((row) => row.ticket_id),
        claimed.rows.map((row) => leaseValue(row.lease_expires_at)),
        errorCode,
        retryDelayMs,
      ],
    );
    return claimed.rows.length;
  }

  const settledTicketIds: string[] = [];
  const settledLeases: string[] = [];
  const settledStatuses: Array<"ok" | "error"> = [];
  const settledErrors: Array<string | null> = [];
  const settledDisableTokens: boolean[] = [];

  const pendingTicketIds: string[] = [];
  const pendingLeases: string[] = [];

  let okCount = 0;
  let errorCount = 0;
  const errorCountsByCode = new Map<string, number>();

  for (const row of claimed.rows) {
    const value = receipts[row.ticket_id];
    const receipt =
      value && typeof value === "object"
        ? (value as {
            status?: unknown;
            message?: unknown;
            details?: { error?: unknown } | null;
          })
        : null;

    if (receipt?.status === "ok") {
      okCount += 1;
      settledTicketIds.push(row.ticket_id);
      settledLeases.push(leaseValue(row.lease_expires_at));
      settledStatuses.push("ok");
      settledErrors.push(null);
      settledDisableTokens.push(false);
    } else if (receipt?.status === "error") {
      errorCount += 1;
      const classified = receiptErrorCode(receipt);
      errorCountsByCode.set(
        classified.code,
        (errorCountsByCode.get(classified.code) ?? 0) + 1,
      );
      settledTicketIds.push(row.ticket_id);
      settledLeases.push(leaseValue(row.lease_expires_at));
      settledStatuses.push("error");
      settledErrors.push(classified.code);
      settledDisableTokens.push(classified.isDeviceNotRegistered);
    } else {
      pendingTicketIds.push(row.ticket_id);
      pendingLeases.push(leaseValue(row.lease_expires_at));
    }
  }

  let disabledTokensCount = 0;
  if (settledTicketIds.length > 0) {
    // Disable only tokens not re-registered since this ticket was created.
    // A user reinstalling the app must not be disabled by an old receipt.
    const settledResult = await pool.query(
      `WITH settled AS (
        UPDATE public.mena_push_receipts r SET
          status = v.status,
          last_error = v.last_error,
          lease_expires_at = NULL,
          updated_at = now()
        FROM unnest($1::text[], $2::timestamptz[], $3::text[], $4::text[], $5::boolean[])
          AS v(ticket_id, lease_expires_at, status, last_error, disable_token)
        WHERE r.ticket_id = v.ticket_id
          AND r.status = 'pending'
          AND r.lease_expires_at = v.lease_expires_at
        RETURNING r.token, r.created_at, v.disable_token
      ),
      disable_candidates AS (
        SELECT token, max(created_at) AS max_created_at
        FROM settled
        WHERE disable_token
        GROUP BY token
      )
      UPDATE public.mena_push_notification_tokens t SET
        enabled = false,
        updated_at = now()
      FROM disable_candidates d
      WHERE t.token = d.token
        AND t.enabled = true
        AND t.last_seen_at <= d.max_created_at
      RETURNING t.id`,
      [
        settledTicketIds,
        settledLeases,
        settledStatuses,
        settledErrors,
        settledDisableTokens,
      ],
    );
    disabledTokensCount = settledResult.rows.length;
  }

  let expiredCount = 0;
  if (pendingTicketIds.length > 0) {
    const pendingResult = (await pool.query(
      `UPDATE public.mena_push_receipts r SET
        status = CASE WHEN r.created_at < now() - interval '24 hours' THEN 'expired' ELSE 'pending' END,
        next_run_at = CASE WHEN r.created_at < now() - interval '24 hours' THEN r.next_run_at ELSE now() + interval '15 minutes' END,
        lease_expires_at = NULL,
        last_error = CASE WHEN r.created_at < now() - interval '24 hours' THEN 'EXPO_RECEIPT_EXPIRED' ELSE NULL END,
        updated_at = now()
      FROM unnest($1::text[], $2::timestamptz[]) AS v(ticket_id, lease_expires_at)
      WHERE r.ticket_id = v.ticket_id
        AND r.status = 'pending'
        AND r.lease_expires_at = v.lease_expires_at
      RETURNING r.status`,
      [pendingTicketIds, pendingLeases],
    )) as { rows: Array<{ status?: unknown }> };
    expiredCount = pendingResult.rows.filter(
      (row) => row.status === "expired",
    ).length;
  }

  if (errorCount > 0) {
    logger.warn(
      {
        checked: claimed.rows.length,
        ok: okCount,
        errors: errorCount,
        disabledTokens: disabledTokensCount,
        expired: expiredCount,
        errorCounts: Object.fromEntries(errorCountsByCode),
      },
      "Expo push receipts reported delivery errors",
    );
  } else if (expiredCount > 0) {
    logger.info(
      {
        checked: claimed.rows.length,
        ok: okCount,
        expired: expiredCount,
        pending: pendingTicketIds.length - expiredCount,
      },
      "Expo push receipts settled with expired tickets",
    );
  }

  return claimed.rows.length;
}

export async function purgeSettledPushReceipts(
  retentionDays?: number,
): Promise<number> {
  const parsedEnv = Number.parseInt(
    process.env.PUSH_NOTIFICATION_RETENTION_DAYS ?? "",
    10,
  );
  const effectiveDays =
    typeof retentionDays === "number" && Number.isFinite(retentionDays) && retentionDays > 0
      ? Math.trunc(retentionDays)
      : Number.isFinite(parsedEnv) && parsedEnv > 0
        ? parsedEnv
        : 14;
  const cutoff = new Date(Date.now() - effectiveDays * 24 * 60 * 60 * 1000);
  const result = (await pool.query(
    `DELETE FROM public.mena_push_receipts
     WHERE status IN ('ok', 'error', 'expired') AND updated_at < $1`,
    [cutoff],
  )) as { rowCount?: number | null };
  return typeof result.rowCount === "number" ? result.rowCount : 0;
}
