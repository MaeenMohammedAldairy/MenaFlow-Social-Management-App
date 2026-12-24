import assert from "node:assert/strict";
import test from "node:test";
import {
  bulkApprovableProductSuggestions,
  cardApprovalState,
  canBulkApproveProductSuggestion,
  canQuickApproveProductSuggestion,
  extractionEditorPrice,
  productReviewSummary,
  REVIEW_READINESS_BADGES,
  reviewCardReadiness,
} from "./product-review-editor-price.ts";

test("review editor preserves extracted price without currency for merchant review", () => {
  assert.deepEqual(extractionEditorPrice({ price: "2500", currency: null }), {
    price: "2500",
    currency: null,
  });
  assert.deepEqual(extractionEditorPrice({ price: null, currency: "YER" }), {
    price: null,
    currency: "YER",
  });
  assert.deepEqual(extractionEditorPrice({}), { price: null, currency: null });
});

const extractedData = {
  name: "ساعة",
  price: "2500",
  currency: "YER",
  priceLabel: "2,500 ريال يمني",
};

test("the card shows the server's reason, not a sentence of its own", () => {
  const review = productReviewSummary(
    {
      status: "review",
      classification: "product",
      extractedData,
      reviewReasons: [
        {
          code: "missing_availability",
          message: "حدّد حالة التوفر.",
          field: "availability",
          blocking: true,
        },
        {
          code: "generated_sku",
          message: "رقم المنتج مُولّد آلياً — راجعه قبل الحفظ.",
          field: "sku",
          blocking: false,
        },
      ],
    },
    "2,500 ريال يمني",
  );
  assert.equal(review.decision, "حدّد حالة التوفر.");
  assert.equal(review.price, "2,500 ريال يمني");
  assert.equal(review.action, "مراجعة الاقتراح");
  const match = productReviewSummary(
    { status: "possible_duplicate", classification: "product", extractedData },
    "2,500 ريال يمني",
  );
  assert.equal(match.action, "مقارنة بمنتج موجود");
  const rejected = productReviewSummary(
    { status: "review", classification: "not_product", extractedData },
    "2,500 ريال يمني",
  );
  assert.equal(rejected.price, null);
  assert.equal(rejected.action, "عرض التفاصيل");
});

test("a product with sizes is not shown as a product without a price", () => {
  const summary = productReviewSummary(
    {
      status: "review",
      classification: "product",
      extractedData: {
        ...extractedData,
        price: null,
        priceLabel: null,
        variants: [{ label: "6 فتحات" }, { label: "8 فتحات" }],
      },
      reviewReasons: [
        {
          code: "choose_variant",
          message: "للمنتج أكثر من حجم ولكل حجم سعره — اختر الحجم.",
          field: "variant",
          blocking: true,
        },
      ],
    },
    null,
  );
  assert.equal(summary.price, "لكل حجم سعره (2)");
  assert.match(summary.decision, /أكثر من حجم/);
});

test("quick and bulk approval are the server's decisions", () => {
  const ready = {
    classification: "product",
    status: "review",
    canQuickApprove: true,
    canBulkApprove: true,
    extractedData,
  };
  assert.equal(canQuickApproveProductSuggestion(ready), true);
  assert.equal(canBulkApproveProductSuggestion(ready), true);
  // A row cached before the server sent the flags is never offered a one-tap
  // action: an absent answer is not a yes.
  assert.equal(
    canQuickApproveProductSuggestion({
      classification: "product",
      status: "review",
      extractedData,
    }),
    false,
  );
  assert.equal(
    canBulkApproveProductSuggestion({
      classification: "product",
      status: "review",
      extractedData,
    }),
    false,
  );
  assert.equal(
    canQuickApproveProductSuggestion({ ...ready, canQuickApprove: false }),
    false,
  );
  assert.equal(
    canBulkApproveProductSuggestion({ ...ready, canBulkApprove: false }),
    false,
  );
});

test("the ready queue preserves server order and only includes rows the server cleared", () => {
  const ready = { ...extractedData, id: "ready-1" };
  const needsPrice = { ...ready, id: "needs-price", canBulkApprove: false };
  const second = { ...ready, id: "ready-2" };
  assert.deepEqual(
    bulkApprovableProductSuggestions([
      {
        classification: "product",
        status: "review",
        canBulkApprove: true,
        extractedData: ready,
      },
      {
        classification: "product",
        status: "review",
        canBulkApprove: false,
        extractedData: needsPrice,
      },
      {
        classification: "product",
        status: "review",
        canBulkApprove: true,
        extractedData: second,
      },
    ]).map((suggestion) => suggestion.extractedData.id),
    ["ready-1", "ready-2"],
  );
});

