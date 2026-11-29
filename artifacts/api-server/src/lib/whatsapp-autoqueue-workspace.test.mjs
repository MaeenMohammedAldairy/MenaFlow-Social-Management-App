import assert from "node:assert/strict";
import test from "node:test";
import { runWhatsAppAutoQueueWorkspace } from "./whatsapp-autoqueue-workspace.ts";

test("confirmed linking runs even while AI quota pauses the bulk queue pass", async () => {
  const calls = [];
  const result = await runWhatsAppAutoQueueWorkspace("ws", {
    link: async (id) => { calls.push(`link:${id}`); },
    isQuotaPaused: async (id) => { calls.push(`quota:${id}`); return true; },
    queue: async () => { throw new Error("must not queue"); },
  });
  assert.deepEqual(calls, ["link:ws", "quota:ws"]);
  assert.deepEqual(result, { queued: 0, quotaPaused: true });
});

test("automatic queue follows confirmed linking and propagates linking failures", async () => {
  const calls = [];
  const services = {
    link: async () => { calls.push("link"); },
    isQuotaPaused: async () => { calls.push("quota"); return false; },
    queue: async () => { calls.push("queue"); return 3; },
  };
  assert.deepEqual(await runWhatsAppAutoQueueWorkspace("ws", services), { queued: 3, quotaPaused: false });
  assert.deepEqual(calls, ["link", "quota", "queue"]);
  await assert.rejects(runWhatsAppAutoQueueWorkspace("ws", { ...services, link: async () => { throw new Error("LINK_FAILED"); } }), /LINK_FAILED/);
  assert.deepEqual(calls, ["link", "quota", "queue"]);
});
