/**
 * The reason code is the only thing that tells a merchant apart from a failed
 * job. `last_error` is free text, `status` is coarse, and a code that cannot be
 * explained is a silent failure with a label on it. So every code has to have
 * Arabic copy, an event, and a place in the database — and the mapping from
 * legacy `last_error` strings has to keep the meanings it already had.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  EXTRACTION_REASON_CODES,
  extractionEventForReason,
  extractionReasonFor,
  extractionDatabaseDiagnostic,
  extractionReasonMessage,
  isExtractionReasonCode,
  reasonCodeFromLastError,
  safeExtractionFailureMessage,
} from "./product-extraction-reasons.ts";
import { effectiveCheckValues } from "./test-support/migration-checks.mjs";

test("every reason code can be explained and recorded", () => {
  for (const code of EXTRACTION_REASON_CODES) {
    const message = extractionReasonMessage(code);
    assert.equal(typeof message, "string", `no Arabic copy for ${code}`);
    assert.ok(message.length > 0, `empty Arabic copy for ${code}`);
    assert.match(
      extractionEventForReason(code),
      /^EXTRACTION_[A-Z_]+$/,
      `${code} has no event name`,
    );
  }
});

test("the code list has no duplicates and no unknown members", () => {
  assert.equal(
    new Set(EXTRACTION_REASON_CODES).size,
    EXTRACTION_REASON_CODES.length,
  );
  for (const code of EXTRACTION_REASON_CODES) {
    assert.ok(isExtractionReasonCode(code), `${code} rejects itself`);
  }
  // Anything not on the list is refused rather than stored: a typo in a reason
  // is a job that fails on write, in the transaction that also writes the run.
  for (const bogus of ["RECORDED_", "record", "ALBUM_DONE", ""]) {
    assert.equal(isExtractionReasonCode(bogus), false);
  }
});

test("the database accepts exactly the codes the module can produce", () => {
  // Widened by a later migration, so the first file that declared this
  // constraint is not the authority — the chain is.
  const { values, declaredIn } = effectiveCheckValues(
    "mena_whatsapp_product_extraction_job_reason_check",
  );
  assert.ok(values && values.length > 0, "the reason CHECK parsed empty");
  assert.ok(declaredIn);
  assert.deepEqual(
    [...EXTRACTION_REASON_CODES].sort(),
    [...values].sort(),
    "the module and the database disagree about which reasons exist",
  );
});

test("a terminal transition must name its reason", () => {
  // A complete or failed job without a reason is the bug this module exists for:
  // two messages with a price ended as `complete` and left nothing behind.
  assert.equal(
    extractionReasonFor({ status: "complete", reason: "RECORDED" }),
    "RECORDED",
  );
  assert.throws(
    () => extractionReasonFor({ status: "failed", reason: null }),
    /PRODUCT_EXTRACTION_REASON_MISSING:failed:null/,
  );
  assert.throws(
    () => extractionReasonFor({ status: "complete", reason: "NOT_A_REASON" }),
    /PRODUCT_EXTRACTION_REASON_MISSING:complete:NOT_A_REASON/,
  );
});

test("legacy last_error values keep the meanings they already had", () => {
  // Twelve live jobs said FAILED_PERSISTENCE while the truth was in the request
  // body, so the provider prefixes must not fall through to a database label.
  const cases = [
    ["PRODUCT_TEXT_REQUIRED", "NEEDS_TEXT"],
    ["WHATSAPP_MEDIA_DOWNLOAD_PENDING", "WAITING_MEDIA"],
    ["WHATSAPP_MEDIA_DOWNLOAD_FAILED", "FAILED_MEDIA_UNRECOVERABLE"],
    ["WHATSAPP_CONTENT_ASSOCIATION_ALBUM_CONFLICT", "WAITING_ASSOCIATION"],
    [
      "WHATSAPP_ASSOCIATED_MESSAGE_UNAVAILABLE",
      "FAILED_ASSOCIATED_MESSAGE_UNAVAILABLE",
    ],
    ["PRODUCT_EXTRACTION_INVALID_RESPONSE", "FAILED_MODEL_RESPONSE"],
    ["PRODUCT_VISION_TIMEOUT", "FAILED_MODEL_RESPONSE"],
    ["GEMINI_429", "FAILED_MODEL_RESPONSE"],
    ["OPENAI_500", "FAILED_MODEL_RESPONSE"],
    ["MISSING_OPENAI_KEY", "FAILED_MODEL_RESPONSE"],
    [
      'Failed query: insert into "mena_product_extraction_suggestions"',
      "FAILED_PERSISTENCE",
    ],
    ["something else entirely", "FAILED_PERSISTENCE"],
  ];
  for (const [lastError, expected] of cases) {
    assert.equal(reasonCodeFromLastError(lastError), expected, lastError);
  }
  // No error is not a failure: a job with nothing wrong is `RECORDED`.
  assert.equal(reasonCodeFromLastError(null), "RECORDED");
  assert.equal(reasonCodeFromLastError(undefined), "RECORDED");
});

test("an album that finished and one that timed out are different successes", () => {
  // Both are successes — the offer was read either way — but the merchant's
  // sentence is not the same, and neither may be confused with lost photos.
  assert.equal(
    extractionEventForReason("RECORDED_ALBUM_COMPLETE"),
    "EXTRACTION_SUCCEEDED",
  );
  assert.equal(
    extractionEventForReason("RECORDED_ALBUM_SEALED_PARTIAL"),
    "EXTRACTION_SUCCEEDED",
  );
  assert.equal(
    extractionEventForReason("RECORDED_MEDIA_PARTIAL"),
    "EXTRACTION_SUCCEEDED",
  );
  assert.notEqual(
    extractionReasonMessage("RECORDED_ALBUM_COMPLETE"),
    extractionReasonMessage("RECORDED_ALBUM_SEALED_PARTIAL"),
  );
  assert.notEqual(
    extractionReasonMessage("RECORDED_ALBUM_SEALED_PARTIAL"),
    extractionReasonMessage("RECORDED_MEDIA_PARTIAL"),
    "a deadline must not read like a lost photo",
  );
});

test("database errors preserve a safe SQLSTATE without saving SQL or parameters", () => {
  const error = new Error(
    "Failed query: insert into products values (private)",
    { cause: { code: "23505", detail: "private" } },
  );
  assert.equal(safeExtractionFailureMessage(error), "DATABASE_ERROR:23505");
  assert.equal(
    reasonCodeFromLastError(safeExtractionFailureMessage(error)),
    "FAILED_PERSISTENCE",
  );
  assert.equal(
    safeExtractionFailureMessage(new Error("Failed query: private")),
    "DATABASE_ERROR",
  );
  assert.equal(
    safeExtractionFailureMessage(
      new Error("Failed query: private", { cause: { code: "secret" } }),
    ),
    "DATABASE_ERROR",
  );
  assert.equal(
    safeExtractionFailureMessage(
      new Error("PRODUCT_EXTRACTION_SHARED_SOURCE_NEEDS_EVIDENCE"),
    ),
    "PRODUCT_EXTRACTION_SHARED_SOURCE_NEEDS_EVIDENCE",
  );
});

test("database diagnostics expose only allowlisted metadata, never SQL or values", () => {
  const error = Object.assign(
    new Error("Failed query: private", {
      cause: {
        code: "22P02",
        message: 'invalid input syntax for type numeric: "private-value"',
      },
    }),
    {
      query:
        'insert into "mena_product_extraction_suggestions" ("extracted_data") values ($1)',
      params: ["private-value"],
    },
  );
  assert.deepEqual(extractionDatabaseDiagnostic(error), {
    operation: "insert",
    table: "mena_product_extraction_suggestions",
    inputType: "numeric",
  });
  const hostile = Object.assign(
    new Error("Failed query: secret", {
      cause: {
        message:
          'invalid input syntax for type private-secret: "private-value"',
      },
    }),
    { query: 'select * from "private-secret"', params: ["private-value"] },
  );
  assert.deepEqual(extractionDatabaseDiagnostic(hostile), {
    operation: "select",
    table: null,
    inputType: null,
  });
  assert.equal(extractionDatabaseDiagnostic(new Error("private")), null);
  assert.deepEqual(
    extractionDatabaseDiagnostic(new Error("Failed query: private")),
    { operation: null, table: null, inputType: null },
  );
});
