import { pool } from "@workspace/db";
import app from "./app";
import { logger } from "./lib/logger";
import { logPoolErrors } from "./lib/pool-error-logging";
import { cancelActiveWhatsAppSyncsOnShutdown } from "./lib/whatsapp-sync";
import { startAppWorkerLoops, type AppWorkerLoops } from "./lib/app-workers";
import {
  startQueueDriverLockController,
  type QueueDriverController,
} from "./lib/queue-driver-lock";

logPoolErrors(pool, logger);

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

let appWorkerLoops: AppWorkerLoops | null = null;
let shutdownPromise: Promise<void> | null = null;

const server = app.listen(port, "0.0.0.0", () => {
  logger.info({ host: "0.0.0.0", port }, "Server listening");
  if (process.env.MENA_API_WORKERS_ENABLED !== "false") {
    startQueuesOnceLocked();
  } else {
    logger.info(
      "API background workers disabled; an external driver is required",
    );
  }
});

// The listen callback receives no error; a bind failure (e.g. EADDRINUSE) is
// emitted as an "error" event and would otherwise crash with an unlogged stack.
server.on("error", (err) => {
  logger.error({ err, port }, "Error listening on port");
  process.exit(1);
});

/**
 * Queues start only after this process proves it owns them.
 *
 * The lock is advisory and lives in PostgreSQL (see queue-driver-lock.ts). Two
 * consequences are deliberate:
 *
 * - An instance that loses the race still serves HTTP. It is a valid replica
 *   behind a load balancer; it just does not touch queues whose ownership it
 *   cannot prove.
 * - Starting the queues is asynchronous, so a slow database delays them without
 *   delaying the listener. The `/readyz` probe reports the database either way.
 */
let queueDriverController: QueueDriverController | null = null;

function startWorkers(): void {
  // Every queue, including media downloads, has exactly one registration in
  // app-workers. The former inline media loop ran this same queue a second way.
  appWorkerLoops = startAppWorkerLoops("all");
}

async function stopWorkers(): Promise<void> {
  const loops = appWorkerLoops;
  appWorkerLoops = null;
  await loops?.stop();
}

function startQueuesOnceLocked(): void {
  queueDriverController = startQueueDriverLockController({
    pool,
    onAcquire: startWorkers,
    onRelease: stopWorkers,
  });
}

const SHUTDOWN_TIMEOUT_MS = 15_000;

function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shutdownPromise) return shutdownPromise;

  logger.info({ signal }, "API server graceful shutdown started");
  shutdownPromise = (async () => {
    const workersStopped = Promise.all([
      cancelActiveWhatsAppSyncsOnShutdown(),
      queueDriverController?.stop() ?? stopWorkers(),
    ]);
    const serverClosed = new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
      server.closeIdleConnections?.();
    });
    let timeoutId: NodeJS.Timeout | undefined;
    const shutdownTimedOut = new Promise<void>((resolve) => {
      timeoutId = setTimeout(() => {
        logger.warn(
          { signal, timeoutMs: SHUTDOWN_TIMEOUT_MS },
          "Graceful shutdown timed out; forcing open HTTP connections closed",
        );
        server.closeAllConnections?.();
        resolve();
      }, SHUTDOWN_TIMEOUT_MS);
      timeoutId.unref();
    });
    await Promise.race([
      Promise.all([workersStopped, serverClosed]),
      shutdownTimedOut,
    ]);
    if (timeoutId) clearTimeout(timeoutId);
    await pool.end();
    logger.info({ signal }, "API server graceful shutdown completed");
  })();
  return shutdownPromise;
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    void shutdown(signal).catch((error: unknown) => {
      logger.error({ err: error }, "API server shutdown failed");
      process.exitCode = 1;
    });
  });
}
