import assert from "node:assert/strict";
import test from "node:test";
import { runWhatsAppAutoQueueWorkspace } from "./whatsapp-autoqueue-workspace.ts";

test("confirmed linking runs even while AI quota pauses the bulk queue pass", async () => {
  const calls = [];
  const result = await runWhatsAppAutoQueueWorkspace("ws", {
    link: async (id, quotaPaused) => {
      calls.push(`link:${id}`);
      // The link pass may ask the same question; it must get the pass's answer.
      assert.equal(await quotaPaused(), true);
    },
    isQuotaPaused: async (id) => {
      calls.push(`quota:${id}`);
      return true;
    },
    queue: async () => {
      throw new Error("must not queue");
    },
  });
  assert.deepEqual(calls, ["link:ws", "quota:ws"]);
  assert.deepEqual(result, { queued: 0, quotaPaused: true });
});

test("automatic queue follows confirmed linking and propagates linking failures", async () => {
  const calls = [];
  const services = {
    link: async () => {
      calls.push("link");
    },
    isQuotaPaused: async () => {
      calls.push("quota");
      return false;
    },
    queue: async () => {
      calls.push("queue");
      return 3;
    },
  };
  assert.deepEqual(await runWhatsAppAutoQueueWorkspace("ws", services), {
    queued: 3,
    quotaPaused: false,
  });
  assert.deepEqual(calls, ["link", "quota", "queue"]);
  await assert.rejects(
    runWhatsAppAutoQueueWorkspace("ws", {
      ...services,
      link: async () => {
        throw new Error("LINK_FAILED");
      },
    }),
    /LINK_FAILED/,
  );
  assert.deepEqual(calls, ["link", "quota", "queue"]);
});

test("the quota question is asked once per pass, however many times it is put", async () => {
  let asked = 0;
  const result = await runWhatsAppAutoQueueWorkspace("ws", {
    link: async (_id, quotaPaused) => {
      // Both the vision skip and a second look inside the same link pass.
      assert.equal(await quotaPaused(), true);
      assert.equal(await quotaPaused(), true);
    },
    isQuotaPaused: async () => {
      asked += 1;
      return true;
    },
    queue: async () => {
      throw new Error("must not queue");
    },
  });

  assert.equal(asked, 1);
  assert.deepEqual(result, { queued: 0, quotaPaused: true });
});

test("a quota query that fails does not cost the merchant his links", async () => {
  const calls = [];
  await assert.rejects(
    runWhatsAppAutoQueueWorkspace("ws", {
      link: async () => {
        calls.push("link");
      },
      isQuotaPaused: async () => {
        throw new Error("QUOTA_QUERY_FAILED");
      },
      queue: async () => {
        throw new Error("must not queue");
      },
    }),
    /QUOTA_QUERY_FAILED/,
  );
  assert.deepEqual(calls, ["link"]);
});
