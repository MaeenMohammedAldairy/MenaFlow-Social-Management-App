import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_PRODUCT_BUNDLE_SETTLE_MS,
  isEmptyWhatsAppAlbumContainer,
  resolveInitialExtractionNextRunAt,
  resolveProductBundleSettleMs,
} from "./whatsapp-product-bundle-settle.ts";
import {
  WHATSAPP_BUNDLE_REASON,
  findWhatsAppProductBundleSuggestions,
  selectAutoAcceptableProductBundleSuggestions,
} from "./whatsapp-association-suggestions.ts";
import {
  expandFoldedAlbumCandidates,
  prepareAlbumFoldedSources,
} from "./whatsapp-album-vision-folding.ts";
import { currencyCodeFromEvidence } from "./product-currency-resolution.ts";
import {
  distinctCurrencyFamilies,
  resolveExtractedPrice,
} from "./product-price-parsing.ts";
import {
  PRODUCT_EXTRACTION_PROMPT_VERSION,
  normalizeProductExtractionResponse,
  remapProductExtractionCandidates,
  toLocalProductExtractionSources,
} from "./product-extraction.ts";

const LIVE_YEMENI_EYE_MASK_TEXT = [
  "*غطاء عيون مع جل* 👀",
  "",
  "*يلبس عند النوم او اثناء الاسترخاء او مع الصداع*",
  "*مريح جدا للعين ويجي معه كيس جل يوضع في الثلاجة*",
  "*السعر 700 ريال فقط*",
  "*السعر للجنوب 2100 ريال فقط*",
].join("\n");

function msg(overrides) {
  return {
    id: overrides.id,
    workspaceId: overrides.workspaceId ?? "ws-1",
    instanceName: overrides.instanceName ?? "inst-1",
    groupId: overrides.groupId ?? "grp-1",
    groupJid: overrides.groupJid ?? "120363000000000001@g.us",
    remoteMessageId: overrides.remoteMessageId ?? `remote-${overrides.id}`,
    senderId: overrides.senderId ?? "merchant@s.whatsapp.net",
    textBody: overrides.textBody ?? null,
    caption: overrides.caption ?? null,
    mediaAvailable: overrides.mediaAvailable ?? false,
    mediaCount: overrides.mediaCount ?? (overrides.mediaAvailable ? 1 : 0),
    mediaGroupId: overrides.mediaGroupId ?? null,
    mediaGroupSource: overrides.mediaGroupSource ?? null,
    replyToRemoteId: overrides.replyToRemoteId ?? null,
    messageTimestamp: overrides.messageTimestamp ?? "2026-12-01T21:03:16.000Z",
    createdAt: overrides.createdAt ?? overrides.messageTimestamp ?? "2026-12-01T21:03:16.000Z",
  };
}

// ---------------------------------------------------------------------------
// Stage 1: Bundle settle window & empty album container detection
// ---------------------------------------------------------------------------

test("bundle settle delays single-half automatic messages and runs complete or manual ones immediately", () => {
  const now = new Date("2026-12-01T21:03:20.000Z");
  const msgTime = new Date("2026-12-01T21:03:16.000Z");

  const textOnlyAuto = resolveInitialExtractionNextRunAt({
    intent: "automatic",
    now,
    messageTimestamp: msgTime,
    hasText: true,
    mediaAvailable: false,
    settleMs: 180_000,
  });
  assert.equal(textOnlyAuto.toISOString(), "2026-12-01T21:06:16.000Z");

  const mediaOnlyAuto = resolveInitialExtractionNextRunAt({
    intent: "automatic",
    now,
    messageTimestamp: msgTime,
    hasText: false,
    mediaAvailable: true,
    settleMs: 180_000,
  });
  assert.equal(mediaOnlyAuto.toISOString(), "2026-12-01T21:06:16.000Z");

  const completeAuto = resolveInitialExtractionNextRunAt({
    intent: "automatic",
    now,
    messageTimestamp: msgTime,
    hasText: true,
    mediaAvailable: true,
    settleMs: 180_000,
  });
  assert.equal(completeAuto.getTime(), now.getTime());

  const manualTextOnly = resolveInitialExtractionNextRunAt({
    intent: "manual",
    now,
    messageTimestamp: msgTime,
    hasText: true,
    mediaAvailable: false,
    settleMs: 180_000,
  });
  assert.equal(manualTextOnly.getTime(), now.getTime());

  const historicalTextOnly = resolveInitialExtractionNextRunAt({
    intent: "automatic",
    now,
    messageTimestamp: new Date("2026-12-01T20:00:00.000Z"),
    hasText: true,
    mediaAvailable: false,
    settleMs: 180_000,
  });
  assert.equal(historicalTextOnly.getTime(), now.getTime());

  // Clock-skewed future timestamp must be clamped to now + settleMs.
  const futureSkew = resolveInitialExtractionNextRunAt({
    intent: "automatic",
    now,
    messageTimestamp: new Date("2026-12-02T21:03:16.000Z"),
    hasText: true,
    mediaAvailable: false,
    settleMs: 180_000,
  });
  assert.equal(futureSkew.getTime(), now.getTime() + 180_000);

  assert.equal(resolveProductBundleSettleMs({}), DEFAULT_PRODUCT_BUNDLE_SETTLE_MS);
  assert.equal(resolveProductBundleSettleMs({ PRODUCT_EXTRACTION_BUNDLE_SETTLE_MS: "90000" }), 90_000);
});

