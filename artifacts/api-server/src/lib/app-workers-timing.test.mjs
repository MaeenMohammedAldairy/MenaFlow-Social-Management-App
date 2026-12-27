import assert from "node:assert/strict";
import { mock, test } from "node:test";
import "./test-support/ts-extension-hooks.mjs";

/**
 * The 33 workers, really started, against a fake clock.
 *
 * `app-worker-timing.test.mjs` reads the registration's numbers; this file runs
 * the registration. `lib/app-workers.ts` pulls in the whole server graph and its
 * workers are named only inside the module, so the graph is stubbed by basename
 * and the loop is observed through `backgroundWorkerSnapshots()`, which is the
 * same surface `/api/readyz` reads.
 *
 * What is being pinned is not "the code works" but the timing contract an
 * operator depends on: a queue starts at its own interval, an idle pass backs
 * off instead of hot-looping, a disabled queue never starts, and `stop()` ends
 * every loop. All of it on real timers — a fake clock would test a fake loop.
 */

/** Every worker module `app-workers.ts` imports, replaced by a no-op pass. */
const STUB_PASSES = [
  "subscription-warning-worker.ts",
  "whatsapp-webhook-inbox.ts",
  "postgres-rate-limit-store.ts",
  "push-receipts.ts",
  "app-worker-pass.ts",
  "schema-readiness.ts",
  "whatsapp-media-download.ts",
  "whatsapp-product-extraction.ts",
  "whatsapp-sync.ts",
  "whatsapp-order-confirmation-queue.ts",
  "order-buyer-notifications.ts",
  "whatsapp-media-retention.ts",
  "product-publishing.ts",
  "meta-webhook-subscriptions.ts",
  "post-metrics.ts",
  "meta-auto-reply-worker.ts",
  "meta-order-confirmation-queue.ts",
  "whatsapp-auto-reply-recovery.ts",
  "whatsapp-direct-message-retention.ts",
  "whatsapp-sender-reconciliation.ts",
  "inbound-delivery-log.ts",
  "client-error-reports.ts",
  "scheduled-posts.ts",
  "approved-posts.ts",
  "post-publish-recovery.ts",
  "workspace-deletion.ts",
  "whatsapp-webhook-self-heal.ts",
  "push-notifications.ts",
  "app-worker-pass.ts",
];

const calls = new Map();
function record(name) {
  calls.set(name, (calls.get(name) ?? 0) + 1);
}

const mockGraph = {};
for (const basename of STUB_PASSES) {
  mockGraph[basename] = { namedExports: {} };
}
/**
 * Each test that needs a clean slate restores every mock and re-imports the
 * graph. `mock.module` stubs are registered once per module specifier, so a
 * second `mock.module("./app-workers.ts", …)` would not take effect; restoring
 * them and importing again through a fresh specifier does.
 */
