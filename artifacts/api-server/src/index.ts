import { pool } from "@workspace/db";
import app from "./app";
import { logger } from "./lib/logger";
import { logPoolErrors } from "./lib/pool-error-logging";
import {
  startBackgroundWorkerLoop,
  type BackgroundWorkerLoopHandle,
} from "./lib/background-worker-loop";
import { processWhatsAppMediaDownloadQueue } from "./lib/whatsapp-media-download";
import { cancelActiveWhatsAppSyncsOnShutdown } from "./lib/whatsapp-sync";
import { startAppWorkerLoops, type AppWorkerLoops } from "./lib/app-workers";
import { processSchemaGate } from "./lib/schema-readiness";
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

let mediaWorkerHandle: BackgroundWorkerLoopHandle | null = null;
let appWorkerLoops: AppWorkerLoops | null = null;
let shutdownPromise: Promise<void> | null = null;

const server = app.listen(port, "0.0.0.0", () => {
  logger.info({ host: "0.0.0.0", port }, "Server listening");
  void startQueuesOnceLocked();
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
  appWorkerLoops = startAppWorkerLoops("all", {
    excludeInlineMediaDownload: true,
  });
  if (
    process.env.WHATSAPP_MEDIA_DOWNLOAD_INLINE_WORKER_ENABLED === "true" &&
    process.env.WHATSAPP_MEDIA_DOWNLOAD_WORKER_ENABLED !== "false"
  ) {
    mediaWorkerHandle = startBackgroundWorkerLoop(
      "evolution-media-download",
      processWhatsAppMediaDownloadQueue,
      (error) => {
        logger.error(
          { err: error },
          "Evolution media inline worker poll failed",
        );
      },
      3_000,
      false,
      {
        beforeRun: () => processSchemaGate.shouldRun(),
        suppressErrorLog: (error) => processSchemaGate.noteError(error),
      },
    );
    logger.info("Evolution media inline worker started");
  } else {
    logger.info("Evolution media inline worker disabled");
  }
}

async function stopWorkers(): Promise<void> {
  const loops = appWorkerLoops;
  const mediaHandle = mediaWorkerHandle;
  appWorkerLoops = null;
  mediaWorkerHandle = null;
  await Promise.all([
    loops?.stop() ?? Promise.resolve(),
    mediaHandle?.stop() ?? Promise.resolve(),
  ]);
}

function startQueuesOnceLocked(): void {
  queueDriverController = startQueueDriverLockController({
    pool,
    onAcquire: startWorkers,
    onRelease: stopWorkers,
  });
}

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
    });
    await Promise.all([workersStopped, serverClosed]);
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