test("empty WhatsApp album container rows are detected without flagging media or text rows", () => {
  assert.equal(
    isEmptyWhatsAppAlbumContainer({
      textBody: null,
      caption: null,
      mediaAvailable: false,
      mediaCount: 0,
      mediaGroupId: "album-1",
      mediaGroupSource: "provider_album_container",
    }),
    true,
  );
  assert.equal(
    isEmptyWhatsAppAlbumContainer({
      textBody: null,
      caption: null,
      mediaAvailable: true,
      mediaCount: 1,
      mediaGroupId: "album-1",
      mediaGroupSource: "protocol_association",
    }),
    false,
  );
  assert.equal(
    isEmptyWhatsAppAlbumContainer({
      textBody: "غطاء عيون مع جل",
      caption: null,
      mediaAvailable: false,
      mediaCount: 0,
      mediaGroupId: "album-1",
      mediaGroupSource: "protocol_association",
    }),
    false,
  );
});

// ---------------------------------------------------------------------------
// Stage 1: Strong-signal Text <-> Album auto-accept + 6 safety guards
// ---------------------------------------------------------------------------

test("live scenario: empty album container does not break run and unambiguous text + 10-photo album auto-links", () => {
  const messages = [
    msg({
      id: "text-1",
      textBody: LIVE_YEMENI_EYE_MASK_TEXT,
      messageTimestamp: "2026-12-01T21:03:16.000Z",
    }),
    // Bare albumMessage container row (no text, no media) that previously broke the run.
    msg({
      id: "album-container",
      mediaAvailable: false,
      mediaCount: 0,
      mediaGroupId: "album-A",
      mediaGroupSource: "provider_album_container",
      messageTimestamp: "2026-12-01T21:06:02.000Z",
    }),
    ...Array.from({ length: 10 }, (_, idx) =>
      msg({
        id: `photo-${idx + 1}`,
        mediaAvailable: true,
        mediaCount: 1,
        mediaGroupId: "album-A",
        mediaGroupSource: "protocol_association",
        messageTimestamp: `2026-12-01T21:06:0${Math.min(idx + 3, 9)}.000Z`,
      }),
    ),
  ];

  const suggestions = findWhatsAppProductBundleSuggestions(messages);
  // Container must never generate self-link suggestions to its own photos.
  assert.equal(suggestions.has("album-container"), false);

  const textSuggestions = suggestions.get("text-1") ?? [];
  assert.ok(
    textSuggestions.some(
      (item) =>
        item.candidateMessageId === "photo-1" &&
        item.reason === WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum,
    ),
  );

  const accepted = selectAutoAcceptableProductBundleSuggestions(suggestions);
  assert.ok(
    accepted.some(
      (edge) =>
        edge.sourceMessageId === "text-1" &&
        edge.candidateMessageId === "photo-1" &&
        edge.reason === WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum,
    ),
  );
});

