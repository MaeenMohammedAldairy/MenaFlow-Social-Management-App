import assert from "node:assert/strict";
import test from "node:test";
import {
  findNumberMentions,
  findPriceMentions,
  resolveExtractedPrice,
  withResolvedPriceOptionCurrencies,
} from "./product-price-parsing.ts";

/**
 * The reference advertisement from the 2026-12-21 extraction audit, verbatim:
 * one product, two prices — a base price and a southern-Yemen price. These
 * are deterministic-layer tests: they pin what the server guarantees about
 * prices whatever a model answers, including that no single price is ever
 * silently chosen when the merchant wrote two.
 */
const referenceAd = `2في1

🥚 🐉 جهاز بيض التنين 🐉🥚

يجمع جهاز عرض ضوء المجرة بين جهاز عرض ومصباح إضاءة ليلية ومشغل موسيقى في جهاز واحد.

ويجلب جهاز عرض ضوء النجوم سماء الليل المرصعة بالنجوم إلى الداخل.

يتميز الجهاز بمكبر صوت بلوتوث مدمج. قم بتوصيل جهازك عبر البلوتوث لتشغيل الموسيقى.

جهاز التحكم عن بعد والمؤقت التلقائي سهل الاستخدام.

جهاز عرض فريد من نوعه، هدية رائعة للأولاد والبنات.

السعر 4750 ريال.

السعر فقط للجنوب 14250 ريال.`;

test("reference ad: both prices are found, the southern one carries its label", () => {
  const mentions = findPriceMentions(referenceAd);
  assert.deepEqual(
    mentions.map((mention) => mention.value),
    ["4750", "14250"],
  );
  assert.equal(mentions[0].neighbourhood, "ريال");
  assert.equal(mentions[1].neighbourhood, "ريال");
  assert.equal(mentions[1].priceLabel, "للجنوب");
  // «2في1» is a product claim, not a price: its digits never become mentions.
  assert.equal(findPriceMentions("2في1").length, 0);
  assert.deepEqual(
    findNumberMentions("2في1").map((mention) => mention.value),
    ["2", "1"],
  );
});

test("reference ad: either claimed price stays ambiguous with both options kept", () => {
  for (const claimed of ["4750", "14250"]) {
    const resolved = resolveExtractedPrice({
      claimed,
      evidenceQuote:
        claimed === "4750"
          ? "السعر 4750 ريال."
          : "السعر فقط للجنوب 14250 ريال.",
      currencyQuote: "ريال",
      sourceText: referenceAd,
    });
    assert.equal(resolved.price, claimed);
    assert.equal(resolved.status, "ambiguous");
    assert.equal(resolved.options?.length, 2);
    assert.equal(resolved.options[1].label, "للجنوب");
    assert.equal(resolved.options[1].price, "14250");
  }
});

test("price options resolve a bare «ريال» from the workspace country, never by guessing", () => {
  const resolved = resolveExtractedPrice({
    claimed: "4750",
    evidenceQuote: "السعر 4750 ريال.",
    currencyQuote: "ريال",
    sourceText: referenceAd,
  });
  const options = resolved.options ?? [];
  // Strict phrases only: bare «ريال» is unresolved at build time.
  assert.deepEqual(
    options.map((option) => option.currency),
    [null, null],
  );
  // Phase 0: the same country fallback as the main price settles each option.
  assert.deepEqual(
    withResolvedPriceOptionCurrencies(options, "YE").map(
      (option) => option.currency,
    ),
    ["YER", "YER"],
  );
  // No country configured: still honestly unknown.
  assert.deepEqual(
    withResolvedPriceOptionCurrencies(options, null).map(
      (option) => option.currency,
    ),
    [null, null],
  );
  // An explicit code is never overwritten by the fallback.
  const explicit = withResolvedPriceOptionCurrencies(
    [{ ...options[0], currency: "SAR" }],
    "YE",
  );
  assert.equal(explicit[0].currency, "SAR");
});

test("Arabic-Indic digits and thousands words still read as prices", () => {
  assert.deepEqual(
    findPriceMentions("السعر ٩٥٠٠ ريال").map((mention) => mention.value),
    ["9500"],
  );
  assert.deepEqual(
    findPriceMentions("السعر 25 ألف ريال").map((mention) => mention.value),
    ["25000"],
  );
  assert.deepEqual(
    findPriceMentions("السعر 3,000 أو 21 ريال سعودي").map(
      (mention) => mention.value,
    ),
    ["3000", "21"],
  );
});
