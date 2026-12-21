import assert from "node:assert/strict";
import test from "node:test";
import {
  generatedProductSku,
  isCompleteProductExtraction,
  normalizeProductExtractionResponse,
  productExtractionSourceKey,
} from "./product-extraction.ts";

const source = {
  id: "message-1",
  groupId: "group-1",
  messageTimestamp: "2026-10-30T10:00:00.000Z",
  replyToMessageId: null,
  text: "حقيبة سفر كبيرة، السعر ١٢٥ ريال سعودي، متوفرة الآن",
};

function extraction(overrides = {}) {
  return {
    nonProductMessageIds: [],
    products: [
      {
        sourceMessageIds: [source.id],
        data: {
          name: "حقيبة سفر كبيرة",
          sku: null,
          aliases: [],
          description: "حقيبة سفر كبيرة",
          price: "125",
          currency: "SAR",
          availability: "in_stock",
          ...overrides.data,
        },
        evidence: {
          name: "حقيبة سفر كبيرة",
          aliases: null,
          description: "حقيبة سفر كبيرة",
          price: "١٢٥ ريال",
          currency: "ريال سعودي",
          availability: "متوفرة الآن",
          ...overrides.evidence,
        },
        confidence: {
          name: 0.96,
          aliases: 0,
          description: 0.9,
          price: 0.95,
          currency: 0.93,
          availability: 0.9,
          ...overrides.confidence,
        },
      },
    ],
  };
}

test("accepts a complete candidate only when every required field is grounded", () => {
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(JSON.stringify(extraction()), [
    source,
  ]);
  assert.equal(candidate.data.sku, null);
  assert.equal(candidate.evidence.sku, null);
  assert.equal(candidate.data.price, "125");
  assert.equal(candidate.data.currency, "SAR");
  assert.equal(candidate.complete, true);
  assert.equal(isCompleteProductExtraction(candidate), true);
});

test("does not accept a price that only matches part of a longer amount", () => {
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(
    JSON.stringify(
      extraction({
        data: { price: "25" },
        evidence: { price: "١٢٥ ريال سعودي" },
      }),
    ),
    [source],
  );

  assert.equal(candidate.data.price, null);
  assert.equal(candidate.complete, false);
});

test("does not accept a currency that conflicts with explicit source evidence", () => {
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(
    JSON.stringify(
      extraction({
        data: { currency: "USD" },
        evidence: { currency: "ريال سعودي" },
      }),
    ),
    [source],
  );

  assert.equal(candidate.data.currency, null);
  assert.equal(candidate.complete, false);
});

test("keeps an ambiguous bare riyal currency for review", () => {
  const ambiguousSource = {
    ...source,
    text: source.text.replace("ريال سعودي", "ريال"),
  };
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(
    JSON.stringify(extraction({ evidence: { currency: "ريال" } })),
    [ambiguousSource],
  );

  assert.equal(candidate.data.currency, null);
  assert.equal(candidate.complete, false);
});

test("keeps repeated amounts with different currencies for review", () => {
  const conflictingCurrencySource = {
    ...source,
    text: `${source.text} أو ١٢٥ دولار أمريكي`,
  };
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(JSON.stringify(extraction()), [
    conflictingCurrencySource,
  ]);

  // The number itself is not in doubt — the same ١٢٥ is offered in two
  // currencies — so it is kept. What cannot be settled is which currency, and
  // that is what keeps the row in review instead of becoming a draft.
  assert.equal(candidate.data.price, "125");
  assert.equal(candidate.data.priceStatus, "confirmed");
  assert.equal(candidate.data.currency, null);
  assert.equal(candidate.complete, false);
});

// The three cases below were copied from the live workspace's own messages,
// which is how the gap was found: 0 of 57 suggestions carried a currency, and
// `resolveCurrencyFromEvidence` never saw a phrase wide enough to contain
// «ريال يمني» — it was handed only the word the model quoted, if any.
test("resolves a currency written next to the number when the model quoted only digits", () => {
  const heater = {
    ...source,
    text: "دفاية الجذارة الرقمية (400–800 واط) بشاشة لمس — بسعر 2500 ريال يمني",
  };
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(
    JSON.stringify({
      nonProductMessageIds: [],
      products: [
        {
          sourceMessageIds: [heater.id],
          data: {
            name: "دفاية الجذارة الرقمية",
            sku: null,
            aliases: [],
            description: "دفاية الجذارة الرقمية",
            price: "2500",
            currency: null,
            availability: "in_stock",
          },
          evidence: {
            name: "دفاية الجذارة الرقمية",
            aliases: null,
            description: "دفاية الجذارة الرقمية",
            // The model quoted the amount and nothing else — which used to mean
            // no currency, whatever the merchant wrote beside the number.
            price: "2500",
            currency: null,
            availability: "سعر",
          },
          confidence: {
            name: 0.96,
            aliases: 0,
            description: 0.9,
            price: 0.95,
            currency: 0,
            availability: 0.9,
          },
        },
      ],
    }),
    [heater],
  );

  assert.equal(candidate.data.price, "2500");
  assert.equal(candidate.data.currency, "YER");
  // The words beside the number are the evidence, so the card can say where the
  // unit came from; the confidence stays 0 because the model never claimed it,
  // which is also why this cannot become a draft without a person.
  assert.equal(candidate.evidence.currency, "ريال يمني");
  assert.equal(candidate.confidence.currency, 0);
  assert.equal(candidate.complete, false);
});

test("never reads a currency across another number in the same sentence", () => {
  // The live XL offer: «بـ 3,000 او 21 ريال سعودي». The rial belongs to the 21,
  // not to the 3,000 — an adjacency rule that ignored the second number would
  // have stamped a Saudi currency on a Yemeni amount.
  const sizes = {
    ...source,
    text: [
      "كبير (XL): 34×24 سم — بـ 3,000 او 21 ريال سعودي",
      "وسط (L): 30×20 سم — بـ 2500 او 18 ريال سعودي",
      "صغير (M): 24×15 سم — بـ 2000 او 14 ريال سعودي",
    ].join("\\n"),
  };
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(
    JSON.stringify({
      nonProductMessageIds: [],
      products: [
        {
          sourceMessageIds: [sizes.id],
          data: {
            name: "ألواح التقطيع ستيل",
            sku: null,
            aliases: [],
            description: "ألواح التقطيع ستيل",
            price: "3000",
            currency: null,
            availability: null,
          },
          evidence: {
            name: "كبير (XL)",
            aliases: null,
            description: "ألواح التقطيع ستيل",
            price: "3,000",
            currency: null,
            availability: null,
          },
          confidence: {
            name: 0.9,
            aliases: 0,
            description: 0.9,
            price: 0.9,
            currency: 0,
            availability: 0,
          },
        },
      ],
    }),
    [sizes],
  );

  assert.equal(candidate.data.price, "3000");
  assert.equal(candidate.data.priceStatus, "ambiguous");
  assert.equal(candidate.data.currency, null);
  assert.equal(candidate.complete, false);
});

