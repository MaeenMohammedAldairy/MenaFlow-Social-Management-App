import assert from "node:assert/strict";
import test from "node:test";

import {
  PRODUCT_EXTRACTION_LIST_MAX_LIMIT,
  PRODUCT_EXTRACTION_LIST_MAX_OFFSET,
  buildProductExtractionPagination,
  parseProductExtractionListQuery,
  productExtractionHiddenStatuses,
  PRODUCT_EXTRACTION_DEFAULT_HIDDEN_STATUSES,
  suggestionHasPrice,
  summarizeProductExtractionSuggestions,
} from "./product-extraction-list-policy.ts";

test("no query at all is today's behaviour: everything but dismissed, newest first", () => {
  assert.deepEqual(parseProductExtractionListQuery({}), {
    ok: true,
    classification: null,
    statuses: [],
    pricePresence: "any",
    limit: 50,
    offset: 0,
  });
  assert.equal(PRODUCT_EXTRACTION_LIST_MAX_LIMIT, 50);
});

test("classification accepts both real values and nothing else", () => {
  assert.equal(
    parseProductExtractionListQuery({ classification: "product" })
      .classification,
    "product",
  );
  assert.equal(
    parseProductExtractionListQuery({ classification: "not_product" })
      .classification,
    "not_product",
  );
  assert.equal(
    parseProductExtractionListQuery({ classification: " PRODUCT " })
      .classification,
    "product",
  );
  assert.equal(
    parseProductExtractionListQuery({ classification: "   " }).classification,
    null,
  );
  assert.deepEqual(
    parseProductExtractionListQuery({ classification: "maybe" }),
    {
      ok: false,
      error: "قيمة التصنيف غير صالحة.",
    },
  );
});

test("case is not part of the contract", () => {
  assert.deepEqual(
    parseProductExtractionListQuery({ status: "REVIEW,Draft_Created" })
      .statuses,
    ["review", "draft_created"],
  );
  assert.deepEqual(
    parseProductExtractionListQuery({ status: "DISMISSED" }).statuses,
    ["dismissed"],
  );
});

test("status is repeatable and comma separated, deduplicated, order preserved", () => {
  assert.deepEqual(
    parseProductExtractionListQuery({
      status: ["review", "possible_duplicate"],
    }).statuses,
    ["review", "possible_duplicate"],
  );
  assert.deepEqual(
    parseProductExtractionListQuery({ status: "review,draft_created,review" })
      .statuses,
    ["review", "draft_created"],
  );
  assert.deepEqual(
    parseProductExtractionListQuery({ status: " , " }).statuses,
    [],
  );
  assert.deepEqual(
    parseProductExtractionListQuery({ status: [] }).statuses,
    [],
  );
});

test("every product-update outcome can be filtered and counted", () => {
  const statuses = [
    "update_proposed",
    "accepted_update",
    "rejected_update",
    "superseded",
  ];
  assert.deepEqual(
    parseProductExtractionListQuery({ status: statuses.join(",") }).statuses,
    statuses,
  );
  const counts = summarizeProductExtractionSuggestions(
    statuses.map((status) => ({
      classification: "product",
      status,
      total: 1,
    })),
  );
  assert.equal(counts.updateProposed, 1);
  assert.equal(counts.acceptedUpdate, 1);
  assert.equal(counts.rejectedUpdate, 1);
  assert.equal(counts.superseded, 1);
});

test("dismissed can be explicitly requested for recovery", () => {
  assert.deepEqual(
    parseProductExtractionListQuery({ status: "dismissed" }).statuses,
    ["dismissed"],
  );
  assert.deepEqual(
    parseProductExtractionListQuery({ status: "review,dismissed" }).statuses,
    ["review", "dismissed"],
  );
});

test("an unknown status is rejected rather than silently ignored", () => {
  assert.deepEqual(parseProductExtractionListQuery({ status: "approved" }), {
    ok: false,
    error: "حالة الاقتراح غير صالحة.",
  });
});

