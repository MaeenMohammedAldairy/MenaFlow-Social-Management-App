import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { normalizeProductExtractionResponse } from "./product-extraction.ts";
import {
  assertCorpusCaseDiscriminating,
  buildNoisyModelPayload,
  evaluateNormalizedCorpusCase,
  scorePredictionsAgainstCorpus,
} from "./product-extraction-corpus-eval.ts";

const benchmarkUrl = new URL(
  "./product-extraction.synthetic.jsonl",
  import.meta.url,
);
const cases = (await readFile(benchmarkUrl, "utf8"))
  .split(/\r?\n/u)
  .filter(Boolean)
  .map((line) => JSON.parse(line));

test("synthetic golden corpus replays field-by-field through grounding and rejects mutations", () => {
  assert.ok(
    cases.length >= 14,
    "golden corpus covers the 6 originals + grouping/SKU journey edge cases",
  );
  for (const benchmarkCase of cases) {
    assertCorpusCaseDiscriminating(benchmarkCase);
  }
  const score = scorePredictionsAgainstCorpus(cases, (benchmarkCase) =>
    normalizeProductExtractionResponse(
      buildNoisyModelPayload(benchmarkCase),
      benchmarkCase.messages,
    ),
  );
  assert.equal(score.accuracy, 1, JSON.stringify(score.failures.slice(0, 3)));
});

test("synthetic benchmark keeps conflicting prices and incomplete products for review", () => {
  const conflicting = cases.find(
    ({ caseId }) => caseId === "syn-003-conflicting-prices",
  );
  const incomplete = cases.find(
    ({ caseId }) => caseId === "syn-006-incomplete-product",
  );

  assert.ok(conflicting);
  assert.ok(incomplete);
  assert.deepEqual(evaluateNormalizedCorpusCase(conflicting), []);
  assert.deepEqual(evaluateNormalizedCorpusCase(incomplete), []);

  const conflictResult = normalizeProductExtractionResponse(
    buildNoisyModelPayload(conflicting),
    conflicting.messages,
  ).candidates[0];
  const incompleteResult = normalizeProductExtractionResponse(
    buildNoisyModelPayload(incomplete),
    incomplete.messages,
  ).candidates[0];

  assert.equal(conflictResult.data.price, null);
  assert.equal(conflictResult.complete, false);
  assert.equal(incompleteResult.data.name, "مصباح LED صغير");
  assert.equal(incompleteResult.complete, false);
});
