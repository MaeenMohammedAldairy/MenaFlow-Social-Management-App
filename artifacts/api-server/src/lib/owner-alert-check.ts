import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { backgroundWorkerSnapshots } from "./background-worker-loop";
import { clientCrashSummary } from "./client-error-reports.ts";
import { logger } from "./logger";
import { computeOwnerAlerts, type OwnerAlert } from "./owner-alerts";
import {
  createOwnerAlertNotifier,
  type OwnerAlertNotifyResult,
} from "./owner-alert-webhook.ts";

export const OWNER_ALERT_POLL_INTERVAL_MS = 5 * 60 * 1000;

const notifyCriticalAlerts = createOwnerAlertNotifier({
  fetchImpl: (url, init) => fetch(url, init),
  log: { warn: (obj, msg) => logger.warn(obj, msg) },
});

function intValue(value: unknown): number {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed)
    ? Math.trunc(parsed)
    : 0;
}

/**
 * Evaluates the owner operational alerts once. Shared by `GET /api/owner/alerts`
 * and the background monitor so critical outages fire the webhook even when no
 * operator has `/owner` open (and even when PostgreSQL is unreachable).
 */
export async function collectOwnerAlerts(
  env: NodeJS.ProcessEnv = process.env,
): Promise<OwnerAlert[]> {
  let databaseOk = false;
  let schemaPresent = false;
  try {
    await db.execute(sql`select 1`);
    databaseOk = true;
    const result = await db.execute(sql`
      SELECT count(*)::int AS present
      FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'mena_workspaces'
    `);
    schemaPresent = Boolean(
      (result.rows as { present?: number }[])[0]?.present,
    );
  } catch {
    // databaseOk stays false and the rules report it once.
  }

  let pushAlertsWithoutRecipients = 0;
  if (databaseOk && schemaPresent) {
    try {
      const empty = await db.execute(sql`
        SELECT count(*)::int AS empty
        FROM mena_push_notification_outbox
        WHERE status IN ('sent', 'failed')
          AND recipient_count = 0
          AND created_at > now() - interval '24 hours'
      `);
      pushAlertsWithoutRecipients = intValue(
        (empty.rows as { empty?: number }[])[0]?.empty,
      );
    } catch {
      // Best effort: missing outbox table is reported by the schema rule.
    }
  }

  let clientCrashOccurrences24h = 0;
  if (databaseOk && schemaPresent) {
    try {
      clientCrashOccurrences24h = (await clientCrashSummary(24)).occurrences;
    } catch {
      // Best effort: crash reporting diagnostics must not break the banner.
    }
  }

  return computeOwnerAlerts({
    databaseOk,
    schemaPresent,
    workers: backgroundWorkerSnapshots(),
    pushAlertsWithoutRecipients,
    clientCrashOccurrences24h,
    env,
  });
}

export async function dispatchOwnerCriticalAlerts(
  alerts?: readonly OwnerAlert[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<OwnerAlertNotifyResult> {
  if (!env.MENA_OWNER_ALERT_WEBHOOK_URL?.trim()) return "disabled";
  const resolved = alerts ?? (await collectOwnerAlerts(env));
  return notifyCriticalAlerts(resolved, env);
}

/**
 * Starts a lightweight, unref'd background check when
 * `MENA_OWNER_ALERT_WEBHOOK_URL` is configured. Deliberately runs outside the
 * PostgreSQL advisory lock so database outages still trigger alerts.
 */
export function startOwnerAlertMonitor(
  intervalMs: number = OWNER_ALERT_POLL_INTERVAL_MS,
): { stop: () => void } {
  if (!process.env.MENA_OWNER_ALERT_WEBHOOK_URL?.trim()) {
    return { stop: () => undefined };
  }
  const run = () => {
    void dispatchOwnerCriticalAlerts().catch((error: unknown) => {
      logger.warn(
        { err: error },
        "Background owner alert webhook dispatch failed",
      );
    });
  };
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  return {
    stop: () => clearInterval(timer),
  };
}
