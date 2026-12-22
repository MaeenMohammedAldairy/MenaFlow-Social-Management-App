import assert from "node:assert/strict";
import test from "node:test";
import { normalizeProductExtractionResponse } from "./product-extraction.ts";
import {
  buildSimulatedPerfectPayload,
  scoreLiveEvalCase,
  simulateLiveEvalCase,
  summarizeLiveEvalResults,
} from "./product-extraction-live-eval.ts";
import { GOLDEN_EXTRACTION_CASES } from "./product-extraction-live-eval-corpus.ts";

function sourcesFor(evalCase) {
  return evalCase.sources.map((source) => ({
    id: source.id,
    groupId: "live-eval",
    messageTimestamp: "2026-12-21T00:00:00.000Z",
    replyToMessageId: null,
    text: source.text,
  }));
}

function simulatedCandidates(evalCase) {
  const { candidates } = normalizeProductExtractionResponse(
    buildSimulatedPerfectPayload(evalCase),
    sourcesFor(evalCase),
  );
  const claimed = new Set(
    candidates
      .filter((candidate) => candidate.classification === "product")
      .flatMap((candidate) => candidate.sourceMessageIds),
  );
  return {
    candidates,
    nonProductSourceIds: evalCase.sources
      .map((source) => source.id)
      .filter((id) => !claimed.has(id)),
  };
}

function caseById(id) {
  return GOLDEN_EXTRACTION_CASES.find((evalCase) => evalCase.id === id);
}

test("golden corpus is structurally sound and covers the reference ad", () => {
  const ids = GOLDEN_EXTRACTION_CASES.map((evalCase) => evalCase.id);
  assert.equal(new Set(ids).size, ids.length, "case ids must be unique");
  assert.ok(ids.includes("reference-dragon-egg"));
  for (const evalCase of GOLDEN_EXTRACTION_CASES) {
    assert.ok(evalCase.sources.length > 0, `${evalCase.id} needs sources`);
    for (const expected of evalCase.expectedProducts) {
      const cited =
        expected.sourceId ??
        evalCase.sources.find((source) => source.text.includes(expected.name))
          ?.id;
      assert.ok(cited, `${evalCase.id}: name must appear verbatim in a source`);
    }
  }
});

test("simulated perfect answers pass every golden case end to end", () => {
  // Proves the corpus expectations are reachable through the production
  // normalizer's grounding rules — the corpus cannot demand what the
  // deterministic layer would reject before a live model is even called.
  for (const evalCase of GOLDEN_EXTRACTION_CASES) {
    const result = simulateLiveEvalCase(evalCase);
    const failures = result.checks.filter((check) => !check.ok);
    assert.equal(
      result.passed,
      true,
      `${evalCase.id} failed simulation: ${JSON.stringify(failures)}`,
    );
  }
});

test("scorer rejects a wrong price instead of passing vacuously", () => {
  const evalCase = caseById("sar-single-price");
  const { candidates, nonProductSourceIds } = simulatedCandidates(evalCase);
  candidates[0].data.price = "999";
  const result = scoreLiveEvalCase(evalCase, candidates, nonProductSourceIds);
  assert.equal(result.passed, false);
  const priceCheck = result.checks.find((check) => check.field === "price");
  assert.equal(priceCheck.ok, false);
  assert.equal(priceCheck.actual, "999");
});

test("scorer rejects a description leaking price or contact digits", () => {
  const evalCase = caseById("reference-dragon-egg");
  const { candidates, nonProductSourceIds } = simulatedCandidates(evalCase);
  candidates[0].data.description = `${candidates[0].data.description} السعر 4750 ريال`;
  const result = scoreLiveEvalCase(evalCase, candidates, nonProductSourceIds);
  assert.equal(result.passed, false);
  assert.equal(
    result.checks.find((check) => check.field === "description").ok,
    false,
  );
});

test("scorer rejects missing and unexpected products", () => {
  const evalCase = caseById("reference-dragon-egg");
  const missing = scoreLiveEvalCase(evalCase, [], ["ref-1"]);
  assert.equal(missing.passed, false);
  assert.equal(
    missing.checks.find((check) => check.field === "name").ok,
    false,
  );

  const { candidates, nonProductSourceIds } = simulatedCandidates(evalCase);
  const extra = structuredClone(candidates[0]);
  extra.data = { ...extra.data, name: "منتج مختلق إضافي" };
  const withExtra = scoreLiveEvalCase(
    evalCase,
    [...candidates, extra],
    nonProductSourceIds,
  );
  assert.equal(withExtra.passed, false);
  assert.equal(
    withExtra.checks.find((check) => check.field === "classification").ok,
    false,
  );
});

test("summary aggregates per-field pass rates", () => {
  const results = GOLDEN_EXTRACTION_CASES.map((evalCase) =>
    simulateLiveEvalCase(evalCase),
  );
  const summary = summarizeLiveEvalResults(results);
  assert.equal(summary.total, GOLDEN_EXTRACTION_CASES.length);
  assert.equal(summary.passed, GOLDEN_EXTRACTION_CASES.length);
  assert.equal(summary.fields.price.rate, 1);
  assert.ok(summary.fields.description.total > 0);
  assert.ok(summary.fields.options.total > 0);
});