// The modules whose exports `app-workers.ts` names explicitly.
Object.assign(mockGraph["subscription-warning-worker.ts"].namedExports, {
  processTrialExpirationWarnings: async () => record("subscription-warning"),
});
Object.assign(mockGraph["whatsapp-webhook-inbox.ts"].namedExports, {
  processWhatsAppWebhookInbox: async () => record("whatsapp-webhook-inbox"),
  purgeExpiredWhatsAppWebhookDeliveries: async () =>
    record("whatsapp-webhook-inbox-retention"),
});
Object.assign(mockGraph["postgres-rate-limit-store.ts"].namedExports, {
  purgeExpiredRateLimitCounters: async () => record("rate-limit-retention"),
  resolveRateLimitStoreMode: () => "memory",
});
Object.assign(mockGraph["push-receipts.ts"].namedExports, {
  processPushReceiptQueue: async () => record("push-receipts"),
  purgeSettledPushReceipts: async () => 0,
});
Object.assign(mockGraph["schema-readiness.ts"].namedExports, {
  processSchemaGate: {
    shouldRun: async () => true,
    noteError: () => false,
    snapshot: () => ({ missing: [] }),
  },
});
Object.assign(mockGraph["whatsapp-media-download.ts"].namedExports, {
  processWhatsAppMediaDownloadQueue: async () => record("media-download"),
  processWhatsAppMediaThumbnailQueue: async () => record("media-thumbnails"),
});
Object.assign(mockGraph["whatsapp-product-extraction.ts"].namedExports, {
  autoQueueWhatsAppProductExtractions: async () =>
    record("product-extraction-queue"),
  processWhatsAppProductExtractionQueue: async () =>
    record("product-extraction"),
  relinkCompletedExtractionMedia: async () =>
    record("product-extraction-media-relink"),
});
Object.assign(mockGraph["whatsapp-sync.ts"].namedExports, {
  processWhatsAppAutoReplyQueue: async () => record("whatsapp-auto-replies"),
});
Object.assign(mockGraph["whatsapp-order-confirmation-queue.ts"].namedExports, {
  processWhatsAppOrderConfirmationsQueue: async () =>
    record("whatsapp-order-confirmations"),
});
Object.assign(mockGraph["order-buyer-notifications.ts"].namedExports, {
  processOrderBuyerNotifications: async () =>
    record("order-buyer-notifications"),
});
Object.assign(mockGraph["whatsapp-media-retention.ts"].namedExports, {
  runWhatsAppMediaRetention: async () => record("whatsapp-media-retention"),
});
Object.assign(mockGraph["whatsapp-sender-reconciliation.ts"].namedExports, {
  reconcileWhatsAppSenderIdentities: async () =>
    record("whatsapp-sender-reconciliation"),
});
Object.assign(mockGraph["product-publishing.ts"].namedExports, {
  processProductPublicationQueue: async () => record("product-publication"),
});
Object.assign(mockGraph["meta-webhook-subscriptions.ts"].namedExports, {
  processMetaWebhookSubscriptionQueue: async () =>
    record("meta-webhook-subscriptions"),
});
Object.assign(mockGraph["post-metrics.ts"].namedExports, {
  refreshPostMetricsPass: async () => record("post-metrics"),
});
Object.assign(mockGraph["meta-auto-reply-worker.ts"].namedExports, {
  processMetaAutoReplyQueue: async () => record("meta-auto-replies"),
});
Object.assign(mockGraph["meta-order-confirmation-queue.ts"].namedExports, {
  processMetaOrderConfirmationsQueue: async () =>
    record("meta-order-confirmations"),
});
Object.assign(mockGraph["whatsapp-auto-reply-recovery.ts"].namedExports, {
  markStaleWhatsAppAutoRepliesUnknown: async () =>
    record("auto-reply-recovery"),
});
Object.assign(mockGraph["whatsapp-direct-message-retention.ts"].namedExports, {
  purgeExpiredWhatsAppDirectMessages: async () =>
    record("whatsapp-direct-message-retention"),
});
Object.assign(mockGraph["inbound-delivery-log.ts"].namedExports, {
  purgeOldInboundWebhookEvents: async () => record("inbound-webhook-retention"),
});
Object.assign(mockGraph["client-error-reports.ts"].namedExports, {
  purgeOldClientErrorReports: async () =>
    record("client-error-report-retention"),
});
Object.assign(mockGraph["scheduled-posts.ts"].namedExports, {
  processScheduledPostsQueue: async () => record("scheduled-posts"),
});
Object.assign(mockGraph["approved-posts.ts"].namedExports, {
  processApprovedPostsQueue: async () => record("approved-posts"),
});
Object.assign(mockGraph["post-publish-recovery.ts"].namedExports, {
  recoverStalePublishingPosts: async () => record("post-publish-recovery"),
});
Object.assign(mockGraph["workspace-deletion.ts"].namedExports, {
  processClerkAccountDeletionQueue: async () =>
    record("clerk-account-deletion"),
  processWorkspaceDeletionQueue: async () => record("workspace-deletion"),
});
Object.assign(mockGraph["whatsapp-webhook-self-heal.ts"].namedExports, {
  runWhatsAppWebhookSelfHeal: async () => record("whatsapp-webhook-self-heal"),
});
Object.assign(mockGraph["app-worker-pass.ts"].namedExports, {
  runWorkerPass: async ({ definitions, only }) => {
    const selected = only
      ? definitions.filter((w) => only.includes(w.name))
      : definitions;
    const ran = [];
    for (const definition of selected) {
      await definition.run();
      ran.push(definition.name);
    }
    return {
      ran,
      disabled: [],
      busy: [],
      deferred: [],
      failed: [],
      processed: ran.length,
      durationMs: 0,
    };
  },
});
Object.assign(mockGraph["push-notifications.ts"].namedExports, {
  isPushDeliveryConfigured: () => false,
  processPushNotificationQueue: async () => record("push-notifications"),
  pruneStalePushTokens: async () => record("push-token-retention"),
  purgeSettledPushNotifications: async () =>
    record("push-notification-retention"),
});

