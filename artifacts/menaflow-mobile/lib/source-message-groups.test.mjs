import assert from "node:assert/strict";
import test from "node:test";
import {
  canConvertWhatsAppMessageGroup,
  describeAssociationReasonAr,
  isShortTextInquiry,
  translateLinkedPostStatusAr,
  whatsAppGroupConversionBlocker,
  groupSavedWhatsAppAssociations,
  groupBundleMediaByOwner,
  groupWhatsAppMessages,
  mergeLoadedWhatsAppMessages,
  resolveWhatsAppMediaOwnerMessageId,
  sortDisplayedWhatsAppMessageGroupsByRecency,
  splitWhatsAppPriceLine,
} from "./source-message-groups.ts";

function message(overrides = {}) {
  return {
    id: "message-1",
    mediaGroupId: null,
    mediaGroupSource: null,
    mediaGroupMemberCount: null,
    contentBundleId: null,
    mediaGroupIndex: null,
    mediaGroupExpectedCount: null,
    media: [],
    textBody: null,
    caption: null,
    mediaAvailable: false,
    mediaDownloadStatus: "not_required",
    linkedPostId: null,
    linkedPostStatus: null,
    senderName: null,
    senderId: null,
    messageTimestamp: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

test("groups related WhatsApp messages and deduplicates their text", () => {
  const grouped = groupWhatsAppMessages([
    message({
      id: "first",
      mediaGroupId: "album-1",
      mediaGroupSource: "protocol_association",
      textBody: "  Offer  ",
      senderName: "Store",
      messageTimestamp: "2026-01-02T00:00:00.000Z",
    }),
    message({
      id: "second",
      mediaGroupId: "album-1",
      mediaGroupSource: "protocol_association",
      caption: "Offer",
      mediaGroupExpectedCount: 2,
      messageTimestamp: "2026-01-01T00:00:00.000Z",
      linkedPostId: "post-1",
      linkedPostStatus: "review",
      media: [
        { mediaIndex: 1, downloadStatus: "stored" },
        { mediaIndex: 0, downloadStatus: "stored" },
      ],
    }),
  ]);

  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].key, "album-1");
  assert.equal(grouped[0].text, "Offer");
  assert.equal(grouped[0].expectedCount, 2);
  assert.equal(grouped[0].postId, "post-1");
  assert.equal(grouped[0].postStatus, "review");
  assert.equal(grouped[0].messageTimestamp, "2026-01-01T00:00:00.000Z");
  assert.deepEqual(
    grouped[0].media.map(({ item }) => item.mediaIndex),
    [0, 1],
  );
});

test("orders merged text chronologically and applies album indexes only within the same album", () => {
  const distinctAlbums = groupWhatsAppMessages([
    message({
      id: "newer-album",
      contentBundleId: "bundle",
      mediaGroupId: "album-b",
      mediaGroupSource: "protocol_association",
      mediaGroupIndex: 0,
      messageTimestamp: "2026-01-01T00:00:02.000Z",
      createdAt: "2026-01-01T00:00:02.500Z",
      caption: "لاحقاً",
      media: [{ id: "media-newer", mediaIndex: 0, downloadStatus: "stored" }],
    }),
    message({
      id: "older-album",
      contentBundleId: "bundle",
      mediaGroupId: "album-a",
      mediaGroupSource: "protocol_association",
      mediaGroupIndex: 9,
      messageTimestamp: "2026-01-01T00:00:01.000Z",
      createdAt: "2026-01-01T00:00:01.500Z",
      textBody: "سابقاً",
      media: [{ id: "media-older", mediaIndex: 0, downloadStatus: "stored" }],
    }),
  ])[0];
  assert.deepEqual(
    distinctAlbums.messages.map(({ id }) => id),
    ["newer-album", "older-album"],
  );
  assert.equal(distinctAlbums.text, "سابقاً\nلاحقاً");
  assert.deepEqual(
    distinctAlbums.media.map(({ item }) => item.id),
    ["media-older", "media-newer"],
  );

  const sameAlbum = groupWhatsAppMessages([
    message({
      id: "album-index-2",
      contentBundleId: "album-bundle",
      mediaGroupId: "same-album",
      mediaGroupSource: "protocol_association",
      mediaGroupIndex: 2,
      messageTimestamp: "2026-01-01T00:00:01.000Z",
      media: [{ id: "media-index-2", mediaIndex: 0, downloadStatus: "stored" }],
    }),
    message({
      id: "album-index-1",
      contentBundleId: "album-bundle",
      mediaGroupId: "same-album",
      mediaGroupSource: "protocol_association",
      mediaGroupIndex: 1,
      messageTimestamp: "2026-01-01T00:00:02.000Z",
      media: [{ id: "media-index-1", mediaIndex: 0, downloadStatus: "stored" }],
    }),
  ])[0];
  assert.deepEqual(
    sameAlbum.media.map(({ item }) => item.id),
    ["media-index-1", "media-index-2"],
  );
});

test("uses createdAt when provider timestamps are missing or invalid for card chronology", () => {
  const grouped = groupWhatsAppMessages([
    message({
      id: "invalid-provider-time",
      contentBundleId: "fallback-bundle",
      messageTimestamp: "not-a-timestamp",
      createdAt: "2026-01-01T00:00:02.000Z",
      textBody: "لاحقاً",
    }),
    message({
      id: "valid-provider-time",
      contentBundleId: "fallback-bundle",
      messageTimestamp: "2026-01-01T00:00:01.000Z",
      createdAt: "2026-01-01T00:00:03.000Z",
      textBody: "سابقاً",
    }),
  ])[0];

  assert.equal(grouped.text, "سابقاً\nلاحقاً");
  assert.equal(grouped.messageTimestamp, "2026-01-01T00:00:01.000Z");

  const fallbackOnly = groupWhatsAppMessages([
    message({
      id: "missing-provider-time",
      messageTimestamp: null,
      createdAt: "2026-01-01T00:00:04.000Z",
      textBody: "رسالة",
    }),
  ])[0];
  assert.equal(fallbackOnly.messageTimestamp, "2026-01-01T00:00:04.000Z");
});