test("strong-signal auto-accept falls back to merchant review on any ambiguity", () => {
  // Ambiguity 1: Two distinct albums near the same product text.
  const twoAlbums = [
    msg({ id: "t1", textBody: LIVE_YEMENI_EYE_MASK_TEXT, messageTimestamp: "2026-12-01T21:00:00.000Z" }),
    msg({ id: "a1", mediaAvailable: true, mediaGroupId: "alb-1", mediaGroupSource: "protocol_association", messageTimestamp: "2026-12-01T21:01:00.000Z" }),
    msg({ id: "a2", mediaAvailable: true, mediaGroupId: "alb-1", mediaGroupSource: "protocol_association", messageTimestamp: "2026-12-01T21:01:01.000Z" }),
    msg({ id: "b1", mediaAvailable: true, mediaGroupId: "alb-2", mediaGroupSource: "protocol_association", messageTimestamp: "2026-12-01T21:02:00.000Z" }),
    msg({ id: "b2", mediaAvailable: true, mediaGroupId: "alb-2", mediaGroupSource: "protocol_association", messageTimestamp: "2026-12-01T21:02:01.000Z" }),
  ];
  const twoAlbumsSuggestions = findWhatsAppProductBundleSuggestions(twoAlbums);
  assert.deepEqual(selectAutoAcceptableProductBundleSuggestions(twoAlbumsSuggestions), []);
  assert.ok((twoAlbumsSuggestions.get("t1") ?? []).length > 0);

  // Ambiguity 2: Two distinct product texts within ±5 min of the album.
  const twoProducts = [
    msg({ id: "t1", textBody: LIVE_YEMENI_EYE_MASK_TEXT, messageTimestamp: "2026-12-01T21:00:00.000Z" }),
    msg({ id: "p1", mediaAvailable: true, mediaGroupId: "alb-1", mediaGroupSource: "protocol_association", messageTimestamp: "2026-12-01T21:01:00.000Z" }),
    msg({ id: "t2", textBody: "ساعة يد رجالي ضد الماء بسعر 15000 ريال", messageTimestamp: "2026-12-01T21:02:00.000Z" }),
  ];
  assert.deepEqual(selectAutoAcceptableProductBundleSuggestions(findWhatsAppProductBundleSuggestions(twoProducts)), []);

  // Ambiguity 3: Gap longer than 5 minutes (6 minutes).
  const slowGap = [
    msg({ id: "t1", textBody: LIVE_YEMENI_EYE_MASK_TEXT, messageTimestamp: "2026-12-01T21:00:00.000Z" }),
    msg({ id: "p1", mediaAvailable: true, mediaGroupId: "alb-1", mediaGroupSource: "protocol_association", messageTimestamp: "2026-12-01T21:06:01.000Z" }),
  ];
  assert.deepEqual(selectAutoAcceptableProductBundleSuggestions(findWhatsAppProductBundleSuggestions(slowGap)), []);

  // Ambiguity 4: Different sender.
  const differentSender = [
    msg({ id: "t1", senderId: "sender-a", textBody: LIVE_YEMENI_EYE_MASK_TEXT, messageTimestamp: "2026-12-01T21:00:00.000Z" }),
    msg({ id: "p1", senderId: "sender-b", mediaAvailable: true, mediaGroupId: "alb-1", mediaGroupSource: "protocol_association", messageTimestamp: "2026-12-01T21:01:00.000Z" }),
  ];
  assert.deepEqual(selectAutoAcceptableProductBundleSuggestions(findWhatsAppProductBundleSuggestions(differentSender)), []);

  // Ambiguity 5: Captioned album (already describes itself).
  const captionedAlbum = [
    msg({ id: "t1", textBody: LIVE_YEMENI_EYE_MASK_TEXT, messageTimestamp: "2026-12-01T21:00:00.000Z" }),
    msg({ id: "p1", caption: "منتج مختلف تماماً", mediaAvailable: true, mediaGroupId: "alb-1", mediaGroupSource: "protocol_association", messageTimestamp: "2026-12-01T21:01:00.000Z" }),
  ];
  assert.deepEqual(selectAutoAcceptableProductBundleSuggestions(findWhatsAppProductBundleSuggestions(captionedAlbum)), []);
});

// ---------------------------------------------------------------------------
// Stage 2: Album visual folding eliminates false not_product rows
// ---------------------------------------------------------------------------

