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
  assert.equal(candidate.data.description, null);
  assert.equal(candidate.evidence.description, null);
  assert.equal(candidate.confidence.description, 0);
  assert.equal(candidate.complete, false);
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
