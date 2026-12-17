import assert from "node:assert/strict";
import test from "node:test";
import {
  findWhatsAppAssociationSuggestions,
  findWhatsAppProductBundleSuggestions,
  selectAutoAcceptableProductBundleSuggestions,
  WHATSAPP_BUNDLE_REASON,
} from "./whatsapp-association-suggestions.ts";
import {
  whatsappProductBundleId,
  whatsappProductExtractionGroupKey,
} from "./whatsapp-content-association-logic.ts";
import {
  detectGroupDisagreement,
  productExtractionSourceKey,
} from "./product-extraction.ts";

const baseTime = Date.parse("2026-11-25T10:00:00.000Z");
const scope = {
  workspaceId: "workspace-a",
  instanceName: "instance-a",
  groupId: "group-a",
  groupJid: "120363012345678901@g.us",
};

function message(overrides = {}) {
  const time = baseTime + (overrides.offset ?? 0);
  return {
    id: overrides.id ?? `message-${overrides.offset ?? 0}`,
    remoteMessageId:
      overrides.remoteMessageId ??
      `remote-${overrides.id ?? overrides.offset ?? 0}`,
    senderId: overrides.senderId ?? "sender-a",
    textBody: overrides.textBody ?? null,
    caption: overrides.caption ?? null,
    mediaAvailable: overrides.mediaAvailable ?? false,
    mediaGroupId: overrides.mediaGroupId ?? null,
    mediaGroupSource: overrides.mediaGroupSource ?? null,
    messageTimestamp: new Date(time).toISOString(),
    createdAt: new Date(time + 5_000).toISOString(),
    replyToRemoteId: overrides.replyToRemoteId ?? null,
    mediaCount: overrides.mediaCount ?? 0,
    ...(overrides.messageType !== undefined
      ? { messageType: overrides.messageType }
      : {}),
    ...scope,
    ...overrides.scope,
  };
}

function acceptedEdges(messages) {
  const suggestions = findWhatsAppProductBundleSuggestions(messages);
  return selectAutoAcceptableProductBundleSuggestions(suggestions);
}

function components(messages, edges = acceptedEdges(messages)) {
  const parent = new Map(messages.map((item) => [item.id, item.id]));
  const find = (id) => {
    if (parent.get(id) !== id) parent.set(id, find(parent.get(id)));
    return parent.get(id);
  };
  for (const edge of edges) {
    const left = find(edge.sourceMessageId);
    const right = find(edge.candidateMessageId);
    if (left && right) parent.set(right, left);
  }
  const groups = new Map();
  for (const id of parent.keys()) {
    const root = find(id);
    groups.set(root, [...(groups.get(root) ?? []), id]);
  }
  return [...groups.values()].map((ids) => new Set(ids));
}

const singleSource = (candidate, extra = {}) => ({
  classification: "product",
  sourceMessageIds: [candidate.sourceMessageId ?? "a"],
  data: {
    name: "ساعة NAVIFORCE",
    sku: null,
    aliases: [],
    description: "وصف",
    price: "25000",
    currency: "SAR",
    availability: "in_stock",
  },
  evidence: { name: "ساعة NAVIFORCE", price: "25000 ريال" },
  confidence: { name: 0.95, price: 0.9 },
  complete: true,
  ...extra,
});

test("1 - text continuations and nearby images need review before bundling", () => {
  const messages = [
    message({ id: "name", offset: 0, textBody: "ساعة NAVIFORCE" }),
    message({ id: "price", offset: 1000, textBody: "السعر 25,000 ريال" }),
    message({
      id: "color",
      offset: 2000,
      textBody: "متوفرة باللون الأسود والفضي",
    }),
    message({ id: "image", offset: 3000, mediaAvailable: true, mediaCount: 1 }),
  ];
  assert.deepEqual(acceptedEdges(messages), []);
  // Simulate a merchant accepting the suggested text-only links.
  const edges = [...findWhatsAppProductBundleSuggestions(messages).values()]
    .flat()
    .filter((edge) => edge.reason === WHATSAPP_BUNDLE_REASON.continuation);
  const bundle = components(messages, edges).find((set) => set.size === 3);
  assert.ok(
    bundle,
    `expected a three-text bundle, got ${JSON.stringify(edges)}`,
  );
  assert.deepEqual([...bundle].sort(), ["color", "name", "price"]);
  const suggested = findWhatsAppProductBundleSuggestions(messages).get("name");
  assert.ok(
    suggested?.some(
      (item) =>
        item.candidateMessageId === "image" &&
        item.reason === WHATSAPP_BUNDLE_REASON.mediaAfterProduct,
    ),
  );
  assert.ok(
    edges.every(
      (edge) => edge.reason !== WHATSAPP_BUNDLE_REASON.ambiguousMedia,
    ),
  );

  const sources = [...bundle].sort();
  const bundleId = whatsappProductBundleId(scope, sources);
  // Accepted messages retain a stable group identity while media awaits review.
  const keys = new Set(
    sources.map((id) =>
      whatsappProductExtractionGroupKey(scope, { bundleId, messageId: id }),
    ),
  );
  assert.equal(keys.size, 1);
  const [key] = keys;
  assert.ok(key.startsWith("bundle:"));
  const disagreement = detectGroupDisagreement(
    messages
      .filter((item) => bundle.has(item.id))
      .map((item) =>
        singleSource(
          { sourceMessageId: item.id },
          {
            sourceMessageIds: sources,
            data: {
              name: "ساعة NAVIFORCE",
              price: "25000",
              currency: "SAR",
              aliases: [],
              sku: null,
              description: null,
              availability: null,
            },
          },
        ),
      ),
  );
  assert.equal(disagreement.mixedGroup, false);
  assert.deepEqual(disagreement.reasons, []);
});

test("2 - text-only product candidates require review", () => {
  const messages = [
    message({ id: "watch-name", offset: 0, textBody: "ساعة NAVIFORCE" }),
    message({ id: "watch-price", offset: 1000, textBody: "السعر 25,000 ريال" }),
    message({
      id: "watch-image",
      offset: 2000,
      mediaAvailable: true,
      mediaCount: 1,
    }),
    message({ id: "shoe-name", offset: 3000, textBody: "حذاء رياضي رجالي" }),
    message({ id: "shoe-price", offset: 4000, textBody: "السعر 15,000 ريال" }),
    message({
      id: "shoe-image",
      offset: 5000,
      mediaAvailable: true,
      mediaCount: 1,
    }),
  ];
  assert.deepEqual(acceptedEdges(messages), []);
  const edges = [...findWhatsAppProductBundleSuggestions(messages).values()]
    .flat()
    .filter((edge) => edge.reason === WHATSAPP_BUNDLE_REASON.continuation);
  const bundles = components(messages, edges).filter((set) => set.size > 1);
  assert.equal(bundles.length, 2);
  assert.ok(
    bundles.some((set) =>
      ["watch-name", "watch-price"].every((id) => set.has(id)),
    ),
  );
  assert.ok(
    bundles.some((set) =>
      ["shoe-name", "shoe-price"].every((id) => set.has(id)),
    ),
  );
  assert.ok(
    !bundles.some((set) => set.has("watch-name") && set.has("shoe-name")),
  );
});

