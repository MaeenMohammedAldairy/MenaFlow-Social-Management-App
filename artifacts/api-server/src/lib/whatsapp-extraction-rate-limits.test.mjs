/**
 * B6a — approved decision #4 (2026-12-17): the four operational rate limits
 * (20 / 72h / ≤6-24h / 3-in-15min) as PRELIMINARY values behind feature
 * flags, until a load test measures them. These tests pin the approved
 * defaults and the flag behaviour; they are policy facts, not measurements.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const {
  DEFAULT_EXTRACTION_MAX_BATCH,
  DEFAULT_EXTRACTION_JOB_AGE_HORIZON_HOURS,
  DEFAULT_EXTRACTION_RESCHEDULE_MIN_HOURS,
  DEFAULT_EXTRACTION_RESCHEDULE_MAX_HOURS,
  DEFAULT_MANUAL_REPROCESS_LIMIT,
  DEFAULT_MANUAL_REPROCESS_WINDOW_MINUTES,
  resolveExtractionMaxBatch,
  resolveExtractionJobAgeHorizonMs,
  resolveExtractionRescheduleBounds,
  resolveManualReprocessRateLimit,
  isWithinManualReprocessLimit,
} = await import("./whatsapp-extraction-rate-limits.ts?run=b6a");

test("the approved preliminary values are the defaults (decision #4)", () => {
  assert.equal(DEFAULT_EXTRACTION_MAX_BATCH, 20);
  assert.equal(DEFAULT_EXTRACTION_JOB_AGE_HORIZON_HOURS, 72);
  assert.equal(DEFAULT_EXTRACTION_RESCHEDULE_MIN_HOURS, 6);
  assert.equal(DEFAULT_EXTRACTION_RESCHEDULE_MAX_HOURS, 24);
  assert.equal(DEFAULT_MANUAL_REPROCESS_LIMIT, 3);
  assert.equal(DEFAULT_MANUAL_REPROCESS_WINDOW_MINUTES, 15);
  assert.equal(resolveExtractionMaxBatch({}), 20);
  assert.equal(resolveExtractionJobAgeHorizonMs({}), 72 * 60 * 60_000);
  assert.deepEqual(resolveExtractionRescheduleBounds({}), {
    minMs: 6 * 60 * 60_000,
    maxMs: 24 * 60 * 60_000,
  });
  assert.deepEqual(resolveManualReprocessRateLimit({}), {
    limit: 3,
    windowMs: 15 * 60_000,
  });
});

test("every value is a feature flag: env overrides, garbage falls back, caps hold", () => {
  assert.equal(
    resolveExtractionMaxBatch({ PRODUCT_EXTRACTION_MAX_BATCH: "7" }),
    7,
  );
  assert.equal(
    resolveExtractionMaxBatch({ PRODUCT_EXTRACTION_MAX_BATCH: "9999" }),
    50,
    "a runaway batch is capped",
  );
  assert.equal(
    resolveExtractionMaxBatch({ PRODUCT_EXTRACTION_MAX_BATCH: "abc" }),
    20,
  );
  assert.equal(
    resolveExtractionJobAgeHorizonMs({
      PRODUCT_EXTRACTION_JOB_AGE_HORIZON_HOURS: "12",
    }),
    12 * 60 * 60_000,
  );
  const bounds = resolveExtractionRescheduleBounds({
    PRODUCT_EXTRACTION_RESCHEDULE_MIN_HOURS: "10",
    PRODUCT_EXTRACTION_RESCHEDULE_MAX_HOURS: "4",
  });
  assert.equal(bounds.maxMs >= bounds.minMs, true, "min never exceeds max");
  assert.deepEqual(
    resolveManualReprocessRateLimit({
      PRODUCT_EXTRACTION_MANUAL_REPROCESS_LIMIT: "5",
      PRODUCT_EXTRACTION_MANUAL_REPROCESS_WINDOW_MINUTES: "30",
    }),
    { limit: 5, windowMs: 30 * 60_000 },
  );
});

test("the manual-reprocess sliding window admits 3 in 15 minutes and refuses the fourth", () => {
  const now = new Date("2026-12-18T12:00:00.000Z");
  const options = { limit: 3, windowMs: 15 * 60_000 };
  const presses = [
    new Date("2026-12-18T11:50:00.000Z"),
    new Date("2026-12-18T11:55:00.000Z"),
    new Date("2026-12-18T11:59:00.000Z"),
  ];
  assert.equal(isWithinManualReprocessLimit(presses, now, options), false);
  // one press ages out of the window → the next is admitted again
  assert.equal(
    isWithinManualReprocessLimit(presses.slice(1), now, options),
    true,
  );
  assert.equal(isWithinManualReprocessLimit([], now, options), true);
});

test("all four values are wired at their decision points (source guard)", () => {
  const extraction = readFileSync(
    new URL("./whatsapp-product-extraction.ts", import.meta.url),
    "utf8",
  );
  assert.ok(
    extraction.includes("resolveExtractionMaxBatch()"),
    "the claim batch must come from the 20 flag",
  );
  assert.ok(
    extraction.includes("resolveExtractionJobAgeHorizonMs()"),
    "the reschedule ladder must respect the 72h horizon flag",
  );
  assert.ok(
    extraction.includes("resolveExtractionRescheduleBounds()"),
    "the re-check gaps must come from the ≤6-24h flags",
  );
  const routes = readFileSync(
    new URL("../routes/product-extractions.ts", import.meta.url),
    "utf8",
  );
  assert.ok(
    routes.includes("manualReprocessRateLimit"),
    "the reprocess endpoint must carry the 3-in-15min limit",
  );
  assert.ok(
    routes.includes("resolveManualReprocessRateLimit()"),
    "the limit values must come from the feature flags",
  );
});
