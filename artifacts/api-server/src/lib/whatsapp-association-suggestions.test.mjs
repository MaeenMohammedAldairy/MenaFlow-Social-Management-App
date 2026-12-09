import assert from "node:assert/strict";
import test from "node:test";
import {
  extractProductIdentifiers,
  findWhatsAppAssociationSuggestions,
  findWhatsAppProductBundleSuggestions,
  hasConflictingProductModels,
  hasPendingWhatsAppSuggestionMedia,
  hasWhatsAppSuggestionMedia,
  selectAutoAcceptableProductBundleSuggestions,
} from "./whatsapp-association-suggestions.ts";

function message(overrides) {
  return {
    remoteMessageId: `remote-${overrides.id}`,
    senderId: "967770000001@s.whatsapp.net",
    textBody: null,
    caption: null,
    mediaAvailable: false,
    mediaGroupId: null,
    mediaGroupSource: null,
    messageTimestamp: "2026-12-08T10:00:00.000Z",
    createdAt: "2026-12-08T10:00:00.000Z",
    replyToRemoteId: null,
    mediaCount: 0,
    workspaceId: "ws-1",
    instanceName: "inst-1",
    groupId: "grp-1",
    groupJid: "120363000000000001@g.us",
    ...overrides,
  };
}

test("hasWhatsAppSuggestionMedia ignores pending/failed rows when storedMediaCount is tracked", () => {
  assert.equal(
    hasWhatsAppSuggestionMedia(
      message({ id: "m1", mediaAvailable: true, mediaCount: 2, storedMediaCount: 0, pendingMediaCount: 2 }),
    ),
    false,
  );
  assert.equal(
    hasPendingWhatsAppSuggestionMedia(
      message({ id: "m1", mediaAvailable: true, mediaCount: 2, storedMediaCount: 0, pendingMediaCount: 2 }),
    ),
    true,
  );
  assert.equal(
    hasWhatsAppSuggestionMedia(
      message({ id: "m2", mediaAvailable: true, mediaCount: 2, storedMediaCount: 1 }),
    ),
    true,
  );
  assert.equal(
    hasWhatsAppSuggestionMedia(
      message({ id: "m3", mediaAvailable: true, mediaCount: 1 }),
    ),
    true,
  );
});

test("findWhatsAppAssociationSuggestions links same-sender reply within window and isolates DMs/groups", () => {
  const source = message({
    id: "text-1",
    remoteMessageId: "wa-text-1",
    textBody: "ساعة ذكية مقاومة للماء السعر 15000 ريال",
    messageTimestamp: "2026-12-08T10:00:00.000Z",
  });
  const replyPhoto = message({
    id: "photo-1",
    remoteMessageId: "wa-photo-1",
    replyToRemoteId: "wa-text-1",
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
    messageTimestamp: "2026-12-08T10:00:05.000Z",
  });
  const dmPhoto = message({
    id: "photo-dm",
    remoteMessageId: "wa-photo-dm",
    replyToRemoteId: "wa-text-1",
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
    groupId: null,
  });
  const unstoredPhoto = message({
    id: "photo-pending",
    remoteMessageId: "wa-photo-pending",
    replyToRemoteId: "wa-text-1",
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 0,
    pendingMediaCount: 1,
  });

  const suggestionsMap = findWhatsAppAssociationSuggestions([
    source,
    replyPhoto,
    dmPhoto,
    unstoredPhoto,
  ]);
  const suggestions = suggestionsMap.get("text-1") ?? [];
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0]?.sourceMessageId, "text-1");
  assert.equal(suggestions[0]?.candidateMessageId, "photo-1");
  assert.equal(suggestions[0]?.candidateMediaCount, 1);
});

test("extractProductIdentifiers & hasConflictingProductModels distinguish model codes", () => {
  const ids = extractProductIdentifiers("هاتف iPhone 15 Pro Max كود DL-5420");
  assert.ok(ids.models.has("family:iphone:15:max:pro"));
  assert.ok(ids.skus.has("code:dl-5420"));
  assert.equal(
    hasConflictingProductModels("iPhone 15 Pro Max", "iPhone 14 Pro"),
    true,
  );
  assert.equal(
    hasConflictingProductModels("iPhone 15 Pro", "iPhone 15 Pro شاحن أصلي"),
    false,
  );
});

test("findWhatsAppProductBundleSuggestions matches confirmed albums and blocks conflicting models", () => {
  const albumText = message({
    id: "m-text",
    remoteMessageId: "wa-1",
    textBody: "هاتف سامسونج Galaxy S24 Ultra ذاكرة 256GB ضمان الوكيل السعر 220000 ريال",
    messageTimestamp: "2026-12-08T10:00:00.000Z",
    mediaGroupId: null,
    mediaGroupSource: null,
  });
  const albumImage = message({
    id: "m-img",
    remoteMessageId: "wa-2",
    replyToRemoteId: "wa-1",
    mediaAvailable: true,
    mediaCount: 2,
    storedMediaCount: 2,
    messageTimestamp: "2026-12-08T10:00:02.000Z",
    mediaGroupId: "album-1",
    mediaGroupSource: "whatsapp_album",
  });
  const conflictingImage = message({
    id: "m-conflict",
    remoteMessageId: "wa-3",
    caption: "Galaxy S23 مستعمل 150000 ريال",
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
    messageTimestamp: "2026-12-08T10:00:04.000Z",
  });

  const bundlesMap = findWhatsAppProductBundleSuggestions([
    albumText,
    albumImage,
    conflictingImage,
  ]);
  const bundleList = bundlesMap.get("m-text") ?? [];
  assert.ok(bundleList.some((s) => s.candidateMessageId === "m-img"));
  assert.equal(
    bundleList.some((s) => s.candidateMessageId === "m-conflict"),
    false,
  );

  const autoAccepted = selectAutoAcceptableProductBundleSuggestions(bundlesMap);
  assert.ok(autoAccepted.some((s) => s.candidateMessageId === "m-img"));
});