test("sorts message cards by valid provider time, createdAt fallback, then a stable key", () => {
  const groups = groupWhatsAppMessages([
    message({
      id: "tie-z",
      textBody: "tie",
      messageTimestamp: "2026-01-01T00:00:02.000Z",
      createdAt: "2026-01-01T00:00:02.000Z",
    }),
    message({
      id: "fallback-invalid",
      textBody: "invalid provider time",
      messageTimestamp: "not-a-date",
      createdAt: "2026-01-01T00:00:05.000Z",
    }),
    message({
      id: "provider-valid",
      textBody: "provider time takes precedence",
      messageTimestamp: "2026-01-01T00:00:03.000Z",
      createdAt: "2026-01-01T00:00:06.000Z",
    }),
    message({
      id: "unknown-time",
      textBody: "unknown",
      messageTimestamp: "not-a-date",
      createdAt: "also-not-a-date",
    }),
    message({
      id: "tie-a",
      textBody: "tie",
      messageTimestamp: "2026-01-01T00:00:02.000Z",
      createdAt: "2026-01-01T00:00:02.000Z",
    }),
    message({
      id: "fallback-missing",
      textBody: "missing provider time",
      messageTimestamp: null,
      createdAt: "2026-01-01T00:00:04.000Z",
    }),
  ]);

  assert.deepEqual(
    sortDisplayedWhatsAppMessageGroupsByRecency(groups).map(
      (group) => group.key,
    ),
    [
      "fallback-invalid",
      "fallback-missing",
      "provider-valid",
      "tie-a",
      "tie-z",
      "unknown-time",
    ],
  );
});

test("keeps legacy and unconfirmed media groups separate until explicit confirmation", () => {
  const grouped = groupWhatsAppMessages([
    message({
      id: "legacy-a",
      mediaGroupId: "old-inferred-id",
      mediaAvailable: true,
    }),
    message({
      id: "legacy-b",
      mediaGroupId: "old-inferred-id",
      mediaAvailable: true,
    }),
    message({
      id: "text-a",
      contentBundleId: "confirmed-content",
      textBody: "منتج",
    }),
    message({
      id: "image-a",
      contentBundleId: "confirmed-content",
      mediaAvailable: true,
    }),
  ]);

  assert.equal(grouped.length, 3);
  assert.deepEqual(
    grouped.map((item) => item.messages.map(({ id }) => id)),
    [["legacy-a"], ["legacy-b"], ["text-a", "image-a"]],
  );
  assert.equal(grouped[2].contentBundleId, "confirmed-content");
});

test("keeps standalone messages separate and reports pending/failed media", () => {
  const grouped = groupWhatsAppMessages([
    message({
      id: "pending",
      mediaAvailable: true,
      mediaDownloadStatus: "pending",
    }),
    message({
      id: "failed",
      mediaAvailable: true,
      mediaDownloadStatus: "failed",
      media: [{ mediaIndex: 0, downloadStatus: "failed" }],
    }),
  ]);

  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].mediaPending, true);
  assert.equal(grouped[0].mediaFailed, false);
  assert.equal(grouped[1].mediaPending, false);
  assert.equal(grouped[1].mediaFailed, true);
});

test("keeps standalone text separate from a nearby album until a user confirms the bundle", () => {
  const album = message({
    id: "album",
    mediaGroupId: "confirmed-album",
    mediaGroupSource: "protocol_association",
    mediaAvailable: true,
    media: [
      { id: "album-image", mediaType: "image", downloadStatus: "stored" },
    ],
  });
  const textBefore = message({
    id: "text-before",
    textBody: "منتج مستقل",
  });
  const textAfter = message({
    id: "text-after",
    textBody: "منتج مستقل",
  });

  assert.deepEqual(
    groupWhatsAppMessages([textBefore, album, textAfter]).map((group) =>
      group.messages.map((item) => item.id),
    ),
    [["text-before"], ["album"], ["text-after"]],
  );

  assert.deepEqual(
    groupWhatsAppMessages([
      { ...textBefore, contentBundleId: "user-confirmed-bundle" },
      { ...album, contentBundleId: "user-confirmed-bundle" },
      textAfter,
    ]).map((group) => group.messages.map((item) => item.id)),
    [["text-before", "album"], ["text-after"]],
  );
});

test("keeps an image caption with its message and separate from another explicit album", () => {
  const grouped = groupWhatsAppMessages([
    message({
      id: "captioned-image",
      caption: "صورة المنتج الأول",
      mediaAvailable: true,
      media: [
        { id: "image-one", mediaType: "image", downloadStatus: "stored" },
      ],
    }),
    message({
      id: "different-album",
      mediaGroupId: "album-two",
      mediaGroupSource: "provider_album_container",
      mediaAvailable: true,
      media: [
        { id: "image-two", mediaType: "image", downloadStatus: "stored" },
      ],
    }),
  ]);

  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].text, "صورة المنتج الأول");
  assert.equal(grouped[0].mediaGroupId, null);
});

test("suggestion previews retain mixed stored, pending and expired album media without counting them as available", () => {
  const requester = message({
    id: "requester",
    associationSuggestions: [
      {
        sourceMessageId: "requester",
        candidateGroupKey: "album:candidate-album",
        candidateMessageId: "candidate-image",
        candidateText: null,
        candidateMediaCount: 1,
      },
    ],
  });
  const candidateAlbumFirst = message({
    id: "candidate-image",
    mediaGroupId: "candidate-album",
    mediaGroupSource: "protocol_association",
    media: [
      { id: "candidate-media-1", mediaType: "image", downloadStatus: "stored" },
    ],
  });
  const candidateAlbumSecond = message({
    id: "candidate-video",
    mediaGroupId: "candidate-album",
    mediaGroupSource: "protocol_association",
    media: [
      {
        id: "candidate-media-2",
        mediaType: "video",
        downloadStatus: "pending",
      },
    ],
  });
  const candidateAlbumExpired = message({
    id: "candidate-expired",
    mediaGroupId: "candidate-album",
    mediaGroupSource: "protocol_association",
    messageTimestamp: new Date(
      Date.now() - 30 * 24 * 60 * 60 * 1000,
    ).toISOString(),
    media: [
      {
        id: "candidate-media-expired",
        mediaType: "image",
        downloadStatus: "failed",
        failureReason: "WHATSAPP_MEDIA_EXPIRED_UPSTREAM",
      },
    ],
  });

  const grouped = groupWhatsAppMessages([
    requester,
    candidateAlbumFirst,
    candidateAlbumSecond,
    candidateAlbumExpired,
  ]);
  const requesterGroup = grouped.find(
    (group) => group.messages[0].id === "requester",
  );

  assert.equal(grouped.length, 2);
  assert.equal(requesterGroup.associationSuggestions[0].candidateMediaCount, 1);
  assert.deepEqual(
    requesterGroup.associationSuggestions[0].candidateMedia.map(
      ({ item }) => item.id,
    ),
    ["candidate-media-1", "candidate-media-2", "candidate-media-expired"],
  );
  assert.deepEqual(
    requesterGroup.associationSuggestions[0].previewMedia.map(
      ({ item }) => item.downloadStatus,
    ),
    ["stored", "pending", "failed"],
  );
  assert.deepEqual(
    grouped.map((group) => group.messages.map(({ id }) => id)),
    [
      ["requester"],
      ["candidate-image", "candidate-video", "candidate-expired"],
    ],
  );
});

