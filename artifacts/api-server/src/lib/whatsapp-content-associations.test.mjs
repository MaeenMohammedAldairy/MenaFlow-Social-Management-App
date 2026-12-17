import assert from "node:assert/strict";
import test from "node:test";
import { extractWhatsAppTextFromMessage } from "./whatsapp-message-scope.ts";
import { resolveWhatsAppAlbumSource } from "./whatsapp-albums.ts";
import {
  canShareWhatsAppMediaGroup,
  resolveWhatsAppMediaGroupSource,
  whatsappScopedAlbumKey,
} from "./whatsapp-album-relations.ts";
import {
  areWhatsAppMessagesInSameContentScope,
  connectedWhatsAppMessageIds,
  groupWhatsAppContentAssociations,
  expandWhatsAppAlbumBundles,
  normalizeWhatsAppAssociationPair,
  whatsappAssociationPairKey,
  whatsAppContentAssociationComponents,
} from "./whatsapp-content-association-logic.ts";
import {
  findWhatsAppAssociationSuggestions,
  findWhatsAppProductBundleSuggestions,
  selectAutoAcceptableProductBundleSuggestions,
  WHATSAPP_BUNDLE_REASON,
} from "./whatsapp-association-suggestions.ts";

const groupJid = "120363012345678901@g.us";
const albumScope = {
  ownerId: "owner",
  instanceName: "instance",
  groupJid,
};

function suggestionMessage(overrides = {}) {
  const timestamp = "2026-10-27T00:00:00.000Z";
  return {
    id: "message",
    remoteMessageId: "remote-message",
    senderId: "sender",
    textBody: null,
    caption: null,
    mediaAvailable: false,
    mediaGroupId: null,
    mediaGroupSource: null,
    messageTimestamp: timestamp,
    createdAt: timestamp,
    replyToRemoteId: null,
    mediaCount: 0,
    ...overrides,
  };
}

test("keeps image captions on their original standalone message", () => {
  const image = {
    imageMessage: { caption: "صورة منتج" },
  };
  assert.equal(extractWhatsAppTextFromMessage(image), "صورة منتج");
  assert.equal(
    resolveWhatsAppAlbumSource({
      ...albumScope,
      remoteMessageId: "standalone-image",
      mediaItemCount: 1,
      mediaGroupMarker: null,
      advertisedMediaCount: null,
      isAlbumContainer: false,
      association: null,
    }).mediaGroupId,
    null,
  );
});

test("uses a valid album parent and preserves ordering data for out-of-order incomplete albums", () => {
  const parentMessageId = "album-parent";
  const parentId = resolveWhatsAppAlbumSource({
    ...albumScope,
    remoteMessageId: parentMessageId,
    mediaItemCount: 0,
    mediaGroupMarker: null,
    advertisedMediaCount: 4,
    isAlbumContainer: true,
    association: null,
  });
  const association = {
    parentMessageId,
    parentRemoteJid: groupJid,
    messageIndex: 2,
  };
  const child = resolveWhatsAppAlbumSource({
    ...albumScope,
    remoteMessageId: "late-child",
    mediaItemCount: 1,
    mediaGroupMarker: null,
    advertisedMediaCount: null,
    isAlbumContainer: false,
    association,
  });
  assert.equal(child.mediaGroupId, parentId.mediaGroupId);
  assert.equal(child.mediaGroupExpectedCount, null);
  assert.equal(child.mediaGroupIndex, 2);
  assert.equal(parentId.mediaGroupExpectedCount, 4);
  assert.equal(
    resolveWhatsAppMediaGroupSource({
      hasValidProtocolAssociation: true,
      isProviderAlbumContainer: false,
    }),
    "protocol_association",
  );
});

test("an unverified client marker never becomes an album id", () => {
  // C8: whatever the sending app puts in a `groupedId`-shaped field used to be
  // hashed into `media_group_id` and light `mediaGroupIsAlbum`, even though no
  // code would ever group on it (`mediaGroupSource` stays null). The row then
  // claimed album membership no confirmed evidence described.
  const markerOnly = resolveWhatsAppAlbumSource({
    ...albumScope,
    remoteMessageId: "photo-with-client-marker",
    mediaItemCount: 1,
    mediaGroupMarker: "client-says-this-is-grouped",
    advertisedMediaCount: null,
    isAlbumContainer: false,
    association: null,
  });
  assert.equal(
    markerOnly.mediaGroupId,
    null,
    "a marker with no confirmed source must not name an album",
  );

  // The two confirmed sources still name one, and they agree — the marker was
  // never needed to describe a real album.
  const viaAssociation = resolveWhatsAppAlbumSource({
    ...albumScope,
    remoteMessageId: "child",
    mediaItemCount: 1,
    mediaGroupMarker: "same-marker",
    advertisedMediaCount: null,
    isAlbumContainer: false,
    association: {
      parentMessageId: "parent",
      parentRemoteJid: groupJid,
      messageIndex: 1,
    },
  });
  const viaContainer = resolveWhatsAppAlbumSource({
    ...albumScope,
    remoteMessageId: "parent",
    mediaItemCount: 0,
    mediaGroupMarker: null,
    advertisedMediaCount: 3,
    isAlbumContainer: true,
    association: null,
  });
  assert.equal(viaAssociation.mediaGroupId, viaContainer.mediaGroupId);
  assert.notEqual(viaAssociation.mediaGroupId, null);

  // A marker does not change what a confirmed album is worth either.
  const withMarker = resolveWhatsAppAlbumSource({
    ...albumScope,
    remoteMessageId: "child",
    mediaItemCount: 1,
    mediaGroupMarker: "irrelevant",
    advertisedMediaCount: null,
    isAlbumContainer: false,
    association: {
      parentMessageId: "parent",
      parentRemoteJid: groupJid,
      messageIndex: 1,
    },
  });
  assert.deepEqual(withMarker, viaAssociation);
});

test("retains provider candidates without merging close products or repeated text", () => {
  const time = Date.parse("2026-10-27T00:00:00.000Z");
  const textBefore = suggestionMessage({
    id: "text-before",
    remoteMessageId: "text-before-remote",
    textBody: "منتج واحد",
  });
  const firstProduct = suggestionMessage({
    id: "image-first",
    remoteMessageId: "image-first-remote",
    mediaAvailable: true,
    caption: "منتج واحد",
    mediaCount: 1,
    messageTimestamp: new Date(time + 500).toISOString(),
    createdAt: new Date(time + 500).toISOString(),
  });
  const secondProduct = suggestionMessage({
    id: "image-second",
    remoteMessageId: "image-second-remote",
    mediaAvailable: true,
    caption: "منتج واحد",
    mediaCount: 1,
    messageTimestamp: new Date(time + 1_000).toISOString(),
    createdAt: new Date(time + 1_000).toISOString(),
  });
  const textAfterAlbum = suggestionMessage({
    id: "text-after",
    remoteMessageId: "text-after-remote",
    textBody: "منتج واحد",
    messageTimestamp: new Date(time + 1_500).toISOString(),
    createdAt: new Date(time + 1_500).toISOString(),
  });

  const suggestions = findWhatsAppAssociationSuggestions([
    textBefore,
    firstProduct,
    secondProduct,
    textAfterAlbum,
  ]);
  assert.deepEqual(
    suggestions.get("text-before").map((item) => item.candidateMessageId),
    ["image-first", "image-second"],
  );
  assert.deepEqual(
    suggestions.get("text-after").map((item) => item.candidateMessageId),
    ["image-second", "image-first"],
  );
  assert.ok(
    [textBefore, firstProduct, secondProduct, textAfterAlbum].every(
      (message) => message.mediaGroupId === null,
    ),
  );
});

