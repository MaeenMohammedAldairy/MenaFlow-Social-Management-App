import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_PRODUCT_BUNDLE_SETTLE_MS,
  DEFAULT_WHATSAPP_ALBUM_SETTLE_MS,
  MAX_WHATSAPP_ALBUM_SETTLE_MS,
  isEmptyWhatsAppAlbumContainer,
  resolveAlbumArrivalQuietGate,
  resolveInitialExtractionNextRunAt,
  resolveProductBundleSettleMs,
  resolveWhatsAppAlbumSettleMs,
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
  findPriceMentions,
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
    senderId: overrides.senderId ?? "967777000001@s.whatsapp.net",
    textBody: overrides.textBody ?? null,
    caption: overrides.caption ?? null,
    mediaAvailable: overrides.mediaAvailable ?? false,
    mediaCount: overrides.mediaCount ?? (overrides.mediaAvailable ? 1 : 0),
    mediaGroupId: overrides.mediaGroupId ?? null,
    mediaGroupSource: overrides.mediaGroupSource ?? null,
    replyToRemoteId: overrides.replyToRemoteId ?? null,
    messageTimestamp: overrides.messageTimestamp ?? "2026-12-01T21:03:16.000Z",
    createdAt:
      overrides.createdAt ??
      overrides.messageTimestamp ??
      "2026-12-01T21:03:16.000Z",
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

  assert.equal(
    resolveProductBundleSettleMs({}),
    DEFAULT_PRODUCT_BUNDLE_SETTLE_MS,
  );
  assert.equal(
    resolveProductBundleSettleMs({
      PRODUCT_EXTRACTION_BUNDLE_SETTLE_MS: "90000",
    }),
    90_000,
  );
});

test("captioned album members use the short album settle window instead of running immediately", () => {
  const now = new Date("2026-12-01T21:03:20.000Z");
  const msgTime = new Date("2026-12-01T21:03:16.000Z");

  const captionedAlbum = resolveInitialExtractionNextRunAt({
    intent: "automatic",
    now,
    messageTimestamp: msgTime,
    hasText: true,
    mediaAvailable: true,
    isAlbumMember: true,
    settleMs: 180_000,
    albumSettleMs: 15_000,
  });
  assert.equal(captionedAlbum.toISOString(), "2026-12-01T21:03:31.000Z");

  const standaloneComplete = resolveInitialExtractionNextRunAt({
    intent: "automatic",
    now,
    messageTimestamp: msgTime,
    hasText: true,
    mediaAvailable: true,
    isAlbumMember: false,
    settleMs: 180_000,
    albumSettleMs: 15_000,
  });
  assert.equal(standaloneComplete.getTime(), now.getTime());

  const manualAlbum = resolveInitialExtractionNextRunAt({
    intent: "manual",
    now,
    messageTimestamp: msgTime,
    hasText: true,
    mediaAvailable: true,
    isAlbumMember: true,
    albumSettleMs: 15_000,
  });
  assert.equal(manualAlbum.getTime(), now.getTime());
});

test("album settle env has a bounded default", () => {
  assert.equal(
    resolveWhatsAppAlbumSettleMs({}),
    DEFAULT_WHATSAPP_ALBUM_SETTLE_MS,
  );
  assert.equal(
    resolveWhatsAppAlbumSettleMs({ WHATSAPP_ALBUM_SETTLE_MS: "20000" }),
    20_000,
  );
  assert.equal(
    resolveWhatsAppAlbumSettleMs({ WHATSAPP_ALBUM_SETTLE_MS: "99999999" }),
    MAX_WHATSAPP_ALBUM_SETTLE_MS,
  );
  assert.equal(
    resolveWhatsAppAlbumSettleMs({ WHATSAPP_ALBUM_SETTLE_MS: "nope" }),
    DEFAULT_WHATSAPP_ALBUM_SETTLE_MS,
  );
});

