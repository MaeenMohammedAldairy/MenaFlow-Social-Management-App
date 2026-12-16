import { createHash } from "node:crypto";
import { logger } from "./logger.ts";

/**
 * The one thing this module needs from a database: hand out a connection that
 * lives as long as the lock. Injected rather than imported so that (a) the lock
 * stays usable from a test without `@workspace/db`'s schema directory resolving,
 * and (b) `index.ts` passes the real pool while tests pass a fake.
 */
export type LockConnection = {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  release: (destroy?: boolean | Error) => void;
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  off?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => unknown;
};

export type LockPool = {
  connect: () => Promise<LockConnection>;
};

export type LockLogger = {
  error: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  info?: (...args: unknown[]) => void;
};

/**
 * A second process on the same deployment must not run the queues.
 *
 * Every worker in this product is a `setInterval` inside the API process
 * (`index.ts` → `startAppWorkerLoops`). That is correct for exactly one process.
 * A second one — a rolling deploy that overlaps for a few seconds, a "scale to 2"
 * in a hosting dashboard, or someone starting the API twice by hand — would
 * consume the same rows: the same media download runs twice, the same
 * publication is attempted twice, the same auto-reply is sent twice to a real
 * customer.
 *
 * ## How the lock works
 *
 * One dedicated connection holds a session-level advisory lock for as long as
 * it lives (not a transaction-level lock, which is why Supavisor transaction
 * pooling on port 6543 is incompatible), and that connection is kept open on
 * purpose. PostgreSQL
 * releases the lock when the connection ends, so a crashed or killed process
 * cannot leave a lock behind that blocks the next deploy — the failure mode that
 * makes naive lock files dangerous.
 *
 * The lock key is a constant chosen for this product (`MENAFLOW_WORKER_LOCK_KEY`,
 * default `4711`). It is advisory: nothing in the schema depends on it, and a
 * deployment that deliberately wants two queue drivers (not supported today, but
 * neither forbidden) can set different keys.
 *
 * ## What happens when the database is not configured
 *
 * This module is imported by `index.ts`, which some scripts and tests load
 * without a database. It therefore never connects at import time, and
 * `acquireQueueDriverLock()` resolves `"unavailable"` instead of throwing when
 * `DATABASE_URL` is absent. The caller decides: the API keeps serving HTTP (it is
 * still a valid replica behind a load balancer) and simply does not start its
 * queues, because a queue driver whose ownership it cannot prove is the exact
 * bug this prevents.
 */

export type QueueDriverLock = {
  /** Resolves once the lock is held (or the database is unavailable). */
  acquired: boolean;
  /** True when this process owns the queues and should start them. */
  ownsQueues: boolean;
  /** True when a database was configured but another process holds the lock. */
  heldByAnother: boolean;
  /** Releases the lock by ending the dedicated connection. Idempotent. */
  release: () => Promise<void>;
};

const defaultLockKey = 4711;
const defaultKeepAliveMs = 60_000;
const defaultRetryMs = 5_000;

function lockKey(): number {
  const raw = process.env.MENAFLOW_WORKER_LOCK_KEY?.trim();
  const parsed = raw ? Number(raw) : NaN;
  return Number.isInteger(parsed) ? parsed : defaultLockKey;
}

/**
 * Returns the PostgreSQL advisory lock key for a worker process.
 *
 * When `MENAFLOW_WORKER_LOCK_KEY` is explicitly configured it always wins.
 * Otherwise `"all"` (and omitted values) share the default key (`4711`), while
 * a single named worker receives a deterministic per-worker 31-bit positive
 * integer so separate single-worker containers do not block one another.
 */
export function resolveWorkerLockKey(
  workerName: string = "all",
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.MENAFLOW_WORKER_LOCK_KEY?.trim();
  const parsed = raw ? Number(raw) : NaN;
  if (Number.isInteger(parsed)) return parsed;
  const normalized = workerName.trim();
  if (!normalized || normalized === "all") return defaultLockKey;
  const digest = createHash("sha256")
    .update(`menaflow:worker:${normalized}`)
    .digest();
  const derived = digest.readUInt32BE(0) & 0x7fffffff;
  return derived === 0 || derived === defaultLockKey ? defaultLockKey + 1 : derived;
}

function lockRetryMs(): number {
  const raw = process.env.MENAFLOW_WORKER_LOCK_RETRY_MS?.trim();
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed >= 500 ? parsed : defaultRetryMs;
}