test("a one-to-one proximity suggestion remains for review", () => {
  const time = Date.parse("2026-10-27T00:00:00.000Z");
  const text = suggestionMessage({
    id: "text",
    remoteMessageId: "text-remote",
    textBody: "وصف المنتج",
  });
  const media = suggestionMessage({
    id: "media",
    remoteMessageId: "media-remote",
    mediaAvailable: true,
    mediaCount: 1,
    messageTimestamp: new Date(time + 500).toISOString(),
    createdAt: new Date(time + 500).toISOString(),
  });
  const suggestions = findWhatsAppAssociationSuggestions([text, media]);
  assert.equal(suggestions.get("text")?.[0].candidateMessageId, "media");

  // Two candidate media items for one text, or one candidate for two texts,
  // are genuinely ambiguous: the screen shows review cards, never a silent merge.
  const secondMedia = {
    ...media,
    id: "media-two",
    remoteMessageId: "media-two-remote",
    messageTimestamp: new Date(time + 900).toISOString(),
  };
  const ambiguousCandidates = findWhatsAppAssociationSuggestions([
    text,
    media,
    secondMedia,
  ]);
  assert.equal((ambiguousCandidates.get("text") ?? []).length, 2);
  const secondText = {
    ...text,
    id: "text-two",
    remoteMessageId: "text-two-remote",
    messageTimestamp: new Date(time + 800).toISOString(),
  };
  const ambiguousSources = findWhatsAppAssociationSuggestions([
    text,
    secondText,
    media,
  ]);
  assert.equal((ambiguousSources.get("text") ?? []).length, 1);
  assert.equal((ambiguousSources.get("text-two") ?? []).length, 1);
});

test("a pure greeting beside a captioned product is suppressed unless replied to", () => {
  const time = Date.parse("2026-10-27T00:00:00.000Z");
  const greeting = suggestionMessage({
    id: "greeting",
    remoteMessageId: "greeting-remote",
    textBody: "السلام",
  });
  const product = suggestionMessage({
    id: "product",
    remoteMessageId: "product-remote",
    mediaAvailable: true,
    mediaCount: 4,
    caption: "الاكثر طلباً شمعدان كرستال زجاجي بسعر 2300 ريال",
    messageTimestamp: new Date(time + 500).toISOString(),
    createdAt: new Date(time + 500).toISOString(),
  });
  const suggestions = findWhatsAppAssociationSuggestions([greeting, product]);
  assert.equal(suggestions.get("greeting")?.length ?? 0, 0);

  const replied = findWhatsAppAssociationSuggestions([
    greeting,
    { ...product, replyToRemoteId: "greeting-remote" },
  ]);
  assert.equal(replied.get("greeting")?.length, 1);
});

test("a full Arabic greeting is suppressed from time-only review and is not a product anchor", () => {
  const baseTime = Date.parse("2026-12-02T03:10:00.000Z");
  const greeting = suggestionMessage({
    id: "full-greeting",
    remoteMessageId: "remote-full-greeting",
    textBody: "السلام عليكم ورحمة الله وبركاته",
    groupId: "g1",
    messageTimestamp: new Date(baseTime).toISOString(),
    createdAt: new Date(baseTime).toISOString(),
  });
  const photo = suggestionMessage({
    id: "nearby-unlabelled-photo",
    remoteMessageId: "remote-nearby-unlabelled-photo",
    mediaAvailable: true,
    mediaCount: 1,
    groupId: "g1",
    messageTimestamp: new Date(baseTime + 1000).toISOString(),
    createdAt: new Date(baseTime + 1000).toISOString(),
  });
  const suggestions = findWhatsAppProductBundleSuggestions([greeting, photo]);
  assert.equal(suggestions.get(greeting.id)?.length ?? 0, 0);
  assert.deepEqual(
    selectAutoAcceptableProductBundleSuggestions(suggestions),
    [],
  );
});

test("does not suggest across different or missing sender identities", () => {
  const text = suggestionMessage({
    id: "text",
    remoteMessageId: "text-remote",
    textBody: "وصف",
  });
  const suggestions = findWhatsAppAssociationSuggestions([
    text,
    suggestionMessage({
      id: "different-sender",
      senderId: "another-sender",
      mediaAvailable: true,
      mediaCount: 1,
    }),
    suggestionMessage({
      id: "unknown-sender",
      senderId: null,
      mediaAvailable: true,
      mediaCount: 1,
    }),
  ]);
  assert.equal(suggestions.has("text"), false);
  assert.equal(
    findWhatsAppAssociationSuggestions([
      { ...text, senderId: null },
      suggestionMessage({ id: "media", mediaAvailable: true, mediaCount: 1 }),
    ]).size,
    0,
  );
});

test("only provider-verified identities share a media group", () => {
  assert.equal(
    canShareWhatsAppMediaGroup({
      mediaGroupId: "legacy-id",
      source: null,
      candidateMediaGroupId: "legacy-id",
      candidateSource: null,
    }),
    false,
  );
  assert.equal(
    canShareWhatsAppMediaGroup({
      mediaGroupId: "album-id",
      source: "protocol_association",
      candidateMediaGroupId: "album-id",
      candidateSource: "provider_album_container",
    }),
    true,
  );
});

test("accepted relationships form a bundle; rejected and undecided pairs do not", () => {
  const edges = [
    { leftMessageId: "a", rightMessageId: "b", decision: "accepted" },
    { leftMessageId: "b", rightMessageId: "c", decision: "accepted" },
    { leftMessageId: "c", rightMessageId: "d", decision: "rejected" },
  ];
  assert.deepEqual(connectedWhatsAppMessageIds("a", edges), ["a", "b", "c"]);
  assert.deepEqual(connectedWhatsAppMessageIds("d", edges), ["d"]);
  assert.deepEqual(normalizeWhatsAppAssociationPair("z", "a"), ["a", "z"]);
  assert.equal(
    whatsappAssociationPairKey("a", "b"),
    whatsappAssociationPairKey("b", "a"),
  );
});