test("limit and offset clamp instead of failing, so a stale client still works", () => {
  assert.equal(parseProductExtractionListQuery({ limit: "10" }).limit, 10);
  assert.equal(parseProductExtractionListQuery({ limit: "0" }).limit, 1);
  assert.equal(parseProductExtractionListQuery({ limit: "5000" }).limit, 50);
  assert.equal(parseProductExtractionListQuery({ limit: "abc" }).limit, 50);
  assert.equal(parseProductExtractionListQuery({ limit: "-3" }).limit, 1);
  assert.equal(parseProductExtractionListQuery({ limit: "12.9" }).limit, 12);
  assert.equal(parseProductExtractionListQuery({ offset: "50" }).offset, 50);
  assert.equal(parseProductExtractionListQuery({ offset: "-1" }).offset, 0);
  assert.equal(parseProductExtractionListQuery({ offset: "abc" }).offset, 0);
  assert.equal(
    parseProductExtractionListQuery({ offset: "99999999" }).offset,
    PRODUCT_EXTRACTION_LIST_MAX_OFFSET,
  );
});

test("express array-shaped values are read like single ones", () => {
  assert.equal(parseProductExtractionListQuery({ limit: ["7"] }).limit, 7);
  assert.equal(
    parseProductExtractionListQuery({ classification: ["product"] })
      .classification,
    "product",
  );
});

test("the summary separates products from post candidates", () => {
  const counts = summarizeProductExtractionSuggestions([
    { classification: "not_product", status: "review", total: 18 },
    { classification: "product", status: "draft_created", total: 2 },
    { classification: "product", status: "review", total: 3 },
    { classification: "product", status: "possible_duplicate", total: 1 },
  ]);
  assert.deepEqual(counts, {
    total: 24,
    product: 6,
    notProduct: 18,
    pendingReview: 21,
    pendingProductReview: 3,
    pendingProductReviewMissingPrice: 0,
    draftCreated: 2,
    possibleDuplicate: 1,
    updateProposed: 0,
    acceptedUpdate: 0,
    rejectedUpdate: 0,
    superseded: 0,
  });
});

test("an empty catalog summarizes to zeros, not to missing keys", () => {
  assert.deepEqual(summarizeProductExtractionSuggestions([]), {
    total: 0,
    product: 0,
    notProduct: 0,
    pendingReview: 0,
    pendingProductReview: 0,
    pendingProductReviewMissingPrice: 0,
    draftCreated: 0,
    possibleDuplicate: 0,
    updateProposed: 0,
    acceptedUpdate: 0,
    rejectedUpdate: 0,
    superseded: 0,
  });
});

test("rows of an unknown classification still count towards the total", () => {
  const counts = summarizeProductExtractionSuggestions([
    { classification: "mystery", status: "review", total: 2 },
  ]);
  assert.equal(counts.total, 2);
  assert.equal(counts.product, 0);
  assert.equal(counts.notProduct, 0);
  assert.equal(counts.pendingReview, 2);
});

test("a non-positive or non-numeric row count is read as zero", () => {
  const counts = summarizeProductExtractionSuggestions([
    { classification: "product", status: "review", total: -4 },
    { classification: "product", status: "draft_created", total: Number.NaN },
  ]);
  assert.equal(counts.total, 0);
  assert.equal(counts.product, 0);
});

test("pagination points at the next page only while rows remain", () => {
  assert.deepEqual(
    buildProductExtractionPagination({ total: 20, limit: 50, offset: 0 }),
    { total: 20, limit: 50, offset: 0, nextOffset: null },
  );
  assert.deepEqual(
    buildProductExtractionPagination({ total: 120, limit: 50, offset: 0 }),
    { total: 120, limit: 50, offset: 0, nextOffset: 50 },
  );
  assert.deepEqual(
    buildProductExtractionPagination({ total: 120, limit: 50, offset: 100 }),
    { total: 120, limit: 50, offset: 100, nextOffset: null },
  );
  assert.deepEqual(
    buildProductExtractionPagination({ total: 0, limit: 50, offset: 50 }),
    { total: 0, limit: 50, offset: 50, nextOffset: null },
  );
});

