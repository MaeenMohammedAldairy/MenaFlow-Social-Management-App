import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { clientErrorReports, db } from "@workspace/db";
import { clientErrorReportDay, type ClientErrorReport } from "./client-error-sanitize.ts";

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
