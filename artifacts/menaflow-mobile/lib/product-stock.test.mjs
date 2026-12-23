import assert from "node:assert/strict";
import test from "node:test";

import {
  availableStock,
  isLowStock,
  reviewDraftSelection,
} from "./product-stock.ts";

test("available stock is what is on hand minus what is reserved", () => {
  assert.equal(
    availableStock({
      inventoryTracked: true,
      stockOnHand: 10,
      stockReserved: 3,
    }),
    7,
  );
});

test("over-reserved stock shows none available, never a negative number", () => {
  // The order screen used to print «متاح -1» in exactly this case.
  assert.equal(
    availableStock({
      inventoryTracked: true,
      stockOnHand: 2,
      stockReserved: 3,
    }),
    0,
  );
});

test("an untracked product has no countable availability", () => {
  assert.equal(
    availableStock({
      inventoryTracked: false,
      stockOnHand: 40,
      stockReserved: 0,
    }),
    0,
  );
});

test("missing fields do not produce NaN", () => {
  assert.equal(availableStock({ inventoryTracked: true }), 0);
  assert.equal(availableStock({}), 0);
});

test("a threshold of zero means no warning, not warn-when-empty", () => {
  assert.equal(
    isLowStock({
      inventoryTracked: true,
      stockOnHand: 0,
      stockReserved: 0,
      lowStockThreshold: 0,
    }),
    false,
  );
});

test("low stock triggers at or below the threshold", () => {
  const base = {
    inventoryTracked: true,
    stockOnHand: 5,
    stockReserved: 0,
    lowStockThreshold: 5,
  };
  assert.equal(isLowStock(base), true, "equal to the threshold is low");
  assert.equal(isLowStock({ ...base, lowStockThreshold: 4 }), false);
});

test("an untracked product is never low stock", () => {
  assert.equal(
    isLowStock({
      inventoryTracked: false,
      stockOnHand: 1,
      stockReserved: 0,
      lowStockThreshold: 9,
    }),
    false,
  );
});

test("low stock uses clamped availability, so over-reserved is low", () => {
  assert.equal(
    isLowStock({
      inventoryTracked: true,
      stockOnHand: 2,
      stockReserved: 3,
      lowStockThreshold: 1,
    }),
    true,
  );
});

test("a catalog refresh cannot silently drop a draft line or change its value", () => {
  const line = { name: "حقيبة", currency: "YER", price: "500", quantity: 4 };
  assert.equal(reviewDraftSelection(line), "unavailable");
  assert.equal(reviewDraftSelection(line, { ...line, price: "500.00" }), null);
  assert.equal(
    reviewDraftSelection(line, { ...line, price: "650" }),
    "price_changed",
  );
  assert.equal(
    reviewDraftSelection(line, { ...line, currency: "SAR" }),
    "price_changed",
  );
});

test("reducing quantity after a shortage still requires separate price approval", () => {
  const line = { name: "حقيبة", currency: "SAR", price: "50", quantity: 5 };
  const product = {
    ...line,
    inventoryTracked: true,
    stockOnHand: 4,
    stockReserved: 2,
    price: "55",
  };
  assert.equal(reviewDraftSelection(line, product), "shortage");
  const reduced = { ...line, quantity: availableStock(product) };
  assert.equal(reviewDraftSelection(reduced, product), "price_changed");
  assert.equal(
    reviewDraftSelection({ ...reduced, price: "55" }, product),
    null,
  );
});
