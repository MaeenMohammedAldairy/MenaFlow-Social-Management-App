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
  createJsonbSanitizeStats,
  extractionEventForReason,
  extractionReasonFor,
  extractionDatabaseDiagnostic,
  extractionReasonMessage,
  formatFiniteNumeric,
  isExtractionReasonCode,
  normalizeMatchScore,
  reasonCodeFromLastError,
  safeExtractionFailureMessage,
  sanitizeConfidenceRecord,
  sanitizeJsonbValue,
  sanitizePostgresText,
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
    [
      "PRODUCT_VISION_MEDIA_READ_FAILED:READ_HTTP_503",
      "FAILED_MEDIA_UNRECOVERABLE",
    ],
    [
      "PRODUCT_VISION_MEDIA_READ_FAILED:CONFIGURATION",
      "FAILED_MEDIA_UNRECOVERABLE",
    ],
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
  // 22P02 JSONB, Unicode escape, encoding, timestamp, and extraction events table diagnostics.
  const unicodeErr = Object.assign(
    new Error("Failed query: insert", {
      cause: {
        code: "22P02",
        message: "unsupported Unicode escape sequence",
      },
    }),
    {
      query:
        'insert into "mena_product_extraction_suggestions" ("extracted_data") values ($1)',
    },
  );
  assert.deepEqual(extractionDatabaseDiagnostic(unicodeErr), {
    operation: "insert",
    table: "mena_product_extraction_suggestions",
    inputType: "unicode_escape",
  });
  const jsonbErr = Object.assign(
    new Error("Failed query: insert", {
      cause: {
        code: "22P02",
        message: 'invalid input syntax for type jsonb: "bad"',
      },
    }),
    {
      query:
        'insert into "mena_product_extraction_events" ("context") values ($1)',
    },
  );
  assert.deepEqual(extractionDatabaseDiagnostic(jsonbErr), {
    operation: "insert",
    table: "mena_product_extraction_events",
    inputType: "jsonb",
  });
  const tsErr = Object.assign(
    new Error("Failed query: update", {
      cause: {
        code: "22007",
        message: 'invalid input syntax for type timestamp with time zone: "x"',
      },
    }),
    {
      query:
        'update "mena_whatsapp_product_extraction_jobs" set next_run_at = $1',
    },
  );
  assert.deepEqual(extractionDatabaseDiagnostic(tsErr), {
    operation: "update",
    table: "mena_whatsapp_product_extraction_jobs",
    inputType: "timestamp with time zone",
  });
  const directCodeErr = Object.assign(new Error("Failed query: private"), {
    code: "22P02",
  });
  assert.equal(
    safeExtractionFailureMessage(directCodeErr),
    "DATABASE_ERROR:22P02",
  );
  assert.equal(
    reasonCodeFromLastError("AI_PROVIDER_COOLING_DOWN"),
    "FAILED_MODEL_RESPONSE",
  );
});

test("sanitizePostgresText and sanitizeJsonbValue clean NUL bytes, lone surrogates, non-finite numbers, and cycles", () => {
  // Valid Arabic + valid 4-byte emoji pair must remain untouched.
  assert.equal(
    sanitizePostgresText("مشط حراري 🔥 السعر 5000"),
    "مشط حراري 🔥 السعر 5000",
  );
  // NUL bytes and unpaired surrogates (e.g. from UTF-16 slicing an emoji) are stripped.
  assert.equal(sanitizePostgresText("قبل\u0000بعد"), "قبلبعد");
  assert.equal(sanitizePostgresText(`ساعة \uD83D نص`), "ساعة  نص");
  assert.equal(sanitizePostgresText(`ساعة \uDD25 نص`), "ساعة  نص");
  assert.equal(sanitizePostgresText("🔥".slice(0, 1)), "");

  const cyclic = {
    name: "منتج\u0000\uD83D",
    ok: 0.75,
    bad: NaN,
    inf: Infinity,
    neg: -Infinity,
    undef: undefined,
  };
  cyclic.self = cyclic;
  const cleaned = sanitizeJsonbValue({
    ["مفتاح\u0000"]: [
      1,
      undefined,
      NaN,
      "عربي 😎",
      "\uD800",
      new Date("2026-12-16T00:00:00.000Z"),
      new Date("invalid"),
    ],
    nested: cyclic,
  });
  assert.deepEqual(cleaned, {
    مفتاح: [1, null, null, "عربي 😎", "", "2026-12-16T00:00:00.000Z", null],
    nested: {
      name: "منتج",
      ok: 0.75,
      bad: null,
      inf: null,
      neg: null,
      self: null,
    },
  });
});

