import assert from "node:assert/strict";
import test from "node:test";
import { whatsappExtractionCoverage } from "./whatsapp-extraction-coverage.ts";

const source = (messageId, suggestionId) => ({ messageId, suggestionId });
const suggestion = (id, date, ids) => ({
  id,
  createdAt: new Date(date),
  extractedData: ids === null ? {} : { analyzed_message_ids: ids },
});

test("compares the complete read snapshot rather than a candidate's evidence", () => {
  const suggestions = [suggestion("s", "2026-01-01", ["a", "b", "c"])];
  const sources = [source("a", "s")]; // one candidate cited only one of three inputs
  assert.equal(
    whatsappExtractionCoverage(["a", "b", "c"], sources, suggestions),
    "current",
  );
  assert.equal(
    whatsappExtractionCoverage(["a", "b", "c", "d"], sources, suggestions),
    "changed",
  );
  assert.equal(
    whatsappExtractionCoverage(["a", "b"], sources, suggestions),
    "changed",
  );
});

test("uses latest reading; legacy and ambiguous results are not guessed", () => {
  const sources = [source("a", "old"), source("a", "new")];
  const old = suggestion("old", "2026-01-01", ["a"]);
  const latest = suggestion("new", "2026-02-01", ["a", "b"]);
  assert.equal(
    whatsappExtractionCoverage(["a", "b"], sources, [old, latest]),
    "current",
  );
  assert.equal(
    whatsappExtractionCoverage(["a"], sources, [old, latest]),
    "changed",
  );
  assert.equal(
    whatsappExtractionCoverage(["a"], sources, [
      suggestion("old", "2026-01-01", null),
    ]),
    "unknown",
  );
  assert.equal(whatsappExtractionCoverage(["a"], [], [], true), "unknown");
  assert.equal(whatsappExtractionCoverage(["a"], [], []), "not_analyzed");
});

test("group status favors active work, then the newest terminal outcome", async () => {
  const { whatsappGroupJobDisplay } =
    await import("./whatsapp-extraction-coverage.ts");
  const job = (messageId, status, lastError, day, reasonCode = null) => ({
    messageId,
    status,
    reasonCode,
    lastError,
    updatedAt: new Date(`2026-01-${day}T00:00:00Z`),
  });
  const needsText = job("a", "complete", "PRODUCT_TEXT_REQUIRED", "02");
  assert.deepEqual(whatsappGroupJobDisplay(["a"], [needsText]), {
    status: null,
    outcome: "needs_text",
  });
  assert.deepEqual(
    whatsappGroupJobDisplay(
      ["a", "b"],
      [needsText, job("b", "processing", null, "01")],
    ),
    { status: "processing", outcome: null },
  );
  assert.deepEqual(
    whatsappGroupJobDisplay(
      ["a", "b"],
      [needsText, job("b", "complete", null, "03")],
    ),
    { status: null, outcome: null },
  );
  assert.deepEqual(
    whatsappGroupJobDisplay(
      ["a", "b"],
      [job("a", "failed", "x", "01"), job("b", "complete", null, "03")],
    ),
    { status: null, outcome: null },
  );
  assert.deepEqual(
    whatsappGroupJobDisplay(
      ["a", "b"],
      [needsText, job("b", "failed", "x", "03")],
    ),
    { status: "failed", outcome: null },
  );
  assert.deepEqual(whatsappGroupJobDisplay(["b"], [needsText]), {
    status: null,
    outcome: null,
  });
  const failure = whatsappGroupJobDisplay(
    ["a"],
    [job("a", "failed", "private", "02", "FAILED_MODEL_RESPONSE")],
  );
  assert.match(failure.failureHint, /خدمة التحليل/);
  assert.doesNotMatch(JSON.stringify(failure), /private/);
  const quotaPaused = job(
    "a",
    "pending",
    "SUBSCRIPTION_LIMIT_REACHED:aiGenerations",
    "04",
    "PAUSED_AI_QUOTA",
  );
  assert.deepEqual(whatsappGroupJobDisplay(["a"], [quotaPaused]), {
    status: null,
    outcome: "quota_paused",
  });
  const quotaPausedWithEarlierError = job(
    "b",
    "pending",
    "WHATSAPP_ALBUM_MEDIA_INCOMPLETE",
    "04",
    "PAUSED_AI_QUOTA",
  );
  assert.deepEqual(
    whatsappGroupJobDisplay(["b"], [quotaPausedWithEarlierError]),
    { status: null, outcome: "quota_paused" },
  );
  assert.deepEqual(
    whatsappGroupJobDisplay(
      ["a", "b"],
      [quotaPaused, job("b", "processing", null, "05")],
    ),
    { status: "processing", outcome: null },
  );
  const backoff = job(
    "a",
    "pending",
    "OPENAI_HTTP_503",
    "06",
    "FAILED_AI_PROVIDER",
  );
  const backoffDisplay = whatsappGroupJobDisplay(["a"], [backoff]);
  assert.equal(backoffDisplay.status, "pending");
  assert.equal(backoffDisplay.outcome, null);
  assert.equal(backoffDisplay.providerBackoff, true);
  assert.match(backoffDisplay.failureHint, /مزود التحليل مزدحم مؤقتًا/);
});