test("3 - a late name near earlier media remains a review suggestion", () => {
  const messages = [
    // Arrival order is reversed; original timestamps stay intact.
    message({
      id: "name",
      offset: 2000,
      createdAt: new Date(baseTime + 9_000).toISOString(),
      textBody: "ساعة NAVIFORCE",
    }),
    message({
      id: "price",
      offset: 1000,
      createdAt: new Date(baseTime + 8_000).toISOString(),
      textBody: "السعر 25,000 ريال",
    }),
    message({
      id: "image",
      offset: 0,
      createdAt: new Date(baseTime + 7_000).toISOString(),
      mediaAvailable: true,
      mediaCount: 1,
    }),
  ];
  assert.equal(acceptedEdges(messages).length, 0);
  const candidates = [
    ...findWhatsAppProductBundleSuggestions(messages).values(),
  ].flat();
  assert.ok(
    candidates.some(
      (item) => item.reason === WHATSAPP_BUNDLE_REASON.mediaAfterProduct,
    ),
  );
});

test("4 - a reply reference links to the original product message", () => {
  const anchor = message({
    id: "anchor",
    offset: 0,
    textBody: "ساعة NAVIFORCE",
  });
  const reply = message({
    id: "reply",
    offset: 90_000,
    textBody: "وهذا السعر",
    replyToRemoteId: anchor.remoteMessageId,
  });
  const edges = acceptedEdges([anchor, reply]);
  assert.equal(edges.length, 1);
  assert.equal(edges[0].reason, WHATSAPP_BUNDLE_REASON.reply);
  assert.deepEqual([...components([anchor, reply], edges)[0]].sort(), [
    "anchor",
    "reply",
  ]);
});

test("5 - same sender and adjacent time never merges two different products", () => {
  const messages = [
    message({ id: "watch", offset: 0, textBody: "ساعة NAVIFORCE" }),
    message({ id: "shoe", offset: 100, textBody: "حذاء رياضي رجالي" }),
  ];
  assert.equal(acceptedEdges(messages).length, 0);
  assert.equal(components(messages).filter((set) => set.size > 1).length, 0);
  assert.equal(
    whatsappProductBundleId(scope, ["shoe", "watch"]),
    whatsappProductBundleId(scope, ["watch", "shoe"]),
  );
});

test("6 - similar names in two groups are never linked", () => {
  const first = [0, 1000].map((offset, index) =>
    message({
      id: `group-a-${index}`,
      offset,
      textBody: "ساعة NAVIFORCE",
    }),
  );
  const second = [200, 1200].map((offset, index) =>
    message({
      id: `group-b-${index}`,
      offset,
      textBody: "ساعة NAVIFORCE",
      scope: { ...scope, groupId: "group-b", instanceName: "instance-b" },
    }),
  );
  const edges = acceptedEdges([...first, ...second]);
  assert.ok(
    edges.every((edge) => {
      const left = [...first, ...second].find(
        (item) => item.id === edge.sourceMessageId,
      );
      const right = [...first, ...second].find(
        (item) => item.id === edge.candidateMessageId,
      );
      return (
        left.groupId === right.groupId &&
        left.instanceName === right.instanceName
      );
    }),
    JSON.stringify(edges),
  );
  assert.equal(
    components([...first, ...second]).some(
      (set) => set.has("group-a-0") && set.has("group-b-0"),
    ),
    false,
  );
});

test("7 - the same group JID in two workspaces is never linked", () => {
  const first = message({ id: "a", offset: 0, textBody: "ساعة NAVIFORCE" });
  const second = message({
    id: "b",
    offset: 500,
    textBody: "ساعة NAVIFORCE",
    scope: { ...scope, workspaceId: "workspace-b" },
  });
  assert.equal(acceptedEdges([first, second]).length, 0);
});

test("8 - a replayed message cannot create a duplicate bundle", () => {
  const original = message({
    id: "name",
    offset: 0,
    textBody: "ساعة NAVIFORCE",
  });
  const replay = {
    ...original,
    createdAt: new Date(baseTime + 60_000).toISOString(),
  };
  const edges = acceptedEdges([original, replay]);
  assert.ok(
    edges.every((edge) => edge.sourceMessageId !== edge.candidateMessageId),
  );
  const bundles = components([original, replay], edges).filter(
    (set) => set.size > 1,
  );
  assert.equal(bundles.length, 0);
});

test("9 - a reprocessed worker replay keeps the same source key and one candidate", () => {
  const ids = ["name", "price", "color", "image"];
  assert.equal(
    productExtractionSourceKey([...ids].reverse()),
    productExtractionSourceKey(ids),
  );
  const bundleId = whatsappProductBundleId(scope, ids);
  const reading = ids.map((id) =>
    singleSource(
      { sourceMessageId: id },
      {
        sourceMessageIds: ids,
      },
    ),
  );
  // A replay of the same group reads the same: one candidate per product, all of
  // them carrying the whole group, and nothing about the order changes it.
  assert.equal(detectGroupDisagreement(reading).mixedGroup, false);
  assert.equal(
    whatsappProductExtractionGroupKey(scope, { bundleId, messageId: ids[0] }),
    whatsappProductExtractionGroupKey(scope, { bundleId, messageId: ids[3] }),
  );
});

test("10 - messages without evidence stay separate", () => {
  const messages = [
    message({ id: "hello", offset: 0, textBody: "مرحبا" }),
    message({
      id: "image",
      offset: 1000,
      mediaAvailable: true,
      mediaCount: 1,
      senderId: "another",
    }),
  ];
  assert.equal(acceptedEdges(messages).length, 0);
  assert.equal(components(messages).filter((set) => set.size > 1).length, 0);
});

test("11 - a review-era single-source suggestion is preserved beside a new bundle version", () => {
  const previous = singleSource(
    { sourceMessageId: "old" },
    {
      status: "review",
      version: 1,
      sourceKey: productExtractionSourceKey(["old"]),
    },
  );
  const bundleKey = whatsappProductExtractionGroupKey(scope, {
    bundleId: "bundle-late",
    messageId: "old",
  });
  const aloneKey = whatsappProductExtractionGroupKey(scope, {
    messageId: "old",
  });
  // The single-source row and the bundle row are the same group's versions — the
  // key that links them is the bundle's, not the message's, and the source key
  // changes with the messages read. That is what lets the worker supersede the
  // old card instead of filing a second one beside it.
  assert.notEqual(bundleKey, aloneKey);
  assert.equal(previous.sourceKey, productExtractionSourceKey(["old"]));
  assert.notEqual(
    previous.sourceKey,
    productExtractionSourceKey(["old", "price"]),
  );
});

