import assert from "node:assert/strict";
import test from "node:test";

import {
  finalizeProductPostText,
  INSTAGRAM_CAPTION_LIMIT,
  productPostText,
  validateProductPostText,
} from "./product-post-text.ts";

const shelf = {
  name: "رف منظم الحمّام الثلاثي",
  description:
    "حوّل فوضى الحمّام إلى ترتيب جميل في ثوانٍ رف الحمّام العصري 3 طوابق يوفر لك مساحة تخزين كبيرة وشكل فخم يناسب جميع الديكورات",
  price: "4000",
  currency: "YER",
  availability: "in_stock",
};

test("with no approved text the post carries exactly what the composer produced", () => {
  // Pinned verbatim: this is what every product published before this feature
  // says, and the fallback must not drift.
  assert.equal(
    productPostText(shelf),
    "رف منظم الحمّام الثلاثي\n" +
      "حوّل فوضى الحمّام إلى ترتيب جميل في ثوانٍ رف الحمّام العصري 3 طوابق يوفر لك مساحة تخزين كبيرة وشكل فخم يناسب جميع الديكورات\n" +
      "4,000 ريال يمني\n" +
      "متوفر",
  );
  assert.equal(
    productPostText({ ...shelf, postText: "   " }),
    productPostText(shelf),
  );
});

test("an approved text is published as approved, word for word", () => {
  assert.equal(
    productPostText({ ...shelf, postText: "  نص وافق عليه التاجر  " }),
    "نص وافق عليه التاجر",
  );
});

test("a generated draft gets the price and the availability back when it dropped them", () => {
  assert.equal(
    finalizeProductPostText(
      "حوّل فوضى الحمّام إلى ترتيب يليق ببيتك.\nللطلب راسلنا عبر الرسائل.",
      shelf,
    ),
    "حوّل فوضى الحمّام إلى ترتيب يليق ببيتك.\nللطلب راسلنا عبر الرسائل.\n4,000 ريال يمني\nمتوفر",
  );
});

test("a draft that already states them is not padded twice", () => {
  assert.equal(
    finalizeProductPostText("4,000 ريال يمني\nمتوفر", shelf),
    "4,000 ريال يمني\nمتوفر",
  );
  // Same amount, different formatting: still the same price.
  assert.equal(
    finalizeProductPostText("4000 ريال\nمتوفر", shelf),
    "4000 ريال\nمتوفر",
  );
});

test("out of stock is not read as in stock", () => {
  // «غير متوفر» contains «متوفر»; a substring check would publish a promise
  // that the shelf is in stock.
  assert.equal(
    finalizeProductPostText("غير متوفر حالياً", shelf),
    "غير متوفر حالياً\n4,000 ريال يمني\nمتوفر",
  );
  assert.equal(
    finalizeProductPostText("غير متوفر حالياً", {
      ...shelf,
      availability: "out_of_stock",
    }),
    "غير متوفر حالياً\n4,000 ريال يمني",
  );
});

test("an unknown availability adds no line, and an empty draft stays empty", () => {
  assert.equal(
    finalizeProductPostText("نص", {
      ...shelf,
      price: null,
      currency: null,
      availability: "unknown",
    }),
    "نص",
  );
  assert.equal(finalizeProductPostText("   ", shelf), "");
});

test("the verdict refuses an empty text and a caption Instagram would truncate", () => {
  const empty = validateProductPostText({
    text: "  ",
    product: shelf,
    channels: ["facebook"],
  });
  assert.equal(empty.ok, false);
  assert.equal(empty.code, "PRODUCT_POST_TEXT_REQUIRED");

  const long = "ا".repeat(INSTAGRAM_CAPTION_LIMIT + 1);
  const withInstagram = validateProductPostText({
    text: long,
    product: shelf,
    channels: ["facebook", "instagram"],
  });
  assert.equal(withInstagram.ok, false);
  assert.equal(withInstagram.code, "PRODUCT_POST_TEXT_TOO_LONG");

  // Facebook accepts far more, so the same text is fine when Instagram is not a
  // destination.
  const facebookOnly = validateProductPostText({
    text: long,
    product: shelf,
    channels: ["facebook"],
  });
  assert.equal(facebookOnly.ok, true);
});

test("a text advertising another price is refused before it is published", () => {
  const verdict = validateProductPostText({
    text: "عرض خاص: 3,500 ريال يمني",
    product: shelf,
    channels: ["facebook"],
  });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.code, "PRODUCT_POST_TEXT_PRICE_MISMATCH");

  // No price in the text is allowed: a post may be a teaser.
  assert.equal(
    validateProductPostText({
      text: "متوفر الآن",
      product: shelf,
      channels: ["facebook"],
    }).ok,
    true,
  );
  // The product's own price, in its own format, passes.
  assert.equal(
    validateProductPostText({
      text: "4,000 ريال يمني — متوفر",
      product: shelf,
      channels: ["facebook", "instagram"],
    }).ok,
    true,
  );
});

test("a text that contradicts the product's availability is refused", () => {
  // The draft says the shelf is gone while the row says it is in stock. Patching
  // «متوفر» next to «غير متوفر» would publish both claims at once, so the text
  // is refused and the merchant regenerates it.
  const soldOutClaim = validateProductPostText({
    text: "غير متوفر حالياً، اطلبه لاحقاً",
    product: shelf,
    channels: ["facebook"],
  });
  assert.equal(soldOutClaim.ok, false);
  assert.equal(soldOutClaim.code, "PRODUCT_POST_TEXT_AVAILABILITY_MISMATCH");

  // And the reverse: promising stock for a product that ran out.
  const stockPromise = validateProductPostText({
    text: "متوفر الآن، اطلبه اليوم",
    product: { ...shelf, availability: "out_of_stock" },
    channels: ["facebook"],
  });
  assert.equal(stockPromise.ok, false);
  assert.equal(stockPromise.code, "PRODUCT_POST_TEXT_AVAILABILITY_MISMATCH");
});

test("the right availability, or none at all, passes", () => {
  const out = { ...shelf, availability: "out_of_stock" };
  assert.equal(
    validateProductPostText({
      text: "غير متوفر حالياً",
      product: out,
      channels: ["facebook"],
    }).ok,
    true,
  );
  assert.equal(
    validateProductPostText({
      text: "متاح للطلب المسبق",
      product: { ...shelf, availability: "preorder" },
      channels: ["facebook"],
    }).ok,
    true,
  );
  // Silence about availability is not a contradiction: a teaser post may say
  // nothing about stock, and the composer adds the line when it publishes one.
  assert.equal(
    validateProductPostText({
      text: "رف أنيق لحمّامك",
      product: out,
      channels: ["facebook"],
    }).ok,
    true,
  );
  // An unknown availability contradicts nothing.
  assert.equal(
    validateProductPostText({
      text: "غير متوفر حالياً",
      product: { ...shelf, availability: "unknown" },
      channels: ["facebook"],
    }).ok,
    true,
  );
});

test("spacing does not decide whether a text contradicts the stock state", () => {
  const out = { ...shelf, availability: "out_of_stock" };
  for (const text of ["غير متوفر", "غير  متوفر", "غير\nمتوفر"]) {
    assert.equal(
      validateProductPostText({ text, product: out, channels: ["facebook"] })
        .ok,
      true,
      text,
    );
    assert.equal(
      validateProductPostText({ text, product: shelf, channels: ["facebook"] })
        .code,
      "PRODUCT_POST_TEXT_AVAILABILITY_MISMATCH",
      text,
    );
  }
});