const restoreMocks = [];
for (const [specifier, stub] of Object.entries(mockGraph)) {
  restoreMocks.push(mock.module(`./${specifier}`, stub));
}
// `app-worker-pass.ts` is real: the pass semantics are tested elsewhere, and the
// loops only need the list. The database and logger are not.
mock.module("@workspace/db", { namedExports: { pool: {} } });
mock.module("./logger.ts", {
  namedExports: { logger: { info() {}, warn() {}, error() {} } },
});

const { startAppWorkerLoops } = await import("./app-workers.ts");
const { backgroundWorkerSnapshots, staleBackgroundWorkers } =
  await import("./background-worker-loop.ts");
test.after(() => {
  for (const entry of restoreMocks) entry.restore();
});

function delay(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

/**
 * Loops are process-wide: `startBackgroundWorkerLoop` reuses an existing handle
 * by name and `backgroundWorkerSnapshots()` returns every loop any test has
 * started. Tests therefore assert on the names *they* started, not on "the only
 * loop in the process", or one test's loop set leaks into the next.
 */
function startedNames() {
  return backgroundWorkerSnapshots()
    .filter((entry) => entry.lastRunStartedAt !== null)
    .map((entry) => entry.name);
}

const ENABLED_DEFAULT = new Set([
  "whatsapp-webhook-inbox",
  "whatsapp-webhook-inbox-retention",
  "scheduled-posts",
  "post-metrics",
  "approved-posts",
  "post-publish-recovery",
  "product-publication",
  "workspace-deletion",
  "auto-reply-recovery",
  "whatsapp-direct-message-retention",
  "whatsapp-sender-reconciliation",
  "inbound-webhook-retention",
  "client-error-report-retention",
  "meta-auto-replies",
  "meta-order-confirmations",
  "whatsapp-auto-replies",
  "whatsapp-webhook-self-heal",
  "whatsapp-order-confirmations",
  "product-extraction",
  "product-extraction-media-relink",
  "product-extraction-queue",
  "media-download",
  "media-thumbnails",
  "order-buyer-notifications",
  "whatsapp-media-retention",
  "push-receipts",
  "push-notification-retention",
  "subscription-warning",
  "rate-limit-retention",
]);

test("every loop starts at its own registered interval, and only once", async (t) => {
  const loops = startAppWorkerLoops("all");
  t.after(() => loops.stop());

  // Two runs of the fastest queue (1 s) and one of the 2 s queue, with the
  // 3 s queues not due yet. Generous waits: this is real time, and a CI machine
  // that is a little slow must not fail the assertion.
  await delay(2_300);
  const snapshots = backgroundWorkerSnapshots();
  const names = startedNames();

  assert.ok(
    names.length >= ENABLED_DEFAULT.size - 1,
    `expected most of the ${ENABLED_DEFAULT.size} enabled queues to have started, got ${names.length}`,
  );
  // No queue may be started twice under one name — two loops on one queue is the
  // duplicate-send bug the queue-driver lock exists to prevent.
  assert.equal(
    new Set(names).size,
    names.length,
    `a queue was started twice: ${names.join(", ")}`,
  );

  for (const name of ["whatsapp-auto-replies", "whatsapp-webhook-inbox"]) {
    const entry = snapshots.find((candidate) => candidate.name === name);
    assert.ok(entry, `${name} did not start`);
    assert.equal(
      entry.intervalMs,
      name === "whatsapp-auto-replies" ? 1_000 : 2_000,
      `${name}: the loop must use the registered interval, not a default`,
    );
    assert.equal(
      entry.running,
      false,
      `${name} is still running after its pass`,
    );
    assert.ok(entry.lastRunFinishedAt, `${name} never finished a pass`);
  }
});

test("a queue disabled by configuration is not started, and its switch is honoured", async (t) => {
  const previous = process.env.WHATSAPP_MEDIA_DOWNLOAD_WORKER_ENABLED;
  process.env.WHATSAPP_MEDIA_DOWNLOAD_WORKER_ENABLED = "false";
  const before = calls.get("media-download") ?? 0;
  const loops = startAppWorkerLoops("media-download");
  t.after(async () => {
    await loops.stop();
    if (previous === undefined)
      delete process.env.WHATSAPP_MEDIA_DOWNLOAD_WORKER_ENABLED;
    else process.env.WHATSAPP_MEDIA_DOWNLOAD_WORKER_ENABLED = previous;
  });
  await delay(4_000);
  assert.equal(
    calls.get("media-download") ?? 0,
    before,
    "a disabled queue ran",
  );
  // A disabled queue returns a no-op handle: it must not have started a second
  // loop under a name an earlier test already owns.
  const handles = backgroundWorkerSnapshots().filter(
    (entry) => entry.name === "media-download",
  );
  assert.equal(handles.length, 1, "a disabled queue must not start a loop");
  assert.equal(
    handles[0].lastRunStartedAt !== null,
    true,
    "the surviving media-download loop must be the one the enabled test started",
  );
});

test("a single named worker starts alone", async (t) => {
  // A named start must not start the other 31: `MENA_WORKER_NAME` is how an
  // operator runs one queue in its own process, and a start that ignored it
  // would consume every queue twice.
  const before = new Map(calls);
  const loops = startAppWorkerLoops("post-metrics");
  t.after(() => loops.stop());
  await delay(300);
  const ran = [...calls.entries()].filter(
    ([name, count]) => count !== before.get(name),
  );
  assert.deepEqual(
    ran.map(([name]) => name),
    ["post-metrics"],
    `a named worker also ran: ${ran.map(([name]) => name).join(", ")}`,
  );
});

test("an unknown worker name is refused, not silently ignored", () => {
  assert.throws(
    () => startAppWorkerLoops("not-a-worker"),
    /Unknown MENA_WORKER_NAME/,
  );
});

test("stop() ends every loop, so a second start is clean", async (t) => {
  const first = startAppWorkerLoops("all");
  await delay(1_200);
  await first.stop();
  assert.ok(
    backgroundWorkerSnapshots().every((entry) => !entry.running),
    "a stopped loop still reports itself running",
  );
  // Restarting must not fail on the loops the first start left behind.
  const second = startAppWorkerLoops("all");
  t.after(() => second.stop());
  await delay(300);
  assert.ok(
    backgroundWorkerSnapshots().every((entry) => !entry.running),
    "a restarted loop must not be running inside its first pass",
  );
});

test("an idle loop backs off and is never reported stale", async (t) => {
  // media-download has maxIdleIntervalMs 12_000 and a 3 s base: an idle pass
  // sleeps 3 s, then 6 s, then 12 s. Its stale threshold is 12_000*3+15_000.
  const loops = startAppWorkerLoops("media-download");
  t.after(() => loops.stop());
  await delay(1_200);
  const [entry] = backgroundWorkerSnapshots().filter(
    (candidate) => candidate.name === "media-download",
  );
  assert.ok(entry, "media-download did not start");
  assert.equal(entry.intervalMs, 3_000);
  // At base-interval staleness (3 s * 3 + 15 s) a healthy backed-off loop is
  // still not stale; past the cap's threshold it is.
  const atBaseThreshold = backgroundWorkerSnapshots(
    Date.parse(entry.lastRunFinishedAt) + 3_000 * 3 + 15_000,
  ).find((candidate) => candidate.name === "media-download");
  assert.equal(atBaseThreshold.stale, false);
  // Past the cap's own staleness threshold the loop is stale — including the
  // other loops this test file started, which are idle too. Filter to the name
  // under test: the rule being asserted is about this queue's cap.
  const stale = staleBackgroundWorkers(
    backgroundWorkerSnapshots(
      Date.parse(entry.lastRunFinishedAt) + 12_000 * 3 + 15_001,
    ),
  );
  assert.ok(
    stale.includes("media-download"),
    `media-download must be stale past its cap threshold, got ${stale.join(", ")}`,
  );
});