test("fingerprint helpers normalize exactly what the extractor reads", async () => {
  const {
    messageTextForExtraction,
    contentFingerprintForMessages,
    messageContentFingerprint,
  } = await import("./whatsapp-extraction-coverage.ts");
  assert.equal(
    messageTextForExtraction({ textBody: "  سعر 150  ", caption: null }),
    "سعر 150",
  );
  assert.equal(
    messageTextForExtraction({ textBody: null, caption: "  صورة  " }),
    "صورة",
  );
  assert.equal(messageTextForExtraction({ textBody: "أ", caption: "أ" }), "أ");
  assert.equal(
    messageTextForExtraction({ textBody: "أ", caption: "ب" }),
    "أ\nب",
  );
  const fp = contentFingerprintForMessages([
    {
      id: "a",
      text: messageTextForExtraction({ textBody: "نفس النص", caption: null }),
    },
    {
      id: "b",
      text: messageTextForExtraction({ textBody: null, caption: "أخرى" }),
    },
  ]);
  assert.deepEqual(fp, {
    a: messageContentFingerprint("نفس النص"),
    b: messageContentFingerprint("أخرى"),
  });
});

test("a stored content fingerprint decides coverage, and a legacy row invalidates nothing", async () => {
  const {
    analyzedContentFingerprints,
    contentFingerprintState,
    contentFingerprintForMessages,
  } = await import("./whatsapp-extraction-coverage.ts");
  const current = contentFingerprintForMessages([
    { id: "a", text: "بسعر 150" },
    { id: "b", text: "صورة" },
  ]);
  // Legacy reading: no fingerprints stored — the member set still speaks, nothing is invalidated.
  assert.equal(analyzedContentFingerprints({}), null);
  assert.deepEqual(
    contentFingerprintState(
      { extractedData: { analyzed_message_ids: ["a", "b"] } },
      current,
    ),
    { legacy: true, changed: [] },
  );
  const matching = {
    analyzed_message_ids: ["a", "b"],
    analyzed_content_fingerprints: current,
  };
  assert.deepEqual(
    contentFingerprintState({ extractedData: matching }, current),
    { legacy: false, changed: [] },
  );
  const drifted = contentFingerprintForMessages([
    { id: "a", text: "بسعر 200" },
    { id: "b", text: "صورة" },
  ]);
  assert.deepEqual(
    contentFingerprintState({ extractedData: matching }, drifted),
    { legacy: false, changed: ["a"] },
  );
  // A stored member missing from the fingerprint map is drift, not a match.
  assert.deepEqual(
    contentFingerprintState(
      {
        extractedData: {
          ...matching,
          analyzed_content_fingerprints: { b: current.b },
        },
      },
      current,
    ),
    { legacy: false, changed: ["a"] },
  );
});

test("media snapshot detects content metadata and vision configuration changes", async () => {
  const { mediaSnapshotFingerprint, mediaSnapshotChanged } =
    await import("./whatsapp-extraction-coverage.ts");
  const photo = {
    id: "p",
    messageId: "m",
    mediaIndex: 0,
    mediaType: "image",
    mimeType: "image/jpeg",
    downloadStatus: "stored",
    sha256: "hash1",
    sizeBytes: 100,
    storageProvider: "local",
    storageKey: "key",
    storagePath: "/path",
  };
  const first = mediaSnapshotFingerprint([photo], true);
  assert.equal(
    mediaSnapshotChanged({ analyzed_media_fingerprint: first }, first),
    false,
  );
  assert.equal(
    mediaSnapshotChanged(
      { analyzed_media_fingerprint: first },
      mediaSnapshotFingerprint([{ ...photo, sha256: "hash2" }], true),
    ),
    true,
  );
  assert.equal(
    mediaSnapshotChanged(
      { analyzed_media_fingerprint: first },
      mediaSnapshotFingerprint([photo], false),
    ),
    true,
  );
  assert.equal(
    mediaSnapshotChanged({}, first),
    false,
    "legacy snapshots must be reanalyzed explicitly",
  );
});