test("album visual folding excludes empty containers and attaches unseen album photos to the extracted product", () => {
  const sources = [
    { id: "text-1", groupId: "g1", messageTimestamp: null, replyToMessageId: null, text: LIVE_YEMENI_EYE_MASK_TEXT },
    { id: "container-1", groupId: "g1", messageTimestamp: null, replyToMessageId: null, text: "" },
    ...Array.from({ length: 10 }, (_, idx) => ({
      id: `photo-${idx + 1}`,
      groupId: "g1",
      messageTimestamp: null,
      replyToMessageId: null,
      text: "",
    })),
  ];
  const metaById = new Map([
    ["text-1", { id: "text-1", textBody: LIVE_YEMENI_EYE_MASK_TEXT, mediaAvailable: false }],
    ["container-1", { id: "container-1", mediaAvailable: false, mediaGroupId: "alb-1", mediaGroupSource: "provider_album_container" }],
    ...Array.from({ length: 10 }, (_, idx) => [
      `photo-${idx + 1}`,
      { id: `photo-${idx + 1}`, mediaAvailable: true, mediaGroupId: "alb-1", mediaGroupSource: "protocol_association" },
    ]),
  ]);

  const prepared = prepareAlbumFoldedSources({
    sources,
    messageMetaById: metaById,
    visionImageSourceIds: ["photo-1", "photo-2", "photo-3"],
  });

  assert.deepEqual(prepared.excludedContainerIds, ["container-1"]);
  assert.deepEqual(
    prepared.aiSources.map((s) => s.id),
    ["text-1", "photo-1", "photo-2", "photo-3"],
  );
  assert.equal(prepared.foldedSiblingsByAnchorId.get("photo-1")?.length, 7);

  const expanded = expandFoldedAlbumCandidates(
    [
      {
        classification: "not_product",
        // Even if the model rejects photo-1 (e.g. blurry cover), the 7 unseen
        // album siblings must attach to the product claiming photo-2 & photo-3!
        sourceMessageIds: ["photo-1"],
        data: {
          name: null,
          sku: null,
          aliases: [],
          description: null,
          price: null,
          currency: null,
          availability: null,
        },
        evidence: {},
        confidence: {},
        facts: { features: [], specifications: [], accessories: [] },
        complete: false,
      },
      {
        classification: "product",
        sourceMessageIds: ["text-1", "photo-2", "photo-3"],
        data: {
          name: "غطاء عيون مع جل",
          sku: null,
          aliases: [],
          description: "غطاء عيون مع جل",
          price: "700",
          currency: "YER",
          availability: null,
        },
        evidence: {},
        confidence: {},
        facts: { features: [], specifications: [], accessories: [] },
        complete: false,
      },
    ],
    prepared.albumFolds,
  );

  assert.equal(expanded[0].sourceMessageIds.length, 1);
  assert.equal(expanded[1].sourceMessageIds.length, 10);
  assert.ok(expanded[1].sourceMessageIds.includes("photo-10"));
});

// ---------------------------------------------------------------------------
// Stage 2: Grounding, ISO-4217 allowlist, priceOptions, cross-script aliases,
// empty-product rejection, real UUID spans & fact sourceIds
// ---------------------------------------------------------------------------

test("currencyCodeFromEvidence rejects non-ISO 3-letter words like DSP/LED/USB and accepts valid ISO codes", () => {
  assert.equal(currencyCodeFromEvidence("DSP 3000W LED USB PRO MAX NEW"), null);
  assert.equal(currencyCodeFromEvidence("ماكينة DSP حلاقة رجالي"), null);
  assert.equal(currencyCodeFromEvidence("السعر 700 YER"), "YER");
  assert.equal(currencyCodeFromEvidence("250 SAR شامل التوصيل"), "SAR");
  assert.deepEqual(
    distinctCurrencyFamilies("150 AED أو 40 USD").sort(),
    ["dirham", "dollar"],
  );
  assert.deepEqual(
    distinctCurrencyFamilies("250 ج.م أو 5 دولار").sort(),
    ["dollar", "pound"],
  );
});

