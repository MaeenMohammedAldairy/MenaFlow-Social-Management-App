import assert from "node:assert/strict";
import test from "node:test";
import {
  formatMoney,
  marginAtDiscount,
  marginLabel,
  marginMissingReason,
  productMargin,
} from "./product-margin.ts";

const priced = { price: "1000", costPrice: "650", currency: "YER" };

test("a normal margin is the fraction of the selling price", () => {
  const margin = productMargin(priced);
  assert.equal(margin.kind, "known");
  assert.equal(margin.percent, 35);
  assert.equal(margin.profitLabel, "350 ريال يمني");
  assert.equal(margin.loss, false);
  assert.equal(marginLabel(margin), "هامش 35%");
});

test("an uncosted product has no margin, and is never treated as zero cost", () => {
  // The trap: cost null must not become 0, or every uncosted product reports a
  // flattering 100% margin the merchant can act on.
  const margin = productMargin({ ...priced, costPrice: null });
  assert.equal(margin.kind, "unknown");
  assert.equal(margin.reason, "no-cost");
  assert.equal(marginLabel(margin), null, "the row is omitted, not dashed");
  assert.match(marginMissingReason(margin), /تكلفة/);
});

test("a blank or whitespace cost is unknown, not free", () => {
  // Number("") is 0 and Number(" ") is 0 — silently a 100% margin.
  for (const costPrice of ["", "   ", null, undefined]) {
    const margin = productMargin({ ...priced, costPrice });
    assert.equal(margin.kind, "unknown", String(costPrice));
  }
});

test("a product without a price cannot have a margin", () => {
  const margin = productMargin({
    price: null,
    costPrice: "650",
    currency: "YER",
  });
  assert.equal(margin.kind, "unknown");
  assert.equal(margin.reason, "no-price");
  assert.match(marginMissingReason(margin), /سعر البيع/);
});

test("a zero price is its own reason, not a division by zero", () => {
  const margin = productMargin({ price: "0", costPrice: "0", currency: "YER" });
  assert.equal(margin.kind, "unknown");
  assert.equal(margin.reason, "zero-price");
  assert.match(marginMissingReason(margin), /صفر/);
});

test("selling below cost is a loss, and says so", () => {
  const margin = productMargin({
    price: "1000",
    costPrice: "1200",
    currency: "YER",
  });
  assert.equal(margin.kind, "known");
  assert.equal(margin.loss, true);
  assert.equal(margin.percent, -20);
  assert.equal(marginLabel(margin), "خسارة 20%");
  assert.equal(margin.profitLabel, "-200 ريال يمني");
});

test("a tiny loss does not round to break-even", () => {
  // -0.4% rounded naively becomes 0 and reads as "no profit", not "losing money".
  const margin = productMargin({
    price: "1000",
    costPrice: "1004",
    currency: "YER",
  });
  assert.equal(margin.kind, "known");
  assert.equal(margin.loss, true);
  assert.equal(margin.percent, -0);
  assert.equal(marginLabel(margin), "خسارة 0%");
});

test("selling at exactly cost is a zero margin, not a loss", () => {
  const margin = productMargin({
    price: "1000",
    costPrice: "1000",
    currency: "YER",
  });
  assert.equal(margin.kind, "known");
  assert.equal(margin.percent, 0);
  assert.equal(margin.loss, false);
  assert.equal(marginLabel(margin), "هامش 0%");
});

test("a fractional cost keeps its precision", () => {
  const margin = productMargin({
    price: "100",
    costPrice: "66.5",
    currency: "USD",
  });
  assert.equal(margin.kind, "known");
  assert.equal(margin.percent, 34);
  assert.equal(margin.profitLabel, "33.5 دولار");
});

test("no currency still formats a number", () => {
  const margin = productMargin({
    price: "1000",
    costPrice: "500",
    currency: null,
  });
  assert.equal(margin.profitLabel, "500");
});

test("an unknown currency code is shown rather than swallowed", () => {
  assert.equal(formatMoney(500, "XYZ"), "500 XYZ");
});

test("money groups thousands and drops a pointless .00", () => {
  assert.equal(formatMoney(1234.5, null), "1,234.5");
  assert.equal(formatMoney(1234, null), "1,234");
  assert.equal(formatMoney(1234567, null), "1,234,567");
  assert.equal(formatMoney(0, null), "0");
});

test("discounting recomputes against the discounted price", () => {
  // 1000 − 10% = 900, cost 650 → 250 profit on 900 = 27.8% → 28%.
  const margin = marginAtDiscount(priced, 10);
  assert.equal(margin.kind, "known");
  assert.equal(margin.percent, 28);
});

test("a discount past cost becomes a loss", () => {
  // 1000 − 50% = 500, below the 650 cost.
  const margin = marginAtDiscount(priced, 50);
  assert.equal(margin.kind, "known");
  assert.equal(margin.loss, true);
});

test("a discount is clamped to 0–100 instead of producing nonsense", () => {
  // 250% is clamped to 100%: the price becomes zero, and a zero price has no
  // margin to report. The point is that it is *not* a negative price reaching
  // the arithmetic and coming back as NaN or a fake profit.
  const over = marginAtDiscount(priced, 250);
  assert.equal(over.kind, "unknown");
  assert.equal(over.reason, "zero-price");
  const severelyDiscounted = marginAtDiscount(priced, 80);
  assert.equal(severelyDiscounted.kind, "known");
  assert.equal(severelyDiscounted.loss, true, "below cost is a loss");
  const under = marginAtDiscount(priced, -20);
  assert.equal(under.percent, 35, "a negative discount is no discount");
  const nan = marginAtDiscount(priced, Number.NaN);
  assert.equal(nan.percent, 35);
});

test("discounting a product with no cost stays unknown", () => {
  const margin = marginAtDiscount({ ...priced, costPrice: null }, 10);
  assert.equal(margin.kind, "unknown");
});

test("a non-numeric price is unknown rather than NaN", () => {
  for (const price of ["abc", "--5", "1e999"]) {
    const margin = productMargin({ price, costPrice: "10", currency: "YER" });
    assert.equal(margin.kind, "unknown", price);
  }
});