test("keeps a currency word inside one message, not one borrowed from its neighbour", () => {
  // A bundle is joined into one text before it is read, so the line a number is
  // written on is the only context it has.
  const bundle = {
    ...source,
    text: "دفاية الجذارة الرقمية — بسعر 2500\nمتوفرة الآن بالريال السعودي",
  };
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(
    JSON.stringify({
      nonProductMessageIds: [],
      products: [
        {
          sourceMessageIds: [bundle.id],
          data: {
            name: "دفاية الجذارة الرقمية",
            sku: null,
            aliases: [],
            description: "دفاية الجذارة الرقمية",
            price: "2500",
            currency: null,
            availability: "in_stock",
          },
          evidence: {
            name: "دفاية الجذارة الرقمية",
            aliases: null,
            description: "دفاية الجذارة الرقمية",
            price: "2500",
            currency: null,
            availability: "متوفرة الآن",
          },
          confidence: {
            name: 0.96,
            aliases: 0,
            description: 0.9,
            price: 0.95,
            currency: 0,
            availability: 0.9,
          },
        },
      ],
    }),
    [bundle],
  );

  assert.equal(candidate.data.price, "2500");
  assert.equal(candidate.data.currency, null);
});

test("generates a stable SKU from source message IDs", () => {
  const sku = generatedProductSku(["message-1", "message-2"]);
  assert.match(sku, /^MF-[A-F0-9]{16}$/);
  assert.equal(sku, generatedProductSku(["message-2", "message-1"]));
  assert.notEqual(
    generatedProductSku(["facebook:post-1"]),
    generatedProductSku(["instagram:post-1"]),
  );
  assert.notEqual(
    generatedProductSku(["facebook:post-1"]),
    generatedProductSku(["facebook:post-2"]),
  );
});

test("parses fenced JSON and numeric prices when the source has one grounded price", () => {
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(
    `\`\`\`json\n${JSON.stringify(
      extraction({
        data: { price: 125 },
      }),
    )}\n\`\`\``,
    [source],
  );
  assert.equal(candidate.data.price, "125");
  assert.equal(candidate.complete, true);
});

test("does not keep model-invented names, descriptions, or prices", () => {
  const payload = extraction({
    data: {
      name: "منتج غير موجود في الإعلان",
      description: "وصف مختلق",
      price: "999",
    },
    evidence: {
      name: "حقيبة سفر كبيرة",
      description: "حقيبة سفر كبيرة",
      price: "١٢٥ ريال",
    },
  });
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(JSON.stringify(payload), [source]);
  assert.equal(candidate.data.name, null);
  assert.equal(candidate.data.description, "حقيبة سفر كبيرة");
  assert.equal(candidate.data.price, null);
  assert.equal(candidate.complete, false);
});

test("reports several advertised prices as an ambiguity without losing the number", () => {
  const multiPriceSource = {
    ...source,
    text: `${source.text} فقط ب 17500 ريال وبالسعودي 125`,
  };
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(
    JSON.stringify(
      extraction({
        data: { price: "17500" },
        evidence: { price: "17500 ريال" },
      }),
    ),
    [multiPriceSource],
  );
  // Two prices in one source used to null the field, which looked exactly like
  // «the merchant never wrote a price». The claimed value is kept so the review
  // card can show it, and the ambiguity is what keeps it out of the catalog.
  assert.equal(candidate.data.price, "17500");
  assert.equal(candidate.data.priceStatus, "ambiguous");
  assert.equal(candidate.complete, false);
});

test("parses a price written with a thousands word instead of dropping it", () => {
  const scaledSource = { ...source, text: "حقيبة سعرها 25 الف" };
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(
    JSON.stringify(
      extraction({
        data: { price: "25000" },
        evidence: { price: "25 الف" },
      }),
    ),
    [scaledSource],
  );
  assert.equal(candidate.data.price, "25000");
  assert.equal(candidate.data.priceStatus, "confirmed");
});

test("keeps a number that is written but not quoted as a lead, not as a value", () => {
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(
    JSON.stringify(
      extraction({
        data: { price: "4550" },
        evidence: { price: "السعر" },
      }),
    ),
    [{ ...source, text: "ساعة NAVIFORCE 4550" }],
  );
  assert.equal(candidate.data.price, "4550");
  assert.equal(candidate.data.priceStatus, "unquoted");
  assert.equal(candidate.complete, false);
});

test("drops a price that appears nowhere in the source", () => {
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(
    JSON.stringify(
      extraction({
        data: { price: "999999" },
        evidence: { price: "١٢٥ ريال" },
      }),
    ),
    [source],
  );
  assert.equal(candidate.data.price, null);
  assert.equal(candidate.data.priceStatus, "missing");
});

test("keeps the structured facts of an offer with the quote that proves them", () => {
  const factSource = {
    ...source,
    text: "حقيبة سفر كبيرة مزودة بعجلة معدنية، الوزن 8 كجم، تأتي مع قفل",
  };
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(
    JSON.stringify(
      extraction({
        data: {
          name: "حقيبة سفر كبيرة",
          features: [
            { value: "عجلة معدنية", evidence: "مزودة بعجلة معدنية" },
            { value: "مقاومة للماء", evidence: "ليست في النص" },
          ],
          specifications: [{ value: "الوزن 8 كجم", evidence: "الوزن 8 كجم" }],
          accessories: [{ value: "قفل", evidence: "تاتي مع قفل" }],
        },
      }),
    ),
    [factSource],
  );
  assert.deepEqual(
    candidate.facts.features.map((fact) => fact.value),
    ["عجلة معدنية"],
  );
  assert.equal(candidate.facts.features[0].verified, true);
  assert.deepEqual(
    candidate.facts.specifications.map((fact) => fact.value),
    ["الوزن 8 كجم"],
  );
  assert.deepEqual(
    candidate.facts.accessories.map((fact) => fact.value),
    ["قفل"],
  );
});

test("generates relevant aliases from the product name without accepting unrelated names", () => {
  const payload = extraction({
    data: { aliases: ["شنطة السفر", "سيارة فاخرة"] },
    evidence: { aliases: "حقيبة سفر كبيرة" },
    confidence: { aliases: 0.93 },
  });
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(JSON.stringify(payload), [source]);
  assert.deepEqual(candidate.data.aliases, ["شنطة السفر"]);
});

test("preserves an explicitly sourced SKU instead of generating one", () => {
  const skuSource = {
    ...source,
    text: `${source.text} رقم المنتج BAG-125`,
  };
  const payload = extraction({
    data: { sku: "BAG-125" },
    evidence: { sku: "رقم المنتج BAG-125" },
    confidence: { sku: 0.95 },
  });
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(JSON.stringify(payload), [skuSource]);
  assert.equal(candidate.data.sku, "BAG-125");
});

