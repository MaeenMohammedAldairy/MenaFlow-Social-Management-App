import assert from "node:assert/strict";
import test from "node:test";
import {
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
    remoteMessageId: overrides.remoteMessageId ?? `remote-${overrides.id ?? overrides.offset ?? 0}`,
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
    name: "ساعة NAVIFORCE", sku: null, aliases: [], description: "وصف",
    price: "25000", currency: "SAR", availability: "in_stock",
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
    message({ id: "color", offset: 2000, textBody: "متوفرة باللون الأسود والفضي" }),
    message({ id: "image", offset: 3000, mediaAvailable: true, mediaCount: 1 }),
  ];
  assert.deepEqual(acceptedEdges(messages), []);
  // Simulate a merchant accepting the suggested text-only links.
  const edges = [...findWhatsAppProductBundleSuggestions(messages).values()].flat()
    .filter((edge) => edge.reason === WHATSAPP_BUNDLE_REASON.continuation);
  const bundle = components(messages, edges).find((set) => set.size === 3);
  assert.ok(bundle, `expected a three-text bundle, got ${JSON.stringify(edges)}`);
  assert.deepEqual([...bundle].sort(), ["color", "name", "price"]);
  const suggested = findWhatsAppProductBundleSuggestions(messages).get("name");
  assert.ok(suggested?.some((item) => item.candidateMessageId === "image" && item.reason === WHATSAPP_BUNDLE_REASON.mediaAfterProduct));
  assert.ok(edges.every((edge) =>
    edge.reason !== WHATSAPP_BUNDLE_REASON.ambiguousMedia));

  const sources = [...bundle].sort();
  const bundleId = whatsappProductBundleId(scope, sources);
  // Accepted messages retain a stable group identity while media awaits review.
  const keys = new Set(sources.map((id) =>
    whatsappProductExtractionGroupKey(scope, { bundleId, messageId: id })));
  assert.equal(keys.size, 1);
  const [key] = keys;
  assert.ok(key.startsWith("bundle:"));
  const disagreement = detectGroupDisagreement(
    messages.filter((item) => bundle.has(item.id)).map((item) => singleSource({ sourceMessageId: item.id }, {
      sourceMessageIds: sources,
      data: {
        name: "ساعة NAVIFORCE",
        price: "25000",
        currency: "SAR",
        aliases: [], sku: null, description: null, availability: null,
      },
    })),
  );
  assert.equal(disagreement.mixedGroup, false);
  assert.deepEqual(disagreement.reasons, []);
});

test("2 - text-only product candidates require review", () => {
  const messages = [
    message({ id: "watch-name", offset: 0, textBody: "ساعة NAVIFORCE" }),
    message({ id: "watch-price", offset: 1000, textBody: "السعر 25,000 ريال" }),
    message({ id: "watch-image", offset: 2000, mediaAvailable: true, mediaCount: 1 }),
    message({ id: "shoe-name", offset: 3000, textBody: "حذاء رياضي رجالي" }),
    message({ id: "shoe-price", offset: 4000, textBody: "السعر 15,000 ريال" }),
    message({ id: "shoe-image", offset: 5000, mediaAvailable: true, mediaCount: 1 }),
  ];
  assert.deepEqual(acceptedEdges(messages), []);
  const edges = [...findWhatsAppProductBundleSuggestions(messages).values()].flat()
    .filter((edge) => edge.reason === WHATSAPP_BUNDLE_REASON.continuation);
  const bundles = components(messages, edges).filter((set) => set.size > 1);
  assert.equal(bundles.length, 2);
  assert.ok(bundles.some((set) => ["watch-name", "watch-price"]
    .every((id) => set.has(id))));
  assert.ok(bundles.some((set) => ["shoe-name", "shoe-price"]
    .every((id) => set.has(id))));
  assert.ok(!bundles.some((set) => set.has("watch-name") && set.has("shoe-name")));
});

test("3 - a late name near earlier media remains a review suggestion", () => {
  const messages = [
    // Arrival order is reversed; original timestamps stay intact.
    message({ id: "name", offset: 2000, createdAt: new Date(baseTime + 9_000).toISOString(), textBody: "ساعة NAVIFORCE" }),
    message({ id: "price", offset: 1000, createdAt: new Date(baseTime + 8_000).toISOString(), textBody: "السعر 25,000 ريال" }),
    message({ id: "image", offset: 0, createdAt: new Date(baseTime + 7_000).toISOString(), mediaAvailable: true, mediaCount: 1 }),
  ];
  assert.equal(acceptedEdges(messages).length, 0);
  const candidates = [...findWhatsAppProductBundleSuggestions(messages).values()].flat();
  assert.ok(candidates.some((item) => item.reason === WHATSAPP_BUNDLE_REASON.mediaAfterProduct));
});