test("keeps suggestion text fallback when candidate media is not in the displayed messages", () => {
  const grouped = groupWhatsAppMessages([
    message({
      id: "requester",
      associationSuggestions: [
        {
          sourceMessageId: "requester",
          candidateGroupKey: "message:not-loaded",
          candidateMessageId: "not-loaded",
          candidateText: "مرشح",
          candidateMediaCount: 1,
        },
      ],
    }),
  ]);

  assert.equal(grouped[0].associationSuggestions[0].candidateMedia.length, 0);
  assert.equal(grouped[0].associationSuggestions[0].candidateText, "مرشح");
});

test("keeps cross-page association actions on the loaded candidate card", () => {
  const grouped = groupWhatsAppMessages([
    message({
      id: "candidate",
      mediaAvailable: true,
      media: [
        { id: "candidate-media", mediaType: "image", downloadStatus: "stored" },
      ],
      associationSuggestions: [
        {
          sourceMessageId: "source-on-another-page",
          candidateMessageId: "candidate",
          candidateGroupKey: "message:candidate",
          sourceText: "رسالة العرض السابقة من المرسل نفسه",
          candidateText: "نص الرسالة الظاهرة الآن",
          candidateMediaCount: 1,
        },
      ],
    }),
  ]);

  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].associationSuggestions.length, 1);
  assert.equal(grouped[0].associationSuggestions[0].previewSide, "source");
  assert.equal(
    grouped[0].associationSuggestions[0].previewText,
    "رسالة العرض السابقة من المرسل نفسه",
  );
  assert.equal(grouped[0].associationSuggestions[0].previewMedia.length, 0);
  assert.equal(
    grouped[0].associationSuggestions[0].candidateMedia[0].item.id,
    "candidate-media",
  );
});

test("suppresses self-links and pending links whose two messages are already on the same card", () => {
  const grouped = groupWhatsAppMessages([
    message({
      id: "source",
      contentBundleId: "same-card",
      associationSuggestions: [
        {
          sourceMessageId: "source",
          candidateMessageId: "source",
          candidateGroupKey: "message:source",
          sourceText: "نص الرسالة نفسها",
          candidateText: "نص الرسالة نفسها",
          candidateMediaCount: 0,
        },
        {
          sourceMessageId: "source",
          candidateMessageId: "candidate",
          candidateGroupKey: "message:candidate",
          sourceText: "نص المصدر",
          candidateText: "نص المرشح",
          candidateMediaCount: 0,
        },
      ],
    }),
    message({ id: "candidate", contentBundleId: "same-card" }),
  ]);

  assert.equal(grouped.length, 1);
  assert.deepEqual(
    grouped[0].messages.map(({ id }) => id),
    ["source", "candidate"],
  );
  assert.deepEqual(grouped[0].associationSuggestions, []);
});

test("does not display an association suggestion after it has been decided", () => {
  const grouped = groupWhatsAppMessages([
    message({
      id: "requester",
      contentBundleId: "confirmed-bundle",
      associationSuggestions: [
        {
          sourceMessageId: "requester",
          candidateGroupKey: "message:candidate",
          candidateMessageId: "candidate",
          candidateText: null,
          candidateMediaCount: 1,
          decision: "accepted",
        },
      ],
    }),
    message({
      id: "candidate",
      contentBundleId: "confirmed-bundle",
    }),
  ]);

  assert.equal(grouped.length, 1);
  assert.deepEqual(
    grouped[0].messages.map(({ id }) => id),
    ["requester", "candidate"],
  );
  assert.deepEqual(grouped[0].associationSuggestions, []);
});

test("keeps saved accepted links available for a later explicit undo", () => {
  const acceptedContentAssociation = {
    firstMessageId: "caption",
    secondMessageId: "photo",
    firstText: "عرض تنور الخبز",
    secondText: null,
    firstHasMedia: false,
    secondHasMedia: true,
    firstTimestamp: "2026-12-04T03:04:48.000Z",
    secondTimestamp: "2026-12-04T03:21:43.000Z",
  };
  const grouped = groupWhatsAppMessages([
    message({
      id: "caption",
      contentBundleId: "bundle",
      textBody: "عرض تنور الخبز",
      acceptedContentAssociations: [acceptedContentAssociation],
    }),
    message({
      id: "photo",
      contentBundleId: "bundle",
      mediaAvailable: true,
      acceptedContentAssociations: [acceptedContentAssociation],
    }),
  ]);

  assert.equal(grouped.length, 1);
  assert.deepEqual(grouped[0].acceptedContentAssociations, [
    acceptedContentAssociation,
  ]);
});

test("moves confirmed album media into the text group's card", () => {
  const grouped = groupWhatsAppMessages([
    message({
      id: "caption-text",
      contentBundleId: "confirmed-bundle",
      textBody: "نص المنتج",
    }),
    message({
      id: "album-representative",
      contentBundleId: "confirmed-bundle",
      mediaGroupId: "confirmed-album",
      mediaGroupSource: "protocol_association",
      media: [{ id: "album-media-1", downloadStatus: "stored" }],
    }),
    message({
      id: "album-sibling",
      contentBundleId: "confirmed-bundle",
      mediaGroupId: "confirmed-album",
      mediaGroupSource: "protocol_association",
      media: [{ id: "album-media-2", downloadStatus: "stored" }],
    }),
  ]);

  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].text, "نص المنتج");
  assert.deepEqual(
    grouped[0].messages.map(({ id }) => id),
    ["caption-text", "album-representative", "album-sibling"],
  );
  assert.deepEqual(
    grouped[0].media.map(({ item }) => item.id),
    ["album-media-1", "album-media-2"],
  );
});

test("does not infer a bundle for a sibling the server left unlinked", () => {
  const grouped = groupWhatsAppMessages([
    message({ id: "text", contentBundleId: "bundle", textBody: "وصف" }),
    message({
      id: "linked-photo",
      contentBundleId: "bundle",
      mediaGroupId: "album",
      mediaGroupSource: "protocol_association",
    }),
    message({
      id: "unlinked-photo",
      mediaGroupId: "album",
      mediaGroupSource: "protocol_association",
    }),
  ]);
  assert.equal(grouped.length, 2);
  assert.deepEqual(
    grouped.map((group) => group.messages.map(({ id }) => id)),
    [["text", "linked-photo"], ["unlinked-photo"]],
  );
});

test("does not infer a bundle when album members have conflicting bundle ids", () => {
  const grouped = groupWhatsAppMessages([
    message({
      id: "a",
      contentBundleId: "bundle-a",
      mediaGroupId: "album",
      mediaGroupSource: "protocol_association",
    }),
    message({
      id: "b",
      contentBundleId: "bundle-b",
      mediaGroupId: "album",
      mediaGroupSource: "protocol_association",
    }),
    message({
      id: "c",
      mediaGroupId: "album",
      mediaGroupSource: "protocol_association",
    }),
  ]);
  assert.deepEqual(
    grouped.map((group) => group.messages.map(({ id }) => id)),
    [["a"], ["b"], ["c"]],
  );
});

