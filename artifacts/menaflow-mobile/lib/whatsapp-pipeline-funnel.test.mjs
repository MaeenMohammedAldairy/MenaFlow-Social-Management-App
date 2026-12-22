import assert from "node:assert/strict";
import test from "node:test";

import { pipelineFunnelStages } from "./whatsapp-pipeline-funnel.ts";

const base = {
  messagesReceived: 57,
  mediaStored: 39,
  mediaFailed: 0,
  pendingLinks: 9,
  suggestionsAwaitingReview: 2,
  draftsCreated: 1,
  extractionJobsOpen: 0,
};

test("funnel stages follow the pipeline order with merchant wording", () => {
  const stages = pipelineFunnelStages(base);
  assert.deepEqual(
    stages.map((stage) => stage.key),
    [
      "messagesReceived",
      "mediaStored",
      "pendingLinks",
      "suggestionsAwaitingReview",
      "draftsCreated",
    ],
  );
  assert.deepEqual(
    stages.map((stage) => stage.count),
    [57, 39, 9, 2, 1],
  );
});

test("review-waiting stages are emphasized only while work waits", () => {
  assert.deepEqual(
    pipelineFunnelStages(base).map((stage) => stage.attention),
    [false, false, true, true, false],
  );
  const quiet = pipelineFunnelStages({
    ...base,
    pendingLinks: 0,
    suggestionsAwaitingReview: 0,
  });
  assert.ok(quiet.every((stage) => stage.attention === false));
});

test("failed downloads surface as stage detail, healthy ones stay silent", () => {
  const healthy = pipelineFunnelStages(base);
  assert.equal(healthy[1].detail, null);
  const degraded = pipelineFunnelStages({ ...base, mediaFailed: 4 });
  assert.equal(degraded[1].detail, "فشل تنزيل 4");
});
