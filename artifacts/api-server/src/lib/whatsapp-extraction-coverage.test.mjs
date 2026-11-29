import assert from "node:assert/strict";
import test from "node:test";
import { whatsappExtractionCoverage } from "./whatsapp-extraction-coverage.ts";

const source = (messageId, suggestionId) => ({ messageId, suggestionId });
const suggestion = (id, date, ids) => ({ id, createdAt: new Date(date), extractedData: ids === null ? {} : { analyzed_message_ids: ids } });

test("compares the complete read snapshot rather than a candidate's evidence", () => {
  const suggestions = [suggestion("s", "2026-01-01", ["a", "b", "c"])];
  const sources = [source("a", "s")]; // one candidate cited only one of three inputs
  assert.equal(whatsappExtractionCoverage(["a", "b", "c"], sources, suggestions), "current");
  assert.equal(whatsappExtractionCoverage(["a", "b", "c", "d"], sources, suggestions), "changed");
  assert.equal(whatsappExtractionCoverage(["a", "b"], sources, suggestions), "changed");
});

test("uses latest reading; legacy and ambiguous results are not guessed", () => {
  const sources = [source("a", "old"), source("a", "new")];
  const old = suggestion("old", "2026-01-01", ["a"]);
  const latest = suggestion("new", "2026-02-01", ["a", "b"]);
  assert.equal(whatsappExtractionCoverage(["a", "b"], sources, [old, latest]), "current");
  assert.equal(whatsappExtractionCoverage(["a"], sources, [old, latest]), "changed");
  assert.equal(whatsappExtractionCoverage(["a"], sources, [suggestion("old", "2026-01-01", null)]), "unknown");
  assert.equal(whatsappExtractionCoverage(["a"], [], [], true), "unknown");
  assert.equal(whatsappExtractionCoverage(["a"], [], []), "not_analyzed");
});

test("group status favors active work, then the newest terminal outcome", async () => {
  const { whatsappGroupJobDisplay } = await import("./whatsapp-extraction-coverage.ts");
  const job = (messageId, status, lastError, day) => ({ messageId, status, lastError, updatedAt: new Date(`2026-01-${day}T00:00:00Z`) });
  const needsText = job("a", "complete", "PRODUCT_TEXT_REQUIRED", "02");
  assert.deepEqual(whatsappGroupJobDisplay(["a"], [needsText]), { status: null, outcome: "needs_text" });
  assert.deepEqual(whatsappGroupJobDisplay(["a", "b"], [needsText, job("b", "processing", null, "01")]), { status: "processing", outcome: null });
  assert.deepEqual(whatsappGroupJobDisplay(["a", "b"], [needsText, job("b", "complete", null, "03")]), { status: null, outcome: null });
  assert.deepEqual(whatsappGroupJobDisplay(["a", "b"], [job("a", "failed", "x", "01"), job("b", "complete", null, "03")]), { status: null, outcome: null });
  assert.deepEqual(whatsappGroupJobDisplay(["a", "b"], [needsText, job("b", "failed", "x", "03")]), { status: "failed", outcome: null });
  assert.deepEqual(whatsappGroupJobDisplay(["b"], [needsText]), { status: null, outcome: null });
});