test("formatFiniteNumeric guards numeric(5,4) columns against NaN, Infinity, and out-of-range values", () => {
  assert.equal(formatFiniteNumeric(0.95, { min: 0, max: 1, scale: 4 }), "0.95");
  assert.equal(formatFiniteNumeric(1, { min: 0, max: 1, scale: 4 }), "1");
  assert.equal(formatFiniteNumeric(0, { min: 0, max: 1, scale: 4 }), "0");
  assert.equal(formatFiniteNumeric(-0, { min: 0, max: 1, scale: 4 }), "0");
  assert.equal(
    formatFiniteNumeric(0.123456, { min: 0, max: 1, scale: 4 }),
    "0.1235",
  );
  assert.equal(formatFiniteNumeric(NaN, { min: 0, max: 1, scale: 4 }), "0");
  assert.equal(
    formatFiniteNumeric(Infinity, { min: 0, max: 1, scale: 4 }),
    "0",
  );
  assert.equal(
    formatFiniteNumeric(-Infinity, { min: 0, max: 1, scale: 4 }),
    "0",
  );
  assert.equal(
    formatFiniteNumeric(undefined, { min: 0, max: 1, scale: 4 }),
    "0",
  );
  assert.equal(formatFiniteNumeric(42, { min: 0, max: 1, scale: 4 }), "1");
  assert.equal(formatFiniteNumeric(-5, { min: 0, max: 1, scale: 4 }), "0");
});

test("sanitizeJsonbValue drops prototype-pollution keys and avoids silent overwrite on key collisions", () => {
  const payload = JSON.parse(
    '{"__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"bad":2},"safe":"ok"}',
  );
  payload["__pro\u0000to__"] = { sneaky: true };
  const stats = createJsonbSanitizeStats();
  const cleaned = sanitizeJsonbValue(payload, stats);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.hasOwn(cleaned, "__proto__"), false);
  assert.equal(Object.hasOwn(cleaned, "constructor"), false);
  assert.equal(Object.hasOwn(cleaned, "prototype"), false);
  assert.equal(Object.getPrototypeOf(cleaned), Object.prototype);
  assert.equal(cleaned.safe, "ok");
  assert.equal(stats.droppedUnsafeKeys, 4);

  // Dirty key arriving BEFORE clean key: exact clean key wins and dirty entry is preserved under __dup_1.
  const dirtyFirst = { "name\u0000": "قديم", name: "ساعة ذكية ⌚" };
  const c1Stats = createJsonbSanitizeStats();
  const c1 = sanitizeJsonbValue(dirtyFirst, c1Stats);
  assert.deepEqual(c1, { name: "ساعة ذكية ⌚", name__dup_1: "قديم" });
  assert.equal(c1Stats.renamedCollisions, 1);

  // Clean key arriving BEFORE dirty key: exact clean key stays and dirty entry becomes __dup_1.
  const cleanFirst = { name: "ساعة ذكية ⌚", "name\u0000": "قديم" };
  const c2 = sanitizeJsonbValue(cleanFirst);
  assert.deepEqual(c2, { name: "ساعة ذكية ⌚", name__dup_1: "قديم" });
});

test("normalizeMatchScore and sanitizeConfidenceRecord reject invalid numbers without fabricating valid scores", () => {
  assert.deepEqual(normalizeMatchScore(0.87654), {
    formatted: "0.8765",
    invalid: false,
  });
  assert.deepEqual(normalizeMatchScore(-0), { formatted: "0", invalid: false });
  assert.deepEqual(normalizeMatchScore(NaN), {
    formatted: null,
    invalid: true,
    reason: "non_finite",
  });
  assert.deepEqual(normalizeMatchScore(Infinity), {
    formatted: null,
    invalid: true,
    reason: "non_finite",
  });
  assert.deepEqual(normalizeMatchScore(1.5), {
    formatted: null,
    invalid: true,
    reason: "out_of_range",
  });
  assert.deepEqual(normalizeMatchScore(-0.01), {
    formatted: null,
    invalid: true,
    reason: "out_of_range",
  });

  const stats = createJsonbSanitizeStats();
  const conf = sanitizeConfidenceRecord(
    {
      name: 0.9,
      price: NaN,
      sku: Infinity,
      badHigh: 2,
      badNeg: -0.5,
      zero: -0,
      nullVal: null,
      constructor: 0.5,
    },
    stats,
  );
  assert.deepEqual(conf, { name: 0.9, zero: 0 });
  assert.equal(stats.nonFiniteNumbers, 5);
  assert.equal(stats.droppedUnsafeKeys, 1);
});

