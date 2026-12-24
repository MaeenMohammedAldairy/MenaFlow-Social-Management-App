import assert from "node:assert/strict";
import test from "node:test";

import {
  formatProductPrice,
  productCurrencyLabel,
} from "./product-price-format.ts";
import {
  createdProductIds,
  requestedVariantLabels,
  storedProductVariants,
  variantProductName,
} from "./product-draft-variants.ts";
import {
  canBulkApproveProductSuggestion,
  canQuickApproveProductSuggestion,
  productReviewReasons,
} from "./product-extraction-review.ts";

test("a price is written the way a merchant reads it", () => {
  assert.equal(formatProductPrice("9000", "YER"), "9,000 ريال يمني");
  // What the catalog stores: numeric(12,2).
  assert.equal(formatProductPrice("10500.00", "YER"), "10,500 ريال يمني");
  assert.equal(formatProductPrice(3500, "SAR"), "3,500 ريال سعودي");
  assert.equal(formatProductPrice("25.5", "USD"), "25.5 دولار أمريكي");
  assert.equal(formatProductPrice("٩٠٠٠", "YER"), "9,000 ريال يمني");
});

test("a price without a currency keeps its number, and nothing is invented", () => {
  assert.equal(formatProductPrice("3500", null), "3,500");
  assert.equal(formatProductPrice("3500", ""), "3,500");
  assert.equal(formatProductPrice(null, "YER"), null);
  assert.equal(formatProductPrice("", "YER"), null);
  assert.equal(formatProductPrice(undefined, undefined), null);
  // A currency this table has no name for is shown by its code, never dropped.
  assert.equal(formatProductPrice("10", "xyz"), "10 XYZ");
  assert.equal(productCurrencyLabel(" yer "), "ريال يمني");
  assert.equal(productCurrencyLabel(null), null);
});

test("the sizes of an advertisement are read from its stored variants", () => {
  assert.deepEqual(
    storedProductVariants([
      {
        label: "6 فتحات",
        price: "9000",
        rawPriceText: "9000",
        quote: "ابو 6 خانات ب 9000 رياال",
      },
      { label: "8 فتحات", price: "10500" },
      { label: "6 فتحات", price: "9500" },
      { label: "", price: "1" },
      { label: "10 فتحات", price: null },
      "8 فتحات",
      null,
    ]),
    [
      {
        label: "6 فتحات",
        price: "9000",
        rawPriceText: "9000",
        quote: "ابو 6 خانات ب 9000 رياال",
      },
    ],
  );
  assert.deepEqual(storedProductVariants(undefined), []);
  assert.deepEqual(storedProductVariants({ label: "6 فتحات" }), []);
});

test("a request names the sizes it wants, or none", () => {
  assert.deepEqual(requestedVariantLabels(undefined), []);
  assert.deepEqual(requestedVariantLabels(null), []);
  assert.deepEqual(requestedVariantLabels([]), []);
  assert.deepEqual(
    requestedVariantLabels([" 8 فتحات ", "6 فتحات", "8 فتحات"]),
    ["8 فتحات", "6 فتحات"],
  );
  for (const invalid of [
    "6 فتحات",
    [7],
    [""],
    [null],
    Array(21).fill("x"),
    ["x".repeat(81)],
  ]) {
    assert.equal(requestedVariantLabels(invalid), null);
  }
});

test("a size is written into the product name, once", () => {
  assert.equal(
    variantProductName("دواليب تخزين ملابس الاطفال", "6 فتحات"),
    "دواليب تخزين ملابس الاطفال — 6 فتحات",
  );
  // The merchant's own spacing and letter forms do not make it a second size.
  assert.equal(variantProductName("دولاب 6فتحات", "6 فتحات"), "دولاب 6فتحات");
  assert.equal(variantProductName("دولاب ٦ فتحات", "6 فتحات"), "دولاب ٦ فتحات");
  assert.equal(variantProductName("  ", "6 فتحات"), "");
  assert.equal(variantProductName("دولاب", ""), "دولاب");
  assert.equal(variantProductName(null, "6 فتحات"), "");
});

test("a suggestion remembers every product created from it", () => {
  assert.deepEqual(
    createdProductIds({ createdProductIds: ["a", "b", "", 3] }),
    ["a", "b"],
  );
  assert.deepEqual(createdProductIds({ createdProductIds: "a" }), []);
  assert.deepEqual(createdProductIds(null), []);
});

