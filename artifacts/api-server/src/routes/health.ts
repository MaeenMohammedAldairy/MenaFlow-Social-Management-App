import { Router, type IRouter } from "express";
import { sql } from "drizzle-orm";
import { HealthCheckResponse } from "@workspace/api-zod";
import { db } from "@workspace/db";
import {
  backgroundWorkerSnapshots,
  staleBackgroundWorkers,
  type BackgroundWorkerSnapshot,
} from "../lib/background-worker-loop";
import { logger } from "../lib/logger";
import {
  MISSING_SCHEMA_HINT,
  processSchemaGate,
} from "../lib/schema-readiness.ts";

const router: IRouter = Router();

/**
 * The worker fields a public probe may publish.
 *
 * `/readyz` answers with no session (it is mounted before the Clerk middleware
 * and skipped by the API rate limiter), so it must not carry `lastError`: a
 * worker's error text is a Drizzle `Failed query: …` string, i.e. table and
 * column names, and an unauthenticated endpoint has no business publishing the
 * schema. `consecutiveErrors` and `stale` say everything an orchestrator needs.
 * The verbose snapshot — including `lastError` — lives at
 * `GET|POST /api/internal/worker-diagnostics`, behind the worker-tick secret.
 */
const PUBLIC_WORKER_FIELDS = [
  "name",
  "intervalMs",
  "running",
  "lastRunStartedAt",
  "lastRunFinishedAt",
  "lastRunDurationMs",
  "consecutiveErrors",
  "stale",
] as const;

function publicWorkerSnapshot(snapshot: BackgroundWorkerSnapshot) {
  return Object.fromEntries(
    PUBLIC_WORKER_FIELDS.map((field) => [field, snapshot[field]]),
  );
}

router.get("/healthz", (_req, res) => {
  const data = HealthCheckResponse.parse({ status: "ok" });
  res.json(data);
});

router.get("/readyz", async (req, res) => {
  try {
    await db.execute(sql`SELECT 1`);
    if (!(await processSchemaGate.shouldRun())) {
      const missing = [...processSchemaGate.snapshot().missing];
      // Logging is owned by processSchemaGate: one rate-limited
      // SCHEMA_BEHIND_MIGRATIONS error per minute shared with the workers,
      // not one log line every time an orchestrator probes /readyz.
      // Omit exact table/column names on the unauthenticated probe in
      // production; operators can inspect them in logs or /api/owner/alerts.
      if (process.env.NODE_ENV === "production") {
        res.status(503).json({
          status: "error",
          reason: "schema-behind",
          action: MISSING_SCHEMA_HINT,
        });
        return;
      }
      res.status(503).json({ status: "error", missingSchema: missing, action: MISSING_SCHEMA_HINT });
      return;
    }
    // A worker loop that stopped ticking is invisible from the outside: the API
    // answers, the queues fill, and nothing is red. `staleWorkers` names them so
    // a platform can alert on a non-empty array. It is deliberately not a 503 —
    // every resumed instance reads stale until its first pass lands, and a probe
    // that flaps on cold starts trains nobody to read it.
    const snapshots = backgroundWorkerSnapshots();
    const workers = snapshots.map(publicWorkerSnapshot);
    const staleWorkers = staleBackgroundWorkers(snapshots);
    // `?strict=1` turns stale workers into a 503. The default stays a 200
    // because a cold-starting instance is stale until its first pass lands
    // and a flapping probe teaches nobody to read it — but an external uptime
    // monitor that keys off the status code alone needs this opt-in or it
    // will never see a silently dead worker loop.
    const strict = ["1", "true", "yes"].includes(
      typeof req.query?.strict === "string" ? req.query.strict.toLowerCase() : "",
    );
    if (strict && staleWorkers.length > 0) {
      logger.warn(
        { staleWorkers },
        "Strict readiness probe failed: stale workers",
      );
      res.status(503).json({ status: "error", reason: "stale-workers", staleWorkers });
      return;
    }
    res.json({
      status: "ok",
      workers,
      staleWorkers,
    });
  } catch (err) {
    logger.error({ err }, "Readiness check failed");
    res.status(503).json({ status: "error" });
  }
});

export default router;
