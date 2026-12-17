import assert from "node:assert/strict";
import test from "node:test";
import {
  filterWhatsAppMediaItems,
  hasEnabledWhatsAppSyncType,
  shouldSyncWhatsAppMessage,
} from "./whatsapp-sync-options.ts";

const media = [
  { mediaType: "image" },
  { mediaType: "video" },
  { mediaType: "audio" },
  { mediaType: "document" },
  { mediaType: "sticker" },
];

test("requires an enabled message or media type before starting a sync", () => {
  assert.equal(
    hasEnabledWhatsAppSyncType({
      syncMessagesEnabled: false,
      syncImagesEnabled: false,
      syncVideosEnabled: false,
    }),
    false,
  );
  assert.equal(
    hasEnabledWhatsAppSyncType({
      syncMessagesEnabled: false,
      syncImagesEnabled: true,
      syncVideosEnabled: false,
    }),
    true,
  );
});

test("syncing images only excludes video and other media", () => {
  assert.deepEqual(
    filterWhatsAppMediaItems(media, {
      syncMessagesEnabled: false,
      syncImagesEnabled: true,
      syncVideosEnabled: false,
    }),
    [{ mediaType: "image" }],
  );
});

test("syncing videos only excludes images and other media", () => {
  assert.deepEqual(
    filterWhatsAppMediaItems(media, {
      syncMessagesEnabled: false,
      syncImagesEnabled: false,
      syncVideosEnabled: true,
    }),
    [{ mediaType: "video" }],
  );
});

test("message sync blocks audio, document, and sticker media by default", () => {
  assert.deepEqual(
    filterWhatsAppMediaItems(media, {
      syncMessagesEnabled: true,
      syncImagesEnabled: true,
      syncVideosEnabled: false,
    }),
    [{ mediaType: "image" }],
  );
  assert.deepEqual(
    filterWhatsAppMediaItems(media, {
      syncMessagesEnabled: true,
      syncImagesEnabled: true,
      syncVideosEnabled: true,
    }),
    [{ mediaType: "image" }, { mediaType: "video" }],
  );
});

test("message sync excludes media without a supported mediaType by default", () => {
  assert.deepEqual(
    filterWhatsAppMediaItems(
      [{}, { mediaType: "unknown" }, { mediaType: "media" }, { mediaType: 42 }],
      {
        syncMessagesEnabled: true,
        syncImagesEnabled: true,
        syncVideosEnabled: true,
      },
    ),
    [],
  );
});

test("a message is included when message sync or a selected media type is enabled", () => {
  assert.equal(shouldSyncWhatsAppMessage(false, false, false, 0), false);
  // Empty protocol/reaction messages with neither text nor media are excluded.
  assert.equal(shouldSyncWhatsAppMessage(true, false, false, 0), false);
  // Album containers without inline media items are preserved via hasAlbumStructure.
  assert.equal(shouldSyncWhatsAppMessage(true, false, false, 0, true), true);
  assert.equal(shouldSyncWhatsAppMessage(true, true, false, 0), true);
  assert.equal(shouldSyncWhatsAppMessage(false, false, true, 1), true);
  // Captionless unsupported media (e.g. PDF, audio, sticker) is still saved as a
  // message when message sync is enabled, even though its media is not downloaded.
  assert.equal(shouldSyncWhatsAppMessage(true, false, true, 0), true);
  assert.equal(shouldSyncWhatsAppMessage(false, false, true, 0), false);
  assert.equal(shouldSyncWhatsAppMessage(true, true, true, 0), true);
});

test("direct scope allows audio and PDF documents while keeping group scope strict", () => {
  const all = {
    syncMessagesEnabled: true,
    syncImagesEnabled: true,
    syncVideosEnabled: true,
  };
  const items = [
    { mediaType: "image", mimeType: "image/jpeg" },
    { mediaType: "video", mimeType: "video/mp4" },
    { mediaType: "audio", mimeType: "audio/ogg; codecs=opus" },
    { mediaType: "document", mimeType: "application/pdf" },
    { mediaType: "document", mimeType: null },
    { mediaType: "document", mimeType: "image/jpeg" },
    {
      mediaType: "document",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    },
    { mediaType: "sticker", mimeType: "image/webp" },
  ];
  assert.deepEqual(
    filterWhatsAppMediaItems(items, all, "group").map((i) => i.mediaType),
    ["image", "video"],
  );
  assert.deepEqual(
    filterWhatsAppMediaItems(items, all, "direct").map(
      (i) => `${i.mediaType}:${i.mimeType}`,
    ),
    [
      "image:image/jpeg",
      "video:video/mp4",
      "audio:audio/ogg; codecs=opus",
      "document:application/pdf",
      "document:null",
    ],
  );
  // Disabling message sync turns off direct audio/PDF while preserving selected images/videos.
  assert.deepEqual(
    filterWhatsAppMediaItems(
      items,
      { ...all, syncMessagesEnabled: false },
      "direct",
    ).map((i) => i.mediaType),
    ["image", "video"],
  );
});
