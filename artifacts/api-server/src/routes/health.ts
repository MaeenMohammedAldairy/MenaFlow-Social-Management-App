import { Router, type IRouter } from "express";
import { sql } from "drizzle-orm";
import { HealthCheckResponse } from "@workspace/api-zod";
import { db } from "@workspace/db";
import {
  backgroundWorkerSnapshots,
  staleBackgroundWorkers,
} from "../lib/background-worker-loop";
import { logger } from "../lib/logger";
import {
  MISSING_SCHEMA_HINT,
  processSchemaGate,
} from "../lib/schema-readiness.ts";

const router: IRouter = Router();

router.get("/healthz", (_req, res) => {
  const data = HealthCheckResponse.parse({ status: "ok" });
  res.json(data);
});

router.get("/readyz", async (_req, res) => {
  try {
    await db.execute(sql`SELECT 1`);
    if (!(await processSchemaGate.shouldRun())) {
      const missing = [...processSchemaGate.snapshot().missing];
      // Logging is owned by processSchemaGate: one rate-limited
      // SCHEMA_BEHIND_MIGRATIONS error per minute shared with the workers,
      // not one log line every time an orchestrator probes /readyz.
      res.status(503).json({ status: "error", missingSchema: missing, action: MISSING_SCHEMA_HINT });
      return;
    }
    // A worker loop that stopped ticking is invisible from the outside: the API
    // answers, the queues fill, and nothing is red. `staleWorkers` names them so
    // a platform can alert on a non-empty array. It is deliberately not a 503 —
    // every resumed instance reads stale until its first pass lands, and a probe
    // that flaps on cold starts trains nobody to read it.
    const workers = backgroundWorkerSnapshots();
    res.json({
      status: "ok",
      workers,
      staleWorkers: staleBackgroundWorkers(workers),
    });
  } catch (err) {
    logger.error({ err }, "Readiness check failed");
    res.status(503).json({ status: "error" });
  }
});

export default router;
