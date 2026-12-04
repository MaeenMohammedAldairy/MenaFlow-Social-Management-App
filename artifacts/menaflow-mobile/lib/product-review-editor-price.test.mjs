import assert from "node:assert/strict";
import test from "node:test";
import {
  bulkApprovableProductSuggestions,
  cardApprovalState,
  canBulkApproveProductSuggestion,
  canQuickApproveProductSuggestion,
  extractionEditorPrice,
  extractionRequiresEditor,
  productReviewSummary,
} from "./product-review-editor-price.ts";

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

const extractedData = { name: "ساعة", price: "2500", currency: "YER", priceLabel: "2,500 ريال يمني" };

test("the card shows the server's reason, not a sentence of its own", () => {
  const review = productReviewSummary(
    {
      status: "review",
      classification: "product",
      extractedData,
      reviewReasons: [
        { code: "missing_availability", message: "حدّد حالة التوفر.", field: "availability", blocking: true },
        { code: "generated_sku", message: "رقم المنتج مُولّد آلياً — راجعه قبل الحفظ.", field: "sku", blocking: false },
      ],
    },
    "2,500 ريال يمني",
  );
  assert.equal(review.decision, "حدّد حالة التوفر.");
  assert.equal(review.price, "2,500 ريال يمني");
  assert.equal(review.action, "مراجعة الاقتراح");
  const match = productReviewSummary({ status: "possible_duplicate", classification: "product", extractedData }, "2,500 ريال يمني");
  assert.equal(match.action, "مقارنة بمنتج موجود");
  const rejected = productReviewSummary({ status: "review", classification: "not_product", extractedData }, "2,500 ريال يمني");
  assert.equal(rejected.price, null);
  assert.equal(rejected.action, "عرض التفاصيل");
});

test("a product with sizes is not shown as a product without a price", () => {
  const summary = productReviewSummary(
    {
      status: "review",
      classification: "product",
      extractedData: { ...extractedData, price: null, priceLabel: null, variants: [{ label: "6 فتحات" }, { label: "8 فتحات" }] },
      reviewReasons: [{ code: "choose_variant", message: "للمنتج أكثر من حجم ولكل حجم سعره — اختر الحجم.", field: "variant", blocking: true }],
    },
    null,
  );
  assert.equal(summary.price, "لكل حجم سعره (2)");
  assert.match(summary.decision, /أكثر من حجم/);
});

test("quick and bulk approval are the server's decisions", () => {
  const ready = { classification: "product", status: "review", canQuickApprove: true, canBulkApprove: true, extractedData };
  assert.equal(canQuickApproveProductSuggestion(ready), true);
  assert.equal(canBulkApproveProductSuggestion(ready), true);
  // A row cached before the server sent the flags is never offered a one-tap
  // action: an absent answer is not a yes.
  assert.equal(canQuickApproveProductSuggestion({ classification: "product", status: "review", extractedData }), false);
  assert.equal(canBulkApproveProductSuggestion({ classification: "product", status: "review", extractedData }), false);
  assert.equal(canQuickApproveProductSuggestion({ ...ready, canQuickApprove: false }), false);
  assert.equal(canBulkApproveProductSuggestion({ ...ready, canBulkApprove: false }), false);
});

test("the ready queue preserves server order and only includes rows the server cleared", () => {
  const ready = { ...extractedData, id: "ready-1" };
  const needsPrice = { ...ready, id: "needs-price", canBulkApprove: false };
  const second = { ...ready, id: "ready-2" };
  assert.deepEqual(
    bulkApprovableProductSuggestions([
      { classification: "product", status: "review", canBulkApprove: true, extractedData: ready },
      { classification: "product", status: "review", canBulkApprove: false, extractedData: needsPrice },
      { classification: "product", status: "review", canBulkApprove: true, extractedData: second },
    ]).map((suggestion) => suggestion.extractedData.id),
    ["ready-1", "ready-2"],
  );
});

test("the card may create the draft once its own questions are answered", () => {
  const base = { classification: "product", status: "review", extractedData };
  const reason = (code, field) => ({ code, message: code, field, blocking: true });
  const open = {
    ...base,
    reviewReasons: [
      reason("choose_variant", "variant"),
      reason("missing_currency", "currency"),
      reason("missing_availability", "availability"),
    ],
  };
  const empty = cardApprovalState(open, {});
  assert.deepEqual(empty, {
    canApprove: false,
    needsCurrency: true,
    needsAvailability: true,
    needsVariant: true,
    unanswered: true,
    needsEditor: false,
  });
  const partial = cardApprovalState(open, { currency: "YER", availability: "in_stock" });
  assert.equal(partial.canApprove, false);
  assert.equal(partial.unanswered, true);
  const answered = cardApprovalState(open, { currency: "YER", availability: "in_stock", variant: "6 فتحات" });
  assert.equal(answered.canApprove, true);
  assert.equal(answered.unanswered, false);

  // A reason the card cannot answer goes to the editor, whatever was answered.
  const needsPrice = cardApprovalState({ ...base, reviewReasons: [reason("missing_price", "price")] }, { currency: "YER" });
  assert.equal(needsPrice.needsEditor, true);
  assert.equal(needsPrice.canApprove, false);

  // With nothing open, the server's word is the only word.
  assert.equal(cardApprovalState({ ...base, canQuickApprove: true }, {}).canApprove, true);
  assert.equal(cardApprovalState({ ...base }, {}).canApprove, false);
  // A possible duplicate needs the merchant's stated reason: the editor.
  assert.equal(cardApprovalState({ ...base, status: "possible_duplicate", canQuickApprove: true }, {}).canApprove, false);
  assert.equal(cardApprovalState({ ...base, classification: "not_product", canQuickApprove: true }, {}).canApprove, false);
});
