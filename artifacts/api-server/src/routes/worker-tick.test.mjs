import assert from "node:assert/strict";
import { mock, test } from "node:test";
import express from "express";

let lockAvailable = true;
let lockReleases = 0;
const dbMock = mock.module("@workspace/db", { namedExports: { pool: {} } });
const lockMock = mock.module("../lib/queue-driver-lock.ts", {
  namedExports: {
    acquireQueueDriverLock: async () => ({
      ownsQueues: lockAvailable,
      heldByAnother: !lockAvailable,
      release: async () => {
        lockReleases++;
      },
    }),
  },
});
test.after(() => {
  dbMock.restore();
  lockMock.restore();
});

const calls = [];
let nextResult = null;
const workersMock = mock.module("../lib/app-workers.ts", {
  namedExports: {
    runAppWorkersOnce: async (options) => {
      calls.push(options);
      return (
        nextResult ?? {
          ran: ["product-publication"],
          failed: [],
          busy: [],
          deferred: [],
        }
      );
    },
  },
});
test.after(() => workersMock.restore());

/**
 * The verbose worker snapshot behind `/internal/worker-diagnostics`. It is the
 * counterpart of `/readyz`, which answers unauthenticated and therefore omits
 * each worker's error text; the fields an operator needs for diagnosis live
 * here, behind the same bearer secret as the tick.
 */
let workerSnapshots = [];
const loopMock = mock.module("../lib/background-worker-loop.ts", {
  namedExports: {
    backgroundWorkerSnapshots: () => workerSnapshots,
    staleBackgroundWorkers: (entries) =>
      entries.filter((entry) => entry.stale).map((entry) => entry.name),
  },
});
test.after(() => loopMock.restore());

const snapshot = (overrides = {}) => ({
  name: "media-download",
  intervalMs: 30_000,
  startedAt: "2026-12-15T00:00:00.000Z",
  running: false,
  lastRunStartedAt: "2026-12-15T00:00:05.000Z",
  lastRunFinishedAt: "2026-12-15T00:00:06.000Z",
  lastRunDurationMs: 1_000,
  consecutiveErrors: 1,
  lastError:
    "Failed query: select * from mena_whatsapp_message_media where id = $1",
  lastErrorAt: "2026-12-15T00:00:06.000Z",
  stale: true,
  ...overrides,
});

const secret = "worker-tick-test-secret-at-least-24";
process.env.MENA_WORKER_TICK_SECRET = secret;
const { default: workerTickRouter } = await import("./worker-tick.ts");

const app = express();
app.use("/api", workerTickRouter);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => {
  server.once("listening", resolve);
});
const { port } = server.address();
test.after(() => {
  server.close();
  delete process.env.MENA_WORKER_TICK_SECRET;
});

for (const method of ["GET", "POST"]) {
  test(`${method} /api/internal/worker-tick runs one pass for schedulers that only send ${method}`, async () => {
    calls.length = 0;
    const res = await fetch(
      `http://127.0.0.1:${port}/api/internal/worker-tick?workers=product-publication`,
      { method, headers: { authorization: `Bearer ${secret}` } },
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const body = await res.json();
    assert.deepEqual(body.ran, ["product-publication"]);
    assert.equal(body.budgetMs, 25_000);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].only, ["product-publication"]);
    assert.equal(calls[0].budgetMs, 25_000);
    assert.equal(calls[0].shouldContinue(), true);
  });

  test(`${method} returns 503 naming missing migrations when the schema gate pauses the pass`, async () => {
    nextResult = {
      ran: [],
      failed: [],
      busy: [],
      disabled: [],
      deferred: ["product-publication"],
      processed: 0,
      durationMs: 0,
      schemaBehind: ["mena_whatsapp_webhook_inbox.dead_lettered_at"],
    };
    try {
      const res = await fetch(
        `http://127.0.0.1:${port}/api/internal/worker-tick`,
        { method, headers: { authorization: `Bearer ${secret}` } },
      );
      assert.equal(res.status, 503);
      const body = await res.json();
      assert.equal(body.code, "SCHEMA_BEHIND_MIGRATIONS");
      assert.deepEqual(body.schemaBehind, [
        "mena_whatsapp_webhook_inbox.dead_lettered_at",
      ]);
    } finally {
      nextResult = null;
    }
  });

  test(`${method} rejects missing or wrong bearer tokens before touching any worker`, async () => {
    calls.length = 0;
    for (const authorization of [
      undefined,
      "Bearer wrong-secret-value-at-least-24",
    ]) {
      const res = await fetch(
        `http://127.0.0.1:${port}/api/internal/worker-tick`,
        {
          method,
          headers: authorization ? { authorization } : {},
        },
      );
      assert.equal(res.status, 401);
    }
    assert.deepEqual(calls, []);
  });
}

test("a failed worker produces a non-success status for scheduler monitoring", async () => {
  nextResult = {
    ran: [],
    failed: [{ name: "push", error: "failure" }],
    busy: [],
    deferred: [],
  };
  try {
    const res = await fetch(
      `http://127.0.0.1:${port}/api/internal/worker-tick`,
      {
        headers: { authorization: `Bearer ${secret}` },
      },
    );
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, "WORKER_TICK_PARTIAL_FAILURE");
  } finally {
    nextResult = null;
  }
});

test("a tick refuses to run while another driver holds the lock", async () => {
  calls.length = 0;
  lockAvailable = false;
  try {
    const res = await fetch(
      `http://127.0.0.1:${port}/api/internal/worker-tick`,
      { headers: { authorization: `Bearer ${secret}` } },
    );
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, "WORKER_DRIVER_BUSY");
    assert.deepEqual(calls, []);
  } finally {
    lockAvailable = true;
  }
});

test("a tick releases its lock after a failure", async () => {
  const before = lockReleases;
  nextResult = {
    ran: [],
    failed: [{ name: "push", error: "failed" }],
    busy: [],
    deferred: [],
  };
  try {
    const res = await fetch(
      `http://127.0.0.1:${port}/api/internal/worker-tick`,
      { headers: { authorization: `Bearer ${secret}` } },
    );
    assert.equal(res.status, 503);
    assert.equal(lockReleases, before + 1);
  } finally {
    nextResult = null;
  }
});

for (const method of ["GET", "POST"]) {
  test(`${method} /api/internal/worker-diagnostics refuses every caller without the bearer`, async () => {
    for (const authorization of [
      undefined,
      "Bearer wrong-secret-value-at-least-24",
    ]) {
      const res = await fetch(
        `http://127.0.0.1:${port}/api/internal/worker-diagnostics`,
        {
          method,
          headers: authorization ? { authorization } : {},
        },
      );
      assert.equal(res.status, 401);
    }
  });

  test(`${method} /api/internal/worker-diagnostics publishes the error text /readyz withholds`, async () => {
    workerSnapshots = [snapshot()];
    try {
      const res = await fetch(
        `http://127.0.0.1:${port}/api/internal/worker-diagnostics`,
        {
          method,
          headers: { authorization: `Bearer ${secret}` },
        },
      );
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "no-store");
      const body = await res.json();
      assert.deepEqual(body.staleWorkers, ["media-download"]);
      assert.equal(body.workers.length, 1);
      assert.equal(body.workers[0].name, "media-download");
      assert.equal(body.workers[0].consecutiveErrors, 1);
      // The field the unauthenticated probe deliberately omits.
      assert.match(body.workers[0].lastError, /Failed query/);
    } finally {
      workerSnapshots = [];
    }
  });
}