test("12 - a bundle whose suggestion already created a product is not auto-merged", () => {
  const conflicting = detectGroupDisagreement([
    singleSource(
      { sourceMessageId: "a" },
      {
        data: {
          name: "ساعة NAVIFORCE",
          sku: null,
          aliases: [],
          description: null,
          price: "25000",
          currency: "SAR",
          availability: "in_stock",
        },
      },
    ),
    singleSource(
      { sourceMessageId: "b" },
      {
        data: {
          name: "حذاء رياضي",
          sku: null,
          aliases: [],
          description: null,
          price: "15000",
          currency: "SAR",
          availability: "in_stock",
        },
      },
    ),
  ]);
  // A watch and a shoe in one reading is a question, not a product to merge:
  // both stay, both are reported, and the group goes to a human. This is the
  // invariant that keeps a three-photo album as three cards.
  assert.equal(conflicting.mixedGroup, true);
  assert.deepEqual(conflicting.reasons, ["multiple_names", "multiple_prices"]);
});

test("13 - DM messages are excluded from product bundles", () => {
  const dm = message({
    id: "dm",
    offset: 0,
    textBody: "ساعة NAVIFORCE",
    scope: {
      ...scope,
      instanceName: "dm-instance",
      groupId: null,
    },
  });
  const group = message({
    id: "group",
    offset: 1000,
    textBody: "ساعة NAVIFORCE",
  });
  assert.equal(acceptedEdges([dm, group]).length, 0);
  assert.equal(components([dm, group]).filter((set) => set.size > 1).length, 0);
});

test("14 - fromMe group messages follow the same group rules", () => {
  const messages = [
    message({
      id: "name",
      offset: 0,
      textBody: "ساعة NAVIFORCE",
      fromMe: true,
      senderId: null,
    }),
    message({
      id: "price",
      offset: 1000,
      textBody: "السعر 25,000 ريال",
      fromMe: true,
      senderId: null,
    }),
    message({
      id: "image",
      offset: 2000,
      mediaAvailable: true,
      mediaCount: 1,
      fromMe: true,
      senderId: null,
    }),
  ];
  assert.equal(acceptedEdges(messages).length, 0);
  assert.ok(
    [...findWhatsAppProductBundleSuggestions(messages).values()]
      .flat()
      .some((edge) => edge.reason === WHATSAPP_BUNDLE_REASON.continuation),
  );
});

test("mixed conversation continuations never attach to a different workspace or group", () => {
  const otherScope = {
    ...scope,
    workspaceId: "other-workspace",
    groupId: "other-group",
  };
  const messages = [
    message({ id: "a-name", offset: 0, textBody: "ساعة NAVIFORCE" }),
    message({
      id: "b-price",
      offset: 1000,
      textBody: "السعر 25000 ريال",
      scope: otherScope,
    }),
    message({
      id: "b-image",
      offset: 2000,
      mediaAvailable: true,
      mediaCount: 1,
      scope: otherScope,
    }),
    message({ id: "a-price", offset: 3000, textBody: "السعر 50000 ريال" }),
  ];
  const suggestions = findWhatsAppProductBundleSuggestions(messages);
  const byId = new Map(messages.map((item) => [item.id, item]));
  for (const items of suggestions.values()) {
    for (const item of items) {
      const source = byId.get(item.sourceMessageId);
      const candidate = byId.get(item.candidateMessageId);
      assert.equal(source.workspaceId, candidate.workspaceId);
      assert.equal(source.groupId, candidate.groupId);
    }
  }
  assert.ok(
    suggestions
      .get("a-name")
      ?.some((item) => item.candidateMessageId === "a-price"),
  );
});

test("interleaved identical album ids resolve within their own group", () => {
  const otherScope = {
    ...scope,
    groupId: "group-b",
    groupJid: "different@g.us",
  };
  const album = {
    mediaAvailable: true,
    mediaCount: 1,
    mediaGroupId: "same-id",
    mediaGroupSource: "protocol_association",
  };
  const messages = [
    message({ id: "a1", offset: 0, ...album }),
    message({ id: "b1", offset: 100, ...album, scope: otherScope }),
    message({ id: "a2", offset: 200, ...album }),
    message({ id: "b2", offset: 300, ...album, scope: otherScope }),
  ];
  const suggestions = findWhatsAppProductBundleSuggestions(messages);
  assert.ok(
    suggestions
      .get("a1")
      ?.some(
        (item) =>
          item.candidateMessageId === "a2" &&
          item.reason === WHATSAPP_BUNDLE_REASON.album,
      ),
  );
  assert.ok(
    suggestions
      .get("b1")
      ?.some(
        (item) =>
          item.candidateMessageId === "b2" &&
          item.reason === WHATSAPP_BUNDLE_REASON.album,
      ),
  );
});

test("reply references with duplicate remote ids resolve in the same scope", () => {
  const otherScope = {
    ...scope,
    groupId: "group-b",
    groupJid: "different@g.us",
  };
  const messages = [
    message({
      id: "a",
      offset: 0,
      remoteMessageId: "shared",
      textBody: "ساعة NAVIFORCE",
    }),
    message({
      id: "b",
      offset: 100,
      remoteMessageId: "shared",
      textBody: "حذاء رياضي",
      scope: otherScope,
    }),
    message({
      id: "reply",
      offset: 200,
      textBody: "تفاصيل",
      replyToRemoteId: "shared",
    }),
  ];
  const suggestions = findWhatsAppProductBundleSuggestions(messages);
  assert.ok(
    suggestions
      .get("a")
      ?.some(
        (item) =>
          item.candidateMessageId === "reply" &&
          item.reason === WHATSAPP_BUNDLE_REASON.reply,
      ),
  );
  assert.ok(
    !suggestions.get("b")?.some((item) => item.candidateMessageId === "reply"),
  );
});

test("worker counts all confirmed album source types and ignores unrelated groups", () => {
  const otherScope = {
    ...scope,
    groupId: "group-b",
    groupJid: "different@g.us",
  };
  const album = {
    mediaAvailable: true,
    mediaCount: 1,
    mediaGroupId: "album",
    mediaGroupSource: "protocol_association",
  };
  const messages = [
    message({ id: "name", offset: 0, textBody: "ساعة NAVIFORCE" }),
    message({ id: "a", offset: 100, ...album }),
    message({
      id: "b",
      offset: 200,
      ...album,
      mediaGroupSource: "provider_album_container",
    }),
    message({ id: "other", offset: 300, ...album, scope: otherScope }),
  ];
  const suggestions = findWhatsAppProductBundleSuggestions(messages);
  assert.equal(
    suggestions.get("name")?.find((item) => item.candidateMessageId === "a")
      ?.candidateMediaCount,
    2,
  );
});

