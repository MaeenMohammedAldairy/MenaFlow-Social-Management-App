import assert from "node:assert/strict";
import test from "node:test";
import { productReviewFieldSource } from "./product-review-field-source.ts";

const photo = { id: "photo", text: "ساعة سوداء" };
const price = { id: "price", text: "السعر ٢٥٠٠ ريال" };

test("links the price to the separate message carrying the quote", () => {
  assert.equal(productReviewFieldSource([photo, price], "٢٥٠٠"), price);
  assert.equal(productReviewFieldSource([photo, price], "٣٠٠٠"), null);
});

test("requires a valid stored span to resolve an ambiguous quote", () => {
  const copy = { ...price, id: "copy" };
  const start = price.text.indexOf("٢٥٠٠");
  assert.equal(productReviewFieldSource([price, copy], "٢٥٠٠"), null);
  assert.equal(
    productReviewFieldSource([price, copy], "٢٥٠٠", {
      source_id: "copy",
      start,
      end: start + 4,
    }),
    copy,
  );
  assert.equal(
    productReviewFieldSource([price, copy], "٢٥٠٠", {
      sourceId: "copy",
      start: 0,
      end: 2,
    }),
    null,
  );
});
