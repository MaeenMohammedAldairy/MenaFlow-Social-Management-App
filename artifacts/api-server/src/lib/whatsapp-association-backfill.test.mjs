import test from "node:test";
import assert from "node:assert/strict";
import { reviewHistoricalBatch } from "./whatsapp-association-backfill.ts";

test("historical peers and late imports force review; unsafe dates fail closed", () => {
  const cutoff = "2026-12-15T00:00:00Z";
  const fresh = { createdAt: "2026-12-16T00:00:00Z", messageTimestamp: null };
  assert.equal(reviewHistoricalBatch([fresh], cutoff), false);
  for (const messageTimestamp of [cutoff, "2026-11-01T00:00:00Z", "invalid"]) {
    assert.equal(
      reviewHistoricalBatch([fresh, { ...fresh, messageTimestamp }], cutoff),
      true,
    );
  }
  for (const boundary of [undefined, "invalidZ", "2026-12-15"]) {
    assert.equal(reviewHistoricalBatch([fresh], boundary), true);
  }
});