test("normalizes Arabic-Indic price digits and refuses unsupported evidence", () => {
  const payload = extraction({
    data: { price: "١٢٥" },
    evidence: { description: "حقيبة بمواصفات فاخرة لا توجد في الرسالة" },
  });
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(JSON.stringify(payload), [source]);
  assert.equal(candidate.data.price, "125");
  // The invented whole-ad quote is still refused as evidence (and keeps the
  // candidate incomplete), but the description's own verbatim sentence is
  // now grounded against the source directly instead of being discarded
  // together with the failed quote.
  assert.equal(candidate.data.description, "حقيبة سفر كبيرة");
  assert.equal(candidate.evidence.description, null);
  assert.equal(candidate.confidence.description, 0);
  assert.equal(candidate.complete, false);
});

const descriptiveAd = [
  "جهاز عرض ضوء المجرة يجمع بين عرض نجمي ومصباح ليلي.",
  "السعر 4750 ريال.",
  "يحتوي على مكبر صوت بلوتوث مدمج.",
  "للطلب واتساب 7701234567",
].join("\n");
const descriptiveSource = { ...source, id: "ad-1", text: descriptiveAd };

function adPayload(dataOverrides = {}, evidenceOverrides = {}) {
  return {
    nonProductMessageIds: [],
    products: [
      {
        sourceMessageIds: ["ad-1"],
        data: {
          name: "جهاز عرض ضوء المجرة",
          sku: null,
          aliases: [],
          description: null,
          price: "4750",
          currency: "ريال",
          availability: null,
          ...dataOverrides,
        },
        evidence: {
          name: "جهاز عرض ضوء المجرة",
          aliases: null,
          description: null,
          price: "السعر 4750 ريال.",
          currency: "ريال",
          availability: null,
          ...evidenceOverrides,
        },
        confidence: {
          name: 0.95,
          aliases: 0,
          description: 0.8,
          price: 0.95,
          currency: 0.8,
          availability: 0,
        },
      },
    ],
  };
}

test("a grounded description survives a summarised whole-ad quote", () => {
  const payload = adPayload(
    {
      description:
        "جهاز عرض ضوء المجرة يجمع بين عرض نجمي ومصباح ليلي. يحتوي على مكبر صوت بلوتوث مدمج.",
    },
    // The model summarised instead of quoting the offer verbatim, so this
    // evidence quote is refused — the description's own sentences are still
    // checked against the source and stand on their own.
    { description: "جهاز عرض نجمي مع مكبر بلوتوث، 4750 ريال" },
  );
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(JSON.stringify(payload), [
    descriptiveSource,
  ]);
  assert.equal(
    candidate.data.description,
    "جهاز عرض ضوء المجرة يجمع بين عرض نجمي ومصباح ليلي. يحتوي على مكبر صوت بلوتوث مدمج.",
  );
  assert.equal(candidate.evidence.description, null);
  assert.equal(candidate.complete, false);
});

test("a paraphrased description falls back to the merchant's own sentences", () => {
  const payload = adPayload(
    { description: "جهاز مذهل يعرض النجوم ويحتوي على مكبر صوت رائع" },
    { description: descriptiveAd },
  );
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(JSON.stringify(payload), [
    descriptiveSource,
  ]);
  // Every model sentence was rewritten, so the deterministic fallback
  // supplies the source sentences minus the price and contact lines.
  assert.match(candidate.data.description, /عرض نجمي ومصباح ليلي/);
  assert.match(candidate.data.description, /مكبر صوت بلوتوث مدمج/);
  assert.doesNotMatch(candidate.data.description, /4750|7701234567/);
  assert.equal(candidate.data.originalDescription, descriptiveAd);
});

test("the deterministic fallback also covers a missing model description", () => {
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(JSON.stringify(adPayload()), [
    descriptiveSource,
  ]);
  assert.match(candidate.data.description, /مكبر صوت بلوتوث مدمج/);
  assert.doesNotMatch(candidate.data.description, /4750|7701234567/);
  assert.equal(candidate.data.originalDescription, descriptiveAd);
});

test("the fallback never borrows sentences across products sharing a message", () => {
  const sharedText = [
    "حقيبة سفر كبيرة بجيوب متعددة.",
    "السعر ١٢٥ ريال.",
    "معطف صوف فاخر.",
    "السعر ٣٠٠ ريال.",
  ].join("\n");
  const sharedSource = { ...source, id: "shared-1", text: sharedText };
  const payload = extraction({
    data: { description: null, availability: "in_stock" },
    evidence: { description: null },
  });
  payload.products[0].sourceMessageIds = ["shared-1"];
  const second = {
    ...payload.products[0],
    data: {
      name: "معطف صوف",
      sku: null,
      aliases: [],
      description: null,
      price: null,
      currency: null,
      availability: null,
    },
    evidence: {
      name: "معطف صوف",
      aliases: null,
      description: null,
      price: null,
      currency: null,
      availability: null,
    },
    evidence_spans: {},
  };
  const start = sharedText.indexOf("معطف صوف");
  second.evidence_spans = {
    name: {
      source_id: "shared-1",
      start,
      end: start + "معطف صوف".length,
    },
  };
  payload.products.push(second);
  const { candidates } = normalizeProductExtractionResponse(
    JSON.stringify(payload),
    [sharedSource],
  );
  assert.equal(candidates.length, 2);
  // Without the sole-claimant gate both would inherit each other's sentences.
  assert.equal(candidates[0].data.description, null);
  assert.equal(candidates[1].data.description, null);
});

test("the fallback does not resurrect a ghost candidate with no other signal", () => {
  const payload = adPayload(
    { name: "منتج وهمي لا وجود له", price: "999", description: null },
    {
      name: "نص مختلق تماماً",
      price: "٩٩٩ ريال",
      description: null,
    },
  );
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(JSON.stringify(payload), [
    descriptiveSource,
  ]);
  assert.equal(candidate.classification, "not_product");
  assert.equal(candidate.data.description, null);
});

test("marks missing or low-confidence fields for review", () => {
  const payload = extraction({
    data: { availability: null },
    confidence: { price: 0.7 },
  });
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(JSON.stringify(payload), [source]);
  assert.equal(candidate.complete, false);
});

test("classifies every non-product message for recall review", () => {
  const { candidates } = normalizeProductExtractionResponse(
    JSON.stringify({ products: [], nonProductMessageIds: [source.id] }),
    [source],
  );
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].classification, "not_product");
  assert.equal(candidates[0].sourceMessageIds[0], source.id);
  assert.equal(candidates[0].data.name, null);
});

