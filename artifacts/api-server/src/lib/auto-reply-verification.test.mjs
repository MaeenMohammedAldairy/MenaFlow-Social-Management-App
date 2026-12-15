import assert from "node:assert/strict";
import test from "node:test";
import {
  extractTrustedInstructionNumbers,
  safeUngroundedAutoReplyText,
  verifyAutoReplyFacts,
} from "./auto-reply-verification.ts";

const product = {
  sku: "HEATER-17",
  name: "دفاية فليم",
  price: "6500.00",
  currency: "YER",
  availability: "in_stock",
  availableQuantity: 3,
};

test("a reply that quotes the catalog price passes in Arabic and Latin digits", () => {
  assert.equal(
    verifyAutoReplyFacts({
      reply: "سعر الدفاية 6500 ريال وهي متوفرة.",
      matchingProduct: product,
    }).ok,
    true,
  );
  assert.equal(
    verifyAutoReplyFacts({
      reply: "السعر ٦٥٠٠ ريال.",
      matchingProduct: product,
    }).ok,
    true,
  );
});

test("an invented price is withheld, with or without a catalog product", () => {
  const withProduct = verifyAutoReplyFacts({
    reply: "السعر 5200 ريال.",
    matchingProduct: product,
  });
  assert.equal(withProduct.ok, false);
  assert.equal(withProduct.code, "PRICE_NOT_IN_CATALOG");

  const withoutCatalog = verifyAutoReplyFacts({
    reply: "السعر 5200 ريال.",
    matchingProduct: null,
    catalogSummary: [],
    trustedInstructionNumbers: [],
  });
  assert.equal(withoutCatalog.ok, false);
  assert.equal(withoutCatalog.code, "UNGROUNDED_PRICE");
});

test("a price written with separators and Arabic decimal mark is normalized", () => {
  assert.equal(
    verifyAutoReplyFacts({
      reply: "السعر ٦,٥٠٠ ريال.",
      matchingProduct: product,
    }).ok,
    true,
  );
  assert.equal(
    verifyAutoReplyFacts({
      reply: "السعر 6500٫00 ريال.",
      matchingProduct: product,
    }).ok,
    true,
  );
});

test("browse answers may quote only prices from the attached summary", () => {
  const summary = [
    { sku: "A-1", price: "1500", availability: "in_stock" },
    { sku: "B-2", price: "7000", availability: "out_of_stock" },
  ];
  assert.equal(
    verifyAutoReplyFacts({
      reply: "عندنا A-1 بـ 1500 ريال و B-2 بـ 7000 ريال.",
      catalogSummary: summary,
      totalVerifiedProducts: 40,
    }).ok,
    true,
  );
  assert.equal(
    verifyAutoReplyFacts({
      reply: "عندنا A-1 بـ 3000 ريال.",
      catalogSummary: summary,
      totalVerifiedProducts: 40,
    }).ok,
    false,
  );
  // The honest “we have more than this sample” line is allowed.
  assert.equal(
    verifyAutoReplyFacts({
      reply: "هذي أبرز المنتجات، وعندنا 40 منتج متوفر.",
      catalogSummary: summary,
      totalVerifiedProducts: 40,
    }).ok,
    true,
  );
});

test("availability claims cannot contradict a tracked out-of-stock product", () => {
  const out = {
    ...product,
    availability: "out_of_stock",
    availableQuantity: 0,
  };
  assert.equal(
    verifyAutoReplyFacts({ reply: "نعم متوفرة الآن.", matchingProduct: out })
      .ok,
    false,
  );
  assert.equal(
    verifyAutoReplyFacts({ reply: "نفدت حاليًا.", matchingProduct: out }).ok,
    true,
  );
  assert.equal(
    verifyAutoReplyFacts({
      reply: "غير متوفرة حاليًا.",
      matchingProduct: product,
    }).ok,
    false,
  );
});

test("quantity claims must match the tracked available quantity", () => {
  assert.equal(
    verifyAutoReplyFacts({
      reply: "متاح 3 قطع فقط.",
      matchingProduct: product,
    }).ok,
    true,
  );
  const mismatch = verifyAutoReplyFacts({
    reply: "متاح 10 قطع.",
    matchingProduct: product,
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, "QUANTITY_MISMATCH");
});

test("prices printed in the merchant instructions ground products with no catalog entry", () => {
  const trusted = extractTrustedInstructionNumbers(
    "التوصيل داخل صنعاء 1000 ريال، والباب 250 ريال شامل التركيب. دوامنا 9 إلى 5",
  );
  assert.ok(trusted.includes(250));
  assert.ok(trusted.includes(1000));
  assert.ok(trusted.includes(9));
  assert.equal(
    verifyAutoReplyFacts({
      reply: "الباب سعره 250 ريال شامل التركيب.",
      trustedInstructionNumbers: trusted,
    }).ok,
    true,
  );
  assert.equal(
    verifyAutoReplyFacts({
      reply: "الباب سعره 275 ريال.",
      trustedInstructionNumbers: trusted,
    }).ok,
    false,
  );
});

test("bare calendar years are not treated as prices", () => {
  assert.equal(
    verifyAutoReplyFacts({
      reply: "خصم حتى نهاية 2026 فقط. السعر 6500 ريال.",
      matchingProduct: product,
    }).ok,
    true,
  );
});

test("the safe fallback is a real sentence that confirms nothing", () => {
  const text = safeUngroundedAutoReplyText();
  assert.match(text, /أؤكد|تقدر توضح/);
  assert.ok(text.length > 20);
});

test("extracting instruction numbers is bounded and deduplicated", () => {
  const many = Array.from(
    { length: 600 },
    (_, index) => `سعر${index} ${1000 + index} ريال`,
  ).join("، ");
  const values = extractTrustedInstructionNumbers(many);
  assert.ok(values.length <= 500);
  assert.equal(new Set(values).size, values.length);
});

test("an order-status claim is withheld even when every number is grounded", () => {
  // The deterministic order path owns order confirmations and delivery dates;
  // an AI draft has no order state, so these sentences are invented promises.
  for (const reply of [
    "تم تأكيد طلبك وسيصل غداً",
    "طلبك مؤكد",
    "تم تسجيل طلبك",
    "التوصيل غداً",
    "طلبك قيد التجهيز",
    "your order is confirmed",
  ]) {
    const result = verifyAutoReplyFacts({ reply, matchingProduct: product });
    assert.equal(result.ok, false, `expected a violation for: ${reply}`);
    assert.equal(result.code, "ORDER_CLAIM");
  }
});

test("asking for order details is not an order claim", () => {
  for (const reply of [
    "يسعدنا تجهيز طلبك، أرسل لنا اسمك وعنوانك",
    "ما نأكد الطلب إلا بعد المراجعة",
    "أهلاً بك، كيف أساعدك؟",
    "السعر 6500 ريال وهي متوفرة.",
  ]) {
    assert.equal(
      verifyAutoReplyFacts({ reply, matchingProduct: product }).ok,
      true,
      `expected no violation for: ${reply}`,
    );
  }
});
