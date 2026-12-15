import assert from "node:assert/strict";
import test from "node:test";
import { parseProductInput } from "./product-validation.ts";

const base = {
  name: "قميص قطني",
  aliases: [],
  description: "قميص",
  price: "9000",
  currency: "YER",
  availability: "in_stock",
  status: "active",
  mediaUrls: [],
};

test("a cost is parsed with the price normalisation", () => {
  const parsed = parseProductInput({ ...base, costPrice: "٦٥٠٠" });
  assert.equal(parsed?.costPrice, "6500", "Arabic digits normalise like price");
});

test("omitting costPrice leaves it absent, so a save cannot erase it", () => {
  const parsed = parseProductInput({ ...base });
  assert.equal("costPrice" in (parsed ?? {}), false);
});

test("an explicit null clears the cost", () => {
  const parsed = parseProductInput({ ...base, costPrice: null });
  assert.equal(parsed?.costPrice, null);
});

test("a cost without a price is refused", () => {
  assert.equal(
    parseProductInput({ ...base, price: null, costPrice: "500" }),
    null,
  );
});

test("a malformed cost is refused", () => {
  for (const costPrice of ["abc", "-5", "1.234", "1e5"]) {
    assert.equal(parseProductInput({ ...base, costPrice }), null, costPrice);
  }
});

test("a non-string, non-number cost is refused", () => {
  assert.equal(parseProductInput({ ...base, costPrice: { amount: 5 } }), null);
});

test("a zero cost is a valid cost", () => {
  assert.equal(parseProductInput({ ...base, costPrice: "0" })?.costPrice, "0");
});