test("4 - a reply reference links to the original product message", () => {
  const anchor = message({ id: "anchor", offset: 0, textBody: "ساعة NAVIFORCE" });
  const reply = message({
    id: "reply", offset: 90_000, textBody: "وهذا السعر", replyToRemoteId: anchor.remoteMessageId,
  });
  const edges = acceptedEdges([anchor, reply]);
  assert.equal(edges.length, 1);
  assert.equal(edges[0].reason, WHATSAPP_BUNDLE_REASON.reply);
  assert.deepEqual([...components([anchor, reply], edges)[0]].sort(), ["anchor", "reply"]);
});

test("5 - same sender and adjacent time never merges two different products", () => {
  const messages = [
    message({ id: "watch", offset: 0, textBody: "ساعة NAVIFORCE" }),
    message({ id: "shoe", offset: 100, textBody: "حذاء رياضي رجالي" }),
  ];
  assert.equal(acceptedEdges(messages).length, 0);
  assert.equal(components(messages).filter((set) => set.size > 1).length, 0);
  assert.equal(whatsappProductBundleId(scope, ["shoe", "watch"]),
    whatsappProductBundleId(scope, ["watch", "shoe"]));
});

test("6 - similar names in two groups are never linked", () => {
  const first = [0, 1000].map((offset, index) => message({
    id: `group-a-${index}`, offset, textBody: "ساعة NAVIFORCE",
  }));
  const second = [200, 1200].map((offset, index) => message({
    id: `group-b-${index}`, offset, textBody: "ساعة NAVIFORCE",
    scope: { ...scope, groupId: "group-b", instanceName: "instance-b" },
  }));
  const edges = acceptedEdges([...first, ...second]);
  assert.ok(edges.every((edge) => {
    const left = [...first, ...second].find((item) => item.id === edge.sourceMessageId);
    const right = [...first, ...second].find((item) => item.id === edge.candidateMessageId);
    return left.groupId === right.groupId && left.instanceName === right.instanceName;
  }), JSON.stringify(edges));
  assert.equal(components([...first, ...second]).some((set) =>
    set.has("group-a-0") && set.has("group-b-0")), false);
});

test("7 - the same group JID in two workspaces is never linked", () => {
  const first = message({ id: "a", offset: 0, textBody: "ساعة NAVIFORCE" });
  const second = message({
    id: "b", offset: 500, textBody: "ساعة NAVIFORCE",
    scope: { ...scope, workspaceId: "workspace-b" },
  });
  assert.equal(acceptedEdges([first, second]).length, 0);
});

test("8 - a replayed message cannot create a duplicate bundle", () => {
  const original = message({ id: "name", offset: 0, textBody: "ساعة NAVIFORCE" });
  const replay = { ...original, createdAt: new Date(baseTime + 60_000).toISOString() };
  const edges = acceptedEdges([original, replay]);
  assert.ok(edges.every((edge) =>
    edge.sourceMessageId !== edge.candidateMessageId));
  const bundles = components([original, replay], edges).filter((set) => set.size > 1);
  assert.equal(bundles.length, 0);
});

test("9 - a reprocessed worker replay keeps the same source key and one candidate", () => {
  const ids = ["name", "price", "color", "image"];
  assert.equal(productExtractionSourceKey([...ids].reverse()),
    productExtractionSourceKey(ids));
  const bundleId = whatsappProductBundleId(scope, ids);
  const reading = ids.map((id) => singleSource({ sourceMessageId: id }, {
    sourceMessageIds: ids,
  }));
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
    message({ id: "image", offset: 1000, mediaAvailable: true, mediaCount: 1, senderId: "another" }),
  ];
  assert.equal(acceptedEdges(messages).length, 0);
  assert.equal(components(messages).filter((set) => set.size > 1).length, 0);
});

