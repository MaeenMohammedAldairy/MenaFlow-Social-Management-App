import { randomUUID } from "node:crypto";
import { lt, sql } from "drizzle-orm";
import { clientErrorReports, db } from "@workspace/db";
import { logger } from "./logger";
import { clientErrorReportDay, type ClientErrorReport } from "./client-error-sanitize.ts";

/** A day in milliseconds, the unit the retention window is expressed in. */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How long a crash signature is kept. Long enough to cover a crash that only
 * appears in the next app release, short enough that an unauthenticated intake
 * cannot grow the table without bound: deduplication caps repeats of one code,
 * not the number of codes a caller can invent.
 */
export const DEFAULT_CLIENT_ERROR_REPORT_RETENTION_DAYS = 30;
/** A window shorter than a release cycle cannot explain a regression. */
export const MIN_CLIENT_ERROR_REPORT_RETENTION_DAYS = 1;

/**
 * The retention window in days. Unparseable or non-positive falls back to the
 * default rather than to "keep everything" or "delete now": a typo in a
 * dashboard must not turn into unbounded storage or a wiped diagnostic table.
 */
export function resolveClientErrorReportRetentionDays(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.CLIENT_ERROR_REPORT_RETENTION_DAYS?.trim();
  if (!raw) return DEFAULT_CLIENT_ERROR_REPORT_RETENTION_DAYS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_CLIENT_ERROR_REPORT_RETENTION_DAYS;
  }
  return Math.max(MIN_CLIENT_ERROR_REPORT_RETENTION_DAYS, Math.trunc(parsed));
}

/**
 * Deletes signatures whose most recent occurrence is outside the window.
 *
 * `last_seen_at` (not `first_seen_at`) is the clock that matters: a signature
 * still crashing today is current evidence, however old its first row is. The
 * column is indexed for exactly this read.
 *
 * Returns the number of rows removed, or -1 when the delete failed. A failure is
 * logged and swallowed by the worker loop, like every other retention purge: a
 * table that cannot be cleaned must not take the API down.
 */
export async function purgeOldClientErrorReports(
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(
    now.getTime() - resolveClientErrorReportRetentionDays() * DAY_MS,
  );
  try {
    const deleted = await db
      .delete(clientErrorReports)
      .where(lt(clientErrorReports.lastSeenAt, cutoff));
    return deleted.rowCount ?? 0;
  } catch (error) {
    logger.warn(
      { err: error, cutoff: cutoff.toISOString() },
      "CLIENT_ERROR_REPORT_PURGE_FAILED",
    );
    return -1;
  }
}

/**
 * Persists a crash report as one row per (code, UTC day).
 *
 * The intake endpoint is unauthenticated, so the write path is deliberately
 * deduplicating: a merchant whose app crashes on every launch produces one row
 * with `occurrence_count` incremented, not hundreds of rows. The sample fields
 * (message, stack, versions) always carry the most recent crash.
 *
 * Throws on database failure — the route decides whether to tell the client;
 * crash reporting is best-effort by contract and the client never blocks on it.
 */
export async function recordClientErrorReport(
  report: ClientErrorReport,
  at: Date = new Date(),
): Promise<void> {
  const reportDay = clientErrorReportDay(at);
  await db
    .insert(clientErrorReports)
    .values({
      id: `client-error:${randomUUID()}`,
      code: report.code,
      reportDay,
      name: report.name,
      message: report.message,
      stack: report.stack,
      componentStack: report.componentStack,
      platform: report.platform,
      appVersion: report.appVersion,
      buildNumber: report.buildNumber,
      occurrenceCount: 1,
      firstSeenAt: at,
      lastSeenAt: at,
    })
    .onConflictDoUpdate({
      target: [clientErrorReports.code, clientErrorReports.reportDay],
      set: {
        occurrenceCount: sql`${clientErrorReports.occurrenceCount} + 1`,
        lastSeenAt: at,
        name: report.name,
        message: report.message,
        stack: report.stack,
        componentStack: report.componentStack,
        platform: report.platform,
        appVersion: report.appVersion,
        buildNumber: report.buildNumber,
      },
    });
}

export type ClientCrashSummary = {
  /** Distinct crash signatures seen in the window. */
  signatures: number;
  /** Total crash occurrences across those signatures. */
  occurrences: number;
};

/**
 * Volume of client crashes over the trailing window, for the owner alert.
 * Throws on database failure — the alerts route degrades to zero, like it
 * does for the push outbox probe.
 */
export async function clientCrashSummary(
  windowHours = 24,
): Promise<ClientCrashSummary> {
  const result = await db.execute(sql`
    SELECT
      count(*)::int AS signatures,
      coalesce(sum(occurrence_count), 0)::int AS occurrences
    FROM mena_client_error_reports
    WHERE last_seen_at > now() - make_interval(hours => ${windowHours})
  `);
  const row = (result.rows as { signatures?: number; occurrences?: number }[])[0];
  return {
    signatures: intValue(row?.signatures),
    occurrences: intValue(row?.occurrences),
  };
}

function intValue(value: unknown): number {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed)
    ? Math.trunc(parsed)
    : 0;
}
