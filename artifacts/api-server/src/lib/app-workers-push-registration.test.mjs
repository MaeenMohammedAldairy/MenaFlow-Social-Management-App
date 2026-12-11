import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// app-workers.ts imports the whole server dependency graph, so a static check
// keeps this test runnable with the repo's dependency-free node test runner.
test("every push worker is registered, including token retention", async () => {
  const source = await readFile(
    new URL("./app-workers.ts", import.meta.url),
    "utf8",
  );
  for (const name of [
    "push-notifications",
    "push-receipts",
    "push-token-retention",
    "push-notification-retention",
  ]) {
    assert.match(source, new RegExp(`"${name}"`), `missing worker: ${name}`);
  }
  // Token pruning used to be an exported function no queue ever called, so
  // tokens accumulated forever. It must be driven like any other queue.
  assert.match(source, /run: pruneStalePushTokens/);
  assert.match(source, /intervalMs: 6 \* 60 \* 60_000/);
  assert.match(
    source,
    /name: "push-token-retention",[\s\S]*?enabled: \(\) => true/,
    "token cleanup must still run when Expo delivery is disabled",
  );
  assert.match(
    source,
    /name: "push-notification-retention",[\s\S]*?enabled: \(\) => true/,
    "outbox cleanup must not depend on Expo credentials",
  );
});
