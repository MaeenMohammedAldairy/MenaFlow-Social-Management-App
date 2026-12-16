export const SHUTDOWN_TIMEOUT_MS = 15_000;
export const POOL_END_TIMEOUT_MS = 5_000;

export type ShutdownLogger = {
  info: (obj: Record<string, unknown>, msg: string) => void;
  warn: (obj: Record<string, unknown>, msg: string) => void;
  error: (obj: Record<string, unknown>, msg: string) => void;
};

/**
 * Waits for `pool.end()` up to `timeoutMs` so a leaked or hung database socket
 * cannot freeze graceful shutdown forever. Returns `true` when the pool drained
 * cleanly before the deadline.
 */
export async function closePoolWithTimeout(
  pool: { end: () => Promise<void> },
  log: Pick<ShutdownLogger, "warn">,
  timeoutMs: number = POOL_END_TIMEOUT_MS,
): Promise<boolean> {
  let timedOut = false;
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      log.warn({ timeoutMs }, "Database pool shutdown timed out; forcing exit");
      resolve();
    }, timeoutMs);
  });
  try {
    await Promise.race([pool.end(), deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
  return !timedOut;
}

/**
 * Builds a single-flight shutdown handler shared by the API server and the
 * standalone worker process: repeated `SIGINT`/`SIGTERM` signals join the same
 * promise, work is bounded by `timeoutMs`, and the database pool is closed with
 * its own deadline before calling `exit`.
 */
export function createGracefulShutdown(options: {
  label: string;
  log: ShutdownLogger;
  pool: { end: () => Promise<void> };
  cleanup: () => Promise<void>;
  onTimeout?: (signal: NodeJS.Signals) => void;
  timeoutMs?: number;
  poolTimeoutMs?: number;
  exit?: (code: number) => void;
}): (signal: NodeJS.Signals) => Promise<void> {
  const timeoutMs = options.timeoutMs ?? SHUTDOWN_TIMEOUT_MS;
  const poolTimeoutMs = options.poolTimeoutMs ?? POOL_END_TIMEOUT_MS;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  let inFlight: Promise<void> | null = null;

  return (signal: NodeJS.Signals) => {
    if (inFlight) return inFlight;

    options.log.info({ signal }, `${options.label} graceful shutdown started`);
    inFlight = (async () => {
      let failed = false;
      let timedOut = false;
      let timer: NodeJS.Timeout | undefined;
      const deadline = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          options.log.warn(
            { signal, timeoutMs },
            `${options.label} graceful shutdown timed out`,
          );
          options.onTimeout?.(signal);
          resolve();
        }, timeoutMs);
      });

      try {
        await Promise.race([
          options.cleanup().catch((error: unknown) => {
            failed = true;
            options.log.error(
              { err: error, signal },
              `${options.label} shutdown cleanup failed`,
            );
          }),
          deadline,
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }

      try {
        const poolClosed = await closePoolWithTimeout(
          options.pool,
          options.log,
          poolTimeoutMs,
        );
        if (!poolClosed) timedOut = true;
      } catch (error) {
        failed = true;
        options.log.error(
          { err: error, signal },
          `${options.label} database pool shutdown failed`,
        );
      }

      if (failed || timedOut) {
        exit(1);
        return;
      }
      options.log.info(
        { signal },
        `${options.label} graceful shutdown completed`,
      );
      exit(0);
    })();
    return inFlight;
  };
}
