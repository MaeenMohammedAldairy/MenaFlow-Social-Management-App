import assert from "node:assert/strict";
import test from "node:test";
import { localScheduleFields, parseLocalSchedule } from "./scheduling-input.ts";

test("schedule parser normalizes Arabic digits and rejects invalid dates", () => {
  const parsed = parseLocalSchedule("٢٠٢٧-٠٢-١٠", "١٨:٣٠");
  assert.ok(parsed instanceof Date);
  assert.equal(parsed.getFullYear(), 2027);
  assert.equal(parsed.getMonth(), 1);
  assert.equal(parsed.getDate(), 10);
  assert.equal(parsed.getHours(), 18);
  assert.equal(parsed.getMinutes(), 30);
  assert.equal(parseLocalSchedule("2027-02-30", "18:30"), null);
  assert.equal(parseLocalSchedule("2027-02-10", "24:00"), null);
});

test("schedule fields use the device-local wall clock", () => {
  const date = new Date(2027, 4, 6, 9, 7);
  assert.deepEqual(localScheduleFields(date), {
    date: "2027-05-06",
    time: "09:07",
  });
  assert.deepEqual(localScheduleFields("not a date"), { date: "", time: "" });
});
