import assert from "node:assert/strict";
import test from "node:test";
import { extractionEditorPrice, extractionReviewDecision, extractionRequiresEditor } from "./product-review-editor-price.ts";
test("review editor preserves extracted price without currency for merchant review", () => {
  assert.deepEqual(extractionEditorPrice({ price: "2500", currency: null }), { price: "2500", currency: null });
  assert.deepEqual(extractionEditorPrice({ price: null, currency: "YER" }), { price: null, currency: "YER" });
  assert.deepEqual(extractionEditorPrice({}), { price: null, currency: null });
});

test("incomplete prices and duplicates open the editor before approval", () => {
  const suggestion = {status: "review", extractedData: {name: "Watch", price: "2500", currency: null}};
  assert.equal(extractionRequiresEditor(suggestion), true);
  assert.equal(extractionRequiresEditor({...suggestion, extractedData: {...suggestion.extractedData, currency: "YER"}}), false);
  assert.equal(extractionRequiresEditor({...suggestion, extractedData: {...suggestion.extractedData, price: null}}), false);
  assert.equal(extractionRequiresEditor({...suggestion, status: "possible_duplicate"}), true);
  assert.equal(extractionRequiresEditor({...suggestion, extractedData: {...suggestion.extractedData, name: " "}}), true);
});


test("review decisions prioritize duplicates and flag a price without a currency", () => {
  const extractedData = { name: "Watch", price: "2500", currency: null };
  assert.match(extractionReviewDecision({ status: "possible_duplicate", extractedData }), /منتج موجود/);
  assert.match(extractionReviewDecision({ status: "review", extractedData }), /عملة السعر/);
  assert.match(extractionReviewDecision({ status: "review", extractedData: { ...extractedData, price: null } }), /السعر غير مستخرج/);
});
