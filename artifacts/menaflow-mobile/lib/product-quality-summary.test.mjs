import assert from "node:assert/strict";
import test from "node:test";

import { productQualityRows } from "./product-quality-summary.ts";

const healthyProvider = {
  coolingDown: false,
  remainingMs: 0,
  lastReason: null,
  failureStreak: 0,
};

const base = {
  events: [],
  suggestions: [],
  extractionSucceeded: 40,
  extractionFailed: 0,
  reprocessed: 0,
  proposalsAccepted: 0,
  merges: 0,
  links: [],
  pendingLinksNow: 0,
  providers: { openai: healthyProvider, gemini: healthyProvider },
  conversionRate: 0.5,
  daily: [],
};

test("quality rows lead with conversion and success counts", () => {
  const rows = productQualityRows(base);
  assert.equal(rows[0].key, "conversion");
  assert.equal(rows[0].value, "50٪");
  assert.ok(rows.some((row) => row.key === "extractionSucceeded"));
});

test("pending links and failures are attention rows, quiet states stay silent", () => {
  const loud = productQualityRows({
    ...base,
    pendingLinksNow: 9,
    extractionFailed: 3,
    merges: 2,
    proposalsAccepted: 1,
    links: [{ status: "accepted", total: 12 }],
  });
  const byKey = new Map(loud.map((row) => [row.key, row]));
  assert.equal(byKey.get("pendingLinks").attention, true);
  assert.equal(byKey.get("pendingLinks").value, "9");
  assert.equal(byKey.get("extractionFailed").attention, true);
  assert.equal(byKey.get("merges").value, "2");
  assert.equal(byKey.get("linksAccepted").value, "12");
  assert.equal(byKey.get("proposalsAccepted").value, "1");

  const quietKeys = productQualityRows(base).map((row) => row.key);
  assert.ok(!quietKeys.includes("pendingLinks"));
  assert.ok(!quietKeys.includes("extractionFailed"));
  assert.ok(!quietKeys.includes("merges"));
});

test("a cooling provider is named while its fallback keeps answering", () => {
  const oneDown = productQualityRows({
    ...base,
    providers: {
      openai: {
        ...healthyProvider,
        coolingDown: true,
        remainingMs: 240_000,
        failureStreak: 2,
      },
      gemini: healthyProvider,
    },
  });
  const fallback = oneDown.find((row) => row.key === "providerFallback");
  assert.ok(fallback);
  assert.equal(fallback.attention, true);
  assert.match(fallback.label, /OpenAI/);
  assert.match(fallback.label, /البديل يعمل/);

  const bothDown = productQualityRows({
    ...base,
    providers: {
      openai: { ...healthyProvider, coolingDown: true },
      gemini: { ...healthyProvider, coolingDown: true },
    },
  });
  const down = bothDown.find((row) => row.key === "providersDown");
  assert.ok(down);
  assert.equal(down.attention, true);
  assert.ok(!bothDown.some((row) => row.key === "providerFallback"));

  const quietKeys = productQualityRows(base).map((row) => row.key);
  assert.ok(!quietKeys.includes("providerFallback"));
  assert.ok(!quietKeys.includes("providersDown"));
});
