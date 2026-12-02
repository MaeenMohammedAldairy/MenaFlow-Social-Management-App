import assert from "node:assert/strict";
import test from "node:test";
import {
  chunkWhatsAppExtractionMessageIds,
  submitWhatsAppExtractionBatches,
  WhatsAppExtractionBatchError,
  WHATSAPP_EXTRACTION_REQUEST_MAX_IDS,
} from "./whatsapp-extraction-batches.ts";

test("chunks selected WhatsApp source IDs at the extraction API limit without reordering", () => {
  const ids = Array.from(
    { length: WHATSAPP_EXTRACTION_REQUEST_MAX_IDS + 1 },
    (_, index) => `message-${index}`,
  );
  const batches = chunkWhatsAppExtractionMessageIds(ids);

  assert.deepEqual(
    batches.map((batch) => batch.length),
    [200, 1],
  );
  assert.deepEqual(batches.flat(), ids);
  assert.ok(
    batches.every(
      (batch) => batch.length <= WHATSAPP_EXTRACTION_REQUEST_MAX_IDS,
    ),
  );
});

test("deduplicates IDs before chunking and validates the batch size", () => {
  assert.deepEqual(chunkWhatsAppExtractionMessageIds(["a", "b", "a", "c"], 2), [
    ["a", "b"],
    ["c"],
  ]);
  assert.deepEqual(chunkWhatsAppExtractionMessageIds([]), []);
  assert.throws(() => chunkWhatsAppExtractionMessageIds(["a"], 0), RangeError);
});

test("submits oversized selections sequentially and combines queue results", async () => {
  const ids = Array.from(
    { length: WHATSAPP_EXTRACTION_REQUEST_MAX_IDS + 1 },
    (_, index) => `message-${index}`,
  );
  const calls = [];
  const result = await submitWhatsAppExtractionBatches(ids, async (batch) => {
    calls.push(batch);
    return {
      queuedMessages:
        batch.length === WHATSAPP_EXTRACTION_REQUEST_MAX_IDS ? 3 : 2,
      groupSourceMessageIds: [`source-${calls.length}`, "source-shared"],
    };
  });

  assert.deepEqual(
    calls.map((batch) => batch.length),
    [200, 1],
  );
  assert.deepEqual(result, {
    queuedMessages: 5,
    groupSourceMessageIds: ["source-1", "source-shared", "source-2"],
  });
});

test("reports completed work when a later extraction batch fails", async () => {
  const ids = Array.from(
    { length: WHATSAPP_EXTRACTION_REQUEST_MAX_IDS + 1 },
    (_, index) => `message-${index}`,
  );
  const failure = new Error("second request failed");
  let attempts = 0;

  await assert.rejects(
    submitWhatsAppExtractionBatches(ids, async () => {
      attempts += 1;
      if (attempts === 2) throw failure;
      return { queuedMessages: 4, groupSourceMessageIds: ["source-a"] };
    }),
    (error) => {
      assert.ok(error instanceof WhatsAppExtractionBatchError);
      assert.deepEqual(error.partialResult, {
        queuedMessages: 4,
        groupSourceMessageIds: ["source-a"],
      });
      assert.equal(error.originalError, failure);
      return true;
    },
  );
  assert.equal(attempts, 2);
});