test("rawExtractionResponse and event.context payloads keep Arabic/emoji while stripping NUL and lone surrogates", async () => {
  const highSurrogate = "\uD83D";
  const rawEnvelope = sanitizeJsonbValue({
    model: "gemini-2.5-flash",
    promptVersion: "v1",
    candidates: 1,
    response: sanitizePostgresText(
      `سماعة أصلية 🎧\u0000 وصف ${highSurrogate} ممتاز`.slice(0, 20_000),
    ),
  });
  assert.equal(rawEnvelope.response, "سماعة أصلية 🎧 وصف  ممتاز");

  // Verify `recordExtractionEvent` sanitizes `context` centrally at runtime.
  const { build } = await import("esbuild");
  const { readFileSync } = await import("node:fs");
  const intakePath = new URL("./product-intake-service.ts", import.meta.url)
    .pathname;
  const inserted = [];
  globalThis.__intakeEventTest = {
    db: {
      insert: () => ({
        values: async (row) => {
          inserted.push(row);
        },
      }),
    },
    table: { __t: "menaProductExtractionEvents" },
  };
  try {
    const out = await build({
      entryPoints: [intakePath],
      bundle: true,
      write: false,
      format: "esm",
      platform: "node",
      plugins: [
        {
          name: "stub-intake",
          setup(b) {
            b.onResolve({ filter: /^@workspace\/db$/ }, () => ({
              path: "@workspace/db",
              namespace: "s",
            }));
            b.onResolve({ filter: /^\.\/owner-access\.ts$/ }, () => ({
              path: "owner-access",
              namespace: "s",
            }));
            b.onLoad({ filter: /.*/, namespace: "s" }, ({ path: p }) => {
              if (p === "@workspace/db") {
                return {
                  contents: `
                    const t = new Proxy({}, { get: (_, k) => String(k) });
                    export const db = globalThis.__intakeEventTest.db;
                    export const menaProductExtractionEvents = globalThis.__intakeEventTest.table;
                    export const products = t, productExtractionJobs = t, productExtractionSuggestions = t, productExtractionSources = t, whatsappProductExtractionJobs = t, workspaces = t, workspaceMembers = t, workspaceOnboarding = t, workspaceSubscriptions = t, menaWhatsAppMessages = t, menaProductMatchCandidates = t, menaProductChanges = t;
                  `,
                };
              }
              return {
                contents: `export const canWriteProducts = () => true; export const isLocalAuthDisabled = () => false; export const requestOwnerId = () => "owner-1";`,
              };
            });
          },
        },
      ],
    });
    const url = `data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`;
    const { recordExtractionEvent } = await import(url);
    const dirtyCtx = JSON.parse(
      '{"__proto__":{"polluted":true},"note\\u0000":"قديم","note":"سماعة 🎧\\u0000"}',
    );
    dirtyCtx.badNum = NaN;
    await recordExtractionEvent({
      workspaceId: "ws-1",
      event: "EXTRACTION_COMPLETED",
      context: dirtyCtx,
    });
    assert.equal(inserted.length, 1);
    assert.equal({}.polluted, undefined);
    assert.equal(Object.hasOwn(inserted[0].context, "__proto__"), false);
    assert.deepEqual(inserted[0].context, {
      note: "سماعة 🎧",
      note__dup_1: "قديم",
      badNum: null,
    });
  } finally {
    delete globalThis.__intakeEventTest;
  }

  const extractionSource = readFileSync(
    new URL("./whatsapp-product-extraction.ts", import.meta.url),
    "utf8",
  );
  assert.match(
    extractionSource,
    /rawExtractionResponse:\s*sanitizedRawResponse/,
  );
  assert.match(
    extractionSource,
    /response:\s*sanitizePostgresText\(extraction\.rawResponse\.slice\(0,\s*20_000\)\)/,
  );
});
