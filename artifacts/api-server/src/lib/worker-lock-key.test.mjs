import assert from "node:assert/strict";
import test from "node:test";
import { resolveWorkerLockKey } from "./queue-driver-lock.ts";

test("resolveWorkerLockKey honors explicit env, defaults 'all' to 4711, and derives distinct keys per named worker", () => {
  assert.equal(resolveWorkerLockKey("all", {}), 4711);
  assert.equal(resolveWorkerLockKey("", {}), 4711);
  assert.equal(
    resolveWorkerLockKey("media-download", {
      MENAFLOW_WORKER_LOCK_KEY: "9001",
    }),
    9001,
  );
  const mediaKey = resolveWorkerLockKey("media-download", {});
  const syncKey = resolveWorkerLockKey("whatsapp-webhook-inbox", {});
  assert.notEqual(mediaKey, 4711);
  assert.notEqual(syncKey, 4711);
  assert.notEqual(mediaKey, syncKey);
  assert.equal(mediaKey, resolveWorkerLockKey("media-download", {}));
});