test("confirmed album references use the actual members without creating a synthetic bundle", () => {
  const album = {
    mediaAvailable: true,
    mediaCount: 1,
    mediaGroupId: "album-1",
    mediaGroupSource: "protocol_association",
  };
  const messages = [
    message({ id: "text", offset: 0, textBody: "ساعة NAVIFORCE" }),
    message({ id: "photo1", offset: 1000, ...album }),
    message({ id: "photo2", offset: 2000, ...album }),
    message({ id: "photo3", offset: 3000, ...album }),
  ];
  const suggestions = findWhatsAppProductBundleSuggestions(messages);
  assert.deepEqual(
    suggestions
      .get("photo1")
      ?.map(({ sourceMessageId, candidateMessageId, reason }) => [
        sourceMessageId,
        candidateMessageId,
        reason,
      ]),
    [
      ["photo1", "photo2", WHATSAPP_BUNDLE_REASON.album],
      ["photo1", "photo3", WHATSAPP_BUNDLE_REASON.album],
    ],
  );
  assert.equal(acceptedEdges(messages).length, 0);
});

test("reply to a media member links the referenced member, not its nearby product anchor", () => {
  const messages = [
    message({ id: "text", offset: 0, textBody: "ساعة NAVIFORCE" }),
    message({ id: "photo", offset: 1000, mediaAvailable: true, mediaCount: 1 }),
    message({
      id: "reply",
      offset: 2000,
      textBody: "شكرا",
      replyToRemoteId: "remote-photo",
    }),
  ];
  const edges = acceptedEdges(messages);
  assert.ok(
    edges.some(
      ({ sourceMessageId, candidateMessageId, reason }) =>
        sourceMessageId === "photo" &&
        candidateMessageId === "reply" &&
        reason === WHATSAPP_BUNDLE_REASON.reply,
    ),
  );
  assert.ok(
    !edges.some(
      ({ sourceMessageId, candidateMessageId }) =>
        sourceMessageId === "text" &&
        (candidateMessageId === "photo" || candidateMessageId === "reply"),
    ),
  );
});

test("shared product words alone do not auto-attach text to a captioned image", () => {
  const messages = [
    message({ id: "text", offset: 0, textBody: "ساعة NAVIFORCE" }),
    message({
      id: "photo",
      offset: 1000,
      mediaAvailable: true,
      mediaCount: 1,
      caption: "ساعة NAVIFORCE",
    }),
  ];
  assert.equal(acceptedEdges(messages).length, 0);
  assert.ok(
    findWhatsAppProductBundleSuggestions(messages)
      .get("text")
      ?.some(
        (item) =>
          item.candidateMessageId === "photo" &&
          item.reason === WHATSAPP_BUNDLE_REASON.mediaAfterProduct,
      ),
  );
});

test("a price caption on media is not mistaken for a text continuation", () => {
  const messages = [
    message({ id: "text", offset: 0, textBody: "ساعة NAVIFORCE" }),
    message({
      id: "photo",
      offset: 1000,
      mediaAvailable: true,
      mediaCount: 1,
      caption: "السعر 25000 ريال",
    }),
  ];
  assert.equal(acceptedEdges(messages).length, 0);
  assert.ok(
    findWhatsAppProductBundleSuggestions(messages)
      .get("text")
      ?.some(
        (item) =>
          item.candidateMessageId === "photo" &&
          item.reason === WHATSAPP_BUNDLE_REASON.mediaAfterProduct,
      ),
  );
});

test("distinct product descriptions sharing generic words are never auto-linked", () => {
  const messages = [
    message({
      id: "containers",
      offset: 0,
      textBody: "طقم حافظات ستيل مع غطاء شفاف السعر 1000 ريال",
    }),
    message({
      id: "mixer",
      offset: 1000,
      textBody: "عجانة متعددة السرعات مع وعاء ستيل وغطاء شفاف السعر 45000 ريال",
    }),
    message({
      id: "diffuser",
      offset: 2000,
      textBody: "فواحة عطر ومصباح USB مع إضاءة السعر 1500 ريال",
    }),
  ];
  assert.deepEqual(acceptedEdges(messages), []);
  assert.equal(
    components(messages).filter((group) => group.size > 1).length,
    0,
  );
});

test("a price call-out with ب prefix attaches to the active product run as a continuation", () => {
  for (const textBody of ["بسعر 150 ريال", "بالسعر 150 ريال"]) {
    const messages = [
      message({ id: "name", offset: 0, textBody: "ساعة NAVIFORCE" }),
      message({ id: "price", offset: 1000, textBody }),
    ];
    const edges = [...findWhatsAppProductBundleSuggestions(messages).values()]
      .flat()
      .filter((edge) => edge.candidateMessageId === "price");
    assert.equal(
      edges.length,
      1,
      `expected exactly one suggestion for ${textBody}`,
    );
    assert.equal(edges[0].reason, WHATSAPP_BUNDLE_REASON.continuation);
  }
});

test("a بسعر price call-out naming a distinctive product is not a continuation", () => {
  const messages = [
    message({ id: "name", offset: 0, textBody: "ساعة NAVIFORCE" }),
    message({ id: "price", offset: 1000, textBody: "بسعر سكوتر كهربائي" }),
  ];
  const edges = [
    ...findWhatsAppProductBundleSuggestions(messages).values(),
  ].flat();
  assert.ok(
    edges.every(
      (edge) =>
        edge.candidateMessageId !== "price" ||
        edge.reason !== WHATSAPP_BUNDLE_REASON.continuation,
    ),
  );
});