test("shows media fetched through a confirmed content bundle on its message card", () => {
  const grouped = groupWhatsAppMessages([
    message({
      id: "text-only-page-message",
      contentBundleId: "bundle-with-off-page-album",
      textBody: "نص مرتبط بألبوم",
      contentBundleMedia: [
        { id: "off-page-image", mediaType: "image", downloadStatus: "stored" },
      ],
    }),
  ]);

  assert.equal(grouped.length, 1);
  assert.deepEqual(
    grouped[0].media.map(({ item }) => item.id),
    ["off-page-image"],
  );
});

test("allows requests with text while media is pending or absent", () => {
  const complete = {
    text: "نص المنتج",
    media: [
      { item: { downloadStatus: "stored" } },
      { item: { downloadStatus: "stored" } },
    ],
    expectedCount: 2,
    expiredMediaCount: 0,
    mediaPending: false,
    mediaFailed: false,
  };

  assert.equal(canConvertWhatsAppMessageGroup(complete), true);
  assert.equal(
    canConvertWhatsAppMessageGroup({ ...complete, text: " " }),
    false,
  );
  assert.equal(
    canConvertWhatsAppMessageGroup({ ...complete, media: [] }),
    true,
  );
  assert.equal(
    canConvertWhatsAppMessageGroup({ ...complete, mediaPending: true }),
    true,
  );
  assert.equal(
    canConvertWhatsAppMessageGroup({ ...complete, mediaFailed: true }),
    true,
  );
  // An album photo can be on this page while its text is on another.
  assert.equal(
    canConvertWhatsAppMessageGroup({
      ...complete,
      text: "",
      mediaGroupId: "album",
    }),
    true,
  );
  assert.equal(
    canConvertWhatsAppMessageGroup({
      ...complete,
      text: "",
      contentBundleId: "bundle",
    }),
    true,
  );
});

test("standalone images can be explicitly requested, including before download", () => {
  const stored = groupWhatsAppMessages([
    message({
      id: "photo",
      messageType: "image",
      mediaAvailable: true,
      mediaDownloadStatus: "stored",
      media: [
        { id: "photo-media", mediaType: "image", downloadStatus: "stored" },
      ],
    }),
  ])[0];
  assert.equal(canConvertWhatsAppMessageGroup(stored), true);
  assert.equal(whatsAppGroupConversionBlocker(stored), null);
  const pending = groupWhatsAppMessages([
    message({
      id: "pending",
      messageType: "imageMessage",
      mediaAvailable: true,
      mediaDownloadStatus: "pending",
      media: [],
    }),
  ])[0];
  assert.equal(canConvertWhatsAppMessageGroup(pending), true);
  const voice = groupWhatsAppMessages([
    message({
      id: "audio",
      messageType: "audio",
      mediaAvailable: true,
      media: [{ id: "a", mediaType: "audio" }],
    }),
  ])[0];
  assert.equal(canConvertWhatsAppMessageGroup(voice), false);
});

test("the conversion blocker explains why the action is unavailable", () => {
  const base = {
    text: "نص المنتج",
    media: [{ item: { downloadStatus: "stored" } }],
    expectedCount: 1,
    expiredMediaCount: 0,
    mediaPending: false,
    mediaFailed: false,
  };
  assert.equal(whatsAppGroupConversionBlocker(base), null);
  assert.ok(
    whatsAppGroupConversionBlocker({ ...base, text: " " })?.includes(
      "لا يوجد نص",
    ),
  );
  assert.equal(
    whatsAppGroupConversionBlocker({ ...base, mediaPending: true }),
    null,
  );
  assert.equal(
    whatsAppGroupConversionBlocker({
      ...base,
      media: [],
      expiredMediaCount: 1,
    }),
    null,
  );
});

test("an expired WhatsApp media item does not block conversion of its group", () => {
  const expiredTimestamp = new Date(
    Date.now() - 30 * 24 * 60 * 60 * 1000,
  ).toISOString();
  const grouped = groupWhatsAppMessages([
    message({
      id: "with-media",
      mediaAvailable: true,
      mediaDownloadStatus: "failed",
      mediaGroupId: "album",
      mediaGroupSource: "protocol_association",
      mediaGroupExpectedCount: 2,
      caption: "نص المنتج",
      messageTimestamp: expiredTimestamp,
      media: [
        { id: "kept", downloadStatus: "stored", mediaType: "image" },
        {
          id: "expired",
          downloadStatus: "failed",
          mediaType: "image",
          failureReason: "WHATSAPP_MEDIA_EXPIRED_UPSTREAM",
        },
      ],
    }),
  ]);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].mediaExpired, true);
  assert.equal(grouped[0].mediaFailed, false);
  assert.equal(grouped[0].expiredMediaCount, 1);
  assert.equal(canConvertWhatsAppMessageGroup(grouped[0]), true);

  const allExpired = groupWhatsAppMessages([
    message({
      id: "all-expired",
      mediaAvailable: true,
      mediaDownloadStatus: "failed",
      caption: "نص المنتج",
      messageTimestamp: expiredTimestamp,
      media: [
        {
          id: "expired",
          downloadStatus: "failed",
          failureReason: "WHATSAPP_MEDIA_EXPIRED_UPSTREAM",
        },
      ],
    }),
  ]);
  assert.equal(allExpired[0].mediaExpired, true);
  assert.equal(allExpired[0].mediaFailed, false);
  assert.equal(canConvertWhatsAppMessageGroup(allExpired[0]), true);

  const mixedStatuses = groupWhatsAppMessages([
    message({
      id: "mixed-statuses",
      mediaAvailable: true,
      mediaDownloadStatus: "failed",
      mediaDownloadError: "WHATSAPP_MEDIA_EXPIRED_UPSTREAM",
      caption: "نص المنتج ما زال متاحًا",
      messageTimestamp: new Date().toISOString(),
      media: [
        { id: "stored", downloadStatus: "stored", mediaType: "image" },
        {
          id: "expired",
          downloadStatus: "failed",
          mediaType: "image",
          failureReason: "WHATSAPP_MEDIA_EXPIRED_UPSTREAM",
        },
        {
          id: "retryable",
          downloadStatus: "failed",
          mediaType: "image",
          failureReason: "EVOLUTION_API_REQUEST_FAILED",
        },
        { id: "pending", downloadStatus: "pending", mediaType: "image" },
      ],
    }),
  ]);
  assert.equal(mixedStatuses[0].mediaExpired, true);
  assert.equal(mixedStatuses[0].mediaPending, true);
  assert.equal(mixedStatuses[0].mediaFailed, true);
  assert.equal(mixedStatuses[0].expiredMediaCount, 1);
  assert.equal(canConvertWhatsAppMessageGroup(mixedStatuses[0]), true);

  const noReadableContent = groupWhatsAppMessages([
    message({
      id: "expired-only-photo",
      mediaAvailable: true,
      mediaDownloadStatus: "failed",
      messageType: "imageMessage",
      mediaGroupId: "expired-album",
      mediaGroupSource: "protocol_association",
      messageTimestamp: expiredTimestamp,
      media: [
        {
          id: "expired-only-item",
          downloadStatus: "failed",
          mediaType: "image",
          failureReason: "WHATSAPP_MEDIA_EXPIRED_UPSTREAM",
        },
      ],
    }),
  ])[0];
  assert.equal(noReadableContent.mediaExpired, true);
  assert.equal(noReadableContent.mediaFailed, false);
  assert.equal(canConvertWhatsAppMessageGroup(noReadableContent), false);

  const legacyExpiredWithoutMediaRows = groupWhatsAppMessages([
    message({
      id: "legacy-expired-message",
      mediaAvailable: true,
      mediaDownloadStatus: "failed",
      messageTimestamp: expiredTimestamp,
      media: [],
    }),
  ])[0];
  assert.equal(legacyExpiredWithoutMediaRows.mediaExpired, true);
  assert.equal(legacyExpiredWithoutMediaRows.expiredMediaCount, 1);
  assert.equal(legacyExpiredWithoutMediaRows.mediaFailed, false);
  assert.equal(legacyExpiredWithoutMediaRows.mediaPending, false);
});

