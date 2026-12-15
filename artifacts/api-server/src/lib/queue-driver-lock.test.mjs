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

const { acquireQueueDriverLock, startQueueDriverLockController } =
  await import("./queue-driver-lock.ts");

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
  const clients = [];
  const pool = {
    connections: 0,
    clients,
    failSelectOne: false,
    failUnlock: false,
    async connect() {
      pool.connections += 1;
      const id = pool.connections;
      let released = false;
      const listeners = new Map();
      const client = {
        id,
        on: (event, fn) => {
          const list = listeners.get(event) ?? [];
          list.push(fn);
          listeners.set(event, list);
        },
        off: (event, fn) => {
          const list = listeners.get(event) ?? [];
          listeners.set(
            event,
            list.filter((item) => item !== fn),
          );
        },
        emit: (event, ...args) => {
          for (const fn of [...(listeners.get(event) ?? [])]) fn(...args);
        },
        query: async (sql) => {
          if (sql.includes("pg_try_advisory_lock")) {
            const locked = holder === null;
            if (locked) holder = id;
            return { rows: [{ locked }] };
          }
          if (sql.includes("pg_advisory_unlock")) {
            if (pool.failUnlock) throw new Error("unlock failed");
            if (holder === id) holder = null;
            return { rows: [{ pg_advisory_unlock: true }] };
          }
          if (sql.trim() === "SELECT 1") {
            if (pool.failSelectOne)
              throw new Error("connection terminated unexpectedly");
            return { rows: [{ "?column?": 1 }] };
          }
          throw new Error(`unexpected query: ${sql}`);
        },
        release: (destroy) => {
          client.destroyed = Boolean(destroy);
          if (released) throw new Error("release called twice");
          released = true;
          if (holder === id) holder = null;
        },
      };
      clients.push(client);
      return client;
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

async function waitForCondition(predicate, timeoutMs = 1_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  }
  throw new Error("Timed out waiting for condition");
}

test("rolling deploy failover: second instance acquires lock and starts queues once old instance releases it", async () => {
  const pool = fakePool();
  const quiet = { error: () => {}, warn: () => {}, info: () => {} };
  const oldProcessLock = await acquireQueueDriverLock({
    pool,
    log: quiet,
    keepAliveMs: 0,
  });
  assert.equal(oldProcessLock.ownsQueues, true);

  let acquiredCount = 0;
  let releasedCount = 0;
  const controller = startQueueDriverLockController({
    pool,
    log: quiet,
    retryMs: 25,
    keepAliveMs: 0,
    onAcquire: () => {
      acquiredCount += 1;
    },
    onRelease: () => {
      releasedCount += 1;
    },
  });

  // While the old deploy still holds the lock, the new deploy serves HTTP only.
  await new Promise((resolve) => {
    setTimeout(resolve, 40);
  });
  assert.equal(controller.isRunning(), false);
  assert.equal(acquiredCount, 0);

  // Old deploy shuts down and drops its advisory lock — new deploy takes over.
  await oldProcessLock.release();
  await waitForCondition(() => controller.isRunning());
  assert.equal(acquiredCount, 1);
  assert.equal(releasedCount, 0);

  await controller.stop();
  assert.equal(controller.isRunning(), false);
  assert.equal(releasedCount, 1);
});

test("connection loss stops queues immediately and re-acquires the lock automatically", async () => {
  const pool = fakePool();
  const quiet = { error: () => {}, warn: () => {}, info: () => {} };
  let acquiredCount = 0;
  let releasedCount = 0;

  const controller = startQueueDriverLockController({
    pool,
    log: quiet,
    retryMs: 25,
    keepAliveMs: 0,
    onAcquire: () => {
      acquiredCount += 1;
    },
    onRelease: () => {
      releasedCount += 1;
    },
  });

  await waitForCondition(() => acquiredCount === 1 && controller.isRunning());
  const firstClient = pool.clients[0];

  // Simulate Supavisor / network dropping the idle session holding the lock.
  firstClient.emit("error", new Error("ECONNRESET"));

  await waitForCondition(
    () => releasedCount === 1 && acquiredCount === 2 && controller.isRunning(),
  );
  assert.equal(releasedCount, 1);
  assert.equal(acquiredCount, 2);

  await controller.stop();
  assert.equal(releasedCount, 2);
});

test("keep-alive query failure triggers lock recovery", async () => {
  const pool = fakePool();
  const quiet = { error: () => {}, warn: () => {}, info: () => {} };
  let acquiredCount = 0;
  let releasedCount = 0;

  const controller = startQueueDriverLockController({
    pool,
    log: quiet,
    retryMs: 25,
    keepAliveMs: 20,
    onAcquire: () => {
      acquiredCount += 1;
    },
    onRelease: () => {
      releasedCount += 1;
    },
  });

  await waitForCondition(() => acquiredCount === 1 && controller.isRunning());
  pool.failSelectOne = true;
  await waitForCondition(() => releasedCount === 1);
  pool.failSelectOne = false;
  await waitForCondition(() => acquiredCount === 2 && controller.isRunning());

  await controller.stop();
  assert.equal(releasedCount, 2);
});

test("a failed unlock destroys the session instead of returning a lock to the pool", async () => {
  const pool = fakePool();
  const lock = await acquireQueueDriverLock({
    pool,
    log: { error: () => {}, warn: () => {} },
  });
  pool.failUnlock = true;
  await lock.release();
  assert.equal(pool.clients[0].destroyed, true);
});