test("rejects unknown sources and shared sources without evidence spans", () => {
  const unknownSource = extraction();
  unknownSource.products[0].sourceMessageIds = ["not-imported"];
  assert.throws(
    () =>
      normalizeProductExtractionResponse(JSON.stringify(unknownSource), [
        source,
      ]),
    /PRODUCT_EXTRACTION_INVALID_SOURCE_GROUPING/,
  );

  const duplicateSource = extraction();
  duplicateSource.products.push({
    ...duplicateSource.products[0],
    data: { ...duplicateSource.products[0].data },
  });
  assert.throws(
    () =>
      normalizeProductExtractionResponse(JSON.stringify(duplicateSource), [
        source,
      ]),
    /PRODUCT_EXTRACTION_SHARED_SOURCE_NEEDS_EVIDENCE/,
  );

  const extended = { ...source, text: `${source.text}، معطف صوف` };
  const second = duplicateSource.products[1];
  second.data = {
    ...second.data,
    name: "معطف صوف",
    description: null,
    price: null,
    currency: null,
    availability: null,
  };
  second.evidence = {
    ...second.evidence,
    name: "معطف صوف",
    description: null,
    price: null,
    currency: null,
    availability: null,
  };
  const start = extended.text.indexOf("معطف صوف");
  second.evidence_spans = {
    name: { source_id: source.id, start, end: start + "معطف صوف".length },
  };
  const shared = normalizeProductExtractionResponse(
    JSON.stringify(duplicateSource),
    [extended],
  );
  assert.equal(shared.candidates.length, 2);
  assert.deepEqual(shared.candidates[1].evidenceSpans.name, {
    sourceId: source.id,
    start,
    end: start + "معطف صوف".length,
  });
});

test("rejects omitted messages and cross-group product clusters", () => {
  assert.throws(
    () =>
      normalizeProductExtractionResponse(
        JSON.stringify({ products: [], nonProductMessageIds: [] }),
        [source],
      ),
    /PRODUCT_EXTRACTION_INCOMPLETE_SOURCE_CLASSIFICATION/,
  );
  const otherGroup = { ...source, id: "message-2", groupId: "group-2" };
  const crossGroup = extraction();
  crossGroup.products[0].sourceMessageIds.push(otherGroup.id);
  assert.throws(
    () =>
      normalizeProductExtractionResponse(JSON.stringify(crossGroup), [
        source,
        otherGroup,
      ]),
    /PRODUCT_EXTRACTION_CROSS_GROUP_CANDIDATE/,
  );
});

test("uses a stable, order-independent source key", () => {
  assert.equal(
    productExtractionSourceKey(["message-1", "message-2"]),
    productExtractionSourceKey(["message-2", "message-1"]),
  );
});

test("contradictory availability cannot become a quick-approvable extracted value", async () => {
  const { productReviewReasons, canQuickApproveProductSuggestion } =
    await import("./product-extraction-review.ts");
  const input = {
    ...source,
    text: "حقيبة سفر كبيرة، السعر ١٢٥ ريال سعودي، غير متوفرة",
  };
  const payload = extraction({ evidence: { availability: "غير متوفرة" } });
  const [candidate] = normalizeProductExtractionResponse(
    JSON.stringify(payload),
    [input],
  ).candidates;
  assert.equal(candidate.data.availability, null);
  const review = {
    classification: "product",
    status: "review",
    extractedData: candidate.data,
    sourceMediaPreviewsComplete: true,
  };
  assert.ok(
    productReviewReasons(review).some(
      (reason) => reason.code === "missing_availability",
    ),
  );
  assert.equal(canQuickApproveProductSuggestion(review), false);
});

test("size prices must be tied to the right size in a single quote", () => {
  const input = {
    ...source,
    text: "حقيبة سفر كبيرة 6 فتحات بسعر 9000 ريال يمني و8 فتحات بسعر 10500 ريال يمني",
  };
  const payload = extraction({
    data: {
      price: null,
      currency: "YER",
      availability: null,
      variants: [
        {
          label: "6 فتحات",
          price: "10500",
          evidence: "8 فتحات بسعر 10500 ريال يمني",
        },
        {
          label: "8 فتحات",
          price: "9000",
          evidence: "6 فتحات بسعر 9000 ريال يمني",
        },
      ],
    },
    evidence: { price: null, currency: "ريال يمني", availability: null },
  });
  const [candidate] = normalizeProductExtractionResponse(
    JSON.stringify(payload),
    [input],
  ).candidates;
  assert.equal(candidate.data.variants, undefined);
  assert.equal(candidate.data.unverifiedVariants, true);
});

test("shared-source spans must match quoted evidence, not just valid-looking offsets", () => {
  const payload = extraction();
  const second = structuredClone(payload.products[0]);
  payload.products.push(second);
  for (const span of [
    { start: 0, end: 4 },
    { start: 500, end: 501 },
    { start: 0, end: 15 },
  ]) {
    second.evidence_spans = {
      [span.end === 15 ? "name" : "price"]: { source_id: source.id, ...span },
    };
    assert.throws(
      () =>
        normalizeProductExtractionResponse(JSON.stringify(payload), [source]),
      /SHARED_SOURCE_NEEDS_EVIDENCE/,
    );
  }
});

test("image transcription only grounds candidates citing that image's source", () => {
  const sources = [
    { ...source, id: "a", text: "" },
    { ...source, id: "b", text: "" },
  ];
  const payload = extraction({
    data: {
      name: "Blue coat",
      description: null,
      price: null,
      currency: null,
      availability: null,
    },
    evidence: {
      name: "Blue coat",
      description: null,
      price: null,
      currency: null,
      availability: null,
    },
  });
  payload.products[0].sourceMessageIds = ["a"];
  payload.nonProductMessageIds = ["b"];
  payload.visibleTextByImage = [
    { image: 1, text: "Red shoe" },
    { image: 2, text: "Blue coat" },
  ];
  const [candidate] = normalizeProductExtractionResponse(
    JSON.stringify(payload),
    sources,
    { imageSourceIds: ["a", "b"] },
  ).candidates;
  assert.equal(candidate.classification, "not_product");
  payload.visibleTextByImage[0].text = "Blue coat";
  assert.equal(
    normalizeProductExtractionResponse(JSON.stringify(payload), sources, {
      imageSourceIds: ["a", "b"],
    }).candidates[0].data.name,
    "Blue coat",
  );
});