test("WhatsApp markdown/emoji description grounds cleanly, preserves Yemeni priceOptions, resolves YER, and remaps spans/facts to real UUIDs", () => {
  assert.equal(PRODUCT_EXTRACTION_PROMPT_VERSION, "v5");

  const realSources = [
    {
      id: "2b9a3803-0000-0000-0000-000000000001",
      groupId: "grp-1",
      messageTimestamp: "2026-12-01T21:03:16.000Z",
      replyToMessageId: null,
      text: LIVE_YEMENI_EYE_MASK_TEXT,
    },
  ];
  const localSources = toLocalProductExtractionSources(realSources);
  const modelResponse = JSON.stringify({
    products: [
      {
        sourceMessageIds: ["1"],
        data: {
          name: "غطاء عيون مع جل",
          sku: null,
          aliases: ["قناع عيون للنوم"],
          // Model stripped WhatsApp `*` markers and `👀` emoji — must STILL ground!
          description: "غطاء عيون مع جل\nيلبس عند النوم او اثناء الاسترخاء او مع الصداع",
          price: "700",
          currency: null,
          availability: null,
          features: [
            { value: "مريح جدا للعين", evidence: "مريح جدا للعين" },
            { value: "يلبس عند النوم او اثناء الاسترخاء او مع الصداع", evidence: "يلبس عند النوم او اثناء الاسترخاء او مع الصداع" },
          ],
          specifications: [],
          accessories: [
            { value: "كيس جل يوضع في الثلاجة", evidence: "يجي معه كيس جل يوضع في الثلاجة" },
          ],
        },
        evidence: {
          name: "غطاء عيون مع جل",
          sku: null,
          aliases: "غطاء عيون مع جل",
          description: "غطاء عيون مع جل\nيلبس عند النوم او اثناء الاسترخاء او مع الصداع",
          price: "السعر 700 ريال فقط",
          currency: "ريال",
          availability: null,
        },
        confidence: {
          name: 0.96,
          sku: 0,
          aliases: 0.9,
          description: 0.92,
          price: 0.85,
          currency: 0.6,
          availability: 0,
        },
      },
    ],
    nonProductMessageIds: [],
  });

  const normalized = normalizeProductExtractionResponse(modelResponse, localSources, {
    workspaceCountry: "YE",
  });
  const remapped = remapProductExtractionCandidates(normalized, realSources);
  assert.equal(remapped.length, 1);

  const [candidate] = remapped;
  assert.equal(candidate.classification, "product");
  assert.equal(candidate.data.name, "غطاء عيون مع جل");
  assert.ok(candidate.data.description?.includes("يلبس عند النوم"));
  assert.equal(candidate.data.price, "700");
  assert.equal(candidate.data.priceStatus, "ambiguous");
  assert.equal(candidate.data.currency, "YER");
  assert.equal(candidate.data.priceOptions?.length, 2);
  assert.deepEqual(
    candidate.data.priceOptions?.map((o) => o.price),
    ["700", "2100"],
  );
  // Real UUID remapping on facts & evidenceSpans!
  assert.equal(candidate.facts.features.length, 2);
  assert.equal(candidate.facts.features[0].sourceId, realSources[0].id);
  assert.equal(candidate.facts.accessories.length, 1);
  assert.equal(candidate.facts.accessories[0].sourceId, realSources[0].id);
  assert.equal(candidate.evidenceSpans?.name?.sourceId, realSources[0].id);
});

test("cross-script Arabic aliases survive on a Latin product name and empty ghost products are demoted to not_product", () => {
  const sources = [
    {
      id: "msg-latin",
      groupId: "g1",
      messageTimestamp: null,
      replyToMessageId: null,
      text: "DSP 3000W Hair Dryer 25 USD",
    },
    {
      id: "msg-empty",
      groupId: "g1",
      messageTimestamp: null,
      replyToMessageId: null,
      text: "صورة فقط",
    },
  ];

  const normalized = normalizeProductExtractionResponse(
    JSON.stringify({
      products: [
        {
          sourceMessageIds: ["msg-latin"],
          data: {
            name: "DSP 3000W Hair Dryer",
            sku: null,
            aliases: ["مجفف شعر", "استشوار"],
            description: "DSP 3000W Hair Dryer 25 USD",
            price: "25",
            currency: "USD",
            availability: null,
            features: [],
            specifications: [],
            accessories: [],
          },
          evidence: {
            name: "DSP 3000W Hair Dryer",
            sku: null,
            aliases: "DSP 3000W Hair Dryer",
            description: "DSP 3000W Hair Dryer 25 USD",
            price: "25 USD",
            currency: "USD",
            availability: null,
          },
          confidence: {
            name: 0.9, sku: 0, aliases: 0.8, description: 0.9, price: 0.9, currency: 0.9, availability: 0,
          },
        },
        {
          // Ghost product where every field fails grounding -> must become not_product!
          sourceMessageIds: ["msg-empty"],
          data: {
            name: "مختلق",
            sku: null,
            aliases: [],
            description: "وصف مختلق",
            price: null,
            currency: null,
            availability: null,
            features: [],
            specifications: [],
            accessories: [],
          },
          evidence: {
            name: "غير موجود",
            sku: null,
            aliases: null,
            description: "غير موجود",
            price: null,
            currency: null,
            availability: null,
          },
          confidence: {
            name: 0, sku: 0, aliases: 0, description: 0, price: 0, currency: 0, availability: 0,
          },
        },
      ],
      nonProductMessageIds: [],
    }),
    sources,
  );

  assert.equal(normalized.candidates[0].classification, "product");
  assert.deepEqual(normalized.candidates[0].data.aliases, ["مجفف شعر", "استشوار"]);
  assert.equal(normalized.candidates[1].classification, "not_product");
});

test("resolveExtractedPrice captures all distinct advertised prices with Arabic context", () => {
  const parsed = resolveExtractedPrice({
    claimed: "700",
    evidenceQuote: "السعر 700 ريال فقط",
    sourceText: LIVE_YEMENI_EYE_MASK_TEXT,
  });
  assert.equal(parsed.price, "700");
  assert.equal(parsed.status, "ambiguous");
  assert.equal(parsed.options?.length, 2);
  assert.ok(parsed.options?.[1]?.context.includes("2100"));
});
