import assert from "node:assert/strict";
import test from "node:test";

import {
  bulkApprovableProductSuggestions,
  canBulkApproveProductSuggestion,
  canQuickApproveProductSuggestion,
} from "./product-review-editor-price.ts";

const complete = {
  classification: "product",
  status: "review",
  sourceMediaPreviewsComplete: true,
  extractedData: {
    name: "ساعة",
    price: "2500",
    currency: "YER",
    availability: "in_stock",
    priceStatus: "confirmed",
  },
  sources: [{ mediaPreviews: [{ id: "media-1" }] }],
};

test("quick approval uses the same safety gates as the expanded card", () => {
  assert.equal(canQuickApproveProductSuggestion(complete), true);
  assert.equal(
    canQuickApproveProductSuggestion({ ...complete, status: "possible_duplicate" }),
    false,
    "a duplicate needs a comparison, not a bulk decision",
  );
  assert.equal(
    canQuickApproveProductSuggestion({
      ...complete,
      extractedData: { ...complete.extractedData, name: " " },
    }),
    false,
    "a missing name needs the editor",
  );
  assert.equal(
    canQuickApproveProductSuggestion({
      ...complete,
      extractedData: { ...complete.extractedData, currency: null },
    }),
    false,
    "a price without a currency needs the editor",
  );
  assert.equal(
    canQuickApproveProductSuggestion({
      ...complete,
      sourceMediaPreviewsComplete: false,
    }),
    false,
    "a missing source preview must not be hidden by a bulk action",
  );
  assert.equal(
    canQuickApproveProductSuggestion({
      ...complete,
      classification: "not_product",
    }),
    false,
  );
});

test("bulk approval is stricter than the card's quick approval", () => {
  assert.equal(canBulkApproveProductSuggestion(complete), true);
  for (const [field, value] of [
    ["price", null],
    ["currency", null],
    ["availability", "unknown"],
  ]) {
    assert.equal(
      canBulkApproveProductSuggestion({
        ...complete,
        extractedData: { ...complete.extractedData, [field]: value },
      }),
      false,
      `${field} must be answered before the row is called ready`,
    );
  }
  assert.equal(
    canBulkApproveProductSuggestion({ ...complete, sources: [] }),
    false,
    "a product without an attachable source image is not complete",
  );
  assert.equal(
    canBulkApproveProductSuggestion({
      ...complete,
      sources: [{ mediaPreviews: [] }],
    }),
    false,
  );
  for (const priceStatus of ["ambiguous", "unquoted", "missing", null]) {
    assert.equal(
      canBulkApproveProductSuggestion({
        ...complete,
        extractedData: { ...complete.extractedData, priceStatus },
      }),
      false,
      `${priceStatus ?? "missing"} price evidence still needs a person`,
    );
  }
  assert.equal(
    canBulkApproveProductSuggestion({
      ...complete,
      extractedData: {
        ...complete.extractedData,
        priceOptions: [{ price: "2500" }, { price: "3000" }],
      },
    }),
    false,
    "a multi-price offer must not be resolved by a bulk action",
  );
  for (const mediaState of ["partial", "lost", "pending"]) {
    assert.equal(
      canBulkApproveProductSuggestion({ ...complete, mediaState }),
      false,
      `${mediaState} photos were not all read by the extraction`,
    );
  }
});

test("the ready queue preserves server order and only includes complete rows", () => {
  const ready = { ...complete, id: "ready-1" };
  const needsPrice = {
    ...complete,
    id: "needs-price",
    extractedData: { ...complete.extractedData, price: null },
  };
  const second = { ...complete, id: "ready-2" };
  assert.deepEqual(
    bulkApprovableProductSuggestions([ready, needsPrice, second]).map(
      (suggestion) => suggestion.id,
    ),
    ["ready-1", "ready-2"],
  );
});