test("album quiet gate waits for recent sibling activity and then releases", () => {
  const now = new Date("2026-12-01T21:03:20.000Z");
  const recent = resolveAlbumArrivalQuietGate({
    now,
    isAlbum: true,
    latestActivityAt: new Date("2026-12-01T21:03:16.000Z"),
    quietMs: 15_000,
  });
  assert.deepEqual(recent, {
    action: "wait",
    reason: "WHATSAPP_ALBUM_SETTLING",
    nextRunAt: new Date("2026-12-01T21:03:31.000Z"),
  });

  const settled = resolveAlbumArrivalQuietGate({
    now,
    isAlbum: true,
    latestActivityAt: new Date("2026-12-01T21:03:00.000Z"),
    quietMs: 15_000,
  });
  assert.deepEqual(settled, { action: "ready" });

  const notAnAlbum = resolveAlbumArrivalQuietGate({
    now,
    isAlbum: false,
    latestActivityAt: now,
    quietMs: 15_000,
  });
  assert.deepEqual(notAnAlbum, { action: "ready" });

  const disabled = resolveAlbumArrivalQuietGate({
    now,
    isAlbum: true,
    latestActivityAt: now,
    quietMs: 0,
  });
  assert.deepEqual(disabled, { action: "ready" });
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
      mediaAvailable: false,
      mediaCount: 0,
      mediaGroupId: "album-protocol-empty",
      mediaGroupSource: "protocol_association",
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
  assert.equal(
    isEmptyWhatsAppAlbumContainer({
      textBody: null,
      caption: null,
      mediaAvailable: true,
      mediaCount: 1,
      storedMediaCount: 0,
      mediaGroupId: "expired-album",
      mediaGroupSource: "protocol_association",
    }),
    true,
    "a pending/expired-only album member without text is not a readable association candidate",
  );
  assert.equal(
    isEmptyWhatsAppAlbumContainer({
      textBody: null,
      caption: null,
      mediaAvailable: false,
      mediaCount: 1,
      storedMediaCount: 1,
      mediaGroupId: "stored-album",
      mediaGroupSource: "protocol_association",
    }),
    false,
    "a stored media row remains usable even when the message flag is stale",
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
  // Ambiguity 1: Two distinct unlabelled albums equidistant (±1m) around the
  // same product text — neither is strictly closer, so neither may auto-link.
  const twoAlbums = [
    msg({
      id: "a1",
      mediaAvailable: true,
      mediaGroupId: "alb-1",
      mediaGroupSource: "protocol_association",
      messageTimestamp: "2026-12-01T21:00:00.000Z",
    }),
    msg({
      id: "a2",
      mediaAvailable: true,
      mediaGroupId: "alb-1",
      mediaGroupSource: "protocol_association",
      messageTimestamp: "2026-12-01T21:00:01.000Z",
    }),
    msg({
      id: "t1",
      textBody: LIVE_YEMENI_EYE_MASK_TEXT,
      messageTimestamp: "2026-12-01T21:01:00.000Z",
    }),
    msg({
      id: "b1",
      mediaAvailable: true,
      mediaGroupId: "alb-2",
      mediaGroupSource: "protocol_association",
      messageTimestamp: "2026-12-01T21:02:00.000Z",
    }),
    msg({
      id: "b2",
      mediaAvailable: true,
      mediaGroupId: "alb-2",
      mediaGroupSource: "protocol_association",
      messageTimestamp: "2026-12-01T21:02:01.000Z",
    }),
  ];
  const twoAlbumsSuggestions = findWhatsAppProductBundleSuggestions(twoAlbums);
  assert.deepEqual(
    selectAutoAcceptableProductBundleSuggestions(twoAlbumsSuggestions),
    [],
  );
  assert.ok((twoAlbumsSuggestions.get("t1") ?? []).length > 0);

  // Ambiguity 2: Two distinct product texts within ±5 min of the album.
  const twoProducts = [
    msg({
      id: "t1",
      textBody: LIVE_YEMENI_EYE_MASK_TEXT,
      messageTimestamp: "2026-12-01T21:00:00.000Z",
    }),
    msg({
      id: "p1",
      mediaAvailable: true,
      mediaGroupId: "alb-1",
      mediaGroupSource: "protocol_association",
      messageTimestamp: "2026-12-01T21:01:00.000Z",
    }),
    msg({
      id: "t2",
      textBody: "ساعة يد رجالي ضد الماء بسعر 15000 ريال",
      messageTimestamp: "2026-12-01T21:02:00.000Z",
    }),
  ];
  assert.deepEqual(
    selectAutoAcceptableProductBundleSuggestions(
      findWhatsAppProductBundleSuggestions(twoProducts),
    ),
    [],
  );

  // Ambiguity 3: Gap longer than 5 minutes (6 minutes).
  const slowGap = [
    msg({
      id: "t1",
      textBody: LIVE_YEMENI_EYE_MASK_TEXT,
      messageTimestamp: "2026-12-01T21:00:00.000Z",
    }),
    msg({
      id: "p1",
      mediaAvailable: true,
      mediaGroupId: "alb-1",
      mediaGroupSource: "protocol_association",
      messageTimestamp: "2026-12-01T21:06:01.000Z",
    }),
  ];
  assert.deepEqual(
    selectAutoAcceptableProductBundleSuggestions(
      findWhatsAppProductBundleSuggestions(slowGap),
    ),
    [],
  );

  // Ambiguity 4: Different sender.
  const differentSender = [
    msg({
      id: "t1",
      senderId: "sender-a",
      textBody: LIVE_YEMENI_EYE_MASK_TEXT,
      messageTimestamp: "2026-12-01T21:00:00.000Z",
    }),
    msg({
      id: "p1",
      senderId: "sender-b",
      mediaAvailable: true,
      mediaGroupId: "alb-1",
      mediaGroupSource: "protocol_association",
      messageTimestamp: "2026-12-01T21:01:00.000Z",
    }),
  ];
  assert.deepEqual(
    selectAutoAcceptableProductBundleSuggestions(
      findWhatsAppProductBundleSuggestions(differentSender),
    ),
    [],
  );

  // Ambiguity 5: Captioned album (already describes itself).
  const captionedAlbum = [
    msg({
      id: "t1",
      textBody: LIVE_YEMENI_EYE_MASK_TEXT,
      messageTimestamp: "2026-12-01T21:00:00.000Z",
    }),
    msg({
      id: "p1",
      caption: "منتج مختلف تماماً",
      mediaAvailable: true,
      mediaGroupId: "alb-1",
      mediaGroupSource: "protocol_association",
      messageTimestamp: "2026-12-01T21:01:00.000Z",
    }),
  ];
  assert.deepEqual(
    selectAutoAcceptableProductBundleSuggestions(
      findWhatsAppProductBundleSuggestions(captionedAlbum),
    ),
    [],
  );
});

// ---------------------------------------------------------------------------
// Stage 2: Album visual folding eliminates false not_product rows
// ---------------------------------------------------------------------------

test("album visual folding excludes empty containers and attaches unseen album photos to the extracted product", () => {
  const sources = [
    {
      id: "text-1",
      groupId: "g1",
      messageTimestamp: null,
      replyToMessageId: null,
      text: LIVE_YEMENI_EYE_MASK_TEXT,
    },
    {
      id: "container-1",
      groupId: "g1",
      messageTimestamp: null,
      replyToMessageId: null,
      text: "",
    },
    ...Array.from({ length: 10 }, (_, idx) => ({
      id: `photo-${idx + 1}`,
      groupId: "g1",
      messageTimestamp: null,
      replyToMessageId: null,
      text: "",
    })),
  ];
  const metaById = new Map([
    [
      "text-1",
      {
        id: "text-1",
        textBody: LIVE_YEMENI_EYE_MASK_TEXT,
        mediaAvailable: false,
      },
    ],
    [
      "container-1",
      {
        id: "container-1",
        mediaAvailable: false,
        mediaGroupId: "alb-1",
        mediaGroupSource: "provider_album_container",
      },
    ],
    ...Array.from({ length: 10 }, (_, idx) => [
      `photo-${idx + 1}`,
      {
        id: `photo-${idx + 1}`,
        mediaAvailable: true,
        mediaGroupId: "alb-1",
        mediaGroupSource: "protocol_association",
      },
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
  assert.deepEqual(distinctCurrencyFamilies("150 AED أو 40 USD").sort(), [
    "dirham",
    "dollar",
  ]);
  assert.deepEqual(distinctCurrencyFamilies("250 ج.م أو 5 دولار").sort(), [
    "dollar",
    "pound",
  ]);
});

test("WhatsApp markdown/emoji description grounds cleanly, preserves Yemeni priceOptions, resolves YER, and remaps spans/facts to real UUIDs", () => {
  assert.equal(PRODUCT_EXTRACTION_PROMPT_VERSION, "v10");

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
          description:
            "غطاء عيون مع جل\nيلبس عند النوم او اثناء الاسترخاء او مع الصداع",
          price: "700",
          currency: null,
          availability: null,
          features: [
            { value: "مريح جدا للعين", evidence: "مريح جدا للعين" },
            {
              value: "يلبس عند النوم او اثناء الاسترخاء او مع الصداع",
              evidence: "يلبس عند النوم او اثناء الاسترخاء او مع الصداع",
            },
          ],
          specifications: [],
          accessories: [
            {
              value: "كيس جل يوضع في الثلاجة",
              evidence: "يجي معه كيس جل يوضع في الثلاجة",
            },
          ],
        },
        evidence: {
          name: "غطاء عيون مع جل",
          sku: null,
          aliases: "غطاء عيون مع جل",
          description:
            "غطاء عيون مع جل\nيلبس عند النوم او اثناء الاسترخاء او مع الصداع",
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

  const normalized = normalizeProductExtractionResponse(
    modelResponse,
    localSources,
    {
      workspaceCountry: "YE",
    },
  );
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
            name: 0.9,
            sku: 0,
            aliases: 0.8,
            description: 0.9,
            price: 0.9,
            currency: 0.9,
            availability: 0,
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
            name: 0,
            sku: 0,
            aliases: 0,
            description: 0,
            price: 0,
            currency: 0,
            availability: 0,
          },
        },
      ],
      nonProductMessageIds: [],
    }),
    sources,
  );

  assert.equal(normalized.candidates[0].classification, "product");
  assert.deepEqual(normalized.candidates[0].data.aliases, [
    "مجفف شعر",
    "استشوار",
  ]);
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

test("colloquial redundant thousands («65000 الف ريال») does not multiply by 1000 and next-line SKU («1552») is not a price option", () => {
  const text = [
    "مشاية رياضية متعددة الوظائف",
    "*السعر فقط 65000 الف ريال*",
    "*السعر فقط للجنوب195000 الف ريال*",
  ].join("\n");

  const mentions = findPriceMentions(`${text}\n1552`);
  assert.deepEqual(
    mentions.map((m) => ({ value: m.value, neighbourhood: m.neighbourhood })),
    [
      { value: "65000", neighbourhood: "ريال" },
      { value: "195000", neighbourhood: "ريال" },
    ],
  );
  // Genuine short thousands («25 ألف») still scale normally.
  assert.deepEqual(
    findPriceMentions("السعر 25 ألف ريال").map((m) => ({
      value: m.value,
      neighbourhood: m.neighbourhood,
    })),
    [{ value: "25000", neighbourhood: "ريال" }],
  );

  // Even if the model echoes an over-multiplied «65000000» for «65000 الف»,
  // normalization recovers «65000» instead of storing 65 million.
  const normalized = normalizeProductExtractionResponse(
    JSON.stringify({
      visibleText: "1552",
      nonProductMessageIds: [],
      products: [
        {
          sourceMessageIds: ["1", "2"],
          data: {
            name: "مشاية رياضية متعددة الوظائف",
            sku: "1552",
            aliases: ["مشاية رياضية"],
            description: text,
            price: "65000000",
            currency: null,
            availability: null,
            features: [],
            specifications: [],
            accessories: [],
          },
          evidence: {
            name: "مشاية رياضية متعددة الوظائف",
            sku: "1552",
            aliases: "مشاية رياضية",
            description: text,
            price: "65000 الف",
            currency: "ريال",
            availability: null,
          },
          confidence: {
            name: 0.95,
            sku: 0.9,
            aliases: 0.85,
            description: 0.95,
            price: 0.8,
            currency: 0.7,
            availability: 1,
          },
        },
      ],
    }),
    [
      { id: "1", groupId: "g1", text: "وصل وصل" },
      { id: "2", groupId: "g1", text },
    ],
    { workspaceCountry: "YE", imageSourceIds: ["1"] },
  );

  const product = normalized.candidates[0];
  assert.equal(product.data.price, "65000");
  assert.equal(product.data.currency, "YER");
  assert.equal(product.data.sku, "1552");
  assert.deepEqual(
    product.data.priceOptions?.map((o) => o.price),
    ["65000", "195000"],
  );
});

test("non-round redundant thousands («9500 الف ﷼» / «28500 الف ريال») are not multiplied by 1000, and «﷼» reads as a rial", () => {
  // Live perfume-set ad: prices end in 500, so the old whole-multiple-of-1000
  // guard let «9500 الف» inflate to 9500000 (and the southern 28500 to
  // 28500000). The rial sign also decomposed under NFKC to a Persian-yeh
  // «ریال» the currency token never matched, leaving the main price with no
  // currency evidence at all.
  const text = [
    "مجموعة ديسكفري دايموند من إبراهيم القرشي",
    "*• السعر  9500 الف ﷼*",
    "*السعر فقط للجنوب 28500 الف ريال*",
  ].join("\n");

  assert.deepEqual(
    findPriceMentions(text).map((m) => ({
      value: m.value,
      neighbourhood: m.neighbourhood,
      hasCurrency: m.hasCurrency,
    })),
    [
      { value: "9500", neighbourhood: "ريال", hasCurrency: true },
      { value: "28500", neighbourhood: "ريال", hasCurrency: true },
    ],
  );

  // Genuine short thousands still scale, fractions included.
  assert.deepEqual(
    findPriceMentions("السعر 25 ألف ريال").map((m) => m.value),
    ["25000"],
  );
  assert.deepEqual(
    findPriceMentions("السعر 9.5 ألف ريال").map((m) => m.value),
    ["9500"],
  );
  assert.deepEqual(
    findPriceMentions("السعر 1.5 ألف ريال").map((m) => m.value),
    ["1500"],
  );

  // Even when the model echoes the over-multiplied claim, resolution recovers
  // the unscaled amount instead of storing 9,500,000.
  const resolved = resolveExtractedPrice({
    claimed: "9500000",
    evidenceQuote: "9500 الف ﷼",
    currencyQuote: "﷼",
    sourceText: text,
  });
  assert.equal(resolved.price, "9500");
  assert.equal(resolved.status, "ambiguous");
  assert.deepEqual(
    resolved.options?.map((o) => o.price),
    ["9500", "28500"],
  );
  assert.equal(resolved.options?.[0]?.currencyEvidence, "ريال");
});

test("camera watermark «OnePlus 12» after a SAR price never becomes a fake price option", () => {
  // Same-line and newline cases both keep only 499 SAR.
  assert.deepEqual(
    findPriceMentions(
      "نووووت 20 الترا السعر 499 ريال سعودي OnePlus 12 محفوظ تيليكوم",
    ).map((m) => ({ value: m.value, neighbourhood: m.neighbourhood })),
    [{ value: "499", neighbourhood: "ريال سعودي" }],
  );
  // Legitimate leading currencies still parse cleanly.
  assert.deepEqual(
    findPriceMentions("السعر بالريال السعودي: 125\nريال يمني 4500").map(
      (m) => ({
        value: m.value,
        neighbourhood: m.neighbourhood,
      }),
    ),
    [
      { value: "125", neighbourhood: "ريال السعودي" },
      { value: "4500", neighbourhood: "ريال يمني" },
    ],
  );

  const normalized = normalizeProductExtractionResponse(
    JSON.stringify({
      visibleText: "OnePlus 12 محفوظ تيليكوم",
      nonProductMessageIds: [],
      products: [
        {
          sourceMessageIds: ["1"],
          data: {
            name: "نووووت 20 الترا",
            sku: null,
            aliases: ["نوت 20 الترا"],
            description: "نووووت 20 الترا السعر 499 ريال سعودي",
            price: "499",
            currency: "SAR",
            availability: null,
            features: [],
            specifications: [],
            accessories: [],
          },
          evidence: {
            name: "نووووت 20 الترا",
            sku: null,
            aliases: "نووووت 20 الترا",
            description: "نووووت 20 الترا السعر 499 ريال سعودي",
            price: "499 ريال سعودي",
            currency: "ريال سعودي",
            availability: null,
          },
          confidence: {
            name: 0.95,
            sku: 0,
            aliases: 0.9,
            description: 0.9,
            price: 0.95,
            currency: 0.95,
            availability: 0,
          },
        },
      ],
    }),
    [{ id: "1", groupId: "g1", text: "نووووت 20 الترا السعر 499 ريال سعودي" }],
    { workspaceCountry: "YE", imageSourceIds: ["1"] },
  );

  const product = normalized.candidates[0];
  assert.equal(product.data.price, "499");
  assert.equal(product.data.currency, "SAR");
  assert.equal(product.data.priceStatus, "confirmed");
  assert.equal(product.data.priceOptions, undefined);
});

test("dot-grouped thousands price («4.500») is preserved instead of nulled and multi-line currency evidence stays per line", () => {
  const jeansText = [
    "بديل الجنز العسكري",
    "السعر عرطة ب 4.500 ريال",
    "بالجديد فقط ب13.500",
    "فقط 32 ريال سعودي",
  ].join("\n");

  const normalized = normalizeProductExtractionResponse(
    JSON.stringify({
      visibleText: "بديل الجنز العسكري 29 الى 36",
      nonProductMessageIds: [],
      products: [
        {
          sourceMessageIds: ["1"],
          data: {
            name: "بديل الجنز العسكري",
            sku: null,
            aliases: ["بنطلون بديل الجنز"],
            description: jeansText,
            price: "4.500",
            currency: null,
            availability: null,
            features: [],
            specifications: [],
            accessories: [],
          },
          evidence: {
            name: "بديل الجنز العسكري",
            sku: null,
            aliases: "بديل الجنز العسكري",
            description: jeansText,
            price: "4.500",
            currency: "ريال",
            availability: null,
          },
          confidence: {
            name: 0.95,
            sku: 0,
            aliases: 0.85,
            description: 0.9,
            price: 0.9,
            currency: 0.8,
            availability: 0,
          },
        },
      ],
    }),
    [{ id: "1", groupId: "g1", text: jeansText }],
    { workspaceCountry: "YE", imageSourceIds: ["1"] },
  );

  const product = normalized.candidates[0];
  assert.equal(product.data.price, "4500");
  assert.equal(product.data.currency, "YER");
  assert.equal(product.data.priceStatus, "ambiguous");
  assert.deepEqual(
    product.data.priceOptions?.map((o) => ({
      price: o.price,
      currencyEvidence: o.currencyEvidence,
    })),
    [
      { price: "4500", currencyEvidence: "ريال" },
      { price: "13500", currencyEvidence: null },
      { price: "32", currencyEvidence: "ريال سعودي" },
    ],
  );

  // Multi-line YER + SAR prices keep clean per-line currencyEvidence.
  assert.deepEqual(
    findPriceMentions("💰 السعر : 17,500 ريال\n💸 فقط : 125 ريال سعودي").map(
      (m) => ({
        value: m.value,
        neighbourhood: m.neighbourhood,
      }),
    ),
    [
      { value: "17500", neighbourhood: "ريال" },
      { value: "125", neighbourhood: "ريال سعودي" },
    ],
  );
});

test("split evidence.price + evidence.currency confirms a lone grounded price while preserving unquoted/ambiguous guards", () => {
  const sourceText =
    "*اله تمارين رياضيه متعدده الاستخدام*\nقل وداعا لتلك السعرات الحرارية الزائدة\n*السعر فقط 1500 ريال*";

  // Direct resolver: split digits + currency confirms when family agrees.
  const splitConfirmed = resolveExtractedPrice({
    claimed: "1500",
    evidenceQuote: "1500",
    currencyQuote: "ريال",
    sourceText,
  });
  assert.equal(splitConfirmed.price, "1500");
  assert.equal(splitConfirmed.status, "confirmed");

  // Guard 1: bare digits without currencyQuote still stay unquoted.
  const withoutCurrency = resolveExtractedPrice({
    claimed: "1500",
    evidenceQuote: "1500",
    sourceText,
  });
  assert.equal(withoutCurrency.status, "unquoted");

  // Guard 2: mismatched currency family stays unquoted.
  const wrongCurrency = resolveExtractedPrice({
    claimed: "1500",
    evidenceQuote: "1500",
    currencyQuote: "دولار",
    sourceText,
  });
  assert.equal(wrongCurrency.status, "unquoted");

  // Guard 3: multiple advertised prices still resolve as ambiguous.
  const multiPrice = resolveExtractedPrice({
    claimed: "1500",
    evidenceQuote: "1500",
    currencyQuote: "ريال",
    sourceText: "*السعر فقط 1500 ريال* بدلاً من 2000 ريال",
  });
  assert.equal(multiPrice.status, "ambiguous");

  // Full normalizeProductExtractionResponse replay of live extraction 7acedf6e.
  const normalized = normalizeProductExtractionResponse(
    JSON.stringify({
      nonProductMessageIds: [],
      products: [
        {
          sourceMessageIds: ["1"],
          data: {
            name: "اله تمارين رياضيه متعدده الاستخدام",
            sku: null,
            aliases: ["اله تمارين رياضيه"],
            description: "قل وداعا لتلك السعرات الحرارية الزائدة",
            price: "1500",
            currency: null,
            availability: null,
            features: [],
            specifications: [],
            accessories: [],
          },
          evidence: {
            name: "اله تمارين رياضيه متعدده الاستخدام",
            sku: null,
            aliases: "اله تمارين رياضيه",
            description: "قل وداعا لتلك السعرات الحرارية الزائدة",
            price: "1500",
            currency: "ريال",
            availability: null,
          },
          confidence: {
            name: 0.95,
            sku: 1,
            aliases: 0.9,
            description: 0.95,
            price: 0.95,
            currency: 0.9,
            availability: 1,
          },
        },
      ],
    }),
    [{ id: "1", groupId: "g1", text: sourceText }],
    { workspaceCountry: "YE" },
  );
  assert.equal(normalized.candidates[0].data.price, "1500");
  assert.equal(normalized.candidates[0].data.currency, "YER");
  assert.equal(normalized.candidates[0].data.priceStatus, "confirmed");

  // Quantity vs price isolation: «كميه 700 حبه من 700 ريال» resolves 700 ريال cleanly.
  const qtyText = "فساتين بناتي محلي بيبي وصغير \nكميه 700 حبه من 700 ريال";
  const qtyResolved = resolveExtractedPrice({
    claimed: "700",
    evidenceQuote: "700",
    currencyQuote: "ريال",
    sourceText: qtyText,
  });
  assert.equal(qtyResolved.price, "700");
  assert.equal(qtyResolved.status, "confirmed");
});