test("image indexes distinguish multiple attachments on one message", () => {
  const photoMessage = { ...source, id: "photo", text: "" };
  const payload = extraction({
    data: {
      name: "Blue coat",
      description: null,
      price: null,
      currency: null,
      availability: null,
    },
    evidence: {
      name: "Blue coat",
      description: null,
      price: null,
      currency: null,
      availability: null,
    },
  });
  payload.products[0].sourceMessageIds = ["photo"];
  payload.products[0].imageIndexes = [1];
  payload.visibleTextByImage = [
    { image: 1, text: "Red shoe" },
    { image: 2, text: "Blue coat" },
  ];
  const context = { imageSourceIds: ["photo", "photo"] };
  assert.equal(
    normalizeProductExtractionResponse(
      JSON.stringify(payload),
      [photoMessage],
      context,
    ).candidates[0].classification,
    "not_product",
  );
  payload.products[0].imageIndexes = [2];
  const [matched] = normalizeProductExtractionResponse(
    JSON.stringify(payload),
    [photoMessage],
    context,
  ).candidates;
  assert.equal(matched.data.name, "Blue coat");
  assert.deepEqual(matched.imageIndexes, [2]);
  payload.products[0].imageIndexes = [3];
  assert.throws(
    () =>
      normalizeProductExtractionResponse(
        JSON.stringify(payload),
        [photoMessage],
        context,
      ),
    /IMAGE_SOURCE_MISMATCH/,
  );
});

test("regional prices preserve separate labels, evidence and currencies without inferring an unnamed region", async () => {
  const { resolveExtractedPrice } = await import("./product-price-parsing.ts");
  const check = (sourceText, claimed) =>
    resolveExtractedPrice({ claimed, sourceText, evidenceQuote: sourceText });
  const result = check("السعر ٥٠٠٠\n١٥٠٠٠ جنوبي\n٣٧ ريال سعودي", 5000);
  assert.equal(result.status, "ambiguous");
  assert.deepEqual(
    result.options.map((o) => [o.price, o.currency, o.label, o.sourceLine]),
    [
      ["5000", null, undefined, 1],
      ["15000", null, "جنوبي", 2],
      ["37", "SAR", undefined, 3],
    ],
  );
  assert.deepEqual(
    check(
      "السعر فقط 5000 بدون علبة، مع العلبة ب5500\nالسعر بالسعودي بدون علبه35.7",
      5000,
    ).options.map((o) => [o.price, o.currency]),
    [
      ["5000", null],
      ["5500", null],
      ["35.7", "SAR"],
    ],
  );
  assert.deepEqual(
    check(
      "السعر: 9 أشهر إلى سنتين\nالعملة القديمة: 750\nالعمله الجديد:2.250\nبالريال السعودي: 5.5 ريال",
      750,
    ).options.map((o) => o.price),
    ["750", "2250", "5.5"],
  );
  assert.equal(
    check("السعر 3750 ريال فقط\nالسعر للجنوب 11250 فقط", 3750).status,
    "ambiguous",
  );
  assert.deepEqual(
    check("اللون أحمر: 3000\nمقاس XL: 4000", null).options.map((o) => o.label),
    ["اللون أحمر", "مقاس XL"],
  );
  assert.deepEqual(
    check("125 ر.ي أو 125 ر.س", 125).options.map((o) => o.currency),
    ["YER", "SAR"],
  );
  for (const text of [
    "السعر 1200W",
    "السعر 1000 مل",
    "السعر 20 حبة",
    "قديم 2025 وجديد 2026",
  ]) {
    assert.equal(check(text, null).options, undefined, text);
  }
  for (const [text, labels] of [
    ["القديم ٥٥٠٠ والجديد ١٦٠٠٠", ["القديم", "الجديد"]],
    ["سعر صنعاء ٥٥٠٠ عدن ١٦٠٠٠", ["صنعاء", "عدن"]],
    ["السعر قبل 5500 بعد 16000", ["قبل", "بعد"]],
  ]) {
    const quote = check(text, 5500);
    assert.equal(quote.status, "ambiguous", text);
    assert.deepEqual(
      quote.options.map((o) => [o.price, o.label, o.currency]),
      [
        ["5500", labels[0], null],
        ["16000", labels[1], null],
      ],
    );
  }
  assert.equal(
    resolveExtractedPrice({
      sourceText: "موديل 777",
      evidenceQuote: "987654 ريال",
      claimed: 987654,
    }).price,
    null,
  );
});

test("H3: deduplicates valid imageIndexes, auto-attaches only textless same-group unassigned photos, and rejects invalid indexes", () => {
  const textMsg = { ...source, id: "t1", groupId: "g1" };
  const photo1 = { ...source, id: "p1", groupId: "g1", text: "" };
  const photoWithCaption = {
    ...source,
    id: "p2",
    groupId: "g1",
    text: "منتج آخر منفصل",
  };
  const photoOtherGroup = { ...source, id: "p3", groupId: "g2", text: "" };

  // 1. Duplicate valid image index [1, 1] is deduplicated, and textless p1 is auto-attached
  // even if the model placed p1 inside nonProductMessageIds.
  const okPayload = extraction();
  okPayload.products[0].sourceMessageIds = ["t1"];
  okPayload.products[0].imageIndexes = [1, 1];
  okPayload.nonProductMessageIds = ["p1"];
  const okRes = normalizeProductExtractionResponse(
    JSON.stringify(okPayload),
    [textMsg, photo1],
    { imageSourceIds: ["p1"] },
  );
  assert.equal(okRes.candidates.length, 1);
  assert.deepEqual(okRes.candidates[0].imageIndexes, [1]);
  assert.deepEqual(okRes.candidates[0].sourceMessageIds, ["t1", "p1"]);

  // 2. Out-of-range, non-integer, and non-array imageIndexes are rejected.
  for (const bad of [[0], [2], [1.5], ["1"], "1"]) {
    const p = extraction();
    p.products[0].sourceMessageIds = ["t1", "p1"];
    p.products[0].imageIndexes = bad;
    assert.throws(
      () =>
        normalizeProductExtractionResponse(
          JSON.stringify(p),
          [textMsg, photo1],
          { imageSourceIds: ["p1"] },
        ),
      /PRODUCT_EXTRACTION_IMAGE_SOURCE_MISMATCH/,
    );
  }

  // 3. Caption-bearing photo is NOT auto-attached.
  const capPayload = extraction();
  capPayload.products[0].sourceMessageIds = ["t1"];
  capPayload.products[0].imageIndexes = [1];
  capPayload.nonProductMessageIds = ["p2"];
  assert.throws(
    () =>
      normalizeProductExtractionResponse(
        JSON.stringify(capPayload),
        [textMsg, photoWithCaption],
        { imageSourceIds: ["p2"] },
      ),
    /PRODUCT_EXTRACTION_IMAGE_SOURCE_MISMATCH/,
  );

  // 4. Cross-group photo is NOT auto-attached.
  const crossPayload = extraction();
  crossPayload.products[0].sourceMessageIds = ["t1"];
  crossPayload.products[0].imageIndexes = [1];
  crossPayload.nonProductMessageIds = ["p3"];
  assert.throws(
    () =>
      normalizeProductExtractionResponse(
        JSON.stringify(crossPayload),
        [textMsg, photoOtherGroup],
        { imageSourceIds: ["p3"] },
      ),
    /PRODUCT_EXTRACTION_IMAGE_SOURCE_MISMATCH/,
  );

  // 5. Photo claimed explicitly by a later product is NOT auto-attached to the first.
  const textMsg2 = { ...source, id: "t2", groupId: "g1" };
  const claimedLater = extraction();
  claimedLater.products[0].sourceMessageIds = ["t1"];
  claimedLater.products[0].imageIndexes = [1];
  const second = structuredClone(extraction().products[0]);
  second.sourceMessageIds = ["t2", "p1"];
  second.imageIndexes = [1];
  claimedLater.products.push(second);
  assert.throws(
    () =>
      normalizeProductExtractionResponse(
        JSON.stringify(claimedLater),
        [textMsg, textMsg2, photo1],
        { imageSourceIds: ["p1"] },
      ),
    /PRODUCT_EXTRACTION_IMAGE_SOURCE_MISMATCH/,
  );

  // 6. Photo auto-attached to product 1 cannot also be auto-attached to product 2.
  const sharedPhoto = extraction();
  sharedPhoto.products[0].sourceMessageIds = ["t1"];
  sharedPhoto.products[0].imageIndexes = [1];
  const secondAuto = structuredClone(extraction().products[0]);
  secondAuto.sourceMessageIds = ["t2"];
  secondAuto.imageIndexes = [1];
  sharedPhoto.products.push(secondAuto);
  assert.throws(
    () =>
      normalizeProductExtractionResponse(
        JSON.stringify(sharedPhoto),
        [textMsg, textMsg2, photo1],
        { imageSourceIds: ["p1"] },
      ),
    /PRODUCT_EXTRACTION_IMAGE_SOURCE_MISMATCH/,
  );
});

