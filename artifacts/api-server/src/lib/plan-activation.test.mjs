/**
 * The rules a manual activation obeys, tested without HTTP or a database.
 *
 * Two of these are not cosmetic: a period that overflows the month would bill a
 * merchant for days they did not get, and an activation with no reference is the
 * same unrecorded edit this route was built to replace.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_ACTIVATION_MONTHS,
  addCalendarMonths,
  describePlanActivation,
  parsePlanActivation,
} from "./plan-activation.ts";

test("a calendar month keeps the day, clamped to the shorter month", () => {
  assert.equal(
    addCalendarMonths(new Date("2026-01-15T10:00:00Z"), 1).toISOString(),
    "2026-02-15T10:00:00.000Z",
  );
  // 31 January + one month is the last day of February, not 3 March.
  assert.equal(
    addCalendarMonths(new Date("2026-01-31T00:00:00Z"), 1).toISOString(),
    "2026-02-28T00:00:00.000Z",
  );
  assert.equal(
    addCalendarMonths(new Date("2028-01-31T00:00:00Z"), 1).toISOString(),
    "2028-02-29T00:00:00.000Z",
  );
  // A full year is still a year across a leap boundary.
  assert.equal(
    addCalendarMonths(new Date("2028-02-29T00:00:00Z"), 12).toISOString(),
    "2029-02-28T00:00:00.000Z",
  );
});

test("the original date is not mutated", () => {
  const start = new Date("2026-03-31T12:00:00Z");
  addCalendarMonths(start, 1);
  assert.equal(start.toISOString(), "2026-03-31T12:00:00.000Z");
});

test("a valid activation returns the period it will write", () => {
  const result = parsePlanActivation({
    planId: "growth",
    months: 3,
    reference: "  تحويل 8891 ",
    now: new Date("2026-12-10T09:00:00Z"),
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.request, {
    planId: "growth",
    months: 3,
    reference: "تحويل 8891",
    periodStart: new Date("2026-12-10T09:00:00Z"),
    periodEnd: new Date("2027-03-10T09:00:00Z"),
  });
});

test("the free plan cannot be activated", () => {
  const result = parsePlanActivation({
    planId: "free",
    months: 1,
    reference: "x",
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "PLAN_FREE_NOT_ACTIVATABLE");
});

test("an unknown or missing plan is refused", () => {
  for (const planId of ["enterprise", "", null, undefined, 42, "GROWTH"]) {
    const result = parsePlanActivation({ planId, months: 1, reference: "x" });
    assert.equal(result.ok, false, `accepted ${String(planId)}`);
    assert.equal(result.code, "PLAN_UNKNOWN");
  }
});

test("months must be a whole number inside the ceiling", () => {
  for (const months of [
    0,
    -1,
    1.5,
    MAX_ACTIVATION_MONTHS + 1,
    "3",
    null,
    NaN,
  ]) {
    const result = parsePlanActivation({
      planId: "starter",
      months,
      reference: "x",
    });
    assert.equal(result.ok, false, `accepted ${String(months)}`);
    assert.equal(result.code, "MONTHS_INVALID");
  }
  const top = parsePlanActivation({
    planId: "starter",
    months: MAX_ACTIVATION_MONTHS,
    reference: "x",
  });
  assert.equal(top.ok, true);
});

test("a blank reference is refused, and a long one is bounded", () => {
  for (const reference of ["", "   ", null, undefined, 12]) {
    const result = parsePlanActivation({
      planId: "starter",
      months: 1,
      reference,
    });
    assert.equal(result.ok, false, `accepted ${String(reference)}`);
    assert.equal(result.code, "REFERENCE_REQUIRED");
  }
  const long = parsePlanActivation({
    planId: "starter",
    months: 1,
    reference: "x".repeat(500),
  });
  assert.equal(long.ok, true);
  assert.equal(long.request.reference.length, 200);
});

test("the confirmation summary multiplies the catalog price", () => {
  // Read from the catalog, not hardcoded: a price change must not leave the
  // console quoting the old total.
  const summary = describePlanActivation({
    planId: "growth",
    months: 2,
    periodStart: new Date("2026-12-10T00:00:00Z"),
  });
  assert.equal(summary.planName, "نمو");
  assert.equal(summary.totalUsd, summary.priceUsd * 2);
});
