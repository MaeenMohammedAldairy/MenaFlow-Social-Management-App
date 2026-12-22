import assert from "node:assert/strict";
import test from "node:test";
import { summarizeWhatsAppAssociationMediaRows } from "./whatsapp-association-media-summary.ts";

const now = new Date("2026-12-02T12:00:00Z");
const days = (count) => count * 24 * 60 * 60 * 1000;

test("association media summary separates stored, pending, retryable failure and expiry", () => {
  const summary = summarizeWhatsAppAssociationMediaRows(
    [
      { downloadStatus: "stored" },
      { downloadStatus: "pending", failureReason: null },
      {
        downloadStatus: "failed",
        failureReason: "WHATSAPP_MEDIA_EXPIRED_UPSTREAM",
      },
      {
        downloadStatus: "failed",
        failureReason: "EVOLUTION_API_REQUEST_FAILED",
      },
    ],
    new Date(now.getTime() - days(3)),
    now,
  );

  assert.deepEqual(summary, {
    mediaCount: 4,
    storedMediaCount: 1,
    pendingMediaCount: 1,
    failedMediaCount: 2,
    expiredMediaCount: 1,
    imageSha256s: [],
  });
});

test("an old failed row without a recorded reason uses the shared expiry heuristic", () => {
  const summary = summarizeWhatsAppAssociationMediaRows(
    [
      {
        downloadStatus: "failed",
        failureReason: "EVOLUTION_API_REQUEST_FAILED",
      },
      { downloadStatus: "pending" },
    ],
    new Date(now.getTime() - days(30)),
    now,
  );

  assert.equal(summary.failedMediaCount, 1);
  assert.equal(summary.expiredMediaCount, 1);
  assert.equal(summary.pendingMediaCount, 1);
  assert.equal(summary.storedMediaCount, 0);
});

test("an unknown send timestamp does not promote a failed item to expired", () => {
  const summary = summarizeWhatsAppAssociationMediaRows(
    [
      {
        downloadStatus: "failed",
        failureReason: "EVOLUTION_API_REQUEST_FAILED",
      },
    ],
    null,
    now,
  );
  assert.equal(summary.expiredMediaCount, 0);
  assert.equal(summary.failedMediaCount, 1);
});