test("H3: shared-source accepts deterministic non-overlapping identity spans (missing or drifted offsets) and still rejects duplicates", () => {
  const extended = { ...source, text: `${source.text}، معطف صوف فاخر` };
  const makeSecond = () => {
    const second = structuredClone(extraction().products[0]);
    second.data = {
      ...second.data,
      name: "معطف صوف فاخر",
      description: null,
      price: null,
      currency: null,
      availability: null,
    };
    second.evidence = {
      ...second.evidence,
      name: "معطف صوف فاخر",
      description: null,
      price: null,
      currency: null,
      availability: null,
    };
    return second;
  };
  const expectedStart = extended.text.indexOf("معطف صوف فاخر");
  const expectedSpan = {
    sourceId: source.id,
    start: expectedStart,
    end: expectedStart + "معطف صوف فاخر".length,
  };

  // Missing evidence_spans on second product still passes with deterministic span.
  const missingSpan = extraction();
  const s1 = makeSecond();
  delete s1.evidence_spans;
  missingSpan.products.push(s1);
  const res1 = normalizeProductExtractionResponse(JSON.stringify(missingSpan), [
    extended,
  ]);
  assert.equal(res1.candidates.length, 2);
  assert.deepEqual(res1.candidates[1].evidenceSpans.name, expectedSpan);

  // Off-by-two model span on second product is corrected deterministically.
  const driftedSpan = extraction();
  const s2 = makeSecond();
  s2.evidence_spans = {
    name: {
      source_id: source.id,
      start: expectedStart + 2,
      end: expectedStart + "معطف صوف فاخر".length + 2,
    },
  };
  driftedSpan.products.push(s2);
  const res2 = normalizeProductExtractionResponse(JSON.stringify(driftedSpan), [
    extended,
  ]);
  assert.deepEqual(res2.candidates[1].evidenceSpans.name, expectedSpan);

  // Repeating the exact same product with a duplicated price token in the text still fails.
  const dupPriceSource = { ...source, text: `${source.text}، السعر 120` };
  const dupPayload = extraction();
  dupPayload.products.push(structuredClone(dupPayload.products[0]));
  delete dupPayload.products[1].evidence_spans;
  assert.throws(
    () =>
      normalizeProductExtractionResponse(JSON.stringify(dupPayload), [
        dupPriceSource,
      ]),
    /PRODUCT_EXTRACTION_SHARED_SOURCE_NEEDS_EVIDENCE/,
  );

  // Non-literal fabricated evidence quote with no other grounded signal is demoted to not_product.
  const fabricatedOnly = extraction();
  const s3 = makeSecond();
  s3.evidence.name = "منتج غير موجود بالنص";
  delete s3.evidence_spans;
  fabricatedOnly.products.push(s3);
  const demoted = normalizeProductExtractionResponse(
    JSON.stringify(fabricatedOnly),
    [extended],
  );
  assert.equal(demoted.candidates[1].classification, "not_product");

  // Non-literal fabricated name quote paired with a reused price still fails shared-source guard.
  const fabricatedWithPrice = extraction();
  const s4 = makeSecond();
  s4.data.price = fabricatedWithPrice.products[0].data.price;
  s4.evidence.price = fabricatedWithPrice.products[0].evidence.price;
  s4.evidence.name = "منتج غير موجود بالنص";
  delete s4.evidence_spans;
  fabricatedWithPrice.products.push(s4);
  assert.throws(
    () =>
      normalizeProductExtractionResponse(JSON.stringify(fabricatedWithPrice), [
        extended,
      ]),
    /PRODUCT_EXTRACTION_SHARED_SOURCE_NEEDS_EVIDENCE/,
  );
});

test("H3: prepareAlbumFoldedSources retains an empty album container if its id is in visionImageSourceIds", async () => {
  const { prepareAlbumFoldedSources } =
    await import("./whatsapp-album-vision-folding.ts");
  const containerSource = { ...source, id: "alb-container", text: "" };
  const photoSource = { ...source, id: "alb-photo", text: "" };
  const meta = new Map([
    [
      "alb-container",
      {
        id: "alb-container",
        messageType: "albumMessage",
        mediaAvailable: false,
        mediaGroupId: "grp-alb",
        mediaGroupSource: "provider_album_container",
      },
    ],
    [
      "alb-photo",
      {
        id: "alb-photo",
        messageType: "image",
        mediaAvailable: true,
        mediaGroupId: "grp-alb",
        mediaGroupSource: "provider_album_container",
      },
    ],
  ]);

  const withoutVision = prepareAlbumFoldedSources({
    sources: [containerSource, photoSource],
    messageMetaById: meta,
    visionImageSourceIds: ["alb-photo"],
  });
  assert.deepEqual(withoutVision.excludedContainerIds, ["alb-container"]);
  assert.deepEqual(
    withoutVision.aiSources.map((s) => s.id),
    ["alb-photo"],
  );

  const withVisionOnContainer = prepareAlbumFoldedSources({
    sources: [containerSource, photoSource],
    messageMetaById: meta,
    visionImageSourceIds: ["alb-container", "alb-photo"],
  });
  assert.deepEqual(withVisionOnContainer.excludedContainerIds, []);
  assert.deepEqual(
    withVisionOnContainer.aiSources.map((s) => s.id),
    ["alb-container", "alb-photo"],
  );
});

