import assert from "node:assert/strict";
import { mock, test } from "node:test";

import {
  formatAge,
  formatDateTime,
  formatDuration,
  formatInterval,
  formatNumber,
  formatPlan,
  formatStatus,
  formatSubscriptionStatus,
} from "./format.ts";

test("formatNumber uses Latin digits and em-dash for missing or non-finite values", () => {
  assert.equal(formatNumber(null), "—");
  assert.equal(formatNumber(undefined), "—");
  assert.equal(formatNumber(Number.NaN), "—");
  assert.equal(formatNumber(Infinity), "—");
  assert.equal(formatNumber(1234), "1,234");
  assert.doesNotMatch(formatNumber(1234), /[\u0660-\u0669]/);
});

test("formatDateTime handles missing and invalid timestamps without throwing", () => {
  assert.equal(formatDateTime(null), "—");
  assert.equal(formatDateTime(""), "—");
  assert.equal(formatDateTime("not-a-date"), "—");
  assert.notEqual(formatDateTime("2026-12-04T10:30:00.000Z"), "—");
});

test("formatAge buckets now, minutes, hours, and days", () => {
  const now = new Date("2026-12-04T12:00:00.000Z").getTime();
  mock.timers.enable({ apis: ["Date"], now });
  try {
    const at = (msAgo) => new Date(now - msAgo).toISOString();
    assert.equal(formatAge(null), "—");
    assert.equal(formatAge("invalid"), "—");
    assert.equal(formatAge(at(20_000)), "الآن");
    assert.equal(formatAge(at(5 * 60_000)), "قبل 5 دقيقة");
    assert.equal(formatAge(at(3 * 3_600_000)), "قبل 3 ساعة");
    assert.equal(formatAge(at(2 * 86_400_000)), "قبل 2 يوم");
  } finally {
    mock.timers.reset();
  }
});

test("formatDuration and formatInterval pick readable units", () => {
  assert.equal(formatDuration(null), "—");
  assert.equal(formatDuration(undefined), "—");
  assert.equal(formatDuration(420), "420 مللي");
  assert.equal(formatDuration(1250), "1.3 ثانية");
  assert.equal(formatInterval(120_000), "كل 2 دقيقة");
  assert.equal(formatInterval(5_000), "كل 5 ثانية");
  assert.equal(formatInterval(250), "250 مللي");
});

test("status and plan labels translate known values and pass unknown ones through", () => {
  assert.equal(formatStatus("queued"), "في الانتظار");
  assert.equal(formatStatus("unknown"), "غير مؤكد");
  assert.equal(formatStatus("custom-state"), "custom-state");
  assert.equal(formatPlan(null), "بلا خطة");
  assert.equal(formatPlan("free"), "مجاني");
  assert.equal(formatPlan("growth"), "النمو");
  assert.equal(formatPlan("enterprise"), "enterprise");
  assert.equal(formatSubscriptionStatus(null), "—");
  assert.equal(formatSubscriptionStatus("past_due"), "متأخر");
  assert.equal(formatSubscriptionStatus("active"), "نشط");
});
