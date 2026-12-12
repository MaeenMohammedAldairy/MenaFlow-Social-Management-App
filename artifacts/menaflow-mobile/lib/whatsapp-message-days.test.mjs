import assert from "node:assert/strict";
import test from "node:test";
import {
  messageDayLabel,
  messageDays,
  messageDateInput,
  validateMessageDates,
} from "./whatsapp-message-days.ts";

test("local message date ranges use exclusive midnight, handle Arabic digits and reject normalized dates", () => {
  const now = new Date(2026, 0, 1, 10);
  const yesterday = messageDays(1, now);
  assert.deepEqual(yesterday, messageDays("٢٠٢٥-١٢-٣١", now));
  assert.equal(yesterday.until, messageDays(0, now).from);
  assert.equal(messageDays(7, now).from, new Date(2025, 11, 26).toISOString());
  assert.equal(messageDays(30, now).until, new Date(2026, 0, 2).toISOString());
  assert.equal(messageDayLabel(yesterday.from, now), "أمس");
  assert.equal(messageDayLabel(yesterday.until, now), "اليوم");
  for (const bad of ["2025-02-29", "2026-01-02", "", "2025-12-32"])
    assert.equal(messageDays(bad, now), null);
});

test("draft dates identify the offending field and round-trip local inclusive dates", () => {
  const now = new Date(2026, 0, 7, 10);
  assert.equal(validateMessageDates("2025-02-29", "", now).field, "start");
  assert.equal(
    validateMessageDates("2026-01-07", "2026-01-08", now).field,
    "end",
  );
  assert.equal(
    validateMessageDates("2026-01-03", "2026-01-02", now).error,
    "تاريخ النهاية يسبق البداية.",
  );
  assert.match(validateMessageDates("2026-01-08", "", now).error, /المستقبل/);
  const { range } = validateMessageDates("٢٠٢٦-٠١-٠١", "٢٠٢٦-٠١-٠٧", now);
  assert.deepEqual(range, messageDays(7, now));
  assert.equal(messageDateInput(range.from), "2026-01-01");
  assert.equal(messageDateInput(range.until, true), "2026-01-07");
  assert.deepEqual(
    validateMessageDates("2026-01-07", "", now).range,
    messageDays(0, now),
  );
});