test("association scopes reject workspace, connection, and group crossings", () => {
  const first = {
    workspaceId: "workspace-a",
    ownerId: "owner-a",
    instanceName: "instance-a",
    groupId: "group-a",
    groupJid,
  };
  assert.equal(
    areWhatsAppMessagesInSameContentScope(first, { ...first }),
    true,
  );
  assert.equal(
    areWhatsAppMessagesInSameContentScope(first, {
      ...first,
      workspaceId: "workspace-b",
    }),
    false,
  );
  assert.equal(
    areWhatsAppMessagesInSameContentScope(first, {
      ...first,
      instanceName: "instance-b",
    }),
    false,
  );
  assert.equal(
    areWhatsAppMessagesInSameContentScope(first, {
      ...first,
      groupId: "group-b",
    }),
    false,
  );
  assert.equal(
    areWhatsAppMessagesInSameContentScope(first, {
      ...first,
      groupId: null,
    }),
    false,
  );
});

test("repeated webhook delivery cannot create duplicate relation pair identities", () => {
  const first = whatsappAssociationPairKey("text-id", "media-id");
  const replay = whatsappAssociationPairKey("media-id", "text-id");
  assert.equal(first, replay);
});

test("removing an accepted edge partitions only disconnected components", () => {
  const accepted = [
    { leftMessageId: "a", rightMessageId: "b", decision: "accepted" },
    { leftMessageId: "b", rightMessageId: "c", decision: "accepted" },
    { leftMessageId: "c", rightMessageId: "d", decision: "accepted" },
  ];
  assert.deepEqual(
    whatsAppContentAssociationComponents(["d", "c", "b", "a"], accepted),
    [["a", "b", "c", "d"]],
  );
  const split = accepted.map((edge) =>
    edge.leftMessageId === "b" && edge.rightMessageId === "c"
      ? { ...edge, decision: "rejected" }
      : edge,
  );
  assert.deepEqual(
    whatsAppContentAssociationComponents(["d", "c", "b", "a"], split),
    [
      ["a", "b"],
      ["c", "d"],
    ],
  );
  assert.deepEqual(whatsAppContentAssociationComponents([], accepted), []);
});

test("page grouping resolves accepted transitive components once and preserves the earliest bundle id", () => {
  const edges = [
    {
      leftMessageId: "b",
      rightMessageId: "c",
      decision: "accepted",
      contentBundleId: "later",
      createdAt: new Date(2000),
    },
    {
      leftMessageId: "a",
      rightMessageId: "b",
      decision: "accepted",
      contentBundleId: "earlier",
      createdAt: new Date(1000),
    },
    {
      leftMessageId: "c",
      rightMessageId: "d",
      decision: "rejected",
      contentBundleId: null,
      createdAt: new Date(0),
    },
  ];
  const grouped = groupWhatsAppContentAssociations(["c", "a", "d"], edges);
  assert.deepEqual(grouped.get("a"), {
    id: "earlier",
    messageIds: ["a", "b", "c"],
  });
  assert.equal(grouped.get("b"), grouped.get("c"));
  assert.equal(grouped.has("d"), false);
  assert.deepEqual(groupWhatsAppContentAssociations([], edges), new Map());
});

test("accepted component without a bundle id fails instead of inventing one", () => {
  assert.throws(
    () =>
      groupWhatsAppContentAssociations(
        ["a"],
        [
          {
            leftMessageId: "a",
            rightMessageId: "b",
            decision: "accepted",
            contentBundleId: null,
            createdAt: new Date(),
          },
        ],
      ),
    /WHATSAPP_CONTENT_BUNDLE_MISSING/,
  );
});

test("suggestion window is ten seconds and scoped to the same group and workspace", () => {
  const text = suggestionMessage({
    id: "text",
    textBody: "وصف",
    workspaceId: "w1",
    instanceName: "i",
    groupId: "g1",
  });
  const candidate = suggestionMessage({
    id: "photo",
    mediaAvailable: true,
    mediaCount: 1,
    workspaceId: "w1",
    instanceName: "i",
    groupId: "g1",
  });
  const at = (seconds) => ({
    ...candidate,
    messageTimestamp: new Date(
      Date.parse(text.createdAt) + seconds * 1000,
    ).toISOString(),
  });
  assert.equal(
    findWhatsAppAssociationSuggestions([text, at(10)]).get("text")?.length,
    1,
  );
  assert.equal(findWhatsAppAssociationSuggestions([text, at(11)]).size, 0);
  assert.equal(
    findWhatsAppAssociationSuggestions([
      text,
      { ...candidate, workspaceId: "w2" },
    ]).size,
    0,
  );
  assert.equal(
    findWhatsAppAssociationSuggestions([text, { ...candidate, groupId: "g2" }])
      .size,
    0,
  );
  assert.equal(
    findWhatsAppAssociationSuggestions([text, { ...candidate, groupId: null }])
      .size,
    0,
  );
});

test("proximity suggestions use media rows, fall back to valid creation times, and reject invalid windows", () => {
  const baseTime = Date.parse("2026-10-27T00:00:00.000Z");
  const text = suggestionMessage({
    id: "text",
    textBody: "وصف المنتج",
    messageTimestamp: "invalid-provider-time",
    createdAt: new Date(baseTime).toISOString(),
  });
  const media = suggestionMessage({
    id: "media",
    mediaAvailable: false,
    mediaCount: 2,
    messageTimestamp: "invalid-provider-time",
    createdAt: new Date(baseTime + 500).toISOString(),
  });
  const suggestions = findWhatsAppAssociationSuggestions([text, media]);
  assert.equal(suggestions.get("text")?.[0].candidateMessageId, "media");
  assert.equal(suggestions.get("text")?.[0].candidateMediaCount, 2);

  const textWithMedia = { ...text, id: "captioned", mediaCount: 1 };
  assert.equal(
    findWhatsAppAssociationSuggestions([textWithMedia, media]).size,
    0,
  );
  assert.equal(
    findWhatsAppAssociationSuggestions(
      [
        text,
        { ...media, createdAt: new Date(baseTime + 60_000).toISOString() },
      ],
      Number.NaN,
    ).size,
    0,
  );
});

