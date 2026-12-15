import { pool } from "@workspace/db";
import { acquireQueueDriverLock } from "../lib/queue-driver-lock.ts";
import { Router, type IRouter, type Request, type Response } from "express";
import { logger } from "../lib/logger.ts";
import { runAppWorkersOnce } from "../lib/app-workers.ts";
import {
  backgroundWorkerSnapshots,
  staleBackgroundWorkers,
} from "../lib/background-worker-loop.ts";
import {
  decideWorkerTickAccess,
  parseWorkerTickWorkers,
  workerTickBudgetMs,
} from "../lib/worker-tick-policy.ts";

/**
 * `GET` / `POST /api/internal/worker-tick` — run one pass over the background queues.
 *
 * Every queue in this product (media downloads, product extraction, publication,
 * auto-replies, push) is normally driven by a `setInterval` inside the API
 * process. On a serverless deployment that timer only advances while an instance
 * is warm, so work that is *due* stays undone until a customer opens the app: on
 * 2026-11-27 that was four media rows past `next_attempt_at` and thirteen
 * extraction jobs past `next_run_at`. A scheduler needs a door to knock on, and
 * this is that door: the same worker list, one pass, then an answer.
 *
 * Both GET and POST run the exact same authenticated pass: Vercel Cron and most
 * hosted cron services only send GET, while `curl`/GitHub Actions typically send
 * POST. Authentication is identical (`Authorization: Bearer <secret>`), so
 * accepting GET does not widen who may invoke it.
 *
 * The access rules are in `worker-tick-policy.ts` and are checked before anything
 * else — including before any queue is touched — because with no secret
 * configured the route must not run at all. The response is deliberately the pass
 * result and nothing else: it never reads or writes a workspace's records in a
 * way the caller could learn from, so a scheduler can be given the secret without
 * giving it the data.
 *
 * Mounted with the health probes, ahead of the session middleware: a cron has no
 * session, and the secret is the credential.
 */
const router: IRouter = Router();

async function handleWorkerTick(req: Request, res: Response): Promise<void> {
  res.setHeader("Cache-Control", "no-store");
  const access = decideWorkerTickAccess({
    authorization: req.header("authorization") ?? null,
  });
  if (!access.allowed) {
    logger.warn(
      { code: access.code, method: req.method, path: req.path },
      "Background worker tick refused",
    );
    res
      .status(access.status)
      .json({ error: "تعذّر تنفيذ دورة العمال.", code: access.code });
    return;
  }

  let lockLost = false;
  const lock = await acquireQueueDriverLock({
    pool,
    onLost: () => {
      lockLost = true;
    },
  });
  if (!lock.ownsQueues) {
    res.status(503).json({
      error: "تعذّر الحصول على قفل العمال.",
      code: lock.heldByAnother
        ? "WORKER_DRIVER_BUSY"
        : "WORKER_DRIVER_UNAVAILABLE",
    });
    return;
  }
  const budgetMs = workerTickBudgetMs();
  try {
    const result = await runAppWorkersOnce({
      only: parseWorkerTickWorkers(
        typeof req.query?.workers === "string" ? req.query.workers : null,
      ),
      budgetMs,
      shouldContinue: () => !lockLost,
    });
    if (lockLost) {
      res
        .status(503)
        .json({ ...result, code: "WORKER_DRIVER_LOCK_LOST", budgetMs });
      return;
    }
    if (result.schemaBehind && result.schemaBehind.length > 0) {
      res.status(503).json({
        ...result,
        code: "SCHEMA_BEHIND_MIGRATIONS",
        budgetMs,
      });
      return;
    }
    if (result.failed.length > 0) {
      logger.error(
        { failed: result.failed, ran: result.ran.length },
        "Background worker pass reported failures",
      );
      res
        .status(503)
        .json({ ...result, code: "WORKER_TICK_PARTIAL_FAILURE", budgetMs });
      return;
    }
    res.json({ ...result, budgetMs });
  } catch (error) {
    logger.error({ err: error }, "Background worker pass failed to run");
    res
      .status(500)
      .json({ error: "تعذّر تنفيذ دورة العمال.", code: "WORKER_TICK_FAILED" });
  } finally {
    await lock.release();
  }
}

/**
 * `GET` / `POST /api/internal/worker-diagnostics` — the verbose worker snapshot.
 *
 * `/api/readyz` answers unauthenticated and therefore publishes no worker error
 * text: `lastError` is a Drizzle `Failed query: …` string, i.e. table and column
 * names, and a public probe has no business exposing the schema. The fields an
 * orchestrator needs for diagnosis live here instead, behind the same bearer
 * secret as `/internal/worker-tick`. It reads no workspace record and returns no
 * tenant data, so it needs no session either.
 */
async function handleWorkerDiagnostics(
  req: Request,
  res: Response,
): Promise<void> {
  res.setHeader("Cache-Control", "no-store");
  const access = decideWorkerTickAccess({
    authorization: req.header("authorization") ?? null,
  });
  if (!access.allowed) {
    logger.warn(
      { code: access.code, method: req.method, path: req.path },
      "Worker diagnostics refused",
    );
    res
      .status(access.status)
      .json({ error: "تعذّر عرض تشخيص العمال.", code: access.code });
    return;
  }
  const workers = backgroundWorkerSnapshots();
  res.json({ workers, staleWorkers: staleBackgroundWorkers(workers) });
}

// Written as explicit registrations (not `router.route(...)`) so
// `route-guards.test.mjs` scans both methods and checks their auth exemption.
router.get("/internal/worker-tick", async (req, res) => {
  await handleWorkerTick(req, res);
});
router.post("/internal/worker-tick", async (req, res) => {
  await handleWorkerTick(req, res);
});
router.get("/internal/worker-diagnostics", async (req, res) => {
  await handleWorkerDiagnostics(req, res);
});
router.post("/internal/worker-diagnostics", async (req, res) => {
  await handleWorkerDiagnostics(req, res);
});

export default router;
