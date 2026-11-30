import assert from "node:assert/strict";
import { test } from "node:test";

import { metaInboxAwaitingReply } from "./inbox-awaiting.ts";

function item(overrides = {}) {
  return {
    id: "i1",
    platform: "instagram",
    kind: "message",
    repliedAt: null,
    replyStatus: null,
    autoReplyStatus: null,
    ...overrides,
  };
}

test("an unanswered item owes a reply", () => {
  assert.equal(metaInboxAwaitingReply(item()), true);
});

test("a manual reply closes the item", () => {
  assert.equal(
    metaInboxAwaitingReply(item({ repliedAt: "2026-11-30T10:00:00.000Z" })),
    false,
  );
});

test("a sent automatic reply closes the item", () => {
  assert.equal(metaInboxAwaitingReply(item({ autoReplyStatus: "sent" })), false);
});

test("an in-flight auto reply still counts as awaiting", () => {
  // queued/processing/sending mean nothing has reached the customer yet, so
  // hiding the item would claim a reply that does not exist.
  for (const status of ["queued", "processing", "sending", "failed", "skipped", "unknown"]) {
    assert.equal(
      metaInboxAwaitingReply(item({ autoReplyStatus: status })),
      true,
      status,
    );
  }
});