test("a recent failed download is still a failure, not an expiry", () => {
  const grouped = groupWhatsAppMessages([
    message({
      id: "recent",
      mediaAvailable: true,
      mediaDownloadStatus: "failed",
      caption: "نص المنتج",
      messageTimestamp: new Date().toISOString(),
      media: [{ id: "broken", downloadStatus: "failed" }],
    }),
  ]);
  assert.equal(grouped[0].mediaExpired, false);
  assert.equal(grouped[0].mediaFailed, true);
  assert.equal(canConvertWhatsAppMessageGroup(grouped[0]), true);
});

test("returns an empty list when there are no messages", () => {
  assert.deepEqual(groupWhatsAppMessages([]), []);
});

test("refresh after a decision discards stale bundle membership from other pages", () => {
  const cached = [
    message({ id: "on-page", contentBundleId: "old-bundle" }),
    message({ id: "other-page", contentBundleId: "old-bundle" }),
  ];
  const fresh = [message({ id: "on-page", contentBundleId: "new-bundle" })];
  const ordinary = mergeLoadedWhatsAppMessages(cached, fresh, false);
  assert.deepEqual(
    ordinary.map((row) => row.id),
    ["on-page", "other-page"],
  );
  assert.equal(ordinary[0].contentBundleId, "new-bundle");
  const afterDecision = mergeLoadedWhatsAppMessages(cached, fresh, true);
  assert.deepEqual(
    afterDecision.map((row) => row.id),
    ["on-page"],
  );
  assert.equal(afterDecision[0].contentBundleId, "new-bundle");
  assert.deepEqual(
    cached.map((row) => row.contentBundleId),
    ["old-bundle", "old-bundle"],
  );
});

test("isShortTextInquiry compacts only short text-only messages from other participants", () => {
  const shortQuestion = groupWhatsAppMessages([
    message({
      id: "q1",
      senderId: "9665@s.whatsapp.net",
      textBody: "بكم السعر لو سمحت؟",
    }),
  ])[0];
  assert.equal(isShortTextInquiry(shortQuestion), true);

  const wholesaleOfferWithPhoto = groupWhatsAppMessages([
    message({
      id: "w1",
      senderId: "9665@s.whatsapp.net",
      caption: "ساعة أصلية 299 ريال",
      mediaAvailable: true,
      media: [{ id: "m1", mediaType: "image", downloadStatus: "stored" }],
    }),
  ])[0];
  assert.equal(isShortTextInquiry(wholesaleOfferWithPhoto), false);

  const detailedSupplierList = groupWhatsAppMessages([
    message({
      id: "w2",
      senderId: "9665@s.whatsapp.net",
      textBody:
        "قائمة عروض الجملة الجديدة لهذا الأسبوع:\n١- عطر عود فاخر 100مل بسعر 180 ريال\n٢- حقيبة جلد طبيعي متعددة الألوان بسعر 240 ريال\n٣- ساعة كرونوغراف أصلية بسعر 310 ريال مع ضمان سنتين",
    }),
  ])[0];
  assert.equal(isShortTextInquiry(detailedSupplierList), false);

  const merchantShortMessage = groupWhatsAppMessages([
    message({ id: "m1", fromMe: true, textBody: "تم التوصيل" }),
  ])[0];
  assert.equal(isShortTextInquiry(merchantShortMessage), false);

  const expiredShortQuestion = groupWhatsAppMessages([
    message({
      id: "expired-question",
      senderId: "9665@s.whatsapp.net",
      textBody: "بكم السعر؟",
      mediaAvailable: true,
      mediaDownloadStatus: "failed",
      messageTimestamp: new Date(
        Date.now() - 30 * 24 * 60 * 60 * 1000,
      ).toISOString(),
      media: [],
    }),
  ])[0];
  assert.equal(expiredShortQuestion.mediaExpired, true);
  assert.equal(isShortTextInquiry(expiredShortQuestion), false);
});

test("translateLinkedPostStatusAr and describeAssociationReasonAr return clean Arabic labels", () => {
  assert.equal(translateLinkedPostStatusAr("draft"), "مسودة");
  assert.equal(translateLinkedPostStatusAr("review"), "قيد المراجعة");
  assert.equal(translateLinkedPostStatusAr("published"), "منشور");
  assert.equal(translateLinkedPostStatusAr(null), "قيد المراجعة");
  assert.ok(
    describeAssociationReasonAr("adjacent_same_sender").includes("المرسل"),
  );
  assert.ok(describeAssociationReasonAr(null).includes("المنتج"));
  assert.ok(
    describeAssociationReasonAr("WHATSAPP_REPLY_REFERENCE").includes("ردّ"),
  );
  assert.ok(
    describeAssociationReasonAr("WHATSAPP_PRODUCT_CONTINUATION").includes(
      "تكملة",
    ),
  );
  assert.ok(
    describeAssociationReasonAr(
      "WHATSAPP_MEDIA_SEQUENCE_REQUIRES_REVIEW",
    ).includes("صور متتابعة"),
  );
  assert.ok(
    describeAssociationReasonAr(
      "WHATSAPP_REPLY_REFERENCE_REQUIRES_REVIEW",
    ).includes("المرشحة"),
  );
  assert.ok(
    describeAssociationReasonAr(
      "SAME_GROUP_SENDER_AND_TIME_ONLY_REQUIRES_REVIEW",
    ).includes("لا يكفي"),
  );
});

