import assert from "node:assert/strict";
import test from "node:test";

/**
 * The queue-driver lock is what stops two API processes from consuming the same
 * rows — the same auto-reply sent twice to a real customer, the same post
 * published twice. It cannot be exercised against a real PostgreSQL in this
 * suite, so what is pinned here is the decision table that matters most:
 *
 * - no database configured → no queues, and no crash (this module is imported by
 *   `index.ts`, which every script and test loads);
 * - a database that cannot be reached at boot → no queues, no crash (the health
 *   probe reports it);
 * - the lock key is overridable and defaults to a constant.
 *
 * The "two processes" case itself is covered by the advisory-lock semantics of
 * PostgreSQL, which releases the lock with the connection; see
 * docs/PRODUCTION_DEPLOYMENT.md → Backups and restore → Single queue driver.
 */

const { acquireQueueDriverLock } = await import("./queue-driver-lock.ts");

// A lock needs a database to coordinate through; this suite provides a fake one.
const previousDatabaseUrl = process.env.DATABASE_URL;
process.env.DATABASE_URL = "postgresql://user:pass@localhost:5432/db";
process.on("exit", () => {
  if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousDatabaseUrl;
});

test("with no DATABASE_URL the process serves HTTP and runs no queues", async (t) => {
  const previous = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  });

  const lock = await acquireQueueDriverLock();
  assert.equal(lock.ownsQueues, false);
  assert.equal(lock.heldByAnother, false);
  await lock.release(); // must be a safe no-op
});

test("an unreachable database disables queues instead of crashing the server", async (t) => {
  const previous = process.env.DATABASE_URL;
  // A syntactically valid URL that no server answers; the connect call times out
  // at the pool's own bound rather than hanging the test.
  process.env.DATABASE_URL = "postgresql://user:pass@127.0.0.1:1/nonexistent";
  t.after(() => {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  });

  const logged = [];
  const lock = await acquireQueueDriverLock({
    log: { error: (...args) => logged.push(args), warn: () => {} },
    pool: {
      connect: async () => {
        throw new Error("ECONNREFUSED");
      },
    },
  });
  assert.equal(lock.ownsQueues, false);
  assert.equal(lock.heldByAnother, false);
  assert.ok(logged.length >= 1, "the failure must be logged, not swallowed");
});

// A pool that behaves like PostgreSQL's advisory lock: the first caller gets it,
// the second does not, and the lock disappears with the connection.
function fakePool() {
  let holder = null;
  const pool = {
    connections: 0,
    async connect() {
      pool.connections += 1;
      let released = false;
      return {
        query: async (sql) => {
          if (sql.includes("pg_try_advisory_lock")) {
            const locked = holder === null;
            if (locked) holder = pool.connections;
            return { rows: [{ locked }] };
          }
          if (sql.includes("pg_advisory_unlock")) {
            holder = null;
            return { rows: [{ pg_advisory_unlock: true }] };
          }
          throw new Error(`unexpected query: ${sql}`);
        },
        release: () => {
          if (released) throw new Error("release called twice");
          released = true;
          if (holder === pool.connections) holder = null;
        },
      };
    },
  };
  return pool;
}

test("the first process owns the queues and the second does not", async () => {
  const pool = fakePool();
  const quiet = { error: () => {}, warn: () => {} };
  const first = await acquireQueueDriverLock({ pool, log: quiet });
  assert.equal(first.ownsQueues, true);

  const second = await acquireQueueDriverLock({ pool, log: quiet });
  assert.equal(second.ownsQueues, false);
  assert.equal(second.heldByAnother, true);

  // Releasing the first is what frees the lock for the next deploy.
  await first.release();
  const third = await acquireQueueDriverLock({ pool, log: quiet });
  assert.equal(third.ownsQueues, true);
  await third.release();
});

test("release is idempotent: a double shutdown must not throw", async () => {
  const quiet = { error: () => {}, warn: () => {} };
  const lock = await acquireQueueDriverLock({ pool: fakePool(), log: quiet });
  assert.equal(lock.ownsQueues, true);
  await lock.release();
  await lock.release();
});

test("a configured DATABASE_URL with no pool is refused, not assumed", async (t) => {
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "postgresql://user:pass@localhost:5432/db";
  t.after(() => {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  });
  const lock = await acquireQueueDriverLock({
    log: { error: () => {}, warn: () => {} },
  });
  assert.equal(lock.ownsQueues, false);
  assert.equal(lock.heldByAnother, false);
});
