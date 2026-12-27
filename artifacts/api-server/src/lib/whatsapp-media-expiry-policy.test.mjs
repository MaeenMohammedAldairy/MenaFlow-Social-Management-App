import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyTerminalMediaExpiry,
  FAILED_MEDIA_REVIVAL_COOLDOWN_MS,
  MEDIA_UPSTREAM_EXPIRED_REASON,
  MEDIA_UPSTREAM_EXPIRY_AGE_MS,
  mediaDownloadAttemptLimit,
  mediaDownloadFailureReason,
  isExpiredWhatsAppMediaFailure,
  isStorageQuotaUploadError,
  mediaStorageQuotaRetryAt,
  MEDIA_STORAGE_QUOTA_RETRY_DELAY_MS,
  messageAgeMs,
  shouldReviveFailedMedia,
  isWhatsAppMediaOutsideServingWindow,
  upfrontWhatsAppMediaDownloadState,
} from "./whatsapp-media-expiry-policy.ts";

const now = new Date("2026-11-25T12:00:00Z");
const days = (n) => n * 24 * 60 * 60 * 1000;

test("the expiry window sits between the observed success and failure ages", () => {
  // Live evidence: six-to-twelve-day-old messages downloaded on the first
  // attempt; twenty-four-to-twenty-five-day-old ones never downloaded at all.
  assert.ok(MEDIA_UPSTREAM_EXPIRY_AGE_MS > days(12));
  assert.ok(MEDIA_UPSTREAM_EXPIRY_AGE_MS < days(24));
  assert.equal(MEDIA_UPSTREAM_EXPIRY_AGE_MS, days(21));
});

test("age is measured from when the message was sent, not imported", () => {
  assert.equal(messageAgeMs(new Date("2026-11-24T12:00:00Z"), now), days(1));
  assert.equal(
    messageAgeMs("2026-10-30T21:01:03.000Z", now),
    now.getTime() - new Date("2026-10-30T21:01:03.000Z").getTime(),
  );
  assert.equal(messageAgeMs(null, now), null);
  assert.equal(messageAgeMs(undefined, now), null);
  assert.equal(messageAgeMs("not-a-date", now), null);
});

test("a message from the future is treated as age zero, not negative", () => {
  assert.equal(messageAgeMs(new Date("2026-12-01T00:00:00Z"), now), 0);
});

test("an old message gets one attempt; anything younger keeps the budget", () => {
  assert.equal(
    mediaDownloadAttemptLimit({ messageAgeMs: days(24), defaultLimit: 5 }),
    1,
  );
  assert.equal(
    mediaDownloadAttemptLimit({ messageAgeMs: days(21), defaultLimit: 5 }),
    5,
    "the boundary itself is still inside the window",
  );
  assert.equal(
    mediaDownloadAttemptLimit({ messageAgeMs: days(21) + 1, defaultLimit: 5 }),
    1,
  );
  assert.equal(
    mediaDownloadAttemptLimit({ messageAgeMs: days(6), defaultLimit: 5 }),
    5,
  );
  assert.equal(
    mediaDownloadAttemptLimit({ messageAgeMs: null, defaultLimit: 5 }),
    5,
    "an unknown age must behave like a fresh message",
  );
});

test("an old message's failure is recorded as expiry, not as a transport error", () => {
  assert.equal(
    mediaDownloadFailureReason({
      messageAgeMs: days(25),
      errorCode: "EVOLUTION_API_REQUEST_FAILED",
    }),
    MEDIA_UPSTREAM_EXPIRED_REASON,
  );
  assert.equal(
    mediaDownloadFailureReason({
      messageAgeMs: days(6),
      errorCode: "EVOLUTION_API_REQUEST_FAILED",
    }),
    "EVOLUTION_API_REQUEST_FAILED",
  );
  assert.equal(
    mediaDownloadFailureReason({ messageAgeMs: null, errorCode: "ECONNRESET" }),
    "ECONNRESET",
  );
});