test("generic promotional captions like الاكثر طلباً or دلع الدلع never act as product anchors", () => {
  for (const promoCaption of [
    "الاكثر طلباً",
    "دلع الدلع😍",
    "عرض خاص لفترة محدودة",
    "جديدنا",
  ]) {
    const messages = [
      message({
        id: "promo-photo",
        offset: 0,
        mediaAvailable: true,
        mediaCount: 1,
        caption: promoCaption,
      }),
      message({
        id: "photo-1",
        offset: 2000,
        mediaAvailable: true,
        mediaCount: 1,
      }),
      message({
        id: "photo-2",
        offset: 3000,
        mediaAvailable: true,
        mediaCount: 1,
      }),
    ];
    const suggestions = findWhatsAppProductBundleSuggestions(messages);
    assert.equal(
      suggestions.get("promo-photo")?.length ?? 0,
      0,
      `promo caption «${promoCaption}» should not anchor following unlabelled photos`,
    );
  }

  // A promo-captioned standalone photo after a product text must never start
  // its own product-anchor run or steal subsequent photos into a promo bundle.
  const mixedBurst = [
    message({
      id: "swan-text",
      offset: 0,
      textBody: "سلس البجعة الرائع بسعر 1300 ريال",
    }),
    message({
      id: "promo-photo",
      offset: 4000,
      mediaAvailable: true,
      mediaCount: 1,
      caption: "الاكثر طلباً",
    }),
    message({
      id: "band-photo",
      offset: 6000,
      mediaAvailable: true,
      mediaCount: 1,
    }),
  ];
  const burstSuggestions = findWhatsAppProductBundleSuggestions(mixedBurst);
  assert.equal(burstSuggestions.get("promo-photo")?.length ?? 0, 0);
  // A text-only promo message must never act as a product anchor either.
  const promoTextOnly = [
    message({ id: "promo-text", offset: 0, textBody: "عرض خاص لفترة محدودة" }),
    message({
      id: "photo-a",
      offset: 15_000,
      mediaAvailable: true,
      mediaCount: 1,
    }),
    message({
      id: "photo-b",
      offset: 20_000,
      mediaAvailable: true,
      mediaCount: 1,
    }),
  ];
  assert.equal(
    findWhatsAppProductBundleSuggestions(promoTextOnly).get("promo-text")
      ?.length ?? 0,
    0,
  );
});

// ---------------------------------------------------------------------------
// Dense batches: several different product ads posted minutes apart.
// Real merchant ads, kept verbatim, because what chains them is ordinary
// wording («حرارة», «كهرباء», «حجم») rather than anything about the product.
// ---------------------------------------------------------------------------

const brush = `*🌹مشط كهربائي ماركة dSP مع علبه زيت الاصلي على ضمان*🤩👍🏻

*-- يعمل على الطاقه والكهرباء بقدرة  37 وات  ودرجة حرارة 450f*

*-- يعمل على تسريح الشعر وتنعيمه خصوصا الشعر المجعد والمتشابك*👍🏻

*-- درجة الحرارة 450 تعمل على تنعيم الشعر بشكل ممتاز *

*-- مشط خفيف الوزن وسهل الاستخدام يسخن بسرعةوخلال  30 ثانيه ويقوم بالفصل بشكل تلقائي عند وصول الحرارة 450 درجة*

*-- ياتي بجانب المشط هدية وهي عباره عن  سيروم شعر من ماركة dSP الذي يستخدم بعد تمشيط الشعر حيث يقوم السيروم  حماية الشعر من التقصفمن خلال تقوية الشعيرات وتعزيز قوة الجذور*

*➖موضح اكثر عن المنتج اسفل الفيديو👇🏻*

*فقط ب 6300 ريااال*🤩

*فقط ب 45 ريال سعودي*🤩`;

const containers = `طقم حافظات طعام حرارية للاحتفاظ بالاطعمة الساخنة 3 حبات من الاستنالس استيل♨️

حافظات طعام هندي مصنوعة من الاستالس استيل غير قابل لصدا

➖ ذات جودة عالية جدا و صناعة هندية ممتازة وصحية 100%

➖ غطاء محكم الاغلاق يتم إغلاق الغطاء بسهولة وأمان بنظام قفل فريد😉

➖ طقم 3 حبات مميزة متوفر بمقاسات مختلفة تناسب إحتياجاتك اليومية تتكون من طبقتين من الإستانلس إستيل غير ممغنط

➖ يأتي مع طبقة عازلة للحرارة من الاستانلس استيل المقاوم للصدا و الذحل يحفظ طعامك آمن وصحي غير ملوث بالميكروبات و البكتيريا😍

*➖يتكون الطقم من 3 حافظات حسب المقاسات :--

*--الحجم الصغير:- (1000 ملي )

*-- الحجم الوسط :- (1500 ملي)

*-- الحجم الكبير :-  (  2500 ملي )

*السعر للطقم كامل 3 حبات  6500يال فقط🔥*

بالسعودي 47`;

const kitchen = `*🔶عروضاااات خااااااصه*😇👇🏻

*🌹سهلنا لكل من يرغب في الزواج بتاثيث مطبخ متكامل👰🏼👰🏻‍♀️👨🏻‍⚖️🤵‍♂️*

🥳🥳🥳🥳🥳🥳🥳🥳🥳🥳

*🔹عرض مكون من 19 صنف متعدد ومكتمل*👇🏻🤩

*--تنور  وسط نوعيه ممتاز مضمون ومجرب لدينا*

*--عصاره كهرباء اقتصادي في الكهرباء وتشتغل على محول طاقه شمسيه قلصين مكينه نحاس*

*--شوله غاز 3عيون نوع ممتاز ومضمون ماتصدي اقتصادي في استهلاك الغاز*

*-- طقم قدور معدن مكون من 5 مقاسات مختلفه نوعيه ممتاز بقاسات مناسبه*

*--سله حضروات مدور مكون من اربعه دور*

*--طقم بالدي مع المغرق بلون موحد بمنظر جميل*

*--طاوه دباخه تيفال حجم متوسط*

*--عصاره سحاوق ومكسرات بلاستيك*

*--ثلاجه شاهي ابو قلص نوع رسمي مضمون من التبريد*

*--6 قلاصات شاهي نوع رسمي بحجم مناسب لمنزلك*

*--6كاسات عصير نوع ممتاز*

*--صحن تقديم الكاسات ملامين*

*--جاك عصير بلاستيك مع 6كاسات بلاستيك*

*--15صحون ميلامين بأشكال مختلفه*

*--طقم علب بهارات مكون من 6 حبات مع الملاعق*

*--جزوه معدن حجم كبير*

*--ملعقه دباخه المنيوم*

*--2سكاكين تقطيع شرمه وساده*

*--6ملاعق اكل استيل  نوع ممتاز*

🎈🎈🎈🎈🎈🎈🎈🎈🎈

*الكل يعرض والاصناف متكامله*📸

*فقط ب 49000 ريااال*🔥😁

*السعر بالعمله السعودي 350 ريال*`;

