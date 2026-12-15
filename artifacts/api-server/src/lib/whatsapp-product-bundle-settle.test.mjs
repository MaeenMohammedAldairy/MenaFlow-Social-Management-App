/**
 * When an extraction job is allowed to run.
 *
 * Every decision here trades latency against a wrong reading. Run too early and
 * the caption is read without its album, or half an album is read as a whole
 * product; wait too long and a merchant who sent one photo waits three minutes
 * for nothing. These are the only two windows that decide it, so they get a
 * direct test rather than being inferred from a worker run.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_PRODUCT_BUNDLE_SETTLE_MS,
  DEFAULT_WHATSAPP_ALBUM_SETTLE_MS,
  MAX_PRODUCT_BUNDLE_SETTLE_MS,
  MAX_WHATSAPP_ALBUM_SETTLE_MS,
  buildInitialWhatsAppProductExtractionJobValues,
  isEmptyWhatsAppAlbumContainer,
  resolveAlbumArrivalQuietGate,
  resolveInitialExtractionNextRunAt,
  resolveProductBundleSettleMs,
  resolveWhatsAppAlbumSettleMs,
  whatsappProductExtractionJobId,
} from "./whatsapp-product-bundle-settle.ts";

const at = (iso) => new Date(iso);

test("a settle window falls back to its default for junk, and clamps to its ceiling", () => {
  assert.equal(
    resolveProductBundleSettleMs({}),
    DEFAULT_PRODUCT_BUNDLE_SETTLE_MS,
  );
  for (const junk of ["", "   ", "abc", "-1", "NaN"]) {
    assert.equal(
      resolveProductBundleSettleMs({
        PRODUCT_EXTRACTION_BUNDLE_SETTLE_MS: junk,
      }),
      DEFAULT_PRODUCT_BUNDLE_SETTLE_MS,
      junk,
    );
  }
  assert.equal(
    resolveProductBundleSettleMs({
      PRODUCT_EXTRACTION_BUNDLE_SETTLE_MS: "45000",
    }),
    45_000,
  );
  // A mistyped variable must not park jobs for a day.
  assert.equal(
    resolveProductBundleSettleMs({
      PRODUCT_EXTRACTION_BUNDLE_SETTLE_MS: "86400000",
    }),
    MAX_PRODUCT_BUNDLE_SETTLE_MS,
  );

  assert.equal(
    resolveWhatsAppAlbumSettleMs({}),
    DEFAULT_WHATSAPP_ALBUM_SETTLE_MS,
  );
  assert.equal(
    resolveWhatsAppAlbumSettleMs({ WHATSAPP_ALBUM_SETTLE_MS: "600000" }),
    MAX_WHATSAPP_ALBUM_SETTLE_MS,
  );
  // The two windows are independent: a value set for one must not leak into the
  // other, or a deployment tuning the album window would silently change text.
  assert.equal(
    resolveProductBundleSettleMs({ WHATSAPP_ALBUM_SETTLE_MS: "1000" }),
    DEFAULT_PRODUCT_BUNDLE_SETTLE_MS,
  );
});

test("a job runs immediately when nothing has to settle", () => {
  const now = at("2026-12-09T10:00:00.000Z");
  for (const input of [
    // A merchant pressing the button is not guessing.
    { intent: "manual", hasText: true, mediaAvailable: false },
    // Text and media already together in one message: nothing more to wait for.
    { intent: "automatic", hasText: true, mediaAvailable: true },
    // Every window switched off.
    { intent: "automatic", hasText: true, mediaAvailable: false, settleMs: 0 },
  ]) {
    assert.deepEqual(
      resolveInitialExtractionNextRunAt({
        now,
        messageTimestamp: now,
        ...input,
      }),
      now,
    );
  }
});

test("half a message waits for its other half, and old messages do not wait", () => {
  const now = at("2026-12-09T10:00:00.000Z");
  // Text only, arriving now: give a caption's photo time to land.
  assert.deepEqual(
    resolveInitialExtractionNextRunAt({
      intent: "automatic",
      now,
      messageTimestamp: now,
      hasText: true,
      mediaAvailable: false,
    }),
    new Date(now.getTime() + DEFAULT_PRODUCT_BUNDLE_SETTLE_MS),
  );
  // A photo only, arriving now: give its caption time to land.
  assert.deepEqual(
    resolveInitialExtractionNextRunAt({
      intent: "automatic",
      now,
      messageTimestamp: now,
      hasText: false,
      mediaAvailable: true,
    }),
    new Date(now.getTime() + DEFAULT_PRODUCT_BUNDLE_SETTLE_MS),
  );
  // Syncing history: the window already passed, so the job runs now instead of
  // replaying minutes it never had.
  const old = new Date(now.getTime() - DEFAULT_PRODUCT_BUNDLE_SETTLE_MS - 1);
  assert.deepEqual(
    resolveInitialExtractionNextRunAt({
      intent: "automatic",
      now,
      messageTimestamp: old,
      hasText: true,
      mediaAvailable: false,
    }),
    now,
  );
});

test("a timestamp from the future is clamped to now", () => {
  const now = at("2026-12-09T10:00:00.000Z");
  const future = new Date(now.getTime() + 60 * 60_000);
  assert.deepEqual(
    resolveInitialExtractionNextRunAt({
      intent: "automatic",
      now,
      messageTimestamp: future,
      hasText: false,
      mediaAvailable: true,
    }),
    new Date(now.getTime() + DEFAULT_PRODUCT_BUNDLE_SETTLE_MS),
    "a skewed provider clock must not postpone the read by an hour",
  );
});

test("a captioned album photo uses the short album window, not the text window", () => {
  const now = at("2026-12-09T10:00:00.000Z");
  // It has text and media, so the usual rule would run it immediately — but its
  // siblings come as separate webhooks, so it has to wait the album window.
  assert.deepEqual(
    resolveInitialExtractionNextRunAt({
      intent: "automatic",
      now,
      messageTimestamp: now,
      hasText: true,
      mediaAvailable: true,
      isAlbumMember: true,
    }),
    new Date(now.getTime() + DEFAULT_WHATSAPP_ALBUM_SETTLE_MS),
  );
  assert.equal(
    DEFAULT_WHATSAPP_ALBUM_SETTLE_MS < DEFAULT_PRODUCT_BUNDLE_SETTLE_MS,
    true,
    "the album window is meant to be the shorter one",
  );
});

test("the arrival gate refuses to read an album it cannot prove stable", () => {
  const now = at("2026-12-09T10:00:00.000Z");
  // Not an album: nothing to gate.
  assert.deepEqual(
    resolveAlbumArrivalQuietGate({
      now,
      isAlbum: false,
      latestActivityAt: now,
    }),
    { action: "ready" },
  );
  // Just moved: park until the window closes, and say exactly when.
  assert.deepEqual(
    resolveAlbumArrivalQuietGate({
      now,
      isAlbum: true,
      latestActivityAt: now,
      quietMs: 15_000,
    }),
    {
      action: "wait",
      reason: "WHATSAPP_ALBUM_SETTLING",
      nextRunAt: new Date(now.getTime() + 15_000),
    },
  );
  // Quiet for longer than the window: read it.
  assert.deepEqual(
    resolveAlbumArrivalQuietGate({
      now,
      isAlbum: true,
      latestActivityAt: new Date(now.getTime() - 20_000),
      quietMs: 15_000,
    }),
    { action: "ready" },
  );
  // No timestamp at all is «active now»: an album we cannot prove stable must
  // not be read early.
  assert.equal(
    resolveAlbumArrivalQuietGate({ now, isAlbum: true, quietMs: 15_000 })
      .action,
    "wait",
  );
  const gate = resolveAlbumArrivalQuietGate({
    now,
    isAlbum: true,
    latestActivityAt: "not a date",
    quietMs: 15_000,
  });
  assert.equal(gate.action, "wait");
  // And an over-long window is clamped rather than trusting a typo.
  const clamped = resolveAlbumArrivalQuietGate({
    now,
    isAlbum: true,
    latestActivityAt: now,
    quietMs: 10 * 60_000,
  });
  assert.equal(
    clamped.nextRunAt.getTime() - now.getTime(),
    MAX_WHATSAPP_ALBUM_SETTLE_MS,
  );
});

test("an owner-less album container is metadata, never a job", () => {
  const container = {
    textBody: null,
    caption: null,
    mediaAvailable: false,
    mediaCount: 0,
    mediaGroupId: "album-1",
    mediaGroupSource: "protocol_association",
  };
  assert.equal(isEmptyWhatsAppAlbumContainer(container), true);
  // Whitespace is not text.
  assert.equal(
    isEmptyWhatsAppAlbumContainer({ ...container, caption: "   " }),
    true,
  );
  // Anything readable stops being an empty container.
  assert.equal(
    isEmptyWhatsAppAlbumContainer({ ...container, caption: "ساعة" }),
    false,
  );
  assert.equal(
    isEmptyWhatsAppAlbumContainer({ ...container, mediaAvailable: true }),
    false,
  );
  assert.equal(
    isEmptyWhatsAppAlbumContainer({ ...container, mediaCount: 2 }),
    false,
  );
  // A stored count is the live signal: a row still marked available but with
  // nothing on disk is empty.
  assert.equal(
    isEmptyWhatsAppAlbumContainer({
      ...container,
      mediaAvailable: true,
      storedMediaCount: 0,
    }),
    true,
  );
  assert.equal(
    isEmptyWhatsAppAlbumContainer({ ...container, storedMediaCount: 1 }),
    false,
  );
  // A guessed album is not a confirmed one.
  assert.equal(
    isEmptyWhatsAppAlbumContainer({
      ...container,
      mediaGroupSource: "media_group_id_guess",
    }),
    false,
  );
  assert.equal(
    isEmptyWhatsAppAlbumContainer({ ...container, mediaGroupId: null }),
    false,
  );
});

test("the job id is deterministic and scoped to its workspace", () => {
  const id = whatsappProductExtractionJobId("ws-1", "msg-1");
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.equal(id, whatsappProductExtractionJobId("ws-1", "msg-1"));
  // Two workspaces holding the same provider message id must not collide: their
  // jobs would overwrite each other's claim.
  assert.notEqual(id, whatsappProductExtractionJobId("ws-2", "msg-1"));
});

test("the initial job row agrees with the schedule it computes", () => {
  const now = at("2026-12-09T10:00:00.000Z");
  const job = buildInitialWhatsAppProductExtractionJobValues({
    ownerId: "owner",
    workspaceId: "ws",
    messageId: "msg",
    intent: "automatic",
    now,
    messageTimestamp: now,
    hasText: true,
    mediaAvailable: true,
    // A confirmed album member with text and media: the album window applies.
    mediaGroupId: "album-1",
    mediaGroupSource: "provider_album_container",
  });
  assert.equal(job.status, "pending");
  assert.equal(job.stage, "received");
  assert.equal(job.attempts, 0);
  assert.equal(job.id, job.idempotencyKey);
  assert.equal(job.dedupeKey, "msg");
  assert.deepEqual(
    job.nextRunAt,
    new Date(now.getTime() + DEFAULT_WHATSAPP_ALBUM_SETTLE_MS),
  );
  assert.deepEqual(job.createdAt, now);
  assert.deepEqual(job.updatedAt, now);
});
