import assert from "node:assert/strict";
import { mock, test } from "node:test";
import express from "express";

let lockAvailable = true;
let lockReleases = 0;
const dbMock = mock.module("@workspace/db", { namedExports: { pool: {} } });
const lockMock = mock.module("../lib/queue-driver-lock.ts", { namedExports: {
  acquireQueueDriverLock: async () => ({ ownsQueues: lockAvailable, heldByAnother: !lockAvailable, release: async () => { lockReleases++; } }),
} });
test.after(() => { dbMock.restore(); lockMock.restore(); });

const calls = [];
let nextResult = null;
const workersMock = mock.module("../lib/app-workers.ts", {
  namedExports: {
    runAppWorkersOnce: async (options) => {
      calls.push(options);
      return nextResult ?? { ran: ["product-publication"], failed: [], busy: [], deferred: [] };
    },
  },
});
test.after(() => workersMock.restore());

const secret = "worker-tick-test-secret-at-least-24";
process.env.MENA_WORKER_TICK_SECRET = secret;
const { default: workerTickRouter } = await import("./worker-tick.ts");

const app = express();
app.use("/api", workerTickRouter);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => {server.once("listening", resolve)});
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
      assert.deepEqual(body.schemaBehind, ["mena_whatsapp_webhook_inbox.dead_lettered_at"]);
    } finally {
      nextResult = null;
    }
  });

  test(`${method} rejects missing or wrong bearer tokens before touching any worker`, async () => {
    calls.length = 0;
    for (const authorization of [undefined, "Bearer wrong-secret-value-at-least-24"]) {
      const res = await fetch(`http://127.0.0.1:${port}/api/internal/worker-tick`, {
        method,
        headers: authorization ? { authorization } : {},
      });
      assert.equal(res.status, 401);
    }
    assert.deepEqual(calls, []);
  });
}

test("a failed worker produces a non-success status for scheduler monitoring", async () => {
  nextResult = { ran: [], failed: [{ name: "push", error: "failure" }], busy: [], deferred: [] };
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/internal/worker-tick`, {
      headers: { authorization: `Bearer ${secret}` },
    });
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
    const res = await fetch(`http://127.0.0.1:${port}/api/internal/worker-tick`, { headers: { authorization: `Bearer ${secret}` } });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, "WORKER_DRIVER_BUSY");
    assert.deepEqual(calls, []);
  } finally { lockAvailable = true; }
});

test("a tick releases its lock after a failure", async () => {
  const before = lockReleases;
  nextResult = { ran: [], failed: [{ name: "push", error: "failed" }], busy: [], deferred: [] };
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/internal/worker-tick`, { headers: { authorization: `Bearer ${secret}` } });
    assert.equal(res.status, 503);
    assert.equal(lockReleases, before + 1);
  } finally { nextResult = null; }
});
