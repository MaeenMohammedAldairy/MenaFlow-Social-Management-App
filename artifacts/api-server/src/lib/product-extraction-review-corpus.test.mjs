import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  redactExtractionPii,
  redactReviewFixturePii,
  reviewFixturesFromSuggestions,
} from "./product-extraction-fixtures.ts";
import {
  assertCorpusCaseDiscriminating,
  evaluateNormalizedCorpusCase,
} from "./product-extraction-corpus-eval.ts";

/**
 * Replays PII-redacted merchant review fixtures exported by
 * `pnpm run db:export:product-review-fixtures` (default output lives in the
 * gitignored `var/review-fixtures/` directory; override with
 * `MENAFLOW_REVIEW_CORPUS_PATH`). This is a normalization replay, not an
 * accuracy measure: the export contains original predictions, not corrections.
 */
const corpusPath =
  process.env.MENAFLOW_REVIEW_CORPUS_PATH?.trim() ||
  new URL(
    "../../../../var/review-fixtures/product-extraction.reviewed.jsonl",
    import.meta.url,
  ).pathname;

let cases = [];
try {
  cases = (await readFile(corpusPath, "utf8"))
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

test("exported merchant review fixtures replay recorded predictions without PII", (context) => {
  if (cases.length === 0) {
    context.skip(
      "no exported merchant review fixtures (run db:export:product-review-fixtures)",
    );
    return;
  }
  for (const benchmarkCase of cases) {
    assert.match(benchmarkCase.caseId, /^rev-[0-9a-f]{12}$/, "hashed case id");
    assert.equal(benchmarkCase.source, "merchant_review");
    const serialized = JSON.stringify(benchmarkCase);
    assert.doesNotMatch(
      serialized,
      /(?:\+?967|\+?966|05\d{8}|77\d{7})\d*/u,
      "no raw phone numbers",
    );
    for (const field of benchmarkCase.incorrectFields ?? []) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(benchmarkCase.verdicts, field),
        `${benchmarkCase.caseId}: ${field} recorded as incorrect`,
      );
    }
    assert.deepEqual(
      evaluateNormalizedCorpusCase(benchmarkCase),
      [],
      benchmarkCase.caseId,
    );
  }
});

test("Finding 11: fixture export redacts phones, JIDs, links and emails while preserving prices and SKUs", () => {
  const raw =
    "فستان سهرة موديل 23505 السعر 15000 ريال يمني. للتواصل: 777123456 أو +967 77 765 4321 واتس https://wa.me/967777654321 بريد shop@example.com مجموعة 120363@g.us";
  const redacted = redactExtractionPii(raw);
  assert.match(redacted, /23505/);
  assert.match(redacted, /15000 ريال يمني/);
  assert.doesNotMatch(
    redacted,
    /777123456|777654321|wa\.me|shop@example\.com|120363@g\.us/,
  );
  assert.match(redacted, /<PHONE>/);
  assert.match(redacted, /<URL>/);
  assert.match(redacted, /<EMAIL>/);
  assert.match(redacted, /<JID>/);

  const suggestion = {
    id: "suggestion-secret-id",
    classification: "product",
    extractedData: {
      name: "فستان سهرة",
      sku: "23505",
      aliases: [],
      description: "للتواصل 777123456",
      price: "15000",
      currency: "YER",
      availability: "in_stock",
    },
    evidence: { description: "للتواصل 777123456" },
    confidence: { name: 0.95 },
    fieldReview: { price: true, description: false },
    aiModel: "gpt-test",
    reviewedAt: "2026-12-01T00:00:00.000Z",
    sources: [
      {
        id: "real-message-uuid",
        groupId: "real-group-uuid",
        messageTimestamp: "2026-12-01T00:00:00.000Z",
        replyToMessageId: null,
        text: "فستان سهرة موديل 23505 بسعر ١٥٠٠٠ ريال يمني، متوفر. للتواصل 777123456",
      },
    ],
  };
  const [fixture] = reviewFixturesFromSuggestions([suggestion]);
  assert.ok(fixture);
  const serialized = JSON.stringify(fixture);
  assert.doesNotMatch(
    serialized,
    /777123456|real-message-uuid|suggestion-secret-id/,
  );
  assert.match(serialized, /23505/);
  assertCorpusCaseDiscriminating(fixture);
  assert.equal(
    redactReviewFixturePii(
      fixture,
    ).target.products[0].data.description.includes("<PHONE>"),
    true,
  );
});
