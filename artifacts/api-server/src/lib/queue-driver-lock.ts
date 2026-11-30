import { logger } from "./logger.ts";

/**
 * The one thing this module needs from a database: hand out a connection that
 * lives as long as the lock. Injected rather than imported so that (a) the lock
 * stays usable from a test without `@workspace/db`'s schema directory resolving,
 * and (b) `index.ts` passes the real pool while tests pass a fake.
 */
export type LockConnection = {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  release: () => void;
};

export type LockPool = {
  connect: () => Promise<LockConnection>;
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
 * One transaction holds a session-level advisory lock for as long as its
 * connection lives, and that connection is kept open on purpose. PostgreSQL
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

function lockKey(): number {
  const raw = process.env.MENAFLOW_WORKER_LOCK_KEY?.trim();
  const parsed = raw ? Number(raw) : NaN;
  return Number.isInteger(parsed) ? parsed : defaultLockKey;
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
  options: { key?: number; log?: typeof logger; pool?: LockPool } = {},
): Promise<QueueDriverLock> {
  const log = options.log ?? logger;
  const key = options.key ?? lockKey();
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
      log.warn(
        { key },
        "Queue driver lock is held by another process; this instance will serve HTTP without running queues",
      );
      return { acquired: false, ownsQueues: false, heldByAnother: true, release: noop };
    }

    let released = false;
    return {
      acquired: true,
      ownsQueues: true,
      heldByAnother: false,
      release: async () => {
        if (released) return;
        released = true;
        try {
          // Closing the connection is what actually drops the lock; the explicit
          // unlock keeps the intent readable and shortens the window if the pool
          // ever changes to keep connections alive.
          await client.query("SELECT pg_advisory_unlock($1)", [key]);
        } catch (error) {
          log.warn({ err: error }, "Queue driver lock: unlock query failed; closing the connection");
        } finally {
          client.release();
        }
      },
    };
  } catch (error) {
    client.release();
    log.error({ err: error }, "Queue driver lock: the lock query failed");
    return { acquired: false, ownsQueues: false, heldByAnother: false, release: noop };
  }
}