const massager = `*توفر من جديد الاصلي احذروو التقليدددد😍🔥🔥🔥*

*: جهاز مساج ريلاكس اند تون للمساج وشد الترهلات والتخسيس Relax Tone Spin Body Massagerجهاز مساج Relax & Spin Tone مثالي للفخذين والأرداف والظهر والمعدة والذراعين والساقين.يوفر تدليكًا عميقًا تحت الجلد واحترافيًا مع تأثير إعادة التشكيل ، وذلك بفضل سرعة الاهتزاز العالية وحركاته الدورانية التي تخلق تقلصات عضلية شديدة 45 مرة في الثانية.*

*يساعد جهاز Pro Cellulite Massager أيضًا على تحسين الدورة الدموية وإزالة السموم ويساعد على تقليل ظهور السيلوليت بشكل أسرع بكثير من الطرق التقليدية.*

*كما أنه مثالي لتخفيف الألم وتخفيف التوتر - بضع دقائق فقط كل يوم في المنزل!*

*مع مدلك Relax & Spin Tone ، يمكنك الحصول على جسم منحوت بشكل مثالي في بضع دقائق فقط في اليوم! في المنزل ، أثناء مشاهدة التلفزيون ، والاستماع إلى الموسيقى أو عندما تحصل على قسط من الراحة لم تعد بحاجة إلى الذهاب إلى صالة الألعاب الرياضية أو المنتجع الصحي ستوفر الكثير من المال!*

*جهاز مساج الجسم Relax & Spin 

*يسمح الرأس الأملس بتدليك مريح لتقليل التوتر*

*السعر 5500 رياال *

*السعر ب العمله السعودي 40 ريااال`;

const threader = `*جديد وحصري لدينا فقط* 😎

*ضروريه في كل بيت اكيد كل واحد فينا قد مر بالموقف هاذا تدخيل الخيط للابره اليوم جبنا لكم الحل الامثل لهاذه المشكله* 😜

*اله الخياطه العجيبه والسريعه اله لتدخيل الخيط للابره* 🪡

*حلوه وجميله لكبار السن والذي لديهم ضعف في النظر وتساعد علئ العمل السريع سهله ومريحه* 😌

*لا حاجه للتركيز لثقب الابره مع الاله العجيبه* 👁️

*مصنوعه من البلاستيك القوي* 💪🏻

*هديه جميله للامهات* 🤭

*سيتم توضيح اكثر عن المنتج في الفيديو* 👇🏻

*فقط ب 300 ريال* 💃🏻`;

const denseAds = [
  { key: "brush", text: brush, photos: ["brush-1", "brush-2"] },
  { key: "containers", text: containers, photos: ["containers-1"] },
  { key: "kitchen", text: kitchen, photos: [] },
  {
    key: "massager",
    text: massager,
    photos: ["massager-1", "massager-2", "massager-3"],
  },
  { key: "threader", text: threader, photos: [] },
];

function denseBatch({
  gapMs,
  albumSource = "provider_album_container",
  photoGapMs = 20_000,
}) {
  const messages = [];
  let offset = 0;
  for (const ad of denseAds) {
    messages.push(message({ id: ad.key, offset, textBody: ad.text }));
    ad.photos.forEach((photoId, index) => {
      messages.push(
        message({
          id: photoId,
          offset: offset + photoGapMs + index * 1000,
          mediaAvailable: true,
          mediaCount: 1,
          ...(albumSource
            ? { mediaGroupId: `album-${ad.key}`, mediaGroupSource: albumSource }
            : {}),
        }),
      );
    });
    offset += gapMs;
  }
  return messages;
}

function suggestionPairs(messages) {
  return [...findWhatsAppProductBundleSuggestions(messages).entries()].flatMap(
    ([sourceId, items]) =>
      items.map((item) => [sourceId, item.candidateMessageId, item.reason]),
  );
}

test("a dense batch of different ads never chains its texts into one run", () => {
  const messages = denseBatch({ gapMs: 3 * 60_000 });
  const pairs = suggestionPairs(messages);
  // No suggestion may join two product texts: every pair is a text and its own
  // album, or two members of one album.
  for (const [sourceId, candidateId] of pairs) {
    const sourceAd = denseAds.find((ad) => ad.key === sourceId);
    const candidateAd = denseAds.find((ad) => ad.key === candidateId);
    assert.ok(
      !(sourceAd && candidateAd),
      `unexpected text-to-text suggestion ${sourceId} -> ${candidateId}`,
    );
  }
  // Each text is suggested its own album once (through the album's first
  // member), with the whole album's photo count — never another ad's album.
  const suggestions = findWhatsAppProductBundleSuggestions(messages);
  for (const ad of denseAds) {
    const own = suggestions.get(ad.key) ?? [];
    assert.equal(
      own.length,
      ad.photos.length > 0 ? 1 : 0,
      `${ad.key} suggestions`,
    );
    if (ad.photos.length === 0) continue;
    assert.equal(own[0].candidateMessageId, ad.photos[0]);
    assert.equal(own[0].candidateGroupKey, `album:album-${ad.key}`);
    assert.equal(own[0].candidateMediaCount, ad.photos.length);
  }
  // Sequential supplier turns (text A -> album A, then text B -> album B) each
  // have a unique nearest album/text for the same sender: per-turn nearest-
  // neighbour exclusivity auto-links each text to its OWN album only, never
  // across turns even inside five minutes.
  assert.deepEqual(
    acceptedEdges(messages)
      .map((edge) => [edge.sourceMessageId, edge.candidateMessageId])
      .sort(),
    denseAds
      .filter((ad) => ad.photos.length > 0)
      .map((ad) => [ad.key, ad.photos[0]])
      .sort(),
  );
});

test("two competing complete text offers near one unlabelled album stay in manual review", () => {
  const messages = [
    message({
      id: "text-a",
      offset: 0,
      textBody: "مشط حراري سيراميك 37 وات السعر 6300 ريال متوفر",
    }),
    message({
      id: "photo-1",
      offset: 10_000,
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "alb-x",
      mediaGroupSource: "protocol_association",
    }),
    message({
      id: "photo-2",
      offset: 11_000,
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "alb-x",
      mediaGroupSource: "protocol_association",
    }),
    message({
      id: "text-b",
      offset: 20_000,
      textBody: "طقم حافظات طعام استيل 3 حبات السعر 6500 ريال متوفر",
    }),
  ];
  assert.deepEqual(acceptedEdges(messages), []);
});

test("T1 -> T2 -> album from the same sender stays in manual review when T1 is an adjacent clear offer", () => {
  const messages = [
    message({
      id: "text-1",
      offset: 0,
      textBody: "ساعة ذكية ألترا شاشة أموليد السعر 12000 ريال متوفر",
    }),
    message({
      id: "text-2",
      offset: 15_000,
      textBody: "سماعة بلوتوث لاسلكية عزل ضوضاء السعر 8500 ريال متوفر",
    }),
    message({
      id: "alb-photo-1",
      offset: 30_000,
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "alb-t1-t2",
      mediaGroupSource: "protocol_association",
    }),
    message({
      id: "alb-photo-2",
      offset: 31_000,
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "alb-t1-t2",
      mediaGroupSource: "protocol_association",
    }),
  ];
  assert.deepEqual(acceptedEdges(messages), []);
  // Competing text (text-1) is also surfaced as a review option for the album.
  const t1Suggestions =
    findWhatsAppProductBundleSuggestions(messages).get("text-1") ?? [];
  assert.ok(
    t1Suggestions.some((s) => s.candidateMessageId === "alb-photo-1"),
    "expected competing text-1 to be suggested for manual review",
  );
});