test("the expiry reason is a stable, namespaced code", () => {
  assert.equal(
    MEDIA_UPSTREAM_EXPIRED_REASON,
    "WHATSAPP_MEDIA_EXPIRED_UPSTREAM",
  );
});

test("an expired item is recognised by its reason even after a re-queue", () => {
  assert.equal(
    isExpiredWhatsAppMediaFailure({
      downloadStatus: "failed",
      failureReason: MEDIA_UPSTREAM_EXPIRED_REASON,
      messageTimestamp: new Date("2026-11-20T12:00:00Z"),
      now,
    }),
    true,
  );
});

test("rows without the new reason still fall back to the message age", () => {
  assert.equal(
    isExpiredWhatsAppMediaFailure({
      downloadStatus: "failed",
      messageTimestamp: new Date("2026-10-30T12:00:00Z"),
      now,
    }),
    true,
  );
  assert.equal(
    isExpiredWhatsAppMediaFailure({
      downloadStatus: "failed",
      messageTimestamp: new Date("2026-11-20T12:00:00Z"),
      now,
    }),
    false,
  );
});

test("stored or pending media is never treated as expired", () => {
  for (const downloadStatus of ["stored", "pending", "not_required"]) {
    assert.equal(
      isExpiredWhatsAppMediaFailure({
        downloadStatus,
        failureReason: MEDIA_UPSTREAM_EXPIRED_REASON,
        now,
      }),
      false,
    );
  }
});

test("policy rejection reasons are never rewritten to expired regardless of message age", () => {
  const preserved = [
    "WHATSAPP_MEDIA_UNSUPPORTED_TYPE",
    "WHATSAPP_MEDIA_UNSUPPORTED_MIME_TYPE",
    "WHATSAPP_MEDIA_SIGNATURE_MISMATCH",
    "WHATSAPP_MEDIA_SIZE_LIMIT_EXCEEDED",
  ];
  for (const errorCode of preserved) {
    assert.equal(
      mediaDownloadFailureReason({ messageAgeMs: days(90), errorCode }),
      errorCode,
      errorCode,
    );
    assert.equal(
      isExpiredWhatsAppMediaFailure({
        downloadStatus: "failed",
        failureReason: errorCode,
        messageTimestamp: new Date("2026-08-01T12:00:00Z"),
        now,
      }),
      false,
      errorCode,
    );
  }
});

test("a failed download revives only when retryable, fresh enough, and rested", () => {
  const rested = FAILED_MEDIA_REVIVAL_COOLDOWN_MS + 1;
  // The outage case: retryable reason, object still served, failure rested.
  assert.equal(
    shouldReviveFailedMedia({
      retryable: true,
      messageAgeMs: days(3),
      failedForMs: rested,
    }),
    true,
  );
  // Unknown age behaves like a fresh message, as everywhere else here.
  assert.equal(
    shouldReviveFailedMedia({
      retryable: true,
      messageAgeMs: null,
      failedForMs: rested,
    }),
    true,
  );
  // Past the upstream window the object is gone; revival would burn calls.
  assert.equal(
    shouldReviveFailedMedia({
      retryable: true,
      messageAgeMs: days(24),
      failedForMs: rested,
    }),
    false,
  );
  // A non-retryable reason (policy rejection, expiry) never revives.
  assert.equal(
    shouldReviveFailedMedia({
      retryable: false,
      messageAgeMs: days(1),
      failedForMs: rested,
    }),
    false,
  );
  // Too soon: the cooldown spaces revivals of the same message.
  assert.equal(
    shouldReviveFailedMedia({
      retryable: true,
      messageAgeMs: days(1),
      failedForMs: 60_000,
    }),
    false,
  );
});

