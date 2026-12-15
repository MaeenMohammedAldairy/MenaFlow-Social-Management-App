import assert from "node:assert/strict";
import test from "node:test";
import {
  extractedProductDifferences,
  productAvailabilityLabel,
  productComparisonLabel,
  productComparisonValue,
} from "./product-comparison.ts";

test("comparison shows a changed price without treating absent evidence as deletion", () => {
  const existing = {
    name: "ساعة",
    price: "2000",
    currency: "YER",
    availability: "in_stock",
  };
  const extracted = {
    name: " ساعة ",
    price: "2500",
    currency: null,
    availability: "unknown",
  };
  assert.deepEqual(extractedProductDifferences(existing, extracted), [
    { field: "price", before: "2000", after: "2500" },
  ]);
});

test("comparison labels money and availability without guessing a missing value", () => {
  assert.equal(productComparisonLabel("price"), "السعر");
  assert.equal(productComparisonValue("availability", "preorder"), "طلب مسبق");
  assert.equal(productComparisonValue("currency", null), "غير محدد");
});

test("availability has one wording, and the unknown case can be spelled by the screen", () => {
  assert.equal(productAvailabilityLabel("in_stock"), "متوفر");
  assert.equal(productAvailabilityLabel("out_of_stock"), "غير متوفر");
  assert.equal(productAvailabilityLabel("preorder"), "طلب مسبق");
  assert.equal(productAvailabilityLabel("unknown"), "غير محدد");
  // The card's line says «التوفر» already, so it passes its own wording.
  assert.equal(
    productAvailabilityLabel("unknown", "التوفر غير محدد"),
    "التوفر غير محدد",
  );
  // An unfamiliar value is not leaked as a token.
  assert.equal(productAvailabilityLabel("backordered"), "غير محدد");
  assert.equal(productAvailabilityLabel(null), "غير محدد");
  // A comparison of a legacy value still shows the raw one, as before.
  assert.equal(
    productComparisonValue("availability", "backordered"),
    "backordered",
  );
});