test("the card may create the draft once its own questions are answered", () => {
  const base = { classification: "product", status: "review", extractedData };
  const reason = (code, field) => ({
    code,
    message: code,
    field,
    blocking: true,
  });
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
    needsPrice: false,
    unanswered: true,
    needsEditor: false,
  });
  const partial = cardApprovalState(open, {
    currency: "YER",
    availability: "in_stock",
  });
  assert.equal(partial.canApprove, false);
  assert.equal(partial.unanswered, true);
  const answered = cardApprovalState(open, {
    currency: "YER",
    availability: "in_stock",
    variant: "6 فتحات",
  });
  assert.equal(answered.canApprove, true);
  assert.equal(answered.unanswered, false);

  /*
   * Price is a question the card can now answer itself (2026-12-24): typing the
   * number in the card is the same act as typing it in the editor, and 88% of a
   * real queue carried this reason. Before the price is confirmed the card may
   * not create anything, and it does not send the merchant to the editor.
   */
  const priceOpen = cardApprovalState(
    { ...base, reviewReasons: [reason("missing_price", "price")] },
    {},
  );
  assert.equal(priceOpen.needsPrice, true);
  assert.equal(priceOpen.needsEditor, false);
  assert.equal(priceOpen.canApprove, false);
  assert.equal(priceOpen.unanswered, true);
  const priceAnswered = cardApprovalState(
    { ...base, reviewReasons: [reason("missing_price", "price")] },
    { price: "250" },
  );
  assert.equal(priceAnswered.canApprove, true);

  // One price cannot answer several sizes: those rows still need the editor.
  const perSize = cardApprovalState(
    { ...base, reviewReasons: [reason("variant_unverified", "price")] },
    { price: "250" },
  );
  assert.equal(perSize.needsPrice, false);
  assert.equal(perSize.needsEditor, true);
  assert.equal(perSize.canApprove, false);

  // A reason the card cannot answer goes to the editor, whatever was answered.
  const needsName = cardApprovalState(
    { ...base, reviewReasons: [reason("missing_name", "name")] },
    { currency: "YER" },
  );
  assert.equal(needsName.needsEditor, true);
  assert.equal(needsName.canApprove, false);

  // With nothing open, the server's word is the only word.
  assert.equal(
    cardApprovalState({ ...base, canQuickApprove: true }, {}).canApprove,
    true,
  );
  assert.equal(cardApprovalState({ ...base }, {}).canApprove, false);
  // A possible duplicate needs the merchant's stated reason: the editor.
  assert.equal(
    cardApprovalState(
      { ...base, status: "possible_duplicate", canQuickApprove: true },
      {},
    ).canApprove,
    false,
  );
  assert.equal(
    cardApprovalState(
      { ...base, classification: "not_product", canQuickApprove: true },
      {},
    ).canApprove,
    false,
  );
});

test("the collapsed card says which kind of row it is", () => {
  const reason = (code, field, blocking = true) => ({
    code,
    field,
    blocking,
    message: code,
  });
  const row = (over) => ({
    classification: "product",
    status: "review",
    extractedData,
    ...over,
  });

  // The server already cleared it: one tap, and nothing to read.
  assert.equal(reviewCardReadiness(row({ canQuickApprove: true })), "approve");
  // No blocking reason at all is the same answer, even from an older cache.
  assert.equal(
    reviewCardReadiness(
      row({ reviewReasons: [reason("vision_unverified", "source", false)] }),
    ),
    "approve",
  );
  // Currency and availability are questions the card itself can ask.
  assert.equal(
    reviewCardReadiness(
      row({
        canQuickApprove: false,
        reviewReasons: [reason("missing_currency", "currency")],
      }),
    ),
    "answer",
  );
  assert.equal(
    reviewCardReadiness(
      row({
        canQuickApprove: false,
        reviewReasons: [reason("missing_price", "price")],
      }),
    ),
    "answer",
  );
  // A per-size price cannot be typed into one box, and unreadable media cannot
  // be judged from the card: both end in the editor.
  assert.equal(
    reviewCardReadiness(
      row({
        canQuickApprove: false,
        reviewReasons: [reason("variant_unverified", "price")],
      }),
    ),
    "editor",
  );
  assert.equal(
    reviewCardReadiness(
      row({
        canQuickApprove: false,
        reviewReasons: [reason("media_unreadable", "media")],
      }),
    ),
    "editor",
  );
  // One unanswerable question is enough to make the row an editor row.
  assert.equal(
    reviewCardReadiness(
      row({
        canQuickApprove: false,
        reviewReasons: [
          reason("missing_currency", "currency"),
          reason("missing_name", "name"),
        ],
      }),
    ),
    "editor",
  );
  // Not an open product row: nothing to say about readiness.
  assert.equal(
    reviewCardReadiness(row({ classification: "not_product" })),
    "other",
  );
  assert.equal(reviewCardReadiness(row({ status: "draft_created" })), "other");
});

test("each readiness state wears exactly one badge, and «other» wears none", () => {
  assert.deepEqual(REVIEW_READINESS_BADGES.approve, {
    label: "جاهز للاعتماد",
    tone: "green",
  });
  assert.deepEqual(REVIEW_READINESS_BADGES.answer, {
    label: "يحتاج إجابة",
    tone: "amber",
  });
  assert.deepEqual(REVIEW_READINESS_BADGES.editor, {
    label: "يحتاج المحرّر",
    tone: "muted",
  });
  // Updates, duplicates and decided rows say nothing rather than claiming a
  // verdict they do not have.
  assert.equal(REVIEW_READINESS_BADGES.other, null);
});
