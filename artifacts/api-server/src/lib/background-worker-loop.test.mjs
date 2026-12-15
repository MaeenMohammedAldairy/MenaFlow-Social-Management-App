import assert from "node:assert/strict";
import test from "node:test";
import {
  backgroundWorkerSnapshots,
  startBackgroundWorkerLoop,
} from "./background-worker-loop.ts";

function delay(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

test("runs distinct queues independently and reuses a loop by name", async () => {
  let firstQueueCalls = 0;
  let secondQueueCalls = 0;
  const firstQueue = startBackgroundWorkerLoop(
    "test-first-queue",
    async () => {
      firstQueueCalls += 1;
      return 0;
    },
    assert.fail,
    50,
  );
  const secondQueue = startBackgroundWorkerLoop(
    "test-second-queue",
    async () => {
      secondQueueCalls += 1;
      return 0;
    },
    assert.fail,
    50,
    false,
  );

  assert.equal(
    startBackgroundWorkerLoop(
      "test-second-queue",
      async () => 0,
      assert.fail,
      50,
      false,
    ),
    secondQueue,
  );
  await delay(20);
  await Promise.all([firstQueue.stop(), secondQueue.stop()]);

  assert.equal(firstQueueCalls, 1);
  assert.equal(secondQueueCalls, 1);
});

test("backs off while idle up to maxIdleIntervalMs and resets when busy", async () => {
  const timestamps = [];
  let busyOnNext = false;
  const loop = startBackgroundWorkerLoop(
    "test-backoff-queue",
    async () => {
      timestamps.push(Date.now());
      if (busyOnNext) {
        busyOnNext = false;
        return 1;
      }
      return 0;
    },
    assert.fail,
    20,
    false,
    { maxIdleIntervalMs: 60 },
  );

  await delay(140);
  busyOnNext = true;
  await delay(80);
  await loop.stop();

  assert.ok(
    timestamps.length >= 3,
    `expected >= 3 runs, got ${timestamps.length}`,
  );
  const gaps = timestamps.slice(1).map((t, i) => t - timestamps[i]);
  assert.ok(
    gaps.some((gap) => gap >= 35),
    `expected idle backoff gap >= 35ms, got ${JSON.stringify(gaps)}`,
  );

  const [snapshot] = backgroundWorkerSnapshots(Date.now()).filter(
    (entry) => entry.name === "test-backoff-queue",
  );
  assert.ok(snapshot);
  assert.equal(snapshot.intervalMs, 20);
  assert.equal(snapshot.stale, false);
  const stillHealthyAtBaseThreshold = backgroundWorkerSnapshots(
    Date.parse(snapshot.lastRunFinishedAt) + 1_000 * 3 + 15_000,
  ).find((entry) => entry.name === "test-backoff-queue");
  assert.equal(stillHealthyAtBaseThreshold?.stale, false);
});
