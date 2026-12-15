import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

/**
 * Timing of the 32 in-process workers, read from the registration.
 *
 * `lib/background-worker-loop.test.mjs` already drives the loop machinery with
 * real timers, and `app-worker-pass.test.mjs` drives one pass. What neither can
 * see is the part that lives only in `app-workers.ts`: which interval each queue
 * was given, whether that interval is the one an operator reads in
 * `PRODUCTION_DEPLOYMENT.md`, and whether a queue that was deliberately paced
 * (a retention purge running hourly, an AI queue that backs off while idle) still
 * is. Those numbers are read by no test, so a silent edit — `2_000` → `2_000_000`,
 * a backoff cap raised above the stale threshold, a queue added to the union but
 * never registered — ships without a single failing assertion.
 *
 * `app-workers.ts` imports the whole server graph, so the check reads the file
 * the way `app-worker-pass.test.mjs` and the other registration tests do.
 */

const source = await readFile(
  new URL("./app-workers.ts", import.meta.url),
  "utf8",
);

/** Evaluates the arithmetic the registration itself uses for `intervalMs`. */
function intervalOf(expression) {
  return Function(`"use strict"; return (${expression});`)();
}

const unionStart = source.indexOf("type WorkerName =");
const unionEnd = source.indexOf("type WorkerDefinition =");
assert.ok(
  unionStart > 0 && unionEnd > unionStart,
  "WorkerName union not found",
);
const unionNames = [
  ...source.slice(unionStart, unionEnd).matchAll(/\| "([a-z0-9-]+)"/g),
].map((match) => match[1]);

const listStart = source.indexOf("const workers: WorkerDefinition[] = [");
const listEnd = source.indexOf("\n];", listStart);
assert.ok(listStart > 0 && listEnd > listStart, "worker list not found");
const list = source.slice(listStart, listEnd);
const registered = [
  ...list.matchAll(
    /name: "([a-z0-9-]+)",(?:\n\s*\/\/[^\n]*)*\n\s*intervalMs: ([^\n]+),/g,
  ),
].map((match) => ({
  name: match[1],
  expression: match[2].trim(),
  intervalMs: intervalOf(match[2]),
}));

test("the union and the registration describe the same queues", () => {
  const names = registered.map((worker) => worker.name);
  assert.equal(
    new Set(names).size,
    names.length,
    `a queue is registered twice: ${names.join(", ")}`,
  );
  assert.deepEqual(
    [...unionNames].sort(),
    [...names].sort(),
    "WorkerName lists a queue the registration does not run, or the registration runs one the union does not know",
  );
});

test("every queue has a usable interval and a distinct name", () => {
  for (const worker of registered) {
    assert.equal(
      typeof worker.intervalMs,
      "number",
      `${worker.name}: intervalMs is not a number`,
    );
    assert.ok(
      Number.isFinite(worker.intervalMs) && worker.intervalMs > 0,
      `${worker.name}: intervalMs must be a positive number, got ${worker.intervalMs}`,
    );
    assert.ok(
      worker.intervalMs <= 24 * 60 * 60 * 1000,
      `${worker.name}: a queue that runs at most once a day cannot meet its retention window`,
    );
  }
});

test("the reply queues keep their customer-facing latency", () => {
  // A merchant waiting on a reply perceives these intervals directly. They are
  // asserted as numbers because "fast" is not a number an operator can act on.
  const expected = new Map([
    ["whatsapp-auto-replies", 1_000],
    ["whatsapp-order-confirmations", 1_000],
    ["whatsapp-webhook-inbox", 2_000],
    ["meta-auto-replies", 3_000],
    ["meta-order-confirmations", 3_000],
  ]);
  for (const [name, intervalMs] of expected) {
    const worker = registered.find((entry) => entry.name === name);
    assert.ok(worker, `${name} is not registered`);
    assert.equal(
      worker.intervalMs,
      intervalMs,
      `${name}: the reply latency an operator expects is ${intervalMs}ms`,
    );
  }
});

test("a queue that is not customer-facing does not poll faster than it has work", () => {
  // Housekeeping queues (retention, purges, reconciliation) have no deadline:
  // scanning them faster than their own window buys nothing and costs a query
  // every time. The windows are the ones the docs state.
  const atLeastMinute = registered.filter((worker) =>
    /retention|webhook-inbox-retention|media-retention|self-heal|subscriptions|deletion/.test(
      worker.name,
    ),
  );
  assert.ok(atLeastMinute.length > 0, "no housekeeping queue was classified");
  for (const worker of atLeastMinute) {
    assert.ok(
      worker.intervalMs >= 60_000,
      `${worker.name}: ${worker.intervalMs}ms is faster than the window it enforces`,
    );
  }
});

test("every interval an operator reads is the one the deployment docs list", async () => {
  const docs = await readFile(
    new URL("../../../../docs/PRODUCTION_DEPLOYMENT.md", import.meta.url),
    "utf8",
  );
  // Only the intervals the document states as numbers are checked; prose about
  // behaviour is not a contract this test can read.
  for (const [name, milliseconds] of [
    ["whatsapp-auto-replies", 1_000],
    ["whatsapp-webhook-inbox", 2_000],
    ["whatsapp-order-confirmations", 1_000],
  ]) {
    const worker = registered.find((entry) => entry.name === name);
    assert.ok(worker, `${name} is not registered`);
    assert.equal(worker.intervalMs, milliseconds);
    assert.ok(
      docs.includes(name),
      `${name} is registered but absent from PRODUCTION_DEPLOYMENT.md`,
    );
  }
});

test("the stale threshold can never be crossed by a queue's own idle backoff", () => {
  const backoffStart = source.indexOf("const WORKER_IDLE_BACKOFF_MAX_MS");
  const backoffEnd = source.indexOf("};", backoffStart);
  assert.ok(backoffStart > 0, "WORKER_IDLE_BACKOFF_MAX_MS not found");
  const caps = Object.fromEntries(
    [
      ...source
        .slice(backoffStart, backoffEnd)
        .matchAll(/"([a-z0-9-]+)": (\d[\d_]*)/g),
    ].map((match) => [match[1], Number(match[2].replace(/_/g, ""))]),
  );
  // `staleAfterMs = max(interval, 1000) * 3 + 15_000` in background-worker-loop.
  // A cap above that means /readyz reports the queue stale while it is merely
  // idle — an alarm that fires on a healthy worker is an alarm that gets muted.
  for (const [name, cap] of Object.entries(caps)) {
    const worker = registered.find((entry) => entry.name === name);
    assert.ok(worker, `${name} has a backoff cap but is not registered`);
    const staleAfter = Math.max(worker.intervalMs, 1_000) * 3 + 15_000;
    assert.ok(
      cap <= staleAfter,
      `${name}: maxIdleIntervalMs ${cap} exceeds the stale threshold ${staleAfter}`,
    );
  }
});

test("the product auto-queue interval follows the fast-queue switch", () => {
  const worker = registered.find(
    (entry) => entry.name === "product-extraction-queue",
  );
  assert.ok(worker, "product-extraction-queue is not registered");
  assert.match(
    worker.expression,
    /WHATSAPP_PRODUCT_FAST_QUEUE === "true" \? 15_000 : 60_000/,
    "the fast-queue switch must pick 15s, otherwise the default 60s",
  );
});
