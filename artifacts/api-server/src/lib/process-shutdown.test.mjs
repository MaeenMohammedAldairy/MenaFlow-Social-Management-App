import assert from "node:assert/strict";
import test from "node:test";
import {
  closePoolWithTimeout,
  createGracefulShutdown,
} from "./process-shutdown.ts";

function silentLogger() {
  const entries = { info: [], warn: [], error: [] };
  return {
    entries,
    info: (obj, msg) => entries.info.push({ obj, msg }),
    warn: (obj, msg) => entries.warn.push({ obj, msg }),
    error: (obj, msg) => entries.error.push({ obj, msg }),
  };
}

test("closePoolWithTimeout returns false when pool.end hangs past the deadline", async () => {
  const log = silentLogger();
  const closed = await closePoolWithTimeout(
    { end: () => new Promise(() => {}) },
    log,
    25,
  );
  assert.equal(closed, false);
  assert.equal(log.entries.warn.length, 1);
});

test("createGracefulShutdown deduplicates concurrent signals and exits 0 on clean drain", async () => {
  const log = silentLogger();
  let cleanupCalls = 0;
  let poolEnds = 0;
  const exits = [];
  const shutdown = createGracefulShutdown({
    label: "Test",
    log,
    pool: {
      end: async () => {
        poolEnds += 1;
      },
    },
    cleanup: async () => {
      cleanupCalls += 1;
      await new Promise((resolve) => {
        setTimeout(resolve, 15);
      });
    },
    exit: (code) => exits.push(code),
  });

  await Promise.all([shutdown("SIGTERM"), shutdown("SIGINT")]);
  assert.equal(cleanupCalls, 1);
  assert.equal(poolEnds, 1);
  assert.deepEqual(exits, [0]);
});

test("createGracefulShutdown invokes onTimeout and exits 1 when cleanup or pool hangs", async () => {
  const log = silentLogger();
  const exits = [];
  let timedOutSignal = null;
  const shutdown = createGracefulShutdown({
    label: "Test",
    log,
    pool: { end: () => new Promise(() => {}) },
    cleanup: () => new Promise(() => {}),
    onTimeout: (signal) => {
      timedOutSignal = signal;
    },
    timeoutMs: 20,
    poolTimeoutMs: 20,
    exit: (code) => exits.push(code),
  });

  await shutdown("SIGTERM");
  assert.equal(timedOutSignal, "SIGTERM");
  assert.deepEqual(exits, [1]);
});