test("a storage-quota upload refusal parks for hours instead of failing terminally", () => {
  assert.equal(
    isStorageQuotaUploadError("SUPABASE_STORAGE_UPLOAD_HTTP_402"),
    true,
  );
  assert.equal(
    isStorageQuotaUploadError("SUPABASE_STORAGE_UPLOAD_HTTP_500"),
    false,
  );
  assert.equal(isStorageQuotaUploadError("EVOLUTION_MEDIA_HTTP_402"), false);
  assert.equal(isStorageQuotaUploadError(null), false);
  assert.equal(
    mediaStorageQuotaRetryAt(now).getTime(),
    now.getTime() + MEDIA_STORAGE_QUOTA_RETRY_DELAY_MS,
  );
  assert.equal(MEDIA_STORAGE_QUOTA_RETRY_DELAY_MS, 6 * 60 * 60_000);
});

test("a message past the serving window is imported terminal, never queued", () => {
  // The live import had a median lag of about eighty-five days: every one of
  // these was queued `pending` for a download that could not succeed.
  const old = upfrontWhatsAppMediaDownloadState({
    hasMedia: true,
    messageTimestamp: new Date(now.getTime() - days(85)),
    now,
  });
  assert.deepEqual(old, {
    mediaDownloadStatus: "failed",
    mediaDownloadError: MEDIA_UPSTREAM_EXPIRED_REASON,
  });
  assert.equal(
    isWhatsAppMediaOutsideServingWindow(
      new Date(now.getTime() - days(85)),
      now,
    ),
    true,
  );
});

test("a message inside the window still queues, and no media needs neither", () => {
  assert.deepEqual(
    upfrontWhatsAppMediaDownloadState({
      hasMedia: true,
      messageTimestamp: new Date(now.getTime() - days(2)),
      now,
    }),
    { mediaDownloadStatus: "pending", mediaDownloadError: null },
  );
  assert.deepEqual(
    upfrontWhatsAppMediaDownloadState({
      hasMedia: false,
      // Age is irrelevant here: no attachment, nothing to request.
      messageTimestamp: new Date(now.getTime() - days(85)),
      now,
    }),
    { mediaDownloadStatus: "not_required", mediaDownloadError: null },
  );
});

test("the window boundary is exclusive and an unknown age still asks", () => {
  const atWindow = upfrontWhatsAppMediaDownloadState({
    hasMedia: true,
    messageTimestamp: new Date(now.getTime() - MEDIA_UPSTREAM_EXPIRY_AGE_MS),
    now,
  });
  assert.equal(atWindow.mediaDownloadStatus, "pending");
  const pastWindow = upfrontWhatsAppMediaDownloadState({
    hasMedia: true,
    messageTimestamp: new Date(
      now.getTime() - MEDIA_UPSTREAM_EXPIRY_AGE_MS - 1,
    ),
    now,
  });
  assert.equal(pastWindow.mediaDownloadStatus, "failed");

  // A missing or malformed timestamp must never refuse a download: the age is
  // unknown, not larger than the window. Same rule as the attempt limit.
  for (const messageTimestamp of [null, undefined, "", "not-a-date"]) {
    assert.deepEqual(
      upfrontWhatsAppMediaDownloadState({
        hasMedia: true,
        messageTimestamp,
        now,
      }),
      { mediaDownloadStatus: "pending", mediaDownloadError: null },
    );
    assert.equal(
      isWhatsAppMediaOutsideServingWindow(messageTimestamp, now),
      false,
    );
  }
  assert.equal(
    isWhatsAppMediaOutsideServingWindow(new Date(now.getTime() + days(1)), now),
    false,
    "a clock-skewed future timestamp is not expired",
  );
});

test("the terminal state agrees with the rest of the policy", () => {
  // An imported-expired row must read as expired to the card, must not be
  // revived by the worker, and must still owe an explicit re-download one try.
  const state = upfrontWhatsAppMediaDownloadState({
    hasMedia: true,
    messageTimestamp: new Date(now.getTime() - days(30)),
    now,
  });
  assert.equal(
    isExpiredWhatsAppMediaFailure({
      downloadStatus: state.mediaDownloadStatus,
      failureReason: state.mediaDownloadError,
      messageTimestamp: new Date(now.getTime() - days(30)),
      now,
    }),
    true,
  );
  assert.equal(
    shouldReviveFailedMedia({
      retryable: true,
      messageAgeMs: days(30),
      failedForMs: days(1),
    }),
    false,
  );
  assert.equal(
    mediaDownloadAttemptLimit({ messageAgeMs: days(30), defaultLimit: 5 }),
    1,
    "a manual re-download of the same message still spends one attempt",
  );
});