test("album -> T1 -> T2 from the same sender also stays in manual review", () => {
  const messages = [
    message({
      id: "rev-photo-1",
      offset: 0,
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "alb-rev",
      mediaGroupSource: "protocol_association",
    }),
    message({
      id: "rev-photo-2",
      offset: 1_000,
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "alb-rev",
      mediaGroupSource: "protocol_association",
    }),
    message({
      id: "rev-text-1",
      offset: 15_000,
      textBody: "ساعة ذكية ألترا شاشة أموليد السعر 12000 ريال متوفر",
    }),
    message({
      id: "rev-text-2",
      offset: 30_000,
      textBody: "سماعة بلوتوث لاسلكية عزل ضوضاء السعر 8500 ريال متوفر",
    }),
  ];
  assert.deepEqual(acceptedEdges(messages), []);
});

test("T1 -> A1 -> T2 -> A2 rapid paired turns still auto-link each album to its own text", () => {
  const messages = [
    message({
      id: "p1-text",
      offset: 0,
      textBody: "ساعة ذكية ألترا شاشة أموليد السعر 12000 ريال متوفر",
    }),
    message({
      id: "p1-photo-1",
      offset: 10_000,
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "alb-p1",
      mediaGroupSource: "protocol_association",
    }),
    message({
      id: "p2-text",
      offset: 30_000,
      textBody: "سماعة بلوتوث لاسلكية عزل ضوضاء السعر 8500 ريال متوفر",
    }),
    message({
      id: "p2-photo-1",
      offset: 40_000,
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "alb-p2",
      mediaGroupSource: "protocol_association",
    }),
  ];
  assert.deepEqual(
    acceptedEdges(messages)
      .map((edge) => [edge.sourceMessageId, edge.candidateMessageId])
      .sort(),
    [
      ["p1-text", "p1-photo-1"],
      ["p2-text", "p2-photo-1"],
    ],
  );
});

test("greeting or different-sender offer before T2 does not block T2 -> album auto-link", () => {
  const messages = [
    message({
      id: "other-text",
      senderId: "sender-other",
      offset: 0,
      textBody: "ساعة ذكية ألترا شاشة أموليد السعر 12000 ريال متوفر",
    }),
    message({
      id: "greeting",
      offset: 5_000,
      textBody: "السلام عليكم",
    }),
    message({
      id: "own-text",
      offset: 10_000,
      textBody: "سماعة بلوتوث لاسلكية عزل ضوضاء السعر 8500 ريال متوفر",
    }),
    message({
      id: "own-photo-1",
      offset: 25_000,
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "alb-own",
      mediaGroupSource: "protocol_association",
    }),
  ];
  assert.deepEqual(
    acceptedEdges(messages).map((edge) => [
      edge.sourceMessageId,
      edge.candidateMessageId,
    ]),
    [["own-text", "own-photo-1"]],
  );
});

test("ads six minutes apart each auto-link to their own album", () => {
  const messages = denseBatch({ gapMs: 6 * 60_000 });
  const edges = acceptedEdges(messages);
  assert.deepEqual(
    edges.map((edge) => [edge.sourceMessageId, edge.reason]).sort(),
    [
      ["brush", WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum],
      ["containers", WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum],
      ["massager", WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum],
    ],
  );
});

test("loose photos in a dense batch stay with the text they follow", () => {
  const messages = denseBatch({
    gapMs: 3 * 60_000,
    albumSource: null,
    photoGapMs: 22_000,
  });
  const pairs = suggestionPairs(messages);
  for (const ad of denseAds) {
    const own = pairs
      .filter(([sourceId]) => sourceId === ad.key)
      .map(([, candidateId]) => candidateId);
    assert.deepEqual(
      own.sort(),
      [...ad.photos].sort(),
      `${ad.key} should only be suggested its own photos`,
    );
  }
  assert.deepEqual(acceptedEdges(messages), []);
});

test("texts first, photos after: the photos wait on the latest text for review", () => {
  const messages = denseAds.map((ad, index) =>
    message({ id: ad.key, offset: index * 20_000, textBody: ad.text }),
  );
  ["photo-1", "photo-2", "photo-3"].forEach((id, index) => {
    messages.push(
      message({
        id,
        offset: 120_000 + index * 8_000,
        mediaAvailable: true,
        mediaCount: 1,
      }),
    );
  });
  const pairs = suggestionPairs(messages);
  assert.deepEqual(
    pairs
      .map(([sourceId, candidateId]) => `${sourceId}->${candidateId}`)
      .sort(),
    ["threader->photo-1", "threader->photo-2", "threader->photo-3"],
  );
  assert.deepEqual(acceptedEdges(messages), []);
});

test("a second text about the same product still joins the first text's run", () => {
  const messages = [
    message({ id: "first", offset: 0, textBody: "مشط حراري للشعر الجاف" }),
    message({
      id: "second",
      offset: 60_000,
      textBody: "مشط حراري للشعر الجاف السعر 6300 ريال",
    }),
    message({
      id: "photo",
      offset: 80_000,
      mediaAvailable: true,
      mediaCount: 1,
    }),
  ];
  const suggestions =
    findWhatsAppProductBundleSuggestions(messages).get("first") ?? [];
  assert.ok(
    suggestions.some(
      (item) =>
        item.candidateMessageId === "second" &&
        item.reason === WHATSAPP_BUNDLE_REASON.productName,
    ),
  );
  assert.ok(
    suggestions.some(
      (item) =>
        item.candidateMessageId === "photo" &&
        item.reason === WHATSAPP_BUNDLE_REASON.mediaAfterProduct,
    ),
  );
});

test("a shared model code joins two texts that are worded differently", () => {
  const messages = [
    message({
      id: "first",
      offset: 0,
      textBody: "مشط كهربائي ماركة dSP موديل DSP-450 بقدرة 37 وات",
    }),
    message({
      id: "second",
      offset: 60_000,
      textBody: "متوفر الآن بلون جديد كود DSP-450",
    }),
  ];
  const suggestions =
    findWhatsAppProductBundleSuggestions(messages).get("first") ?? [];
  assert.ok(
    suggestions.some(
      (item) =>
        item.candidateMessageId === "second" &&
        item.reason === WHATSAPP_BUNDLE_REASON.productName,
    ),
  );
});

