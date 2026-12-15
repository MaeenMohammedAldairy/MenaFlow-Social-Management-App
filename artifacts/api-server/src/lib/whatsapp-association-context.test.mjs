/**
 * The boundary between a database row and a suggestion input.
 *
 * Everything downstream — the eight suggestion engines, auto-accept, the review
 * queue — reads `WhatsAppSuggestionMessage`, never the row. So this conversion is
 * where a null timestamp, a missing media row or an unnormalised sender either
 * survives correctly or turns one supplier into two people.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { mock } from "node:test";

const table = (name) => ({ __table: name });
mock.module("@workspace/db", {
  namedExports: {
    db: {},
    menaWhatsAppMessages: table("menaWhatsAppMessages"),
    menaWhatsAppMessageMedia: table("menaWhatsAppMessageMedia"),
    menaWhatsAppContentAssociations: table("menaWhatsAppContentAssociations"),
  },
});
mock.module("@workspace/db/schema", {
  namedExports: {
    menaWhatsAppMessages: {},
    menaWhatsAppSenders: table("menaWhatsAppSenders"),
  },
});
mock.module("drizzle-orm", {
  namedExports: {
    and: () => null,
    eq: () => null,
    inArray: () => null,
    isNull: () => null,
    isNotNull: () => null,
    or: () => null,
    gte: () => null,
    lte: () => null,
    asc: () => null,
    desc: () => null,
    sql: () => null,
    ne: () => null,
    notInArray: () => null,
    exists: () => null,
  },
});

const { toWhatsAppSuggestionMessage } =
  await import("./whatsapp-association-context.ts");

const AT = new Date("2026-12-09T10:00:00.000Z");

function row(overrides = {}) {
  return {
    id: "m1",
    workspaceId: "ws",
    instanceName: "instance-a",
    groupId: "group-a",
    groupJid: "120363000000000001@g.us",
    remoteMessageId: "r-m1",
    senderId: "967777000001@s.whatsapp.net",
    replyToRemoteId: null,
    textBody: "ساعة NAVIFORCE 25000 ريال",
    caption: null,
    mediaAvailable: false,
    mediaGroupId: null,
    mediaGroupSource: null,
    messageTimestamp: AT,
    createdAt: AT,
    ...overrides,
  };
}

test("a row becomes a suggestion input with dates as ISO strings", () => {
  // The engines compare timestamps as strings on purpose: one representation,
  // no timezone drift between the API and the DB.
  const message = toWhatsAppSuggestionMessage(row());
  assert.equal(message.id, "m1");
  assert.equal(message.messageTimestamp, AT.toISOString());
  assert.equal(message.createdAt, AT.toISOString());
  assert.equal(message.textBody, "ساعة NAVIFORCE 25000 ريال");
});

test("a message with no timestamp keeps null rather than inventing now", () => {
  // A null provider timestamp is real (some webhooks omit it). Guessing `now`
  // would make an old message look brand new and win every proximity window.
  const message = toWhatsAppSuggestionMessage(
    row({ messageTimestamp: null, createdAt: AT }),
  );
  assert.equal(message.messageTimestamp, null);
  // The creation time is still there, which is what the engines fall back to.
  assert.equal(message.createdAt, AT.toISOString());
});

test("media counts default to zero, not to «unknown»", () => {
  // With no summary supplied, a row with `mediaAvailable: true` must still not
  // look like it has a stored photo — the count is the only trustworthy signal.
  const message = toWhatsAppSuggestionMessage(row({ mediaAvailable: true }));
  assert.equal(message.mediaCount, 0);
  assert.equal(message.storedMediaCount, 0);
  assert.equal(message.pendingMediaCount, 0);
  assert.equal(message.failedMediaCount, 0);
  assert.equal(message.expiredMediaCount, 0);
  assert.equal(message.mediaAvailable, true);
});

test("a supplied summary is carried through without recomputation", () => {
  const message = toWhatsAppSuggestionMessage(row(), {
    mediaCount: 4,
    storedMediaCount: 3,
    pendingMediaCount: 1,
    failedMediaCount: 0,
    expiredMediaCount: 0,
  });
  assert.equal(message.mediaCount, 4);
  assert.equal(message.storedMediaCount, 3);
  assert.equal(message.pendingMediaCount, 1);
});

test("a known alias makes one person out of a LID and a phone", () => {
  // The stored row carries a LID; the alias map proves it belongs to a phone.
  // Without resolving it, the same supplier's caption and photos compare as two
  // different people and never group.
  const aliases = new Map([["lid:184920173645", "phone:967777000001"]]);
  const resolved = toWhatsAppSuggestionMessage(
    row({ senderId: "184920173645@lid" }),
    undefined,
    aliases,
  );
  assert.equal(resolved.senderId, "phone:967777000001");
});

test("a sender with no alias is still made canonical, never dropped", () => {
  // The raw provider JID is folded to the canonical `phone:` key even when no
  // alias is known: that is the form every engine compares. An unresolved id is
  // still the best evidence there is, and dropping it would merge strangers.
  const message = toWhatsAppSuggestionMessage(row(), undefined, new Map());
  assert.equal(message.senderId, "phone:967777000001");

  // Both spellings of one human therefore arrive identical downstream.
  const jid = toWhatsAppSuggestionMessage(
    row({ senderId: "967777000001@s.whatsapp.net" }),
  );
  const plain = toWhatsAppSuggestionMessage(
    row({ senderId: "+967 777 000 001" }),
  );
  assert.equal(jid.senderId, plain.senderId);

  const missing = toWhatsAppSuggestionMessage(row({ senderId: null }));
  assert.equal(missing.senderId, null);
});

test("album and reply metadata survive so grouping can see them", () => {
  const message = toWhatsAppSuggestionMessage(
    row({
      mediaGroupId: "album-1",
      mediaGroupSource: "protocol_association",
      replyToRemoteId: "r-parent",
    }),
  );
  assert.equal(message.mediaGroupId, "album-1");
  assert.equal(message.mediaGroupSource, "protocol_association");
  assert.equal(message.replyToRemoteId, "r-parent");
});

test("scope fields are carried, because a DM must never become a product source", () => {
  const group = toWhatsAppSuggestionMessage(row());
  assert.equal(group.groupId, "group-a");
  assert.equal(group.groupJid, "120363000000000001@g.us");
  assert.equal(group.workspaceId, "ws");
  assert.equal(group.instanceName, "instance-a");

  const direct = toWhatsAppSuggestionMessage(
    row({ groupId: null, groupJid: null }),
  );
  assert.equal(direct.groupId, null);
  assert.equal(direct.groupJid, null);
});