test("11 - a review-era single-source suggestion is preserved beside a new bundle version", () => {
  const previous = singleSource({ sourceMessageId: "old" }, {
    status: "review", version: 1, sourceKey: productExtractionSourceKey(["old"]),
  });
  const bundleKey = whatsappProductExtractionGroupKey(scope, {
    bundleId: "bundle-late", messageId: "old",
  });
  const aloneKey = whatsappProductExtractionGroupKey(scope, { messageId: "old" });
  // The single-source row and the bundle row are the same group's versions — the
  // key that links them is the bundle's, not the message's, and the source key
  // changes with the messages read. That is what lets the worker supersede the
  // old card instead of filing a second one beside it.
  assert.notEqual(bundleKey, aloneKey);
  assert.equal(previous.sourceKey, productExtractionSourceKey(["old"]));
  assert.notEqual(previous.sourceKey, productExtractionSourceKey(["old", "price"]));
});

test("12 - a bundle whose suggestion already created a product is not auto-merged", () => {
  const conflicting = detectGroupDisagreement([
    singleSource({ sourceMessageId: "a" }, { data: {
      name: "ساعة NAVIFORCE", sku: null, aliases: [], description: null,
      price: "25000", currency: "SAR", availability: "in_stock",
    } }),
    singleSource({ sourceMessageId: "b" }, { data: {
      name: "حذاء رياضي", sku: null, aliases: [], description: null,
      price: "15000", currency: "SAR", availability: "in_stock",
    } }),
  ]);
  // A watch and a shoe in one reading is a question, not a product to merge:
  // both stay, both are reported, and the group goes to a human. This is the
  // invariant that keeps a three-photo album as three cards.
  assert.equal(conflicting.mixedGroup, true);
  assert.deepEqual(conflicting.reasons, ["multiple_names", "multiple_prices"]);
});

test("13 - DM messages are excluded from product bundles", () => {
  const dm = message({ id: "dm", offset: 0, textBody: "ساعة NAVIFORCE", scope: {
    ...scope, instanceName: "dm-instance", groupId: null,
  } });
  const group = message({ id: "group", offset: 1000, textBody: "ساعة NAVIFORCE" });
  assert.equal(acceptedEdges([dm, group]).length, 0);
  assert.equal(components([dm, group]).filter((set) => set.size > 1).length, 0);
});

test("14 - fromMe group messages follow the same group rules", () => {
  const messages = [
    message({ id: "name", offset: 0, textBody: "ساعة NAVIFORCE", fromMe: true, senderId: null }),
    message({ id: "price", offset: 1000, textBody: "السعر 25,000 ريال", fromMe: true, senderId: null }),
    message({ id: "image", offset: 2000, mediaAvailable: true, mediaCount: 1, fromMe: true, senderId: null }),
  ];
  assert.equal(acceptedEdges(messages).length, 0);
  assert.ok([...findWhatsAppProductBundleSuggestions(messages).values()].flat()
    .some((edge) => edge.reason === WHATSAPP_BUNDLE_REASON.continuation));
});