test("same-brand messages with conflicting model numbers never cross-link, while the same model still matches", () => {
  const baseTime = Date.parse("2026-12-02T03:00:00.000Z");
  const offer = suggestionMessage({
    id: "galaxy-s25-offer",
    remoteMessageId: "remote-galaxy-s25-offer",
    textBody: "Samsung Galaxy S25 Ultra 256GB بسعر 300 ريال سعودي",
    groupId: "g1",
    messageTimestamp: new Date(baseTime).toISOString(),
    createdAt: new Date(baseTime).toISOString(),
  });
  const differentModel = suggestionMessage({
    id: "galaxy-a25-photo",
    remoteMessageId: "remote-galaxy-a25-photo",
    caption: "Samsung Galaxy A25 128GB بسعر 250 ريال",
    mediaAvailable: true,
    mediaCount: 1,
    groupId: "g1",
    messageTimestamp: new Date(baseTime + 1000).toISOString(),
    createdAt: new Date(baseTime + 1000).toISOString(),
  });

  assert.equal(
    findWhatsAppAssociationSuggestions([offer, differentModel]).has(offer.id),
    false,
  );
  assert.equal(
    (
      findWhatsAppProductBundleSuggestions([offer, differentModel]).get(
        offer.id,
      ) ?? []
    ).some((item) => item.candidateMessageId === differentModel.id),
    false,
  );

  const sameModel = {
    ...differentModel,
    id: "galaxy-s25-photo",
    remoteMessageId: "remote-galaxy-s25-photo",
    caption: "Samsung Galaxy S25 Ultra 256GB بسعر 290 ريال",
  };
  assert.equal(
    findWhatsAppProductBundleSuggestions([offer, sameModel])
      .get(offer.id)
      ?.some((item) => item.candidateMessageId === sameModel.id),
    true,
  );

  const noteTwenty = suggestionMessage({
    id: "note-20-offer",
    textBody: "سامسونج نوت ٢٠ الترا 256GB بسعر 300 ريال سعودي",
    groupId: "g1",
    messageTimestamp: new Date(baseTime).toISOString(),
    createdAt: new Date(baseTime).toISOString(),
  });
  const noteTen = suggestionMessage({
    id: "note-10-photo",
    caption: "سامسونج نوت ١٠ الترا 128GB بسعر 250 ريال",
    mediaAvailable: true,
    mediaCount: 1,
    groupId: "g1",
    messageTimestamp: new Date(baseTime + 1000).toISOString(),
    createdAt: new Date(baseTime + 1000).toISOString(),
  });
  assert.equal(
    findWhatsAppAssociationSuggestions([noteTwenty, noteTen]).has(
      noteTwenty.id,
    ),
    false,
  );
  assert.equal(
    (
      findWhatsAppProductBundleSuggestions([noteTwenty, noteTen]).get(
        noteTwenty.id,
      ) ?? []
    ).some((item) => item.candidateMessageId === noteTen.id),
    false,
  );
});

test("suggestions fail closed when one message has missing or mismatched scope metadata", () => {
  const text = suggestionMessage({
    id: "scoped-text",
    textBody: "Samsung phone product",
    workspaceId: "workspace-a",
    instanceName: "instance-a",
    groupId: "group-a",
  });
  const media = suggestionMessage({
    id: "unscoped-media",
    mediaAvailable: true,
    mediaCount: 1,
    workspaceId: "workspace-a",
    instanceName: "instance-a",
  });
  assert.equal(
    findWhatsAppAssociationSuggestions([text, media]).has(text.id),
    false,
  );
  assert.equal(
    (
      findWhatsAppProductBundleSuggestions([text, media]).get(text.id) ?? []
    ).some((item) => item.candidateMessageId === media.id),
    false,
  );
});

test("cross-page album suggestions select a stable member and prefer an explicit reply", () => {
  const baseTime = Date.parse("2026-10-27T00:00:00.000Z");
  const text = suggestionMessage({
    id: "text",
    remoteMessageId: "remote-text",
    textBody: "وصف المنتج",
    groupId: "g1",
    messageTimestamp: new Date(baseTime).toISOString(),
    createdAt: new Date(baseTime).toISOString(),
  });
  const firstAlbumMember = suggestionMessage({
    id: "photo-first",
    mediaAvailable: true,
    mediaCount: 1,
    mediaGroupId: "shared-album",
    mediaGroupSource: "protocol_association",
    groupId: "g1",
    messageTimestamp: new Date(baseTime + 1000).toISOString(),
    createdAt: new Date(baseTime + 1000).toISOString(),
  });
  const laterAlbumMember = {
    ...firstAlbumMember,
    id: "photo-later",
    remoteMessageId: "remote-photo-later",
    messageTimestamp: new Date(baseTime + 2000).toISOString(),
    createdAt: new Date(baseTime + 2000).toISOString(),
  };
  const nearestStandalonePhoto = suggestionMessage({
    id: "photo-nearest",
    mediaAvailable: true,
    mediaCount: 1,
    groupId: "g1",
    messageTimestamp: new Date(baseTime + 500).toISOString(),
    createdAt: new Date(baseTime + 500).toISOString(),
  });

  const forward = findWhatsAppAssociationSuggestions([
    text,
    laterAlbumMember,
    firstAlbumMember,
    firstAlbumMember,
    nearestStandalonePhoto,
  ]).get("text");
  const reverse = findWhatsAppAssociationSuggestions([
    nearestStandalonePhoto,
    firstAlbumMember,
    text,
    laterAlbumMember,
  ]).get("text");
  assert.equal(
    forward?.find((item) => item.candidateMediaGroupId === "shared-album")
      ?.candidateMessageId,
    "photo-first",
  );
  assert.equal(
    reverse?.find((item) => item.candidateMediaGroupId === "shared-album")
      ?.candidateMessageId,
    "photo-first",
  );
  assert.deepEqual(
    forward?.map((item) => item.candidateMessageId),
    ["photo-nearest", "photo-first"],
  );
  assert.deepEqual(
    reverse?.map((item) => item.candidateMessageId),
    ["photo-nearest", "photo-first"],
  );
  assert.equal(
    forward?.find((item) => item.candidateMediaGroupId === "shared-album")
      ?.candidateMediaCount,
    2,
  );

  const explicitReply = {
    ...laterAlbumMember,
    replyToRemoteId: text.remoteMessageId,
  };
  const replySuggestion = findWhatsAppAssociationSuggestions([
    text,
    firstAlbumMember,
    explicitReply,
  ]).get("text")?.[0];
  assert.equal(replySuggestion?.candidateMessageId, "photo-later");
  assert.equal(
    replySuggestion?.reason,
    "WHATSAPP_REPLY_REFERENCE_REQUIRES_REVIEW",
  );
});

test("album suggestion counts all confirmed member sources, not unconfirmed ids", () => {
  const text = suggestionMessage({ id: "text", textBody: "وصف" });
  const photo = suggestionMessage({
    id: "photo",
    mediaAvailable: true,
    mediaCount: 1,
    mediaGroupId: "album",
    mediaGroupSource: "protocol_association",
  });
  const container = {
    ...photo,
    id: "container",
    mediaGroupSource: "provider_album_container",
    mediaCount: 2,
  };
  const unconfirmed = {
    ...photo,
    id: "unconfirmed",
    mediaGroupSource: null,
    mediaCount: 9,
  };
  const suggestions = findWhatsAppAssociationSuggestions([
    text,
    photo,
    container,
    unconfirmed,
  ]).get("text");
  assert.equal(
    suggestions.find(
      (suggestion) => suggestion.candidateMediaGroupId === "album",
    ).candidateMediaCount,
    3,
  );
});