test("H3-1 & H3-2: shared-source blocks duplicate products across repeated quotes and description while allowing independent identity evidence", () => {
  const makeProduct = (id, data, evidence, evidenceSpans) => ({
    sourceMessageIds: [id],
    data: {
      name: null,
      sku: null,
      aliases: [],
      description: null,
      price: null,
      currency: "SAR",
      availability: null,
      ...data,
    },
    evidence: {
      name: null,
      sku: null,
      aliases: null,
      description: null,
      price: null,
      currency: "ريال",
      availability: null,
      ...evidence,
    },
    confidence: {
      name: evidence.name ? 0.92 : 0,
      sku: evidence.sku ? 0.92 : 0,
      aliases: 0,
      description: evidence.description ? 0.9 : 0,
      price: evidence.price ? 0.92 : 0,
      currency: 0.9,
      availability: 0,
    },
    ...(evidenceSpans ? { evidence_spans: evidenceSpans } : {}),
  });

  // 1. Repeated identical name twice in the same message without (and with) evidence_spans.
  const repeatedNameSrc = {
    ...source,
    id: "m-rep-name",
    text: "عرض قميص قطني — خصم على قميص قطني — السعر 120 ريال",
  };
  const shirt = () =>
    makeProduct(
      repeatedNameSrc.id,
      { name: "قميص قطني", price: "120" },
      { name: "قميص قطني", price: "120" },
    );
  assert.throws(
    () =>
      normalizeProductExtractionResponse(
        JSON.stringify({
          products: [shirt(), shirt()],
          nonProductMessageIds: [],
        }),
        [repeatedNameSrc],
      ),
    /PRODUCT_EXTRACTION_SHARED_SOURCE_NEEDS_EVIDENCE/,
  );
  const secondIdx = repeatedNameSrc.text.lastIndexOf("قميص قطني");
  const shirtWithSecondSpan = makeProduct(
    repeatedNameSrc.id,
    { name: "قميص قطني", price: "120" },
    { name: "قميص قطني", price: "120" },
    {
      name: {
        source_id: repeatedNameSrc.id,
        start: secondIdx,
        end: secondIdx + "قميص قطني".length,
      },
    },
  );
  assert.throws(
    () =>
      normalizeProductExtractionResponse(
        JSON.stringify({
          products: [shirt(), shirtWithSecondSpan],
          nonProductMessageIds: [],
        }),
        [repeatedNameSrc],
      ),
    /PRODUCT_EXTRACTION_SHARED_SOURCE_NEEDS_EVIDENCE/,
  );

  // 2. Duplicate product via name -> description (overlapping, repeated phrase, and extra tagline with same name/price).
  const singleSrc = { ...source, id: "m-desc-dup", text: "قميص قطني 120 ريال" };
  assert.throws(
    () =>
      normalizeProductExtractionResponse(
        JSON.stringify({
          products: [
            makeProduct(
              singleSrc.id,
              { name: "قميص قطني", price: "120" },
              { name: "قميص قطني", price: "120" },
            ),
            makeProduct(
              singleSrc.id,
              {
                name: "قميص قطني",
                description: "قميص قطني 120 ريال",
                price: "120",
              },
              {
                name: "قميص قطني",
                description: "قميص قطني 120 ريال",
                price: "120",
              },
            ),
          ],
          nonProductMessageIds: [],
        }),
        [singleSrc],
      ),
    /PRODUCT_EXTRACTION_SHARED_SOURCE_NEEDS_EVIDENCE/,
  );
  assert.throws(
    () =>
      normalizeProductExtractionResponse(
        JSON.stringify({
          products: [
            shirt(),
            makeProduct(
              repeatedNameSrc.id,
              { name: null, description: "قميص قطني", price: "120" },
              { name: null, description: "قميص قطني", price: "120" },
            ),
          ],
          nonProductMessageIds: [],
        }),
        [repeatedNameSrc],
      ),
    /PRODUCT_EXTRACTION_SHARED_SOURCE_NEEDS_EVIDENCE/,
  );
  const taglineSrc = {
    ...source,
    id: "m-tagline",
    text: "قميص قطني 120 ريال — أصلي 100%",
  };
  assert.throws(
    () =>
      normalizeProductExtractionResponse(
        JSON.stringify({
          products: [
            makeProduct(
              taglineSrc.id,
              { name: "قميص قطني", price: "120" },
              { name: "قميص قطني", price: "120" },
            ),
            makeProduct(
              taglineSrc.id,
              { name: "قميص قطني", description: "أصلي 100%", price: "120" },
              { name: "قميص قطني", description: "أصلي 100%", price: "120" },
            ),
          ],
          nonProductMessageIds: [],
        }),
        [taglineSrc],
      ),
    /PRODUCT_EXTRACTION_SHARED_SOURCE_NEEDS_EVIDENCE/,
  );

  // 3. Two distinct products sharing a similar/identical base name with independent evidence (SKU, or distinct description + price, or distinct descriptions on both).
  const skuSrc = {
    ...source,
    id: "m-sku",
    text: "قميص قطني SKU-101 السعر 120 ريال\nقميص قطني SKU-202 السعر 120 ريال",
  };
  const skuRes = normalizeProductExtractionResponse(
    JSON.stringify({
      products: [
        makeProduct(
          skuSrc.id,
          { name: "قميص قطني", sku: "SKU-101", price: "120" },
          { name: "قميص قطني", sku: "SKU-101", price: "120" },
        ),
        makeProduct(
          skuSrc.id,
          { name: "قميص قطني", sku: "SKU-202", price: "120" },
          { name: "قميص قطني", sku: "SKU-202", price: "120" },
        ),
      ],
      nonProductMessageIds: [],
    }),
    [skuSrc],
  );
  assert.equal(skuRes.candidates.length, 2);

  const variantDescSrc = {
    ...source,
    id: "m-var-desc",
    text: "قميص قطني — موديل صيفي 120 ريال\nقميص قطني — موديل شتوي 180 ريال",
  };
  const variantDescRes = normalizeProductExtractionResponse(
    JSON.stringify({
      products: [
        makeProduct(
          variantDescSrc.id,
          { name: "قميص قطني", description: "موديل صيفي", price: "120" },
          { name: "قميص قطني", description: "موديل صيفي", price: "120" },
        ),
        makeProduct(
          variantDescSrc.id,
          { name: "قميص قطني", description: "موديل شتوي", price: "180" },
          { name: "قميص قطني", description: "موديل شتوي", price: "180" },
        ),
      ],
      nonProductMessageIds: [],
    }),
    [variantDescSrc],
  );
  assert.equal(variantDescRes.candidates.length, 2);

  const similarNameSrc = {
    ...source,
    id: "m-similar",
    text: "قميص قطني أزرق 120 ريال\nقميص قطني أحمر 130 ريال",
  };
  const similarNameRes = normalizeProductExtractionResponse(
    JSON.stringify({
      products: [
        makeProduct(
          similarNameSrc.id,
          { name: "قميص قطني أزرق", price: "120" },
          { name: "قميص قطني أزرق", price: "120" },
        ),
        makeProduct(
          similarNameSrc.id,
          { name: "قميص قطني أحمر", price: "130" },
          { name: "قميص قطني أحمر", price: "130" },
        ),
      ],
      nonProductMessageIds: [],
    }),
    [similarNameSrc],
  );
  assert.equal(similarNameRes.candidates.length, 2);

  // 4. Two distinct products in the same message with distinct names and prices.
  const twoDistinctSrc = {
    ...source,
    id: "m-two",
    text: "قميص قطني 120 ريال\nمعطف صوف 250 ريال",
  };
  const twoDistinctRes = normalizeProductExtractionResponse(
    JSON.stringify({
      products: [
        makeProduct(
          twoDistinctSrc.id,
          { name: "قميص قطني", price: "120" },
          { name: "قميص قطني", price: "120" },
        ),
        makeProduct(
          twoDistinctSrc.id,
          { name: "معطف صوف", price: "250" },
          { name: "معطف صوف", price: "250" },
        ),
      ],
      nonProductMessageIds: [],
    }),
    [twoDistinctSrc],
  );
  assert.equal(twoDistinctRes.candidates.length, 2);

  // 5. Repeated price alone (even with explicit model span or discount price) without independent identity fails.
  const priceOnlySrc = {
    ...source,
    id: "m-price-only",
    text: "قميص قطني 150 ريال — بعد الخصم 120 ريال — متوفر 120 ريال",
  };
  const secondPriceIdx = priceOnlySrc.text.indexOf("120");
  assert.throws(
    () =>
      normalizeProductExtractionResponse(
        JSON.stringify({
          products: [
            makeProduct(
              priceOnlySrc.id,
              { name: "قميص قطني", price: "150" },
              { name: "قميص قطني", price: "150" },
            ),
            makeProduct(
              priceOnlySrc.id,
              { name: "قميص قطني", price: "120" },
              { name: "قميص قطني", price: "120" },
              {
                price: {
                  source_id: priceOnlySrc.id,
                  start: secondPriceIdx,
                  end: secondPriceIdx + 3,
                },
              },
            ),
          ],
          nonProductMessageIds: [],
        }),
        [priceOnlySrc],
      ),
    /PRODUCT_EXTRACTION_SHARED_SOURCE_NEEDS_EVIDENCE/,
  );

  // 6. Valid literal quote vs non-literal quote (diacritics mismatch without matching span & fabricated quote).
  const diacriticSrc = {
    ...source,
    id: "m-diacritic",
    text: "قميص قطني 120 ريال\nمِعْطف صوف 250 ريال",
  };
  const literalOk = normalizeProductExtractionResponse(
    JSON.stringify({
      products: [
        makeProduct(
          diacriticSrc.id,
          { name: "قميص قطني", price: "120" },
          { name: "قميص قطني", price: "120" },
        ),
        makeProduct(
          diacriticSrc.id,
          { name: "مِعْطف صوف", price: "250" },
          { name: "مِعْطف صوف", price: "250" },
        ),
      ],
      nonProductMessageIds: [],
    }),
    [diacriticSrc],
  );
  assert.equal(literalOk.candidates.length, 2);
  assert.throws(
    () =>
      normalizeProductExtractionResponse(
        JSON.stringify({
          products: [
            makeProduct(
              diacriticSrc.id,
              { name: "قميص قطني", price: "120" },
              { name: "قميص قطني", price: "120" },
            ),
            makeProduct(
              diacriticSrc.id,
              { name: "معطف صوف", price: "250" },
              { name: "معطف صوف", price: "250" },
            ),
          ],
          nonProductMessageIds: [],
        }),
        [diacriticSrc],
      ),
    /PRODUCT_EXTRACTION_SHARED_SOURCE_NEEDS_EVIDENCE/,
  );

  // 7. Arabic + emoji surrogate-pair offsets (drifted code-point offset corrected to exact UTF-16 slice)
  //    and Arabic orthographic duplicate (أ/ا, ة/ه) rejected.
  const emojiSrc = {
    ...source,
    id: "m-emoji",
    text: "🔥 عرض: قميص قطني 👕 120 ريال\n🧥 جديد: معطف صوف فاخر 250 ريال",
  };
  const coatQuote = "معطف صوف فاخر";
  const emojiRes = normalizeProductExtractionResponse(
    JSON.stringify({
      products: [
        makeProduct(
          emojiSrc.id,
          { name: "قميص قطني", price: "120" },
          { name: "قميص قطني", price: "120" },
        ),
        makeProduct(
          emojiSrc.id,
          { name: coatQuote, price: "250" },
          { name: coatQuote, price: "250" },
          {
            // Simulated off-by-3 offset from counting surrogate pairs as 1 unit.
            name: {
              source_id: emojiSrc.id,
              start: emojiSrc.text.indexOf(coatQuote) - 3,
              end: emojiSrc.text.indexOf(coatQuote) + coatQuote.length - 3,
            },
          },
        ),
      ],
      nonProductMessageIds: [],
    }),
    [emojiSrc],
  );
  assert.equal(emojiRes.candidates.length, 2);
  const coatSpan = emojiRes.candidates[1].evidenceSpans.name;
  assert.equal(emojiSrc.text.slice(coatSpan.start, coatSpan.end), coatQuote);

  const orthoSrc = {
    ...source,
    id: "m-ortho",
    text: "أحذية جلدية 100 ريال — احذيه جلديه 100 ريال",
  };
  assert.throws(
    () =>
      normalizeProductExtractionResponse(
        JSON.stringify({
          products: [
            makeProduct(
              orthoSrc.id,
              { name: "أحذية جلدية", price: "100" },
              { name: "أحذية جلدية", price: "100" },
            ),
            makeProduct(
              orthoSrc.id,
              { name: "احذيه جلديه", price: "100" },
              { name: "احذيه جلديه", price: "100" },
            ),
          ],
          nonProductMessageIds: [],
        }),
        [orthoSrc],
      ),
    /PRODUCT_EXTRACTION_SHARED_SOURCE_NEEDS_EVIDENCE/,
  );
});
