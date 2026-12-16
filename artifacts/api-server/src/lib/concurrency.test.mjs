import assert from "node:assert/strict";
import test from "node:test";
import { runWithConcurrency } from "./concurrency.ts";

test("runWithConcurrency caps in-flight tasks and preserves result order", async () => {
  let active = 0;
  let peak = 0;
  const tasks = Array.from({ length: 12 }, (_, index) => async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => {
      setTimeout(resolve, (12 - index) * 2);
    });
    active -= 1;
    return index * 10;
  });

  const results = await runWithConcurrency(tasks, 4);
  assert.ok(peak <= 4, `expected peak concurrency <= 4, got ${peak}`);
  assert.deepEqual(
    results,
    Array.from({ length: 12 }, (_, index) => index * 10),
  );
});
