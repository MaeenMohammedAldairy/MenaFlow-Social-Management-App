import assert from "node:assert/strict";
import { mock, test } from "node:test";
import express from "express";

const calls = [];
const workersMock = mock.module("../lib/app-workers.ts", {
  namedExports: {
    runAppWorkersOnce: async (options) => {
      calls.push(options);
      return { ran: ["product-publication"], failed: [], busy: [], deferred: [] };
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
    assert.deepEqual(calls, [{ only: ["product-publication"], budgetMs: 25_000 }]);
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
