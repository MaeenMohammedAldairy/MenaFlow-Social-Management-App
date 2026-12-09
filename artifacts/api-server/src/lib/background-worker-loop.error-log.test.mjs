import assert from "node:assert/strict";
import test from "node:test";
import { startBackgroundWorkerLoop } from "./background-worker-loop.ts";

function delay(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

/** Runs a loop that always fails with `error`, until `failures` have happened. */
async function failingLoop(name, error, failures, options = {}) {
  const reported = [];
  let attempts = 0;
  const handle = startBackgroundWorkerLoop(
    name,
    async () => {
      attempts += 1;
      throw error;
    },
    (caught, context) => reported.push({ message: caught.message, context }),
    5,
    false,
    options,
  );
  while (attempts < failures) await delay(5);
  await handle.stop();
  return reported;
}

test("a fault that repeats every tick is reported once, then on a slow cadence", async () => {
  const reported = await failingLoop(
    "test-repeat-throttle",
    new Error("connection refused"),
    6,
    { errorLogIntervalMs: 60_000 },
  );

  // Six failed passes, one report: the stack trace an operator needs is the
  // first one, not the five identical ones behind it.
  assert.equal(reported.length, 1);
  assert.equal(reported[0].message, "connection refused");
  assert.equal(reported[0].context.consecutiveErrors, 1);
});

test("a different fault is reported at once", async () => {
  const reported = [];
  let attempts = 0;
  const handle = startBackgroundWorkerLoop(
    "test-repeat-changed",
    async () => {
      attempts += 1;
      throw new Error(
        attempts === 1 ? "connection refused" : "relation does not exist",
      );
    },
    (error, context) => reported.push({ message: error.message, context }),
    5,
    false,
    { errorLogIntervalMs: 60_000 },
  );
  while (attempts < 3) await delay(5);
  await handle.stop();

  assert.deepEqual(
    reported.map((entry) => entry.message),
    ["connection refused", "relation does not exist"],
  );
  // The new fault is the start of its own streak.
  assert.equal(reported[1].context.consecutiveErrors, 2);
});

test("an interval of zero reports every failure, with the rising count", async () => {
  // The throttle is the only thing keeping a repeating fault quiet: with it
  // opened, each failed pass is reported and carries its place in the streak.
  const reported = await failingLoop(
    "test-repeat-interval",
    new Error("connection refused"),
    4,
    { errorLogIntervalMs: 0 },
  );

  assert.equal(reported.length, 4);
  assert.deepEqual(
    reported.map((entry) => entry.context.consecutiveErrors),
    [1, 2, 3, 4],
  );
});

test("a recovered loop reports its next failure as a new fault", async () => {
  const reported = [];
  let attempts = 0;
  const handle = startBackgroundWorkerLoop(
    "test-repeat-recovered",
    async () => {
      attempts += 1;
      // fail, succeed, fail — the third pass is a new streak, not a repeat.
      if (attempts !== 2) throw new Error("connection refused");
      return 0;
    },
    (error, context) => reported.push({ message: error.message, context }),
    5,
    false,
    { errorLogIntervalMs: 60_000 },
  );
  while (attempts < 4) await delay(5);
  await handle.stop();

  assert.equal(reported.length, 2);
  assert.deepEqual(
    reported.map((entry) => entry.context.consecutiveErrors),
    [1, 1],
  );
});

test("a suppressed error is never reported, but still counted", async () => {
  const reported = [];
  let attempts = 0;
  const handle = startBackgroundWorkerLoop(
    "test-repeat-suppressed",
    async () => {
      attempts += 1;
      throw new Error("SCHEMA_BEHIND_MIGRATIONS");
    },
    (error) => reported.push(error),
    5,
    false,
    { suppressErrorLog: () => true },
  );
  while (attempts < 3) await delay(5);
  await handle.stop();

  assert.equal(reported.length, 0);
});
