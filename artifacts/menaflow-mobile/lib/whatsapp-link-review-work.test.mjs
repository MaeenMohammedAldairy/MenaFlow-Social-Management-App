import test from "node:test";
import assert from "node:assert/strict";
import { saveLinkWork } from "./whatsapp-link-review-work.ts";

function plan(count, single = false) {
  return {
    single,
    busyKey: "accept",
    exclusions: new Map(),
    links: Array.from({ length: count }, (_, i) => ({
      reviewKey: `pair-${i}`,
      excluded: [],
      input: {
        firstMessageId: "offer",
        secondMessageId: `photo-${i}`,
        decision: "accepted",
      },
    })),
  };
}

test("retry submits only missing links, including unsubmitted chunks, and keeps their order", async () => {
  const work = plan(52);
  let calls = 0;
  const first = await saveLinkWork(work, {
    batch: async ({ decisions }) => {
      if (++calls === 2) throw Error("offline");
      return { results: decisions.map((_, i) => ({ ok: i !== 2 })) };
    },
  });
  assert.equal(first.saved.length, 24);
  const expected = [work.links[2], ...work.links.slice(25)];
  assert.deepEqual(first.retry.links, expected);
  const sent = [];
  const next = await saveLinkWork(first.retry, {
    batch: async ({ decisions }) => {
      sent.push(...decisions);
      return { results: decisions.map(() => ({ ok: true })) };
    },
  });
  assert.deepEqual(
    sent,
    expected.map((x) => x.input),
  );
  assert.equal(next.retry, null);
});

test("single review retry skips a saved primary and retains only failed siblings", async () => {
  const work = plan(3, true);
  const first = await saveLinkWork(work, {
    single: async () => ({}),
    batch: async () => ({ results: [{ ok: false }, { ok: true }] }),
  });
  assert.deepEqual(first.retry.links, [work.links[1]]);
  assert.equal(first.retry.single, false);
  const next = await saveLinkWork(first.retry, {
    batch: async () => ({ results: [{ ok: true }] }),
  });
  assert.equal(next.retry, null);
});

test("retrying failed album exclusions does not resubmit an accepted association", async () => {
  const work = plan(1, true);
  work.links[0].excluded = ["omit"];
  const first = await saveLinkWork(work, {
    single: async () => ({ contentBundleId: "bundle" }),
    members: async () => {
      throw Error("offline");
    },
  });
  assert.deepEqual(first.retry.links, []);
  const writes = [];
  const next = await saveLinkWork(first.retry, {
    members: async (...args) => writes.push(args),
  });
  assert.deepEqual(writes, [
    ["bundle", { updates: [{ messageId: "omit", included: false }] }],
  ]);
  assert.equal(next.retry, null);
});

test("failed primary keeps the whole selection and does not send its siblings", async () => {
  const work = plan(3, true);
  let sent = false;
  const first = await saveLinkWork(work, {
    single: async () => {
      throw Error("offline");
    },
    batch: async () => {
      sent = true;
    },
  });
  assert.equal(sent, false);
  assert.deepEqual(first.retry, work);
});