test("expired, pending and failed attachments are not media candidates, but stored album members remain eligible", () => {
  const baseTime = Date.parse("2026-12-02T03:30:00.000Z");
  const text = suggestionMessage({
    id: "status-text",
    textBody: "وصف المنتج",
    groupId: "g1",
    messageTimestamp: new Date(baseTime).toISOString(),
    createdAt: new Date(baseTime).toISOString(),
  });
  const attachment = (id, offset, status) =>
    suggestionMessage({
      id,
      remoteMessageId: `remote-${id}`,
      mediaAvailable: true,
      mediaCount: 1,
      storedMediaCount: status === "stored" ? 1 : 0,
      pendingMediaCount: status === "pending" ? 1 : 0,
      failedMediaCount: status === "failed" || status === "expired" ? 1 : 0,
      expiredMediaCount: status === "expired" ? 1 : 0,
      groupId: "g1",
      messageTimestamp: new Date(baseTime + offset).toISOString(),
      createdAt: new Date(baseTime + offset).toISOString(),
    });
  const expired = attachment("expired-only", 100, "expired");
  const pending = attachment("pending-only", 200, "pending");
  const retryableFailure = attachment("retryable-failure", 300, "failed");
  const stored = attachment("stored-photo", 400, "stored");

  const suggestions = findWhatsAppAssociationSuggestions([
    text,
    expired,
    pending,
    retryableFailure,
    stored,
  ]).get(text.id);
  assert.deepEqual(
    suggestions.map((item) => item.candidateMessageId),
    [stored.id],
  );
  assert.equal(suggestions[0].candidateMediaCount, 1);

  const albumText = {
    ...text,
    id: "album-text",
    remoteMessageId: "remote-album-text",
  };
  const storedAlbumMember = {
    ...stored,
    id: "album-stored",
    mediaGroupId: "mixed-album",
    mediaGroupSource: "protocol_association",
  };
  const expiredAlbumMember = {
    ...expired,
    id: "album-expired",
    mediaGroupId: "mixed-album",
    mediaGroupSource: "protocol_association",
  };
  const albumSuggestion = findWhatsAppAssociationSuggestions([
    albumText,
    storedAlbumMember,
    expiredAlbumMember,
  ]).get(albumText.id)?.[0];
  assert.equal(albumSuggestion?.candidateMediaGroupId, "mixed-album");
  assert.equal(albumSuggestion?.candidateMediaCount, 1);
});

test("text from a message with expired media can still link to a stored companion photo", () => {
  const baseTime = Date.parse("2026-12-02T03:40:00.000Z");
  const expiredText = suggestionMessage({
    id: "expired-text",
    remoteMessageId: "remote-expired-text",
    textBody: "Samsung Galaxy S25 Ultra 256GB بسعر 300 ريال",
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 0,
    failedMediaCount: 1,
    expiredMediaCount: 1,
    groupId: "g1",
    messageTimestamp: new Date(baseTime).toISOString(),
    createdAt: new Date(baseTime).toISOString(),
  });
  const expiredBlankAttachment = {
    ...expiredText,
    id: "expired-blank-attachment",
    remoteMessageId: "remote-expired-blank-attachment",
    textBody: null,
    mediaCount: 1,
    messageTimestamp: new Date(baseTime + 250).toISOString(),
    createdAt: new Date(baseTime + 250).toISOString(),
  };
  const pendingBlankAttachment = {
    ...expiredBlankAttachment,
    id: "pending-blank-attachment",
    remoteMessageId: "remote-pending-blank-attachment",
    storedMediaCount: 0,
    pendingMediaCount: 1,
    failedMediaCount: 0,
    expiredMediaCount: 0,
    messageTimestamp: new Date(baseTime + 500).toISOString(),
    createdAt: new Date(baseTime + 500).toISOString(),
  };
  const storedPhoto = suggestionMessage({
    id: "stored-follow-up",
    remoteMessageId: "remote-stored-follow-up",
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
    groupId: "g1",
    messageTimestamp: new Date(baseTime + 1000).toISOString(),
    createdAt: new Date(baseTime + 1000).toISOString(),
  });

  const proposal = findWhatsAppProductBundleSuggestions([
    expiredText,
    expiredBlankAttachment,
    pendingBlankAttachment,
    storedPhoto,
  ])
    .get(expiredText.id)
    ?.find((item) => item.candidateMessageId === storedPhoto.id);
  assert.ok(
    proposal,
    "the text remains a usable anchor despite its expired attachment",
  );
  assert.equal(proposal.candidateMediaCount, 1);
});

test("album lookup keys are scoped and cannot collide through separator characters", () => {
  const lookup = new Map([
    [whatsappScopedAlbumKey("group-a", "album"), "bundle-a"],
  ]);
  assert.equal(
    lookup.get(whatsappScopedAlbumKey("group-a", "album")),
    "bundle-a",
  );
  assert.equal(
    lookup.get(whatsappScopedAlbumKey("group-b", "album")),
    undefined,
  );
  assert.notEqual(
    whatsappScopedAlbumKey("a:b", "c"),
    whatsappScopedAlbumKey("a", "b:c"),
  );
});

test("album members inherit an off-page accepted bundle without changing its identity", () => {
  const members = [
    {
      id: "page-photo",
      groupId: "group-a",
      mediaGroupId: "album",
      mediaGroupSource: "protocol_association",
    },
    {
      id: "off-page-photo",
      groupId: "group-a",
      mediaGroupId: "album",
      mediaGroupSource: "provider_album_container",
    },
    {
      id: "unconfirmed",
      groupId: "group-a",
      mediaGroupId: "album",
      mediaGroupSource: null,
    },
    {
      id: "other-group",
      groupId: "group-b",
      mediaGroupId: "album",
      mediaGroupSource: "protocol_association",
    },
  ];
  const edges = [
    {
      leftMessageId: "caption",
      rightMessageId: "off-page-photo",
      decision: "accepted",
      contentBundleId: "existing-id",
      createdAt: new Date(0),
    },
  ];
  const accepted = groupWhatsAppContentAssociations(
    members.map((member) => member.id),
    edges,
  );
  const expanded = expandWhatsAppAlbumBundles(members, accepted, new Map());
  assert.equal(expanded.get("page-photo")?.id, "existing-id");
  assert.deepEqual(expanded.get("page-photo")?.messageIds, [
    "caption",
    "off-page-photo",
  ]);
  assert.equal(expanded.has("unconfirmed"), false);
  assert.equal(expanded.has("other-group"), false);
});

