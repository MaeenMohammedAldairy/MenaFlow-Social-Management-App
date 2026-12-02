import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyAiRouteError,
  sanitizeAiGeneratedPostDraft,
} from "./ai-route-error.ts";

test("classifyAiRouteError maps upstream failure classes without leaking vendor or server internals", () => {
  const cases = [
    [new Error("MISSING_AI_API_KEY"), 503],
    [new Error("OPENAI_HTTP_401"), 502],
    [new Error("GEMINI_HTTP_403"), 502],
    [new Error("OPENAI_HTTP_429"), 502],
    [new Error("GEMINI_HTTP_503"), 502],
    [new Error("fetch failed"), 502],
    [new Error("INCOMPLETE_RESPONSE"), 502],
    [new Error("PRODUCT_EXTRACTION_SCHEMA_INVALID"), 502],
    [new Error("unexpected crash"), 502],
  ];

  for (const [error, expectedStatus] of cases) {
    const result = classifyAiRouteError(error, "تعذّر إنشاء الرد.");
    assert.equal(result.status, expectedStatus);
    assert.doesNotMatch(result.message, /openai|gemini|api-server|http_\d+/i);
    assert.match(result.message, /[\u0600-\u06FF]/);
  }
});

test("sanitizeAiGeneratedPostDraft strips accidental markdown fences and outer quotes", () => {
  assert.equal(
    sanitizeAiGeneratedPostDraft("```markdown\nعرض نهاية الأسبوع الآن!\n```"),
    "عرض نهاية الأسبوع الآن!",
  );
  assert.equal(
    sanitizeAiGeneratedPostDraft("«عرض حصري لفترة محدودة»"),
    "عرض حصري لفترة محدودة",
  );
  assert.equal(
    sanitizeAiGeneratedPostDraft('"تخفيضات 20% على كل المنتجات"'),
    "تخفيضات 20% على كل المنتجات",
  );
  assert.equal(
    sanitizeAiGeneratedPostDraft("منشور جاهز بدون علامات"),
    "منشور جاهز بدون علامات",
  );
});