test("translates every WhatsApp association reason emitted by the server", () => {
  const reasonsAndPhrases = [
    ["WHATSAPP_REPLY_REFERENCE", "ردّ"],
    ["WHATSAPP_ALBUM_REFERENCE", "ألبوم"],
    ["WHATSAPP_UNAMBIGUOUS_PRODUCT_ALBUM", "ألبوم صور"],
    ["WHATSAPP_PRODUCT_NAME_REFERENCE", "الاسم نفسه"],
    ["WHATSAPP_PRODUCT_CONTINUATION", "تكملة"],
    ["WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR", "الألبوم تأتي"],
    ["WHATSAPP_MEDIA_SEQUENCE_REQUIRES_REVIEW", "صور متتابعة"],
    ["WHATSAPP_PRODUCT_NAME_REQUIRES_REVIEW", "تشابه اسم المنتج"],
    ["WHATSAPP_REPLY_REFERENCE_REQUIRES_REVIEW", "المرشحة"],
    ["SAME_GROUP_SENDER_AND_TIME_ONLY_REQUIRES_REVIEW", "لا يكفي"],
    ["WHATSAPP_VISION_MATCH_REQUIRES_REVIEW", "غير حاسم"],
  ];

  for (const [reason, phrase] of reasonsAndPhrases) {
    assert.ok(describeAssociationReasonAr(reason).includes(phrase), reason);
  }
});

test("orphan empty provider album containers are non-convertible and hidden from the feed", () => {
  const orphanShell = message({
    id: "empty-album-shell",
    messageType: "albumMessage",
    mediaGroupId: "album:empty-shell",
    mediaGroupSource: "provider_album_container",
    mediaGroupExpectedCount: 10,
    mediaAvailable: false,
    media: [],
  });
  const realOffer = message({
    id: "real-offer",
    textBody: "غطاء عيون مع جل 700",
  });
  const grouped = groupWhatsAppMessages([orphanShell, realOffer]);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].messages[0].id, "real-offer");

  // Even if constructed directly, an empty album shell is blocked from conversion.
  const emptyGroup = {
    text: "",
    media: [],
    expectedCount: 10,
    expiredMediaCount: 0,
    mediaPending: false,
    mediaFailed: false,
    mediaGroupId: "album:empty-shell",
    contentBundleId: null,
    messages: [orphanShell],
  };
  assert.equal(canConvertWhatsAppMessageGroup(emptyGroup), false);
  assert.ok(
    whatsAppGroupConversionBlocker(emptyGroup)?.includes("حاوية ألبوم فارغة"),
  );
});

test("blocks a singleton empty protocol album but keeps an album with off-page siblings requestable", () => {
  const singletonMessage = message({
    id: "empty-protocol-album",
    messageType: "imageMessage",
    mediaGroupId: "protocol-album-one",
    mediaGroupSource: "protocol_association",
    mediaGroupMemberCount: 1,
    mediaAvailable: false,
  });
  assert.deepEqual(groupWhatsAppMessages([singletonMessage]), []);
  assert.equal(
    canConvertWhatsAppMessageGroup({
      text: "",
      media: [],
      expectedCount: 0,
      expiredMediaCount: 0,
      mediaPending: false,
      mediaFailed: false,
      mediaGroupId: singletonMessage.mediaGroupId,
      contentBundleId: null,
      messages: [singletonMessage],
    }),
    false,
  );

  const albumWithSibling = groupWhatsAppMessages([
    message({
      id: "album-visible-member",
      messageType: "imageMessage",
      mediaGroupId: "protocol-album-many",
      mediaGroupSource: "protocol_association",
      mediaGroupMemberCount: 2,
      mediaAvailable: false,
    }),
  ])[0];
  assert.equal(canConvertWhatsAppMessageGroup(albumWithSibling), true);
});

test("deduplicates repeated external source suggestions when multiple photos inside one card match the same off-page offer", () => {
  const grouped = groupWhatsAppMessages([
    message({
      id: "photo-1",
      contentBundleId: "bundle-multi",
      mediaAvailable: true,
      media: [{ id: "m1", mediaType: "image", downloadStatus: "stored" }],
      associationSuggestions: [
        {
          sourceMessageId: "external-offer",
          candidateMessageId: "photo-1",
          candidateGroupKey: "message:photo-1",
          sourceText: "شربات السلكون مع حزام ربطه",
          candidateText: null,
          candidateMediaCount: 1,
        },
      ],
    }),
    message({
      id: "photo-2",
      contentBundleId: "bundle-multi",
      mediaAvailable: true,
      media: [{ id: "m2", mediaType: "image", downloadStatus: "stored" }],
      associationSuggestions: [
        {
          sourceMessageId: "external-offer",
          candidateMessageId: "photo-2",
          candidateGroupKey: "message:photo-2",
          sourceText: "شربات السلكون مع حزام ربطه",
          candidateText: null,
          candidateMediaCount: 1,
        },
      ],
    }),
  ]);

  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].associationSuggestions.length, 1);
  assert.equal(
    grouped[0].associationSuggestions[0].sourceMessageId,
    "external-offer",
  );
  assert.equal(grouped[0].associationSuggestions[0].previewSide, "source");
});

test("collapses mirrored undirected suggestions across two visible message cards into one", () => {
  const grouped = groupWhatsAppMessages([
    message({
      id: "offer",
      textBody: "سماعة بلوتوث",
      associationSuggestions: [
        {
          sourceMessageId: "offer",
          candidateMessageId: "photo",
          candidateGroupKey: "message:photo",
          sourceText: "سماعة بلوتوث",
          candidateText: null,
          candidateMediaCount: 1,
          reason: "WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR",
        },
      ],
    }),
    message({
      id: "photo",
      mediaAvailable: true,
      associationSuggestions: [
        {
          sourceMessageId: "photo",
          candidateMessageId: "offer",
          candidateGroupKey: "message:offer",
          sourceText: null,
          candidateText: "سماعة بلوتوث",
          candidateMediaCount: 0,
          reason: "SAME_GROUP_SENDER_AND_TIME_ONLY_REQUIRES_REVIEW",
        },
      ],
    }),
  ]);
  const totalSuggestions = grouped.reduce(
    (sum, item) => sum + item.associationSuggestions.length,
    0,
  );
  assert.equal(totalSuggestions, 1);
});