test("album propagation respects rejections and never chooses between competing accepted bundles", () => {
  const members = ["a", "b", "c"].map((id) => ({
    id,
    groupId: "group-a",
    mediaGroupId: "album",
    mediaGroupSource: "protocol_association",
  }));
  const first = { id: "bundle-1", messageIds: ["a", "caption"] };
  const decisions = new Map([
    [
      "group-a",
      new Map([[whatsappAssociationPairKey("caption", "c"), "rejected"]]),
    ],
  ]);
  const accepted = new Map([
    ["a", first],
    ["caption", first],
  ]);
  const expanded = expandWhatsAppAlbumBundles(members, accepted, decisions);
  assert.equal(expanded.get("b")?.id, "bundle-1");
  assert.equal(expanded.has("c"), false);

  const second = { id: "bundle-2", messageIds: ["b", "other-caption"] };
  const conflicted = expandWhatsAppAlbumBundles(
    members,
    new Map([...accepted, ["b", second]]),
    new Map(),
  );
  assert.equal(conflicted.get("a")?.id, "bundle-1");
  assert.equal(conflicted.get("b")?.id, "bundle-2");
  assert.equal(conflicted.has("c"), false);
});

test("album propagation merges separate edge-components that share one unified bundle id", () => {
  const members = ["container", "photo-1", "photo-2", "photo-3"].map((id) => ({
    id,
    groupId: "group-a",
    mediaGroupId: "album-1",
    mediaGroupSource: "protocol_association",
  }));
  const edges = [
    {
      leftMessageId: "container",
      rightMessageId: "photo-2",
      decision: "accepted",
      contentBundleId: "bundle-unified",
      createdAt: new Date(1000),
    },
    {
      leftMessageId: "caption",
      rightMessageId: "photo-1",
      decision: "accepted",
      contentBundleId: "bundle-unified",
      createdAt: new Date(2000),
    },
  ];
  const explicit = groupWhatsAppContentAssociations(
    ["caption", ...members.map((m) => m.id)],
    edges,
  );
  const expanded = expandWhatsAppAlbumBundles(members, explicit, new Map());
  for (const id of ["caption", "container", "photo-1", "photo-2", "photo-3"]) {
    assert.equal(expanded.get(id)?.id, "bundle-unified");
  }
  assert.deepEqual(expanded.get("photo-3")?.messageIds, [
    "caption",
    "container",
    "photo-1",
    "photo-2",
  ]);
});

test("Arabic-Indic numbers stay numeric, cannot connect separate products, and remain valid price signals", () => {
  const separateProducts = [
    suggestionMessage({
      id: "wardrobe",
      textBody: "دولاب ملابس ١٢٨",
      groupId: "g1",
      createdAt: "2026-12-02T01:00:00.000Z",
      messageTimestamp: "2026-12-02T01:00:00.000Z",
    }),
    suggestionMessage({
      id: "lamp",
      textBody: "مصباح طاولة ١٢٨",
      groupId: "g1",
      createdAt: "2026-12-02T01:00:01.000Z",
      messageTimestamp: "2026-12-02T01:00:01.000Z",
    }),
  ];
  const separateSuggestions =
    findWhatsAppProductBundleSuggestions(separateProducts);
  assert.equal(
    (separateSuggestions.get("wardrobe") ?? []).some(
      (item) => item.candidateMessageId === "lamp",
    ),
    false,
  );

  const anchor = suggestionMessage({
    id: "pillow",
    textBody: "وسادة طبية مريحة للظهر",
    groupId: "g1",
    createdAt: "2026-12-02T01:00:00.000Z",
    messageTimestamp: "2026-12-02T01:00:00.000Z",
  });
  const price = suggestionMessage({
    id: "price",
    textBody: "١٥٠ ريال",
    groupId: "g1",
    createdAt: "2026-12-02T01:00:01.000Z",
    messageTimestamp: "2026-12-02T01:00:01.000Z",
  });
  const continuation = findWhatsAppProductBundleSuggestions([anchor, price])
    .get("pillow")
    ?.find((item) => item.candidateMessageId === "price");
  assert.equal(continuation?.reason, WHATSAPP_BUNDLE_REASON.continuation);
});

test("product bundle windows fall back safely and include media rows when download availability lags", () => {
  const offer = suggestionMessage({
    id: "offer",
    textBody: "مصباح مكتبي قوي السعر ١٢٨ ريال",
    groupId: "g1",
    messageTimestamp: "invalid-provider-time",
    createdAt: "2026-12-02T01:00:00.000Z",
  });
  const album = suggestionMessage({
    id: "album-photo",
    mediaAvailable: false,
    mediaCount: 2,
    mediaGroupId: "album-1",
    mediaGroupSource: "protocol_association",
    groupId: "g1",
    messageTimestamp: "invalid-provider-time",
    createdAt: "2026-12-02T01:00:01.000Z",
  });
  const bundled = findWhatsAppProductBundleSuggestions([offer, album]);
  const strongSuggestion = bundled
    .get("offer")
    ?.find((item) => item.candidateMessageId === "album-photo");
  assert.equal(
    strongSuggestion?.reason,
    WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum,
  );
  assert.equal(strongSuggestion?.candidateMediaCount, 2);
  assert.equal(selectAutoAcceptableProductBundleSuggestions(bundled).length, 1);
  const duplicatePageRows = findWhatsAppProductBundleSuggestions([
    offer,
    album,
    album,
  ]);
  assert.equal(
    duplicatePageRows
      .get("offer")
      ?.find((item) => item.candidateMessageId === "album-photo")
      ?.candidateMediaCount,
    2,
  );

  const laterOffer = {
    ...offer,
    id: "later-offer",
    remoteMessageId: "remote-later-offer",
    createdAt: "2026-12-02T02:00:00.000Z",
    messageTimestamp: "2026-12-02T02:00:00.000Z",
  };
  const staleWindow = findWhatsAppProductBundleSuggestions(
    [offer, laterOffer],
    Number.NaN,
  );
  assert.equal((staleWindow.get("offer") ?? []).length, 0);
});

