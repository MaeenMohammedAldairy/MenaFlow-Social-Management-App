import { pool } from "@workspace/db";
import { logger } from "./lib/logger";
import { logPoolErrors } from "./lib/pool-error-logging";
import { runAppWorkersOnce, startAppWorkerLoops } from "./lib/app-workers";
import { workerTickBudgetMs } from "./lib/worker-tick-policy";
import {
  acquireQueueDriverLock,
  startQueueDriverLockController,
} from "./lib/queue-driver-lock";

logPoolErrors(pool, logger);

const selectedName = process.env.MENA_WORKER_NAME?.trim() || "all";
const tickOnly = process.env.MENA_WORKER_RUN_ONCE === "true";

/**
 * `MENA_WORKER_RUN_ONCE=true` runs one pass and exits, for anything that owns a
 * schedule but not a process: Vercel Cron pointed at a small service, a container
 * `sleep`-less entrypoint, a scheduled GitHub Action, `systemd`'s
 * `Type=oneshot`. It shares the worker list with the loops — see
 * `runAppWorkersOnce` — so a queue registered once is driven both ways.
 *
 * The budget applies here too; a worker service that always wants every queue
 * sets `MENA_WORKER_TICK_BUDGET_MS=0`.
 */
async function runOnceAndExit(): Promise<void> {
  let lost = false;
  const lock = await acquireQueueDriverLock({
    pool,
    onLost: () => {
      lost = true;
    },
  });
  if (!lock.ownsQueues) {
    logger.error(
      { heldByAnother: lock.heldByAnother },
      "Worker pass could not acquire queue-driver lock",
    );
    await pool.end();
    process.exit(1);
  }
  const started = Date.now();
  let result;
  try {
    result = await runAppWorkersOnce({
      only: selectedName === "all" ? null : [selectedName],
      budgetMs: workerTickBudgetMs(),
      shouldContinue: () => !lost,
    });
  } finally {
    await lock.release();
  }
  logger.info(
    {
      ran: result.ran,
      failed: result.failed,
      busy: result.busy,
      deferred: result.deferred,
      disabled: result.disabled,
      schemaBehind: result.schemaBehind,
      durationMs: Date.now() - started,
    },
    "MENA_WORKER_RUN_ONCE pass finished",
  );
  await pool.end();
  process.exit(
    lost || result.failed.length > 0 || (result.schemaBehind?.length ?? 0) > 0
      ? 1
      : 0,
  );
}

if (tickOnly) {
  void runOnceAndExit().catch(async (error: unknown) => {
    logger.error({ err: error }, "MENA_WORKER_RUN_ONCE pass failed");
    await pool.end().catch(() => undefined);
    process.exit(1);
  });
} else {
  let workerLoops: ReturnType<typeof startAppWorkerLoops> | null = null;
  const controller = startQueueDriverLockController({
    pool,
    keepProcessAlive: true,
    onAcquire: () => {
      workerLoops = startAppWorkerLoops(selectedName);
    },
    onRelease: async () => {
      const loops = workerLoops;
      workerLoops = null;
      await loops?.stop();
    },
  });

  async function shutdown(): Promise<void> {
    await controller.stop();
    await pool.end();
  }

  process.once("SIGINT", () => {
    void shutdown().catch((error: unknown) => {
      logger.error({ err: error }, "Worker shutdown failed");
      process.exitCode = 1;
    });
  });
  process.once("SIGTERM", () => {
    void shutdown().catch((error: unknown) => {
      logger.error({ err: error }, "Worker shutdown failed");
      process.exitCode = 1;
    });
  });
}
