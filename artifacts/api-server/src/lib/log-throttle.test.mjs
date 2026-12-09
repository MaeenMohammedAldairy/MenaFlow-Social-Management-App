import assert from "node:assert/strict";
import test from "node:test";

const { createLogThrottle } = await import("./log-throttle.ts");

test("the first occurrence is reported and the repeats are not", () => {
  let at = 1_000;
  const throttle = createLogThrottle(60_000, { now: () => at });

  assert.equal(throttle.shouldLog("workspace-1"), true);
  assert.equal(throttle.shouldLog("workspace-1"), false);
  at += 30_000;
  assert.equal(throttle.shouldLog("workspace-1"), false);
});

test("the same key is reported again once the interval has passed", () => {
  let at = 1_000;
  const throttle = createLogThrottle(60_000, { now: () => at });

  assert.equal(throttle.shouldLog("workspace-1"), true);
  at += 60_000;
  assert.equal(throttle.shouldLog("workspace-1"), true);
});

test("a different key is a different problem and is reported at once", () => {
  const throttle = createLogThrottle(60_000, { now: () => 1_000 });

  assert.equal(throttle.shouldLog("workspace-1"), true);
  assert.equal(throttle.shouldLog("workspace-2"), true);
  assert.equal(throttle.shouldLog("workspace-1"), false);
});

test("clear forgets every key", () => {
  const throttle = createLogThrottle(60_000, { now: () => 1_000 });
  assert.equal(throttle.shouldLog("workspace-1"), true);
  throttle.clear();
  assert.equal(throttle.shouldLog("workspace-1"), true);
});

test("the map stays bounded when keys are unbounded", () => {
  const throttle = createLogThrottle(60_000, { now: () => 1_000, limit: 3 });
  for (let index = 0; index < 10; index += 1)
    throttle.shouldLog(`key-${index}`);
  // The oldest keys were evicted, so they are reported again as new.
  assert.equal(throttle.shouldLog("key-0"), true);
  assert.equal(throttle.shouldLog("key-9"), false);
});