test("same-second bursts preserve createdAt order, lock out-of-order photo runs, treat promo captions cleanly, and never emit intra-album suggestions", () => {
  const msgs = [
    suggestionMessage({
      id: "23eb7b30",
      remoteMessageId: "r-photo-before",
      mediaAvailable: true,
      mediaCount: 1,
      groupId: "g1",
      messageTimestamp: "2026-12-02T01:36:24.000Z",
      createdAt: "2026-12-02T01:36:40.000Z",
    }),
    suggestionMessage({
      id: "b5b511ac",
      remoteMessageId: "r-wavefit",
      textBody: "🔥 مقبض تصوير احترافي WaveFit 9 مع إضاءة LED مدمجة",
      groupId: "g1",
      messageTimestamp: "2026-12-02T01:36:24.000Z",
      createdAt: "2026-12-02T01:36:46.000Z",
    }),
    suggestionMessage({
      id: "d5fecf12",
      remoteMessageId: "r-wavefit-photo",
      caption: "الاصلي معا الإضاءة 🔥",
      mediaAvailable: true,
      mediaCount: 1,
      groupId: "g1",
      messageTimestamp: "2026-12-02T01:36:24.000Z",
      createdAt: "2026-12-02T01:36:55.000Z",
    }),
    suggestionMessage({
      id: "5532f280",
      remoteMessageId: "r-wardrobe",
      textBody: "👗 دولاب الملابس سفري متعدد الاستخدامات - قماش 2فتحات",
      groupId: "g1",
      messageTimestamp: "2026-12-02T01:36:24.000Z",
      createdAt: "2026-12-02T01:37:01.000Z",
    }),
    suggestionMessage({
      id: "e2bcd2b6",
      remoteMessageId: "r-wardrobe-p1",
      caption: "وصل وصل",
      mediaAvailable: true,
      mediaCount: 1,
      groupId: "g1",
      messageTimestamp: "2026-12-02T01:36:24.000Z",
      createdAt: "2026-12-02T01:37:06.000Z",
    }),
    suggestionMessage({
      id: "041f3f75",
      remoteMessageId: "r-wardrobe-p2",
      caption: "وصل وصل",
      mediaAvailable: true,
      mediaCount: 1,
      groupId: "g1",
      messageTimestamp: "2026-12-02T01:36:24.000Z",
      createdAt: "2026-12-02T01:37:13.000Z",
    }),
    suggestionMessage({
      id: "ccba8d0b",
      remoteMessageId: "r-treadmill",
      textBody: "🏃‍♂️ مشاية رياضية متعددة الوظائف – صالة رياضية متكاملة",
      groupId: "g1",
      messageTimestamp: "2026-12-02T01:36:24.000Z",
      createdAt: "2026-12-02T01:37:19.000Z",
    }),
    suggestionMessage({
      id: "92379806",
      remoteMessageId: "r-treadmill-photo",
      mediaAvailable: true,
      mediaCount: 1,
      groupId: "g1",
      messageTimestamp: "2026-12-02T01:36:25.000Z",
      createdAt: "2026-12-02T01:37:25.000Z",
    }),
    suggestionMessage({
      id: "197faf33",
      remoteMessageId: "r-wax",
      textBody: "شمع إزالة الخدوش Scratch Removal Wax للعناية بالسيارة",
      groupId: "g1",
      messageTimestamp: "2026-12-02T01:36:25.000Z",
      createdAt: "2026-12-02T01:37:33.000Z",
    }),
    suggestionMessage({
      id: "0c6bda33",
      remoteMessageId: "r-wax-a1",
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "album:e706",
      mediaGroupSource: "protocol_association",
      groupId: "g1",
      messageTimestamp: "2026-12-02T01:36:25.000Z",
      createdAt: "2026-12-02T01:37:45.000Z",
    }),
    suggestionMessage({
      id: "3323e0f7",
      remoteMessageId: "r-wax-a2",
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "album:e706",
      mediaGroupSource: "protocol_association",
      groupId: "g1",
      messageTimestamp: "2026-12-02T01:36:25.000Z",
      createdAt: "2026-12-02T01:37:52.000Z",
    }),
  ];

  const grouped = findWhatsAppProductBundleSuggestions(msgs);
  assert.deepEqual(
    (grouped.get("b5b511ac") ?? []).map((item) => item.candidateMessageId),
    ["23eb7b30", "d5fecf12"],
  );
  assert.deepEqual(
    (grouped.get("5532f280") ?? []).map((item) => item.candidateMessageId),
    ["e2bcd2b6", "041f3f75"],
  );
  assert.deepEqual(
    (grouped.get("ccba8d0b") ?? []).map((item) => item.candidateMessageId),
    ["92379806"],
  );
  assert.deepEqual(
    (grouped.get("197faf33") ?? []).map((item) => item.candidateMessageId),
    ["0c6bda33"],
  );
  // Intra-album entries only carry structural album metadata (never review/media noise).
  assert.deepEqual(
    (grouped.get("0c6bda33") ?? []).map((item) => [
      item.candidateMessageId,
      item.reason,
    ]),
    [["3323e0f7", WHATSAPP_BUNDLE_REASON.album]],
  );
  assert.equal(grouped.get("3323e0f7"), undefined);
  // Multi-product burst stays in review mode (0 false auto-accepts).
  assert.deepEqual(selectAutoAcceptableProductBundleSuggestions(grouped), []);
});