function detachListener(
  client: LockConnection,
  event: string,
  listener: (...args: unknown[]) => void,
): void {
  if (typeof client.off === "function") {
    client.off(event, listener);
  } else if (typeof client.removeListener === "function") {
    client.removeListener(event, listener);
  }
}

/**
 * Takes the lock if it is free, without waiting.
 *
 * `pg_try_advisory_lock` is used rather than the blocking variant: a second
 * instance must come up and answer HTTP immediately, not hang until the first one
 * exits. It goes through `pool.connect()` and holds that one client, so the lock
 * and the connection have the same lifetime.
 */
export async function acquireQueueDriverLock(
  options: {
    key?: number;
    log?: LockLogger;
    pool?: LockPool;
    keepAliveMs?: number;
    onLost?: () => void;
    quietHeldWarning?: boolean;
  } = {},
): Promise<QueueDriverLock> {
  const log = options.log ?? logger;
  const key = options.key ?? lockKey();
  const keepAliveMs = options.keepAliveMs ?? defaultKeepAliveMs;
  const noop = async () => {};

  if (!process.env.DATABASE_URL?.trim()) {
    // No database, therefore no queue work anyway (every worker reads one).
    return { acquired: false, ownsQueues: false, heldByAnother: false, release: noop };
  }

  const pool = options.pool;
  if (!pool) {
    // Caller did not supply the pool and one is configured: this is a wiring
    // mistake, not a runtime state. Refuse the lock rather than silently claim
    // queues this process cannot coordinate.
    log.error("Queue driver lock: no pool supplied while DATABASE_URL is configured");
    return { acquired: false, ownsQueues: false, heldByAnother: false, release: noop };
  }
  let client;
  try {
    client = await pool.connect();
  } catch (error) {
    // A database that is configured but unreachable at boot is a startup failure
    // in its own right; the health probe will say so. Do not crash the HTTP
    // server before it can report anything.
    log.error({ err: error }, "Queue driver lock: could not reach the database");
    return { acquired: false, ownsQueues: false, heldByAnother: false, release: noop };
  }

  try {
    const result = await client.query(
      "SELECT pg_try_advisory_lock($1) AS locked",
      [key],
    );
    const locked = result.rows[0]?.locked === true;
    if (!locked) {
      // Release the check-out; the lock belongs to someone else's connection and
      // this process has no reason to hold a pool slot.
      client.release();
      if (!options.quietHeldWarning) {
        log.warn(
          { key },
          "Queue driver lock is held by another process; this instance will serve HTTP without running queues",
        );
      }
      return { acquired: false, ownsQueues: false, heldByAnother: true, release: noop };
    }

    let released = false;
    let keepAliveTimer: ReturnType<typeof setInterval> | null = null;

    const cleanupConnectionHandlers = () => {
      if (keepAliveTimer) {
        clearInterval(keepAliveTimer);
        keepAliveTimer = null;
      }
      detachListener(client, "error", handleConnectionLost);
      detachListener(client, "end", handleConnectionEnded);
    };

    const handleLost = (reason: string, error?: unknown) => {
      if (released) return;
      released = true;
      cleanupConnectionHandlers();
      log.warn(
        { key, reason, ...(error ? { err: error } : {}) },
        "Queue driver lock connection lost; stopping queues until lock is re-acquired",
      );
      try {
        // Destroy the dead client instead of returning a broken socket to the pool.
        client.release(true);
      } catch {
        // Already closed/released.
      }
      options.onLost?.();
    };

    const handleConnectionLost = (error: unknown) => {
      handleLost("client_error", error);
    };
    const handleConnectionEnded = () => {
      handleLost("client_ended");
    };

    client.on?.("error", handleConnectionLost);
    client.on?.("end", handleConnectionEnded);

    // Keep the dedicated session warm so poolers (e.g. Supavisor) and NAT idle
    // timeouts do not silently reap the connection holding the advisory lock.
    if (keepAliveMs > 0) {
      keepAliveTimer = setInterval(() => {
        if (released) return;
        void client.query("SELECT 1").catch((error) => {
          handleLost("keepalive_failed", error);
        });
      }, keepAliveMs);
      keepAliveTimer.unref?.();
    }

    return {
      acquired: true,
      ownsQueues: true,
      heldByAnother: false,
      release: async () => {
        if (released) return;
        released = true;
        cleanupConnectionHandlers();
        let destroy = false;
        try {
          // Closing the connection is what actually drops the lock; the explicit
          // unlock keeps the intent readable and shortens the window if the pool
          // ever changes to keep connections alive.
          await client.query("SELECT pg_advisory_unlock($1)", [key]);
        } catch (error) {
          destroy = true;
          log.warn({ err: error }, "Queue driver lock: unlock query failed; closing the connection");
        } finally {
          client.release(destroy);
        }
      },
    };
  } catch (error) {
    client.release();
    log.error({ err: error }, "Queue driver lock: the lock query failed");
    return { acquired: false, ownsQueues: false, heldByAnother: false, release: noop };
  }
}

