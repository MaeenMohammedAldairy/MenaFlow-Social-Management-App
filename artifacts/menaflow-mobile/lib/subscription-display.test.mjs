import assert from "node:assert/strict";
import test from "node:test";
import { subscriptionStatusLabel } from "./subscription-display.ts";

test("subscription status describes effective free limits and does not hide cancellation or payment issues", () => {
  assert.match(subscriptionStatusLabel("canceled", "free", null), /ملغى/);
  assert.match(
    subscriptionStatusLabel("past_due", "free", null),
    /متأخر السداد/,
  );
  assert.equal(
    subscriptionStatusLabel("active", "free", null),
    "الخطة المجانية",
  );
  assert.equal(subscriptionStatusLabel("active", "growth", null), "الخطة نشطة");
  assert.match(
    subscriptionStatusLabel("unexpected", "growth", null),
    /غير معروفة/,
  );
});

test("trial countdown does not invent a date and rounds up remaining days", () => {
  const now = Date.parse("2026-12-01T00:00:00Z");
  assert.match(
    subscriptionStatusLabel("trialing", "growth", null, now),
    /غير متاح/,
  );
  assert.match(
    subscriptionStatusLabel("trialing", "growth", "invalid", now),
    /غير متاح/,
  );
  assert.match(
    subscriptionStatusLabel("trialing", "growth", "2026-12-02T01:00:00Z", now),
    /2 يوم/,
  );
});
