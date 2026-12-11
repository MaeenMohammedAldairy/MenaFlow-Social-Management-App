import assert from "node:assert/strict";
import test from "node:test";
import { dateValue, isoOrNull } from "./date-values.ts";

test("dateValue normalizes driver-specific timestamp representations", () => {
  const expected = "2026-12-09T12:00:00.000Z";
  assert.equal(dateValue(new Date(expected))?.toISOString(), expected);
  assert.equal(dateValue(expected)?.toISOString(), expected);
  assert.equal(dateValue(Date.parse(expected))?.toISOString(), expected);
});

test("dateValue never lets an invalid date reach toISOString", () => {
  assert.equal(dateValue(new Date("not a date")), null);
  assert.equal(dateValue("not a date"), null);
  assert.equal(dateValue(Number.NaN), null);
  assert.equal(dateValue(null), null);
  assert.equal(dateValue(undefined), null);
  assert.equal(dateValue({}), null);
  assert.equal(dateValue(true), null);
  assert.equal(isoOrNull(new Date("not a date")), null);
  assert.equal(
    isoOrNull("2026-12-09T12:00:00.000Z"),
    "2026-12-09T12:00:00.000Z",
  );
});