test("a terminal gate is explained by expiry only when every unreadable message is", () => {
  const old = new Date("2026-09-01T00:00:00Z");
  const now = new Date("2026-12-26T00:00:00Z");
  const timestamps = new Map([
    ["expired", old],
    ["retryable", now],
  ]);
  const rows = new Map([
    [
      "expired",
      [
        {
          downloadStatus: "failed",
          failureReason: MEDIA_UPSTREAM_EXPIRED_REASON,
        },
      ],
    ],
    [
      "retryable",
      [{ downloadStatus: "failed", failureReason: "EVOLUTION_API_HTTP_500" }],
    ],
  ]);

  const all = classifyTerminalMediaExpiry({
    unreadableMessageIds: ["expired"],
    mediaRowsByMessageId: rows,
    messageTimestamps: timestamps,
    now,
  });
  assert.equal(all.expired, true);
  assert.deepEqual(all.expiredMessageIds, ["expired"]);
  assert.deepEqual(all.unexplainedMessageIds, []);

  const mixed = classifyTerminalMediaExpiry({
    unreadableMessageIds: ["expired", "retryable"],
    mediaRowsByMessageId: rows,
    messageTimestamps: timestamps,
    now,
  });
  assert.equal(
    mixed.expired,
    false,
    "one unexplained message keeps the bundle a failure",
  );
  assert.deepEqual(mixed.unexplainedMessageIds, ["retryable"]);
});

test("a message with no media row, or a stored one, is never called expired", () => {
  const now = new Date("2026-12-26T00:00:00Z");
  const old = new Date("2026-09-01T00:00:00Z");
  const decision = classifyTerminalMediaExpiry({
    unreadableMessageIds: ["no-row", "stored", "policy"],
    mediaRowsByMessageId: new Map([
      ["stored", [{ downloadStatus: "stored", failureReason: null }]],
      [
        "policy",
        [
          {
            downloadStatus: "failed",
            failureReason: "WHATSAPP_MEDIA_UNSUPPORTED_MIME_TYPE",
          },
        ],
      ],
    ]),
    messageTimestamps: new Map([
      ["no-row", old],
      ["stored", old],
      ["policy", old],
    ]),
    now,
  });
  assert.equal(decision.expired, false);
  assert.deepEqual(decision.unexplainedMessageIds.sort(), [
    "no-row",
    "policy",
    "stored",
  ]);
});

test("age alone still explains a failed row, and duplicates count once", () => {
  const now = new Date("2026-12-26T00:00:00Z");
  const decision = classifyTerminalMediaExpiry({
    unreadableMessageIds: ["old", "old", " "],
    mediaRowsByMessageId: new Map([
      [
        "old",
        [
          {
            downloadStatus: "failed",
            failureReason: "EVOLUTION_API_REQUEST_FAILED",
          },
        ],
      ],
    ]),
    messageTimestamps: new Map([["old", new Date("2026-09-01T00:00:00Z")]]),
    now,
  });
  assert.equal(
    decision.expired,
    true,
    "ninety days old is past the serving window",
  );
  assert.deepEqual(decision.expiredMessageIds, ["old"]);
});

test("nothing unreadable is not an expiry decision", () => {
  const decision = classifyTerminalMediaExpiry({
    unreadableMessageIds: [],
    mediaRowsByMessageId: new Map(),
    messageTimestamps: new Map(),
  });
  assert.equal(decision.expired, false);
  assert.deepEqual(decision.expiredMessageIds, []);
});