test("post-deploy multi-product phone burst and mixed text/album batch avoid false cross-links even while media is pending", () => {
  for (const mediaCount of [0, 1]) {
    const msgs = [
      // Batch A: standalone hair-bows captioned photo + 2-photo military-jeans album
      suggestionMessage({
        id: "422be173",
        remoteMessageId: "r-alb-a",
        mediaAvailable: false,
        mediaCount: 0,
        mediaGroupId: "album:ec2f",
        mediaGroupSource: "protocol_association",
        groupId: "g1",
        messageTimestamp: "2026-12-02T02:16:25.000Z",
        createdAt: "2026-12-02T02:20:13.143Z",
      }),
      suggestionMessage({
        id: "a58297b2",
        remoteMessageId: "r-bows",
        textBody:
          "🎀✨ دلّعي أميرتك! ربطات شعر بناتي بتصميم الفيونكة الكبير وألوان جذابة السعر بالريال السعودي",
        caption: "🎀✨ دلّعي أميرتك! ربطات شعر بناتي بتصميم الفيونكة الكبير",
        mediaAvailable: true,
        mediaCount,
        groupId: "g1",
        messageTimestamp: "2026-12-02T02:16:25.000Z",
        createdAt: "2026-12-02T02:20:14.312Z",
      }),
      suggestionMessage({
        id: "a6d4f293",
        remoteMessageId: "r-jeans-1",
        textBody:
          "♦️وصل بديل الجنز العسكري الشبابي الشياكه بنطلون بديل الجنز المموه العسكري السعر عرطة 4.500 ريال فقط 32 ريال سعودي",
        caption: "♦️وصل بديل الجنز العسكري الشبابي",
        mediaAvailable: true,
        mediaCount,
        mediaGroupId: "album:ec2f",
        mediaGroupSource: "protocol_association",
        groupId: "g1",
        messageTimestamp: "2026-12-02T02:16:25.000Z",
        createdAt: "2026-12-02T02:20:15.949Z",
      }),
      suggestionMessage({
        id: "03118ea7",
        remoteMessageId: "r-jeans-2",
        mediaAvailable: true,
        mediaCount,
        mediaGroupId: "album:ec2f",
        mediaGroupSource: "protocol_association",
        groupId: "g1",
        messageTimestamp: "2026-12-02T02:16:26.000Z",
        createdAt: "2026-12-02T02:20:11.505Z",
      }),
      // Batch B: 5 distinct captioned phone offers sharing spec/currency boilerplate
      suggestionMessage({
        id: "312bb968",
        remoteMessageId: "r-note20",
        textBody:
          "نووووت 20 الترا عرررررطه فيه 2 اخوال صغااااار ذاكرة 128 رام 12 شريحه اكتروني 499 ريال سعودي",
        mediaAvailable: true,
        mediaCount,
        groupId: "g1",
        messageTimestamp: "2026-12-02T02:16:50.000Z",
        createdAt: "2026-12-02T02:20:08.663Z",
      }),
      suggestionMessage({
        id: "219a7a73",
        remoteMessageId: "r-s25",
        textBody:
          "اسس 25 عادي وكاله زيروووووو مقرطس ذاكرة 128 رام 12 رسمي شريحه واحدة ري لوك 955 ريال سعودي",
        mediaAvailable: true,
        mediaCount,
        groupId: "g1",
        messageTimestamp: "2026-12-02T02:16:50.000Z",
        createdAt: "2026-12-02T02:20:10.098Z",
      }),
      suggestionMessage({
        id: "01f5b3fa",
        remoteMessageId: "r-s21-a",
        textBody:
          "اس 21 اف اي عرررررطه طبعه شعره خام ذاكرة 128 رام 6 رسمي شريحه واحدة الواي فاي مش شغال فقط 250 ريال سعودي",
        mediaAvailable: true,
        mediaCount,
        groupId: "g1",
        messageTimestamp: "2026-12-02T02:16:51.000Z",
        createdAt: "2026-12-02T02:20:04.474Z",
      }),
      suggestionMessage({
        id: "41221452",
        remoteMessageId: "r-note10",
        textBody: "عررررطه شاشه نوت 10 بلاص مشخ منقط 100 ريال سعودي",
        mediaAvailable: true,
        mediaCount,
        groupId: "g1",
        messageTimestamp: "2026-12-02T02:16:51.000Z",
        createdAt: "2026-12-02T02:20:05.871Z",
      }),
      suggestionMessage({
        id: "5986f8e8",
        remoteMessageId: "r-s21-b",
        textBody:
          "اسس 21 اف اي وكاله مشرخ فقط ذاكرة 128 رام 6 شريحه اكتروني 215 ريال سعودي فقط",
        mediaAvailable: true,
        mediaCount,
        groupId: "g1",
        messageTimestamp: "2026-12-02T02:16:51.000Z",
        createdAt: "2026-12-02T02:20:07.267Z",
      }),
      // Batch C: text-only knee massager + standalone captioned kitchen rack + 4-photo album
      suggestionMessage({
        id: "2788f313",
        remoteMessageId: "r-alb-c",
        mediaAvailable: false,
        mediaCount: 0,
        mediaGroupId: "album:cba6",
        mediaGroupSource: "protocol_association",
        groupId: "g1",
        messageTimestamp: "2026-12-02T02:17:42.000Z",
        createdAt: "2026-12-02T02:20:03.073Z",
      }),
      suggestionMessage({
        id: "501f2ce4",
        remoteMessageId: "r-knee",
        textBody:
          "🦵 جهاز مساج الركبة الثوري - راحة فورية جهاز بـ 3 تقنيات ضغط هوائي السعر :11000 ريال فقط : 78 سعودي",
        mediaAvailable: false,
        mediaCount: 0,
        groupId: "g1",
        messageTimestamp: "2026-12-02T02:17:43.000Z",
        createdAt: "2026-12-02T02:19:57.014Z",
      }),
      suggestionMessage({
        id: "a306a32b",
        remoteMessageId: "r-kitchen",
        textBody:
          "🔥 ودّعي فوضى المطبخ! منظّم المطبخ الذكي دورين يجمع صحونك وقدورك السعر : 17,500 ريال فقط : 125 ريال سعودي",
        mediaAvailable: true,
        mediaCount,
        groupId: "g1",
        messageTimestamp: "2026-12-02T02:17:43.000Z",
        createdAt: "2026-12-02T02:19:58.408Z",
      }),
      suggestionMessage({
        id: "ecd6a460",
        remoteMessageId: "r-alb-c1",
        mediaAvailable: true,
        mediaCount,
        mediaGroupId: "album:cba6",
        mediaGroupSource: "protocol_association",
        groupId: "g1",
        messageTimestamp: "2026-12-02T02:17:43.000Z",
        createdAt: "2026-12-02T02:19:59.805Z",
      }),
      suggestionMessage({
        id: "95d7c092",
        remoteMessageId: "r-alb-c2",
        mediaAvailable: true,
        mediaCount,
        mediaGroupId: "album:cba6",
        mediaGroupSource: "protocol_association",
        groupId: "g1",
        messageTimestamp: "2026-12-02T02:17:43.000Z",
        createdAt: "2026-12-02T02:20:01.442Z",
      }),
      suggestionMessage({
        id: "d0464551",
        remoteMessageId: "r-alb-c3",
        mediaAvailable: true,
        mediaCount,
        mediaGroupId: "album:cba6",
        mediaGroupSource: "protocol_association",
        groupId: "g1",
        messageTimestamp: "2026-12-02T02:17:44.000Z",
        createdAt: "2026-12-02T02:19:53.502Z",
      }),
      suggestionMessage({
        id: "a1be34fc",
        remoteMessageId: "r-alb-c4",
        mediaAvailable: true,
        mediaCount,
        mediaGroupId: "album:cba6",
        mediaGroupSource: "protocol_association",
        groupId: "g1",
        messageTimestamp: "2026-12-02T02:17:44.000Z",
        createdAt: "2026-12-02T02:19:55.385Z",
      }),
    ];

    const grouped = findWhatsAppProductBundleSuggestions(msgs);
    const interactive = [...grouped.values()]
      .flat()
      .filter((item) => item.reason !== WHATSAPP_BUNDLE_REASON.album);

    // Only the text-only knee massager should be suggested to link with the
    // unlabelled 4-photo album — zero cross-links among the 5 phone ads, zero
    // link from jeans to phone, and zero link between knee massager & kitchen rack.
    assert.deepEqual(
      interactive.map((item) => ({
        src: item.sourceMessageId,
        cand: item.candidateMessageId,
        media: item.candidateMediaCount,
        reason: item.reason,
      })),
      [
        {
          src: "501f2ce4",
          cand: "ecd6a460",
          media: 4,
          reason: WHATSAPP_BUNDLE_REASON.mediaAfterProduct,
        },
      ],
    );
    assert.deepEqual(selectAutoAcceptableProductBundleSuggestions(grouped), []);
  }
});