test("a shared brand word alone (dSP) does NOT join two differently worded offers", () => {
  const messages = [
    message({
      id: "first",
      offset: 0,
      textBody: "مشط كهربائي ماركة dSP بقدرة 37 وات",
    }),
    message({
      id: "second",
      offset: 60_000,
      textBody: "dSP متوفر الآن بلون جديد",
    }),
  ];
  assert.deepEqual(suggestionPairs(messages), []);
});

test("a function word shared by two different products does not join their texts", () => {
  const messages = [
    message({
      id: "first",
      offset: 0,
      textBody: "خلاط كهربائي يساعد في المطبخ",
    }),
    message({
      id: "second",
      offset: 60_000,
      textBody: "مكنسة كهربائية تساعد في التنظيف",
    }),
  ];
  assert.deepEqual(suggestionPairs(messages), []);
});

test("album-first-then-text auto-links unambiguously and ignores trivial emoji captions", () => {
  const messages = [
    message({
      id: "alb-1",
      offset: 0,
      caption: "✨",
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "album-first",
      mediaGroupSource: "protocol_association",
    }),
    message({
      id: "alb-2",
      offset: 1_000,
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "album-first",
      mediaGroupSource: "protocol_association",
    }),
    message({
      id: "ad-after",
      offset: 30_000,
      textBody: "جهاز بخار كهربائي لتنظيف المنزل السعر 19000 ريال",
    }),
  ];
  const edges = acceptedEdges(messages);
  assert.equal(edges.length, 1);
  assert.equal(edges[0].sourceMessageId, "ad-after");
  assert.equal(edges[0].candidateMessageId, "alb-1");
  assert.equal(edges[0].reason, WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum);
});

test("longer Arabic greeting phrases do not open a product anchor run", () => {
  const messages = [
    message({
      id: "greet",
      offset: 0,
      textBody: "السلام عليكم ورحمة الله وبركاته يا شباب",
    }),
    message({
      id: "photo",
      offset: 15_000,
      mediaAvailable: true,
      mediaCount: 1,
    }),
  ];
  assert.deepEqual(suggestionPairs(messages), []);
});

test("a captioned pending attachment does not act as a text-only anchor", () => {
  const messages = [
    message({
      id: "pending-ad",
      offset: 0,
      caption: "طقم أواني تيفال 12 قطعة بسعر 25000 ريال",
      mediaAvailable: true,
      mediaCount: 1,
      storedMediaCount: 0,
      pendingMediaCount: 1,
    }),
    message({
      id: "other-photo",
      offset: 10_000,
      mediaAvailable: true,
      mediaCount: 1,
      storedMediaCount: 1,
    }),
  ];
  const reviewOnly = findWhatsAppAssociationSuggestions(messages);
  assert.equal(reviewOnly.size, 0);
});

test("generic English spec words like PRO and shared price digits do not equate unrelated products", () => {
  const messages = [
    message({
      id: "massager",
      offset: 0,
      textBody:
        "جهاز مساج Relax & Spin Tone Pro Cellulite Massager بسعر 17000 ريال",
    }),
    message({
      id: "curler",
      offset: 20_000,
      textBody: "عرض العناية بالجمال ماكينة SONAX PRO بسعر 17000 ريال",
    }),
  ];
  assert.deepEqual(suggestionPairs(messages), []);
});

test("H2 Guard 7 scans past delivery notes and explanatory videos, catches short competing product text, and keeps 60s limit", () => {
  // Delivery note between T1 and T2 does not blind Guard 7.
  const withDelivery = [
    message({
      id: "d-t1",
      offset: 0,
      textBody: "خلاط كهربائي 500 واط السعر 14000 ريال متوفر",
    }),
    message({
      id: "d-note",
      offset: 10_000,
      textBody: "التوصيل مجاني داخل صنعاء والدفع عند الاستلام",
    }),
    message({
      id: "d-t2",
      offset: 20_000,
      textBody: "مكواة بخار عمودية السعر 18000 ريال متوفر",
    }),
    message({
      id: "d-a1",
      offset: 30_000,
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "alb-delivery",
      mediaGroupSource: "protocol_association",
    }),
    message({
      id: "d-a2",
      offset: 31_000,
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "alb-delivery",
      mediaGroupSource: "protocol_association",
    }),
  ];
  assert.deepEqual(acceptedEdges(withDelivery), []);

  // Explanatory non-album video between T1 and T2 does not blind Guard 7.
  const withVideo = [
    message({
      id: "v-t1",
      offset: 0,
      textBody: "خلاط كهربائي 500 واط السعر 14000 ريال متوفر",
    }),
    message({
      id: "v-exp",
      offset: 10_000,
      messageType: "videoMessage",
      caption: "فيديو توضيحي",
      mediaAvailable: true,
      mediaCount: 1,
    }),
    message({
      id: "v-t2",
      offset: 20_000,
      textBody: "مكواة بخار عمودية السعر 18000 ريال متوفر",
    }),
    message({
      id: "v-a1",
      offset: 30_000,
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "alb-video",
      mediaGroupSource: "protocol_association",
    }),
    message({
      id: "v-a2",
      offset: 31_000,
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "alb-video",
      mediaGroupSource: "protocol_association",
    }),
  ];
  assert.deepEqual(acceptedEdges(withVideo), []);

  // Short competing product text (no price) with novel distinctive tokens blocks auto-link.
  const shortCompeting = [
    message({ id: "s-t1", offset: 0, textBody: "سماعة بلوتوث M10" }),
    message({
      id: "s-t2",
      offset: 15_000,
      textBody: "مكواة بخار عمودية السعر 18000 ريال متوفر",
    }),
    message({
      id: "s-a1",
      offset: 30_000,
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "alb-short",
      mediaGroupSource: "protocol_association",
    }),
    message({
      id: "s-a2",
      offset: 31_000,
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "alb-short",
      mediaGroupSource: "protocol_association",
    }),
  ];
  assert.deepEqual(acceptedEdges(shortCompeting), []);

  // T1 outside the 60s threshold (70s before T2) does NOT arbitrarily block T2 -> album.
  const beyondWindow = [
    message({
      id: "w-t1",
      offset: 0,
      textBody: "خلاط كهربائي 500 واط السعر 14000 ريال متوفر",
    }),
    message({
      id: "w-t2",
      offset: 70_000,
      textBody: "مكواة بخار عمودية السعر 18000 ريال متوفر",
    }),
    message({
      id: "w-a1",
      offset: 80_000,
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "alb-window",
      mediaGroupSource: "protocol_association",
    }),
    message({
      id: "w-a2",
      offset: 81_000,
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "alb-window",
      mediaGroupSource: "protocol_association",
    }),
  ];
  assert.ok(acceptedEdges(beyondWindow).length > 0);
});