const kitchen = {
  classification: "product",
  status: "review",
  extractedData: {
    name: "مجموعة أدوات مطبخ من 12 قطعة",
    description: "أدوات مطبخ لسنوات طويلة.",
    category: "أدوات مطبخ",
    price: "3500",
    currency: null,
    availability: null,
    priceStatus: "unquoted",
  },
  senderRole: "merchant",
  mediaState: "not_applicable",
  sourceMediaPreviewsComplete: true,
  sourceMediaCount: 0,
};

const wardrobe = {
  classification: "product",
  status: "review",
  extractedData: {
    name: "دواليب تخزين ملابس الاطفال",
    description: "الدولاب طربال قوي قابل للفك والتركيب.",
    category: "أثاث",
    price: null,
    currency: "YER",
    availability: "in_stock",
    priceStatus: "ambiguous",
    currencyDerivedFromCountry: true,
    variants: [
      { label: "6 فتحات", price: "9000" },
      { label: "8 فتحات", price: "10500" },
    ],
  },
  senderRole: "merchant",
  mediaState: "included",
  sourceMediaPreviewsComplete: true,
  sourceMediaCount: 4,
};

const ready = {
  classification: "product",
  status: "review",
  extractedData: {
    name: "خلاط",
    description: "سرعتان.",
    category: "أجهزة مطبخ",
    price: "250",
    currency: "SAR",
    availability: "in_stock",
    priceStatus: "confirmed",
  },
  senderRole: "merchant",
  mediaState: "included",
  sourceMediaPreviewsComplete: true,
  sourceMediaCount: 2,
};

test("review reasons: each unanswered question is named, not summarised", () => {
  assert.deepEqual(
    productReviewReasons(kitchen).map((item) => [
      item.code,
      item.field,
      item.blocking,
    ]),
    [
      ["price_unquoted", "price", true],
      ["missing_currency", "currency", true],
      ["missing_availability", "availability", true],
    ],
  );
  assert.match(productReviewReasons(kitchen)[0].message, /السعر/);
  assert.match(productReviewReasons(kitchen)[1].message, /عملة/);
  assert.match(productReviewReasons(kitchen)[2].message, /التوفر/);
});

test("review reasons: sizes with their own prices ask for a size", () => {
  const reasons = productReviewReasons(wardrobe);
  assert.deepEqual(
    reasons.map((item) => item.code),
    ["choose_variant", "currency_from_country"],
  );
  assert.equal(reasons[0].field, "variant");
  assert.match(reasons[1].message, /دولة المتجر/);
  // A rial the country settled is not a confirmed currency.
  assert.equal(canQuickApproveProductSuggestion(wardrobe), false);
  assert.equal(canBulkApproveProductSuggestion(wardrobe), false);
});

test("review reasons: nothing left to answer means one tap is enough", () => {
  assert.deepEqual(productReviewReasons(ready), []);
  assert.equal(canQuickApproveProductSuggestion(ready), true);
  assert.equal(canBulkApproveProductSuggestion(ready), true);
  // Bulk approval attaches the source photos; with none there is nothing to
  // bulk-approve, though one tap may still create the draft.
  assert.equal(
    canBulkApproveProductSuggestion({ ...ready, sourceMediaCount: 0 }),
    false,
  );
  assert.equal(
    canQuickApproveProductSuggestion({ ...ready, sourceMediaCount: 0 }),
    true,
  );
});

test("review reasons: a guessed answer is never a quick approval", () => {
  const cases = [
    [
      {
        ...ready,
        extractedData: { ...ready.extractedData, priceStatus: "ambiguous" },
      },
      "price_ambiguous",
    ],
    [
      {
        ...ready,
        extractedData: {
          ...ready.extractedData,
          price: null,
          priceStatus: "missing",
        },
      },
      "missing_price",
    ],
    [
      { ...ready, extractedData: { ...ready.extractedData, currency: null } },
      "missing_currency",
    ],
    [
      {
        ...ready,
        extractedData: {
          ...ready.extractedData,
          currencyDerivedFromCountry: true,
        },
      },
      "currency_from_country",
    ],
    [
      {
        ...ready,
        extractedData: { ...ready.extractedData, availability: "unknown" },
      },
      "missing_availability",
    ],
    [
      { ...ready, extractedData: { ...ready.extractedData, name: null } },
      "missing_name",
    ],
    [{ ...ready, sourceMediaPreviewsComplete: false }, "media_unreadable"],
    [{ ...ready, mediaState: "partial" }, "media_partial"],
    [{ ...ready, mediaState: "pending" }, "media_pending"],
    [{ ...ready, mediaState: "lost" }, "media_lost"],
    [{ ...ready, status: "possible_duplicate" }, "possible_duplicate"],
  ];
  for (const [input, code] of cases) {
    const reasons = productReviewReasons(input);
    assert.ok(
      reasons.some((item) => item.code === code && item.blocking),
      code,
    );
    assert.equal(canQuickApproveProductSuggestion(input), false, code);
  }
});