test("groupWhatsAppMessages exposes detachedFromBundleId only on detached cards and preserves off-page media owner messageId", () => {
  const grouped = groupWhatsAppMessages([
    message({
      id: "caption",
      textBody: "ساعة أصلية",
      contentBundleId: "bundle-1",
      detachedFromBundleId: "bundle-1",
      contentBundleMedia: [
        {
          id: "media-offpage",
          messageId: "photo-offpage",
          mediaType: "image",
          downloadStatus: "stored",
          url: "https://example.test/p.jpg",
        },
      ],
    }),
    message({
      id: "photo-detached",
      mediaAvailable: true,
      contentBundleId: null,
      detachedFromBundleId: "bundle-1",
      media: [
        {
          id: "media-detached",
          mediaType: "image",
          downloadStatus: "stored",
          url: "https://example.test/d.jpg",
        },
      ],
    }),
  ]);
  const bundleCard = grouped.find((g) => g.contentBundleId === "bundle-1");
  const detachedCard = grouped.find((g) =>
    g.messages.some((m) => m.id === "photo-detached"),
  );
  assert.equal(bundleCard?.detachedFromBundleId, null);
  assert.equal(detachedCard?.detachedFromBundleId, "bundle-1");
  assert.equal(
    resolveWhatsAppMediaOwnerMessageId(bundleCard.media[0]),
    "photo-offpage",
  );
  assert.equal(
    resolveWhatsAppMediaOwnerMessageId(detachedCard.media[0]),
    "photo-detached",
  );
});

test("groupSavedWhatsAppAssociations collapses legacy pairwise album edges, strips uuid flip, and attaches thumbnails", () => {
  const albumId =
    "album:b4fe7c598a0e9b5cab72f3d1543af05898a0d078942da6601b047be6dd909996";
  const ts = "2026-12-07T23:25:18.000Z";
  const text = "*قاعدة عالمية متحركة وقابلة للتعديل للغسالات والثلاجات.*";
  const textMsg = message({
    id: "88e3138d-text",
    textBody: text,
    contentBundleId: "bundle-1",
    messageTimestamp: ts,
    acceptedContentAssociations: [
      {
        firstMessageId: "0538-p1",
        secondMessageId: "88e3138d-text",
        firstText: null,
        secondText: text,
        firstHasMedia: true,
        secondHasMedia: false,
        firstTimestamp: ts,
        secondTimestamp: ts,
      },
      {
        firstMessageId: "809b-p2",
        secondMessageId: "88e3138d-text",
        firstText: null,
        secondText: text,
        firstHasMedia: true,
        secondHasMedia: false,
        firstTimestamp: ts,
        secondTimestamp: ts,
      },
      {
        firstMessageId: "88e3138d-text",
        secondMessageId: "9701-p3",
        firstText: text,
        secondText: null,
        firstHasMedia: false,
        secondHasMedia: true,
        firstTimestamp: ts,
        secondTimestamp: ts,
      },
      {
        firstMessageId: "88e3138d-text",
        secondMessageId: "d9ab-container",
        firstText: text,
        secondText: null,
        firstHasMedia: false,
        secondHasMedia: false,
        firstTimestamp: ts,
        secondTimestamp: ts,
      },
      {
        firstMessageId: "88e3138d-text",
        secondMessageId: "ea2d-p4",
        firstText: text,
        secondText: null,
        firstHasMedia: false,
        secondHasMedia: true,
        firstTimestamp: ts,
        secondTimestamp: ts,
      },
    ],
  });
  const container = message({
    id: "d9ab-container",
    messageType: "albumMessage",
    mediaAvailable: false,
    mediaGroupId: albumId,
    mediaGroupSource: "protocol_association",
    mediaGroupExpectedCount: 4,
    contentBundleId: "bundle-1",
    messageTimestamp: ts,
  });
  const photos = ["0538-p1", "809b-p2", "9701-p3", "ea2d-p4"].map((id, idx) =>
    message({
      id,
      messageType: "imageMessage",
      mediaAvailable: true,
      mediaGroupId: albumId,
      mediaGroupSource: "protocol_association",
      contentBundleId: "bundle-1",
      messageTimestamp: ts,
      media: [
        {
          id: `media-${idx}`,
          mediaType: "image",
          downloadStatus: "stored",
          thumbnailUrl: `https://example.test/thumb-${idx}.webp`,
          url: `https://example.test/full-${idx}.jpg`,
        },
      ],
    }),
  );

  const [bundleCard] = groupWhatsAppMessages([textMsg, container, ...photos]);
  const saved = groupSavedWhatsAppAssociations(bundleCard);
  assert.equal(
    saved.length,
    1,
    "all 5 legacy edges to the same album collapse into 1 displayed row",
  );
  assert.equal(
    saved[0].pairs.length,
    5,
    "all 5 raw pairs stay attached for single-tap undo",
  );
  assert.equal(saved[0].primary.text, text, "text is always displayed first");
  assert.equal(saved[0].secondary.albumId, albumId);
  assert.equal(saved[0].secondary.albumPhotoCount, 4);
  assert.equal(saved[0].secondary.mediaItems.length, 4);
  assert.equal(saved[0].secondary.isEmptyAlbumContainer, false);
});

test("groupSavedWhatsAppAssociations numbers multiple loose photos and normalizes legacy album:album: keys", () => {
  const ts1 = "2026-12-07T23:25:18.000Z";
  const ts2 = "2026-12-07T23:25:19.000Z";
  const [looseCard] = groupWhatsAppMessages([
    message({
      id: "z-text",
      textBody: "منتج بصور فردية",
      contentBundleId: "bundle-loose",
      messageTimestamp: ts1,
      acceptedContentAssociations: [
        {
          firstMessageId: "a-photo",
          secondMessageId: "z-text",
          firstText: null,
          secondText: "منتج بصور فردية",
          firstHasMedia: true,
          secondHasMedia: false,
          firstTimestamp: ts1,
          secondTimestamp: ts1,
        },
        {
          firstMessageId: "b-photo",
          secondMessageId: "z-text",
          firstText: null,
          secondText: "منتج بصور فردية",
          firstHasMedia: true,
          secondHasMedia: false,
          firstTimestamp: ts2,
          secondTimestamp: ts1,
        },
      ],
    }),
    message({
      id: "a-photo",
      mediaAvailable: true,
      contentBundleId: "bundle-loose",
      messageTimestamp: ts1,
      media: [
        {
          id: "ma",
          mediaType: "image",
          downloadStatus: "stored",
          url: "https://example.test/a.jpg",
        },
      ],
    }),
    message({
      id: "b-photo",
      mediaAvailable: true,
      contentBundleId: "bundle-loose",
      messageTimestamp: ts2,
      media: [
        {
          id: "mb",
          mediaType: "image",
          downloadStatus: "stored",
          url: "https://example.test/b.jpg",
        },
      ],
    }),
  ]);
  const saved = groupSavedWhatsAppAssociations(looseCard);
  assert.equal(saved.length, 2);
  assert.equal(saved[0].primary.messageId, "z-text");
  assert.equal(saved[1].primary.messageId, "z-text");
  assert.deepEqual(
    saved.map((item) => item.secondary.photoOrdinal),
    [1, 2],
  );
  assert.equal(saved[0].secondary.mediaItems[0]?.id, "ma");
  assert.equal(saved[1].secondary.mediaItems[0]?.id, "mb");

  // Legacy double-prefixed album:album:<hex> resolves album media preview cleanly.
  const albumId = "album:deadbeef";
  const cards = groupWhatsAppMessages([
    message({
      id: "offer",
      textBody: "عرض ألبوم",
      associationSuggestions: [
        {
          sourceMessageId: "offer",
          candidateMessageId: "alb-photo",
          candidateGroupKey: `album:${albumId}`,
          candidateMediaGroupId: albumId,
          sourceText: "عرض ألبوم",
          candidateText: null,
          candidateMediaCount: 1,
          reason: "WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR",
        },
      ],
    }),
    message({
      id: "alb-photo",
      mediaAvailable: true,
      mediaGroupId: albumId,
      mediaGroupSource: "protocol_association",
      media: [
        {
          id: "m-alb",
          mediaType: "image",
          downloadStatus: "stored",
          url: "https://example.test/alb.jpg",
        },
      ],
    }),
  ]);
  const offerCard = cards.find((card) =>
    card.messages.some((m) => m.id === "offer"),
  );
  assert.equal(offerCard?.associationSuggestions[0]?.candidateMedia.length, 1);
  assert.equal(
    offerCard?.associationSuggestions[0]?.candidateMedia[0]?.item.id,
    "m-alb",
  );
});

