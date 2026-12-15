import assert from "node:assert/strict";
import test from "node:test";
import { productExtractionQueueSummary } from "./product-extraction-queue-summary.ts";

const base = {
  pending: 5,
  processing: 1,
  quotaPaused: 2,
  waitingMedia: 1,
  waitingAssociation: 0,
  failed: 0,
};

test("quota-paused jobs are waiting, not counted again in the active backlog", () => {
  assert.deepEqual(productExtractionQueueSummary(base), {
    queued: 3,
    processing: 1,
    waiting: 3,
    needsSourceAction: false,
  });
  assert.equal(
    productExtractionQueueSummary({ ...base, pending: 0 }).queued,
    0,
  );
});

test("association blocks and failures offer an action in Data Sources", () => {
  assert.equal(
    productExtractionQueueSummary({ ...base, waitingAssociation: 1 })
      .needsSourceAction,
    true,
  );
  assert.equal(
    productExtractionQueueSummary({ ...base, failed: 1 }).needsSourceAction,
    true,
  );
});
