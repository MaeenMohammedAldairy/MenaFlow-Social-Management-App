import assert from "node:assert/strict";
import test from "node:test";
import { extractedProductDifferences, productComparisonLabel, productComparisonValue } from "./product-comparison.ts";

test("comparison shows a changed price without treating absent evidence as deletion", () => {
  const existing = { name: "ساعة", price: "2000", currency: "YER", availability: "in_stock" };
  const extracted = { name: " ساعة ", price: "2500", currency: null, availability: "unknown" };
  assert.deepEqual(extractedProductDifferences(existing, extracted), [{ field: "price", before: "2000", after: "2500" }]);
});

test("comparison labels money and availability without guessing a missing value", () => {
  assert.equal(productComparisonLabel("price"), "السعر");
  assert.equal(productComparisonValue("availability", "preorder"), "طلب مسبق");
  assert.equal(productComparisonValue("currency", null), "غير محدد");
});