test("mixed conversation continuations never attach to a different workspace or group", () => {
  const otherScope = { ...scope, workspaceId: "other-workspace", groupId: "other-group" };
  const messages = [
    message({ id: "a-name", offset: 0, textBody: "ساعة NAVIFORCE" }),
    message({ id: "b-price", offset: 1000, textBody: "السعر 25000 ريال", scope: otherScope }),
    message({ id: "b-image", offset: 2000, mediaAvailable: true, mediaCount: 1, scope: otherScope }),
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
  assert.ok(suggestions.get("a-name")?.some((item) => item.candidateMessageId === "a-price"));
});

test("interleaved identical album ids resolve within their own group", () => {
  const otherScope = { ...scope, groupId: "group-b", groupJid: "different@g.us" };
  const album = { mediaAvailable: true, mediaCount: 1, mediaGroupId: "same-id", mediaGroupSource: "protocol_association" };
  const messages = [
    message({ id: "a1", offset: 0, ...album }),
    message({ id: "b1", offset: 100, ...album, scope: otherScope }),
    message({ id: "a2", offset: 200, ...album }),
    message({ id: "b2", offset: 300, ...album, scope: otherScope }),
  ];
  const suggestions = findWhatsAppProductBundleSuggestions(messages);
  assert.ok(suggestions.get("a1")?.some((item) => item.candidateMessageId === "a2" && item.reason === WHATSAPP_BUNDLE_REASON.album));
  assert.ok(suggestions.get("b1")?.some((item) => item.candidateMessageId === "b2" && item.reason === WHATSAPP_BUNDLE_REASON.album));
});

test("reply references with duplicate remote ids resolve in the same scope", () => {
  const otherScope = { ...scope, groupId: "group-b", groupJid: "different@g.us" };
  const messages = [
    message({ id: "a", offset: 0, remoteMessageId: "shared", textBody: "ساعة NAVIFORCE" }),
    message({ id: "b", offset: 100, remoteMessageId: "shared", textBody: "حذاء رياضي", scope: otherScope }),
    message({ id: "reply", offset: 200, textBody: "تفاصيل", replyToRemoteId: "shared" }),
  ];
  const suggestions = findWhatsAppProductBundleSuggestions(messages);
  assert.ok(suggestions.get("a")?.some((item) => item.candidateMessageId === "reply" && item.reason === WHATSAPP_BUNDLE_REASON.reply));
  assert.ok(!suggestions.get("b")?.some((item) => item.candidateMessageId === "reply"));
});

test("worker counts all confirmed album source types and ignores unrelated groups", () => {
  const otherScope = { ...scope, groupId: "group-b", groupJid: "different@g.us" };
  const album = { mediaAvailable: true, mediaCount: 1, mediaGroupId: "album", mediaGroupSource: "protocol_association" };
  const messages = [
    message({ id: "name", offset: 0, textBody: "ساعة NAVIFORCE" }),
    message({ id: "a", offset: 100, ...album }),
    message({ id: "b", offset: 200, ...album, mediaGroupSource: "provider_album_container" }),
    message({ id: "other", offset: 300, ...album, scope: otherScope }),
  ];
  const suggestions = findWhatsAppProductBundleSuggestions(messages);
  assert.equal(suggestions.get("name")?.find((item) => item.candidateMessageId === "a")?.candidateMediaCount, 2);
});


test("confirmed album references use the actual members without creating a synthetic bundle", () => {
  const album = { mediaAvailable: true, mediaCount: 1, mediaGroupId: "album-1", mediaGroupSource: "protocol_association" };
  const messages = [
    message({ id: "text", offset: 0, textBody: "ساعة NAVIFORCE" }),
    message({ id: "photo1", offset: 1000, ...album }),
    message({ id: "photo2", offset: 2000, ...album }),
    message({ id: "photo3", offset: 3000, ...album }),
  ];
  const suggestions = findWhatsAppProductBundleSuggestions(messages);
  assert.deepEqual(suggestions.get("photo1")?.map(({ sourceMessageId, candidateMessageId, reason }) =>
    [sourceMessageId, candidateMessageId, reason]), [
    ["photo1", "photo2", WHATSAPP_BUNDLE_REASON.album],
    ["photo1", "photo3", WHATSAPP_BUNDLE_REASON.album],
  ]);
  assert.equal(acceptedEdges(messages).length, 0);
});

test("reply to a media member links the referenced member, not its nearby product anchor", () => {
  const messages = [
    message({ id: "text", offset: 0, textBody: "ساعة NAVIFORCE" }),
    message({ id: "photo", offset: 1000, mediaAvailable: true, mediaCount: 1 }),
    message({ id: "reply", offset: 2000, textBody: "شكرا", replyToRemoteId: "remote-photo" }),
  ];
  const edges = acceptedEdges(messages);
  assert.ok(edges.some(({ sourceMessageId, candidateMessageId, reason }) =>
    sourceMessageId === "photo" && candidateMessageId === "reply" && reason === WHATSAPP_BUNDLE_REASON.reply));
  assert.ok(!edges.some(({ sourceMessageId, candidateMessageId }) =>
    sourceMessageId === "text" && (candidateMessageId === "photo" || candidateMessageId === "reply")));
});

test("shared product words alone do not auto-attach text to a captioned image", () => {
  const messages = [
    message({ id: "text", offset: 0, textBody: "ساعة NAVIFORCE" }),
    message({ id: "photo", offset: 1000, mediaAvailable: true, mediaCount: 1, caption: "ساعة NAVIFORCE" }),
  ];
  assert.equal(acceptedEdges(messages).length, 0);
  assert.ok(findWhatsAppProductBundleSuggestions(messages).get("text")?.some((item) =>
    item.candidateMessageId === "photo" && item.reason === WHATSAPP_BUNDLE_REASON.mediaAfterProduct));
});


test("a price caption on media is not mistaken for a text continuation", () => {
  const messages = [
    message({ id: "text", offset: 0, textBody: "ساعة NAVIFORCE" }),
    message({ id: "photo", offset: 1000, mediaAvailable: true, mediaCount: 1, caption: "السعر 25000 ريال" }),
  ];
  assert.equal(acceptedEdges(messages).length, 0);
  assert.ok(findWhatsAppProductBundleSuggestions(messages).get("text")?.some((item) =>
    item.candidateMessageId === "photo" && item.reason === WHATSAPP_BUNDLE_REASON.mediaAfterProduct));
});

test("distinct product descriptions sharing generic words are never auto-linked", () => {
  const messages = [
    message({ id: "containers", offset: 0, textBody: "طقم حافظات ستيل مع غطاء شفاف السعر 1000 ريال" }),
    message({ id: "mixer", offset: 1000, textBody: "عجانة متعددة السرعات مع وعاء ستيل وغطاء شفاف السعر 45000 ريال" }),
    message({ id: "diffuser", offset: 2000, textBody: "فواحة عطر ومصباح USB مع إضاءة السعر 1500 ريال" }),
  ];
  assert.deepEqual(acceptedEdges(messages), []);
  assert.equal(components(messages).filter((group) => group.size > 1).length, 0);
});

test("a price call-out with ب prefix attaches to the active product run as a continuation", () => {
  for (const textBody of ["بسعر 150 ريال", "بالسعر 150 ريال"]) {
    const messages = [
      message({ id: "name", offset: 0, textBody: "ساعة NAVIFORCE" }),
      message({ id: "price", offset: 1000, textBody }),
    ];
    const edges = [...findWhatsAppProductBundleSuggestions(messages).values()].flat()
      .filter((edge) => edge.candidateMessageId === "price");
    assert.equal(edges.length, 1, `expected exactly one suggestion for ${textBody}`);
    assert.equal(edges[0].reason, WHATSAPP_BUNDLE_REASON.continuation);
  }
});

test("a بسعر price call-out naming a distinctive product is not a continuation", () => {
  const messages = [
    message({ id: "name", offset: 0, textBody: "ساعة NAVIFORCE" }),
    message({ id: "price", offset: 1000, textBody: "بسعر سكوتر كهربائي" }),
  ];
  const edges = [...findWhatsAppProductBundleSuggestions(messages).values()].flat();
  assert.ok(edges.every((edge) =>
    edge.candidateMessageId !== "price" || edge.reason !== WHATSAPP_BUNDLE_REASON.continuation));
});

test("generic promotional captions like الاكثر طلباً or دلع الدلع never act as product anchors", () => {
  for (const promoCaption of ["الاكثر طلباً", "دلع الدلع😍", "عرض خاص لفترة محدودة", "جديدنا"]) {
    const messages = [
      message({ id: "promo-photo", offset: 0, mediaAvailable: true, mediaCount: 1, caption: promoCaption }),
      message({ id: "photo-1", offset: 2000, mediaAvailable: true, mediaCount: 1 }),
      message({ id: "photo-2", offset: 3000, mediaAvailable: true, mediaCount: 1 }),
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
    message({ id: "swan-text", offset: 0, textBody: "سلس البجعة الرائع بسعر 1300 ريال" }),
    message({ id: "promo-photo", offset: 4000, mediaAvailable: true, mediaCount: 1, caption: "الاكثر طلباً" }),
    message({ id: "band-photo", offset: 6000, mediaAvailable: true, mediaCount: 1 }),
  ];
  const burstSuggestions = findWhatsAppProductBundleSuggestions(mixedBurst);
  assert.equal(burstSuggestions.get("promo-photo")?.length ?? 0, 0);
  // A text-only promo message must never act as a product anchor either.
  const promoTextOnly = [
    message({ id: "promo-text", offset: 0, textBody: "عرض خاص لفترة محدودة" }),
    message({ id: "photo-a", offset: 15_000, mediaAvailable: true, mediaCount: 1 }),
    message({ id: "photo-b", offset: 20_000, mediaAvailable: true, mediaCount: 1 }),
  ];
  assert.equal(findWhatsAppProductBundleSuggestions(promoTextOnly).get("promo-text")?.length ?? 0, 0);
});
