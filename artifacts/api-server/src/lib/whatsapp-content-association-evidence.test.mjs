import assert from "node:assert/strict";
import test from "node:test";
import "./test-support/ts-extension-hooks.mjs";
import { whatsappAssociationEvidenceColumns } from "./whatsapp-content-association-logic.ts";

test("an accepted edge keeps the rule, the confidence and the whole blob", () => {
  const columns = whatsappAssociationEvidenceColumns("accepted", {
    rule: "vision",
    confidence: 0.75,
    autoAcceptable: true,
    gapMs: 11_000,
    matchedWords: ["طقم", "عطر"],
    visionScore: 7.5,
    note: "mixed_album",
    cause: "targets",
    analyzedImages: 4,
    expectedImages: 4,
  });
  assert.equal(columns.rule, "vision");
  assert.equal(columns.confidence, 0.75);
  assert.deepEqual(columns.evidence, {
    rule: "vision",
    confidence: 0.75,
    autoAcceptable: true,
    gapMs: 11_000,
    matchedWords: ["طقم", "عطر"],
    visionScore: 7.5,
    note: "mixed_album",
    cause: "targets",
    analyzedImages: 4,
    expectedImages: 4,
  });
});

test("only an acceptance carries grounds; a rejection or dismissal clears them", () => {
  const evidence = { rule: "vision", confidence: 0.8, matchedWords: ["عطر"] };
  for (const decision of ["rejected", "dismissed"]) {
    assert.deepEqual(whatsappAssociationEvidenceColumns(decision, evidence), {
      evidence: null,
      confidence: null,
      rule: null,
    });
  }
});

test("an acceptance with no evidence records nothing rather than guessing", () => {
  assert.deepEqual(whatsappAssociationEvidenceColumns("accepted", undefined), {
    evidence: null,
    confidence: null,
    rule: null,
  });
  assert.deepEqual(whatsappAssociationEvidenceColumns("accepted", null), {
    evidence: null,
    confidence: null,
    rule: null,
  });
});

test("a missing rule or confidence still records the rest of the blob", () => {
  const columns = whatsappAssociationEvidenceColumns("accepted", {
    matchedWords: ["مكنسة"],
  });
  assert.equal(columns.rule, null);
  assert.equal(columns.confidence, null);
  assert.deepEqual(columns.evidence, { matchedWords: ["مكنسة"] });
});

test("a blank rule is not stored as an empty rule name", () => {
  for (const rule of ["", "   ", null, undefined]) {
    assert.equal(
      whatsappAssociationEvidenceColumns("accepted", { rule, confidence: 0.5 })
        .rule,
      null,
      `rule ${JSON.stringify(rule)} must not be recorded`,
    );
  }
  assert.equal(
    whatsappAssociationEvidenceColumns("accepted", { rule: " proximity " })
      .rule,
    "proximity",
    "surrounding whitespace is not part of the rule name",
  );
});

test("confidence is clamped into 0..1 and never stores a non-finite number", () => {
  const clamp = (confidence) =>
    whatsappAssociationEvidenceColumns("accepted", {
      rule: "vision",
      confidence,
    }).confidence;
  assert.equal(clamp(0.42), 0.42);
  assert.equal(clamp(0), 0);
  assert.equal(clamp(1), 1);
  assert.equal(clamp(1.4), 1);
  assert.equal(clamp(-3), 0);
  assert.equal(clamp(Number.NaN), null);
  assert.equal(clamp(Number.POSITIVE_INFINITY), null);
  assert.equal(
    clamp("0.9"),
    null,
    "a stringified confidence is not a confidence",
  );
  assert.equal(clamp(undefined), null);
});

test("the stored blob is jsonb-safe: no undefined members and no NaN", () => {
  const columns = whatsappAssociationEvidenceColumns("accepted", {
    rule: "lexical",
    confidence: 0.6,
    sharedModels: undefined,
    visionScore: Number.NaN,
    cause: null,
  });
  assert.deepEqual(columns.evidence, {
    rule: "lexical",
    confidence: 0.6,
    visionScore: null,
    cause: null,
  });
  assert.ok(!JSON.stringify(columns.evidence).includes("undefined"));
});

test("an empty blob stores no evidence row value but keeps the rule", () => {
  const columns = whatsappAssociationEvidenceColumns("accepted", {
    rule: "reply",
  });
  assert.equal(columns.rule, "reply");
  assert.deepEqual(columns.evidence, { rule: "reply" });
});

test("a blob that cannot be serialized does not take the acceptance down with it", () => {
  const circular = { rule: "vision", confidence: 0.5 };
  circular.self = circular;
  const columns = whatsappAssociationEvidenceColumns("accepted", circular);
  assert.equal(columns.evidence, null);
  assert.equal(columns.confidence, 0.5);
  assert.equal(columns.rule, "vision");
});