test("a page total is clamped to the same bounds as the request", () => {
  const page = buildProductExtractionPagination({
    total: -5,
    limit: 5000,
    offset: -2,
  });
  assert.deepEqual(page, { total: 0, limit: 50, offset: 0, nextOffset: null });
});

test("a superseded version is history, not review work", () => {
  assert.deepEqual(productExtractionHiddenStatuses([]), ["superseded"]);
  assert.deepEqual(productExtractionHiddenStatuses(["review"]), ["superseded"]);
  // Asked for by name, it is listed: «what changed in the new version?» needs the
  // row it replaced to be reachable at all.
  assert.deepEqual(productExtractionHiddenStatuses(["superseded"]), []);
  assert.deepEqual(
    PRODUCT_EXTRACTION_DEFAULT_HIDDEN_STATUSES,
    ["superseded"],
    "dismissed is controlled separately and excluded by default",
  );
});

test("review tab counts exclude hidden history and non-product duplicates", () => {
  const counts = summarizeProductExtractionSuggestions([
    { classification: "not_product", status: "review", total: 4 },
    { classification: "not_product", status: "superseded", total: 3 },
    { classification: "not_product", status: "possible_duplicate", total: 2 },
    { classification: "product", status: "possible_duplicate", total: 1 },
  ]);
  assert.equal(counts.notProduct, 6);
  assert.equal(counts.possibleDuplicate, 1);
  assert.equal(counts.total - counts.superseded, 7);
});

test("pagination never returns an offset the parser will clamp to a repeated page", () => {
  assert.equal(
    buildProductExtractionPagination({ total: 12000, limit: 50, offset: 9950 })
      .nextOffset,
    10000,
  );
  assert.equal(
    buildProductExtractionPagination({ total: 12000, limit: 50, offset: 10000 })
      .nextOffset,
    null,
  );
  assert.equal(
    buildProductExtractionPagination({ total: 12000, limit: 50, offset: 9990 })
      .nextOffset,
    null,
  );
});

test("the price filter accepts missing and present, defaults to any, rejects the rest", () => {
  assert.equal(
    parseProductExtractionListQuery({ price: "missing" }).pricePresence,
    "missing",
  );
  assert.equal(
    parseProductExtractionListQuery({ price: " PRESENT " }).pricePresence,
    "present",
  );
  assert.equal(
    parseProductExtractionListQuery({ price: "any" }).pricePresence,
    "any",
  );
  assert.equal(
    parseProductExtractionListQuery({ price: "   " }).pricePresence,
    "any",
  );
  assert.deepEqual(parseProductExtractionListQuery({ price: "free" }), {
    ok: false,
    error: "قيمة فلتر السعر غير صالحة.",
  });
});

test("the summary counts only pending product reviews that carry no price", () => {
  const counts = summarizeProductExtractionSuggestions([
    { classification: "product", status: "review", hasPrice: true, total: 4 },
    { classification: "product", status: "review", hasPrice: false, total: 3 },
    {
      classification: "product",
      status: "draft_created",
      hasPrice: false,
      total: 2,
    },
    {
      classification: "not_product",
      status: "review",
      hasPrice: false,
      total: 5,
    },
    // A caller that predates the hasPrice dimension must not invent a gap.
    { classification: "product", status: "review", total: 1 },
  ]);
  assert.equal(counts.pendingProductReview, 8);
  assert.equal(counts.pendingProductReviewMissingPrice, 3);
});

test("suggestionHasPrice reads the stored amount string and nothing else", () => {
  assert.equal(suggestionHasPrice({ price: "2750" }), true);
  assert.equal(suggestionHasPrice({ price: " 27,500 " }), true);
  assert.equal(suggestionHasPrice({ price: null }), false);
  assert.equal(suggestionHasPrice({ price: "" }), false);
  assert.equal(suggestionHasPrice({ price: "   " }), false);
  assert.equal(suggestionHasPrice({ price: 1500 }), true);
  assert.equal(suggestionHasPrice({ price: 0 }), false);
  assert.equal(suggestionHasPrice({}), false);
  assert.equal(suggestionHasPrice(null), false);
  assert.equal(suggestionHasPrice("2750"), false);
});
