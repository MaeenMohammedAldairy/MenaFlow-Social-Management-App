import assert from "node:assert/strict";
import test from "node:test";
import { countLoadedConversations, metaInboxPersonId } from "./inbox-count.ts";

const item = (overrides = {}) => ({
  platform: "facebook",
  kind: "message",
  actorId: "person-1",
  conversationId: "conversation-1",
  externalId: "external-1",
  ...overrides,
});

test("counts WhatsApp rows alongside grouped Meta people", () => {
  assert.equal(countLoadedConversations([item(), item()], 7), 8);
  assert.equal(countLoadedConversations([], 0), 0);
  assert.equal(countLoadedConversations([], 8), 8);
});

test("groups by platform and uses the inbox identity fallbacks", () => {
  assert.equal(
    countLoadedConversations([item(), item({ platform: "instagram" })], 0),
    2,
  );
  const noActor = item({ actorId: null });
  assert.equal(metaInboxPersonId(noActor), "conversation-1");
  assert.equal(
    metaInboxPersonId(item({ actorId: null, conversationId: null })),
    "external-1",
  );
  assert.equal(
    metaInboxPersonId(item({ kind: "comment", actorId: null })),
    "external-1",
  );
});
