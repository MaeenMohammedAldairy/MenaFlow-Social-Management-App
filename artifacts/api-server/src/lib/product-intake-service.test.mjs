import assert from "node:assert/strict";
import test from "node:test";
import { mock } from "node:test";

// The service module pulls the database and request-context layers; the pure
// throttle decision under test needs neither. Stub them at the module border
// (the same pattern the media-linking tests use) so the import stays hermetic.
mock.module("@workspace/db", {
  namedExports: {
    db: {},
    menaProductChanges: {},
    menaProductExtractionEvents: {},
  },
});
mock.module("./workspace-context.ts", {
  namedExports: { requestWorkspaceContext: () => null },
});
mock.module("./owner-access.ts", {
  namedExports: {
    canWriteProducts: () => false,
    isLocalAuthDisabled: () => false,
  },
});

const { WAITING_EVENT_THROTTLE_MS, shouldRecordExtractionEvent } =
  await import("./product-intake-service.ts");

test("waiting events coalesce inside the throttle window, then record again", () => {
  const now = 1_700_000_000_000;
  // First entry into the wait always records.
  assert.equal(
    shouldRecordExtractionEvent("EXTRACTION_WAITING_ASSOCIATION", null, now),
    true,
  );
  // A repeat one minute later is the same fact.
  assert.equal(
    shouldRecordExtractionEvent(
      "EXTRACTION_WAITING_ASSOCIATION",
      now - 60_000,
      now,
    ),
    false,
  );
  // Just inside the window still coalesces; at the boundary it records.
  assert.equal(
    shouldRecordExtractionEvent(
      "EXTRACTION_WAITING_MEDIA",
      now - WAITING_EVENT_THROTTLE_MS + 1,
      now,
    ),
    false,
  );
  assert.equal(
    shouldRecordExtractionEvent(
      "EXTRACTION_WAITING_MEDIA",
      now - WAITING_EVENT_THROTTLE_MS,
      now,
    ),
    true,
  );
});

test("non-waiting events are never throttled", () => {
  const now = 1_700_000_000_000;
  for (const event of [
    "EXTRACTION_SUCCEEDED",
    "EXTRACTION_FAILED",
    "EXTRACTION_PAUSED",
    "EXTRACTION_SKIPPED",
  ]) {
    assert.equal(shouldRecordExtractionEvent(event, now, now), true, event);
  }
});