test("review reasons: things worth a look but not worth blocking", () => {
  const reasons = productReviewReasons({
    ...ready,
    senderRole: "customer",
    extractedData: {
      ...ready.extractedData,
      description: null,
      generated_sku: true,
    },
  });
  assert.deepEqual(
    reasons.map((item) => [item.code, item.blocking]),
    [
      ["missing_description", false],
      ["customer_sender", false],
      ["generated_sku", false],
    ],
  );
  assert.equal(
    canQuickApproveProductSuggestion({ ...ready, senderRole: "customer" }),
    true,
  );
});

test("review reasons: a message with no product has nothing to answer", () => {
  const notProduct = { ...kitchen, classification: "not_product" };
  assert.deepEqual(productReviewReasons(notProduct), []);
  assert.equal(canQuickApproveProductSuggestion(notProduct), false);
  assert.equal(canBulkApproveProductSuggestion(notProduct), false);
  // Nor does a suggestion that already became a draft.
  assert.equal(
    canQuickApproveProductSuggestion({ ...ready, status: "draft_created" }),
    false,
  );
});

test("a size with no proven price still needs the editor; read images only inform", () => {
  /*
   * Split deliberately (owner decision 2026-12-24). Model-read images are a
   * sentence the merchant reads, not a wall between them and a draft: the draft
   * is not publishable before verification, and the photos go with it. An
   * unproven per-size price is different — one box cannot hold several prices,
   * so that row still belongs in the editor.
   */
  const vision = { ...ready, visionUsed: true };
  const visionReason = productReviewReasons(vision).find(
    (reason) => reason.code === "vision_unverified",
  );
  assert.ok(visionReason);
  assert.equal(visionReason.blocking, false);
  assert.match(visionReason.message, /الصور/);
  assert.equal(canQuickApproveProductSuggestion(vision), true);

  const variants = {
    ...ready,
    extractedData: { ...ready.extractedData, unverifiedVariants: true },
  };
  assert.equal(canQuickApproveProductSuggestion(variants), false);
  assert.ok(productReviewReasons(variants).some((reason) => reason.blocking));
});

test("availability evidence rejects negation and mixed or unknown statements", async () => {
  const { supportedAvailability } =
    await import("./product-extraction-evidence.ts");
  for (const quote of [
    "غير متوفرة",
    "not in stock",
    "not available",
    "sold out",
    "مو متوفر",
  ]) {
    assert.equal(supportedAvailability("in_stock", quote), false, quote);
    assert.equal(supportedAvailability("out_of_stock", quote), true, quote);
  }
  assert.equal(supportedAvailability("in_stock", "متوفرة الآن"), true);
  assert.equal(supportedAvailability("preorder", "طلب مسبق"), true);
  assert.equal(
    supportedAvailability("in_stock", "غير متوفر سابقاً ومتوفر الآن"),
    false,
  );
  assert.equal(supportedAvailability("in_stock", "السعر 125 ريال"), false);
});

test("review reasons: a missing category is advisory, never blocking", () => {
  // Owner decision (strict plan Phase 1/3): a draft can be classified later
  // in the editor, so the reason informs without gating the one-tap save.
  const withoutCategory = {
    ...ready,
    extractedData: { ...ready.extractedData, category: null },
  };
  const reasons = productReviewReasons(withoutCategory);
  assert.deepEqual(
    reasons.map((item) => [item.code, item.field, item.blocking]),
    [["missing_category", "category", false]],
  );
  assert.equal(canQuickApproveProductSuggestion(withoutCategory), true);
});