export type QueueDriverController = {
  isRunning: () => boolean;
  stop: () => Promise<void>;
};

/**
 * Resiliently acquires and maintains the PostgreSQL queue-driver lock across
 * zero-downtime rolling deploys and transient database/pooler disconnects.
 *
 * Without retry, a new container booting during a rolling deploy hits
 * `heldByAnother: true` while the old container is still draining, gives up
 * permanently, and leaves zero processes running background workers (media
 * downloads, webhook inbox, product extraction, publishing) once the old
 * container exits.
 */
export function startQueueDriverLockController(options: {
  pool?: LockPool;
  key?: number;
  retryMs?: number;
  keepAliveMs?: number;
  /** Keep standalone workers alive while waiting for another driver. */
  keepProcessAlive?: boolean;
  log?: LockLogger;
  onAcquire: () => void | Promise<void>;
  onRelease: () => void | Promise<void>;
}): QueueDriverController {
  const log = options.log ?? logger;
  const retryMs = options.retryMs ?? lockRetryMs();

  let stopped = false;
  let running = false;
  let activeLock: QueueDriverLock | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let warnedWaiting = false;
  let transition: Promise<void> = Promise.resolve();

  const clearRetry = () => {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const scheduleRetry = () => {
    if (stopped || running || retryTimer) return;
    if (!process.env.DATABASE_URL?.trim()) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      enqueueAttempt();
    }, retryMs);
    if (!options.keepProcessAlive) retryTimer.unref?.();
  };

  const enqueueTransition = (task: () => Promise<void>) => {
    transition = transition.then(task, task);
    return transition;
  };

  const handleLockLost = () => {
    void enqueueTransition(async () => {
      const wasRunning = running;
      activeLock = null;
      running = false;
      warnedWaiting = false;
      if (wasRunning) {
        try {
          await options.onRelease();
        } catch (error) {
          log.error({ err: error }, "Queue driver lock: failed to stop workers after lock loss");
        }
      }
      if (!stopped) {
        scheduleRetry();
      }
    });
  };

  const enqueueAttempt = () => {
    void enqueueTransition(async () => {
      if (stopped || running) return;
      const lock = await acquireQueueDriverLock({
        pool: options.pool,
        key: options.key,
        keepAliveMs: options.keepAliveMs,
        log,
        quietHeldWarning: warnedWaiting,
        onLost: handleLockLost,
      });

      if (stopped) {
        if (lock.ownsQueues) await lock.release();
        return;
      }

      if (!lock.ownsQueues) {
        if (!warnedWaiting) {
          warnedWaiting = true;
          log.warn(
            {
              heldByAnother: lock.heldByAnother,
              databaseConfigured: Boolean(process.env.DATABASE_URL?.trim()),
              retryMs,
            },
            "Background queues not started yet; will retry acquiring queue-driver lock",
          );
        }
        scheduleRetry();
        return;
      }

      activeLock = lock;
      warnedWaiting = false;
      running = true;
      try {
        await options.onAcquire();
      } catch (error) {
        log.error({ err: error }, "Queue driver lock: failed to start workers after acquiring lock");
        running = false;
        const lockToRelease = activeLock;
        activeLock = null;
        await lockToRelease?.release();
        if (!stopped) scheduleRetry();
      }
    });
  };

  enqueueAttempt();

  return {
    isRunning: () => running,
    stop: async () => {
      stopped = true;
      clearRetry();
      await enqueueTransition(async () => {
        const wasRunning = running;
        const lockToRelease = activeLock;
        running = false;
        activeLock = null;
        if (wasRunning) {
          await options.onRelease();
        }
        if (lockToRelease) {
          await lockToRelease.release();
        }
      });
    },
  };
}

