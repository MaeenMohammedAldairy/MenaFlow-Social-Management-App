import { pool } from "@workspace/db";
import app from "./app";
import { logger } from "./lib/logger";
import {
  startBackgroundWorkerLoop,
  type BackgroundWorkerLoopHandle,
} from "./lib/background-worker-loop";
import { processWhatsAppMediaDownloadQueue } from "./lib/whatsapp-media-download";
import { cancelActiveWhatsAppSyncsOnShutdown } from "./lib/whatsapp-sync";
import { startAppWorkerLoops, type AppWorkerLoops } from "./lib/app-workers";
import { acquireQueueDriverLock, type QueueDriverLock } from "./lib/queue-driver-lock";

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

const server = app.listen(port, "0.0.0.0", (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ host: "0.0.0.0", port }, "Server listening");
  void startQueuesOnceLocked();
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
let queueDriverLock: QueueDriverLock | null = null;

async function startQueuesOnceLocked(): Promise<void> {
  queueDriverLock = await acquireQueueDriverLock({ pool });
  if (!queueDriverLock.ownsQueues) {
    logger.warn(
      {
        heldByAnother: queueDriverLock.heldByAnother,
        databaseConfigured: Boolean(process.env.DATABASE_URL?.trim()),
      },
      "Background queues not started in this process",
    );
    return;
  }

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
    );
    logger.info("Evolution media inline worker started");
  } else {
    logger.info("Evolution media inline worker disabled");
  }
}

function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shutdownPromise) return shutdownPromise;

  logger.info({ signal }, "API server graceful shutdown started");
  shutdownPromise = (async () => {
    const workersStopped = Promise.all([
      cancelActiveWhatsAppSyncsOnShutdown(),
      appWorkerLoops?.stop() ?? Promise.resolve(),
      mediaWorkerHandle?.stop() ?? Promise.resolve(),
    ]);
    const serverClosed = new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    await Promise.all([workersStopped, serverClosed]);
    await queueDriverLock?.release();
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
process.once("SIGINT", () => {
  void shutdown("SIGINT").catch((error: unknown) => {
    logger.error({ err: error }, "API server shutdown failed");
    process.exitCode = 1;
  });
});
