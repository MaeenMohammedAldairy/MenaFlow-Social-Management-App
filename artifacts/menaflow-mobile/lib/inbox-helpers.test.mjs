import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  countInboxFilterConversations,
  isWhatsAppUnlinkedError,
  patchOlderMetaInboxPages,
} from "./inbox-helpers.ts";

const makeItem = (overrides = {}) => ({
  id: "item-1",
  platform: "facebook",
  kind: "message",
  externalId: "ext-1",
  conversationId: "conv-1",
  parentId: null,
  actorId: "actor-1",
  actorName: "معين الداعري",
  text: "مرحبا",
  media: [],
  occurredAt: "2026-12-10T21:43:00.000Z",
  replyText: null,
  replyExternalId: null,
  repliedAt: null,
  replyStatus: null,
  autoReplyStatus: null,
  autoReplyErrorCode: null,
  ...overrides,
});

test("countInboxFilterConversations counts grouped conversations rather than raw Meta items", () => {
  // 3 items from the same Facebook person (2 messages + 1 comment) + 7 WhatsApp threads = 8 total conversations
  const items = [
    makeItem({ id: "1", kind: "message" }),
    makeItem({ id: "2", kind: "message" }),
    makeItem({ id: "3", kind: "comment" }),
  ];

  assert.deepEqual(
    countInboxFilterConversations({
      items,
      platform: "all",
      showsWhatsApp: true,
      whatsappConversationCount: 7,
    }),
    {
      all: 8,
      message: 8,
      comment: 1,
    },
  );

  // Filtering by WhatsApp excludes Meta items
  assert.deepEqual(
    countInboxFilterConversations({
      items,
      platform: "whatsapp",
      showsWhatsApp: true,
      whatsappConversationCount: 7,
    }),
    {
      all: 7,
      message: 7,
      comment: 0,
    },
  );

  // Filtering by Facebook excludes WhatsApp
  assert.deepEqual(
    countInboxFilterConversations({
      items,
      platform: "facebook",
      showsWhatsApp: false,
      whatsappConversationCount: 7,
    }),
    {
      all: 1,
      message: 1,
      comment: 1,
    },
  );
});

test("patchOlderMetaInboxPages updates matching item in older pages and preserves referential stability otherwise", () => {
  const page1 = {
    items: [makeItem({ id: "older-1" })],
    hasMore: true,
    nextCursor: "c1",
  };
  const page2 = {
    items: [makeItem({ id: "older-2" })],
    hasMore: false,
    nextCursor: null,
  };

  const updated = patchOlderMetaInboxPages([page1, page2], "older-2", {
    replyText: "تم الرد",
    repliedAt: "2026-12-11T05:00:00.000Z",
    replyStatus: null,
  });

  assert.equal(updated[0], page1);
  assert.notEqual(updated[1], page2);
  assert.equal(updated[1].items[0].replyText, "تم الرد");

  const untouched = patchOlderMetaInboxPages([page1, page2], "missing-id", {
    replyText: "لا يوجد",
  });
  assert.equal(untouched[0], page1);
  assert.equal(untouched[1], page2);
});

test("isWhatsAppUnlinkedError detects 404 ApiError responses", () => {
  const err404 = Object.assign(
    new Error("لا يوجد حساب واتساب مرتبط بهذه المساحة."),
    {
      name: "ApiError",
      status: 404,
    },
  );
  const err502 = Object.assign(new Error("تعذّر التواصل مع خدمة واتساب."), {
    name: "ApiError",
    status: 502,
  });
  assert.equal(isWhatsAppUnlinkedError(err404), true);
  assert.equal(isWhatsAppUnlinkedError(err502), false);
  assert.equal(isWhatsAppUnlinkedError(new Error("network")), false);
});

test("inbox screens gate queries on workspace scopeReady and activeWorkspaceId", () => {
  const inboxScreen = readFileSync(
    new URL("../components/inbox/MetaInboxScreen.tsx", import.meta.url),
    "utf8",
  );
  assert.match(inboxScreen, /useWorkspace\(\)/);
  assert.match(inboxScreen, /whatsAppConnected === true/);
  assert.match(
    inboxScreen,
    /\["whatsapp-direct-inbox", userId \?\? "local", activeWorkspaceId\]/,
  );

  const metaThread = readFileSync(
    new URL("../app/inbox/[conversationId].tsx", import.meta.url),
    "utf8",
  );
  assert.match(metaThread, /useWorkspace\(\)/);
  assert.match(metaThread, /patchOlderMetaInboxPages/);

  const whatsAppThread = readFileSync(
    new URL(
      "../components/inbox/WhatsAppDirectInboxScreen.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(whatsAppThread, /useWorkspace\(\)/);
  assert.match(
    whatsAppThread,
    /\[\s*"whatsapp-direct-messages",\s*userId \?\? "local",\s*activeWorkspaceId,\s*selectedRemoteJid,?\s*\]/,
  );
});