test("promotes a single explicit price without duplicating it or changing its currency", () => {
  for (const line of [
    "السعر: 12,500 ريال يمني",
    "سعر ١٢٬٥٠٠ ر.ي",
    "*السعر: ٣٥ ريال سعودي*",
    "السعر: $25",
  ]) {
    assert.deepEqual(splitWhatsAppPriceLine(`ساعة\r\n${line}\r\nجديدة`), {
      priceLine: line,
      description: "ساعة\nجديدة",
    });
  }
});

test("keeps ambiguous, conditional and multi-offer messages intact", () => {
  for (const text of [
    "كم السعر؟",
    "للتواصل: ٧٧٧٧٧٧٧٧٧",
    "السعر ٥٠ عند شراء قطعتين",
    "السعر: 30\nالسعر: 50",
    "السعر: 20\nسعر الجملة: 10",
    "",
  ]) {
    assert.deepEqual(splitWhatsAppPriceLine(text), {
      priceLine: null,
      description: text,
    });
  }
});

test("compact conversations do not hide prices, short offers or change manual eligibility", () => {
  const group = groupWhatsAppMessages([
    message({ id: "chat", senderId: "customer", textBody: "متوفر؟" }),
  ])[0];
  for (const text of ["متوفر؟", "بكم", "كم السعر؟", "صباح الخير", "تم الحجز"]) {
    assert.equal(isShortTextInquiry({ ...group, text }), true, text);
    assert.equal(canConvertWhatsAppMessageGroup({ ...group, text }), true);
  }
  for (const text of [
    "السعر: 250 ريال",
    "١٢٥٠",
    "متوفر بالجملة",
    "ساعة جلد",
    "بكم ٣ قطع؟",
    "عرض\nمتوفر؟",
  ]) {
    assert.equal(isShortTextInquiry({ ...group, text }), false, text);
  }
});

test("bundle editor groups all attachments by their real message owner in display order", () => {
  const wrapper = message({ id: "container" });
  const files = [
    { id: "a", messageId: "other" },
    { id: "b" },
    { id: "c", messageId: "other" },
  ];
  assert.deepEqual(
    groupBundleMediaByOwner(files.map((item) => ({ message: wrapper, item }))),
    [
      { messageId: "other", files: [files[0], files[2]] },
      { messageId: "container", files: [files[1]] },
    ],
  );
});

test("saved bundle choices survive a reload without changing message timestamps or hiding other evidence", () => {
  const common = {
    contentBundleId: "bundle",
    bundlePrimaryAdId: "ad",
    bundleCoverMediaId: "cover",
  };
  const rows = [
    message({
      ...common,
      id: "old",
      textBody: "تفاصيل",
      media: [{ id: "other", mediaType: "image", downloadStatus: "stored" }],
    }),
    message({
      ...common,
      id: "ad",
      textBody: "إعلان",
      createdAt: "2026-01-01T00:00:01Z",
      media: [{ id: "cover", mediaType: "image", downloadStatus: "stored" }],
    }),
  ];
  const group = groupWhatsAppMessages(JSON.parse(JSON.stringify(rows)))[0];
  assert.equal(group.text, "إعلان\nتفاصيل");
  assert.deepEqual(
    group.media.map((entry) => entry.item.id),
    ["cover", "other"],
  );
  assert.equal(group.messages.length, 2);
});

test("re-posted content folds into one card anchored on the earliest occurrence", () => {
  const grouped = groupWhatsAppMessages([
    message({
      id: "repost",
      textBody: "قاعدة ثلاجة عمودين بسعر 4000 ريال",
      contentKey: "key-offer",
      messageTimestamp: "2026-01-03T00:00:00.000Z",
    }),
    message({
      id: "original",
      textBody: "قاعدة ثلاجة عمودين بسعر 4000 ريال",
      contentKey: "key-offer",
      messageTimestamp: "2026-01-01T00:00:00.000Z",
    }),
    message({
      id: "other",
      textBody: "عرض مختلف تماما اليوم",
      contentKey: "key-other",
      messageTimestamp: "2026-01-02T00:00:00.000Z",
    }),
  ]);
  assert.equal(grouped.length, 2);
  const merged = grouped.find((group) => group.contentKey === "key-offer");
  assert.equal(merged.occurrenceCount, 2);
  assert.equal(merged.messages[0].id, "original");
  assert.equal(merged.occurrences.length, 1);
  assert.equal(
    merged.occurrences[0].messageTimestamp,
    "2026-01-03T00:00:00.000Z",
  );
  const other = grouped.find((group) => group.contentKey === "key-other");
  assert.equal(other.occurrenceCount, 1);
});

test("messages without a content key never fold together", () => {
  const grouped = groupWhatsAppMessages([
    message({
      id: "a",
      textBody: "نفس النص",
      messageTimestamp: "2026-01-01T00:00:00.000Z",
    }),
    message({
      id: "b",
      textBody: "نفس النص",
      messageTimestamp: "2026-01-02T00:00:00.000Z",
    }),
  ]);
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].occurrenceCount, 1);
  assert.equal(grouped[0].contentKey, null);
});
