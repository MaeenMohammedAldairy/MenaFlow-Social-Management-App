import { processTrialExpirationWarnings } from "./subscription-warning-worker.ts";
import {
  processWhatsAppWebhookInbox,
  purgeExpiredWhatsAppWebhookDeliveries,
} from "./whatsapp-webhook-inbox.ts";
import { pool } from "@workspace/db";
import { logger } from "./logger";
import {
  purgeExpiredRateLimitCounters,
  resolveRateLimitStoreMode,
} from "./postgres-rate-limit-store.ts";
import {
  processPushReceiptQueue,
  purgeSettledPushReceipts,
} from "./push-receipts.ts";
import {
  startBackgroundWorkerLoop,
  type BackgroundWorkerLoopHandle,
} from "./background-worker-loop";
import { runWorkerPass, type WorkerPassResult } from "./app-worker-pass.ts";
import { processSchemaGate } from "./schema-readiness.ts";
import {
  processWhatsAppMediaDownloadQueue,
  processWhatsAppMediaThumbnailQueue,
} from "./whatsapp-media-download";
import {
  autoQueueWhatsAppProductExtractions,
  processWhatsAppProductExtractionQueue,
  relinkCompletedExtractionMedia,
} from "./whatsapp-product-extraction";
import { processWhatsAppAutoReplyQueue } from "./whatsapp-sync";
import { processWhatsAppOrderConfirmationsQueue } from "./whatsapp-order-confirmation-queue";
import { processOrderBuyerNotifications } from "./order-buyer-notifications.ts";
import { runWhatsAppMediaRetention } from "./whatsapp-media-retention.ts";
import { processProductPublicationQueue } from "./product-publishing";
import { processMetaWebhookSubscriptionQueue } from "./meta-webhook-subscriptions";
import { refreshPostMetricsPass } from "./post-metrics.ts";
import { processMetaAutoReplyQueue } from "./meta-auto-reply-worker";
import { processMetaOrderConfirmationsQueue } from "./meta-order-confirmation-queue";
import { markStaleWhatsAppAutoRepliesUnknown } from "./whatsapp-auto-reply-recovery";
import { reconcileWhatsAppSenderIdentities } from "./whatsapp-sender-reconciliation.ts";
import { purgeExpiredWhatsAppDirectMessages } from "./whatsapp-direct-message-retention";
import { purgeOldInboundWebhookEvents } from "./inbound-delivery-log";
import { purgeOldClientErrorReports } from "./client-error-reports.ts";
import { processScheduledPostsQueue } from "./scheduled-posts";
import { processApprovedPostsQueue } from "./approved-posts";
import { recoverStalePublishingPosts } from "./post-publish-recovery";
import {
  processClerkAccountDeletionQueue,
  processWorkspaceDeletionQueue,
} from "./workspace-deletion";
import { runWhatsAppWebhookSelfHeal } from "./whatsapp-webhook-self-heal";
import {
  isPushDeliveryConfigured,
  processPushNotificationQueue,
  pruneStalePushTokens,
  purgeSettledPushNotifications,
} from "./push-notifications";

type WorkerName =
  | "whatsapp-webhook-inbox"
  | "whatsapp-webhook-inbox-retention"
  | "scheduled-posts"
  | "approved-posts"
  | "post-publish-recovery"
  | "workspace-deletion"
  | "clerk-account-deletion"
  | "auto-reply-recovery"
  | "meta-auto-replies"
  | "meta-order-confirmations"
  | "whatsapp-auto-replies"
  | "whatsapp-webhook-self-heal"
  | "whatsapp-order-confirmations"
  | "order-buyer-notifications"
  | "whatsapp-media-retention"
  | "whatsapp-direct-message-retention"
  | "inbound-webhook-retention"
  | "client-error-report-retention"
  | "meta-webhook-subscriptions"
  | "post-metrics"
  | "product-extraction"
  | "product-extraction-queue"
  | "product-extraction-media-relink"
  | "product-publication"
  | "media-download"
  | "media-thumbnails"
  | "push-receipts"
  | "push-notifications"
  | "push-token-retention"
  | "push-notification-retention"
  | "rate-limit-retention"
  | "subscription-warning"
  | "whatsapp-sender-reconciliation";

type WorkerDefinition = {
  name: WorkerName;
  intervalMs: number;
  enabled: () => boolean;
  run: () => Promise<unknown>;
  disabledMessage: string;
  errorMessage: string;
};

export type AppWorkerLoops = {
  stop: () => Promise<void>;
};

const workers: WorkerDefinition[] = [
  {
    name: "subscription-warning",
    intervalMs: 60 * 60_000,
    enabled: () => true,
    run: processTrialExpirationWarnings,
    disabledMessage: "",
    errorMessage: "Subscription warning scan failed",
  },
  {
    name: "whatsapp-webhook-inbox",
    intervalMs: 2_000,
    enabled: () => true,
    run: processWhatsAppWebhookInbox,
    disabledMessage: "",
    errorMessage: "WhatsApp webhook inbox poll failed",
  },
  {
    name: "whatsapp-webhook-inbox-retention",
    intervalMs: 15 * 60_000,
    enabled: () => true,
    run: purgeExpiredWhatsAppWebhookDeliveries,
    disabledMessage: "",
    errorMessage: "WhatsApp webhook inbox retention failed",
  },
  {
    // Due scheduled posts (§4.7). 15s keeps "publish at 10:00" honest to the
    // minute without Meta graph bursts; claiming uses SKIP LOCKED so several
    // instances can poll safely.
    name: "scheduled-posts",
    intervalMs: 15_000,
    enabled: () => process.env.SCHEDULED_POSTS_WORKER_ENABLED !== "false",
    run: processScheduledPostsQueue,
    disabledMessage: "Scheduled posts worker disabled",
    errorMessage: "Scheduled posts queue poll failed",
  },
  {
    // Post engagement. The posts screen reads stored rows and never calls Meta
    // while rendering; this is the only thing that refreshes them. Five minutes
    // between passes with a 12-post batch and a 3-hour per-post window: a page
    // with a hundred recent posts is fully refreshed well inside the window,
    // and Graph never sees a burst.
    name: "post-metrics",
    intervalMs: 5 * 60_000,
    enabled: () => process.env.POST_METRICS_WORKER_ENABLED !== "false",
    run: refreshPostMetricsPass,
    disabledMessage: "Post metrics worker disabled",
    errorMessage: "Post metrics refresh failed",
  },
  {
    // Auto-publish on approval. This used to run inside the PATCH that approved
    // a post, which held the request open for one Meta round-trip per approved
    // post in the workspace; five seconds here is fast enough that the merchant
    // sees the post leave `approved` without waiting on anything.
    name: "approved-posts",
    intervalMs: 5_000,
    enabled: () => process.env.APPROVED_POSTS_WORKER_ENABLED !== "false",
    run: processApprovedPostsQueue,
    disabledMessage: "Approved posts auto-publish worker disabled",
    errorMessage: "Approved posts auto-publish poll failed",
  },
  {
    // A post claimed for publishing whose process died stays `publishing`
    // forever unless something looks for it. A minute is plenty: the threshold
    // inside the recovery is an hour, so the tick only decides how quickly an
    // already-abandoned post is noticed.
    name: "post-publish-recovery",
    intervalMs: 60_000,
    enabled: () => process.env.POST_PUBLISH_RECOVERY_WORKER_ENABLED !== "false",
    run: recoverStalePublishingPosts,
    disabledMessage: "Post publish recovery worker disabled",
    errorMessage: "Stale post publish recovery poll failed",
  },
  {
    // Publication sits with the other publish queues, not with the retention
    // jobs. `runWorkerPass` defers every worker a pass runs out of budget
    // before reaching, so a queue a merchant is waiting on must not be behind
    // hourly cleanup — a full page of approved posts used to defer this one for
    // whole passes at a time.
    name: "product-publication",
    intervalMs: 3_000,
    enabled: () => process.env.PRODUCT_PUBLICATION_WORKER_ENABLED !== "false",
    run: processProductPublicationQueue,
    disabledMessage: "Product publication worker disabled",
    errorMessage: "Product publication queue poll failed",
  },
  {
    // Requests past the 30-day grace period are erased (§3.4). Hourly polling
    // is plenty for a grace measured in weeks, and keeps a merchant's data
    // recoverable by support for the whole grace window.
    name: "workspace-deletion",
    intervalMs: 60 * 60 * 1000,
    enabled: () => process.env.WORKSPACE_DELETION_WORKER_ENABLED !== "false",
    run: processWorkspaceDeletionQueue,
    disabledMessage: "Workspace deletion worker disabled",
    errorMessage: "Workspace deletion queue poll failed",
  },
  {
    name: "clerk-account-deletion",
    intervalMs: 60_000,
    enabled: () => Boolean(process.env.CLERK_SECRET_KEY?.trim()),
    run: processClerkAccountDeletionQueue,
    disabledMessage:
      "Clerk account deletion retries disabled because CLERK_SECRET_KEY is not configured",
    errorMessage: "Clerk account deletion queue poll failed",
  },
  {
    name: "auto-reply-recovery",
    intervalMs: 60_000,
    enabled: () => true,
    run: markStaleWhatsAppAutoRepliesUnknown,
    disabledMessage: "",
    errorMessage: "Stale WhatsApp auto-reply reconciliation failed",
  },
  {
    // Attribution goes stale in the other direction too: the registry learns a
    // LID's phone from a later message, and nothing revisits the rows it would now
    // resolve. That is how 1,161 messages waited for a hand-written migration.
    // Six-hourly is far coarser than the rate at which a pair is learned, and the
    // pass is bounded to the rows whose name is still a bare LID — a handful.
    name: "whatsapp-sender-reconciliation",
    intervalMs: 6 * 60 * 60_000,
    enabled: () =>
      process.env.WHATSAPP_SENDER_RECONCILIATION_WORKER_ENABLED !== "false",
    run: reconcileWhatsAppSenderIdentities,
    disabledMessage: "WhatsApp sender reconciliation worker disabled",
    errorMessage: "WhatsApp sender reconciliation failed",
  },
  {
    name: "whatsapp-direct-message-retention",
    intervalMs: 60_000,
    enabled: () => true,
    run: purgeExpiredWhatsAppDirectMessages,
    disabledMessage: "",
    errorMessage: "WhatsApp direct-message retention cleanup failed",
  },
  {
    // The inbound delivery log is a diagnostics table, not a record: one row per
    // webhook call would otherwise grow without bound. Hourly is far coarser
    // than the 7-day window it enforces, and it runs wherever workers run.
    name: "inbound-webhook-retention",
    intervalMs: 60 * 60_000,
    enabled: () => true,
    run: purgeOldInboundWebhookEvents,
    disabledMessage: "",
    errorMessage: "Inbound webhook event retention cleanup failed",
  },
  {
    // The crash-report intake is unauthenticated, so this table is the one place
    // a stranger can write to. Deduplication bounds repeats of one signature,
    // not the number of signatures a caller can invent; retention is what bounds
    // the table itself. Hourly is far coarser than the 30-day window it enforces.
    name: "client-error-report-retention",
    intervalMs: 60 * 60_000,
    enabled: () => true,
    run: purgeOldClientErrorReports,
    disabledMessage: "",
    errorMessage: "Client crash report retention cleanup failed",
  },
  {
    // Meta replies used to run from an inline loop inside the API process only,
    // so a deployment that runs this worker separately never answered Facebook
    // or Instagram messages. Both entries now run wherever workers run.
    name: "meta-auto-replies",
    intervalMs: 3_000,
    enabled: () => process.env.META_AUTO_REPLY_WORKER_ENABLED !== "false",
    run: processMetaAutoReplyQueue,
    disabledMessage: "Meta automatic reply worker disabled",
    errorMessage: "Meta automatic reply queue poll failed",
  },
  {
    name: "meta-order-confirmations",
    intervalMs: 3_000,
    enabled: () => true,
    run: processMetaOrderConfirmationsQueue,
    disabledMessage: "",
    errorMessage: "Meta order confirmation queue poll failed",
  },
  {
    name: "whatsapp-auto-replies",
    intervalMs: 1_000,
    enabled: () => process.env.WHATSAPP_AUTO_REPLY_WORKER_ENABLED !== "false",
    run: processWhatsAppAutoReplyQueue,
    disabledMessage: "WhatsApp automatic reply worker disabled",
    errorMessage: "WhatsApp automatic reply queue poll failed",
  },
  {
    // Five minutes is a monitor period, not a re-registration period. The
    // policy writes to Evolution only after a fresh rejection signal, and every
    // repair arms a verification window before the worker calls it a success.
    name: "whatsapp-webhook-self-heal",
    intervalMs: 5 * 60_000,
    enabled: () => process.env.WHATSAPP_WEBHOOK_SELF_HEAL_ENABLED !== "false",
    run: runWhatsAppWebhookSelfHeal,
    disabledMessage: "WhatsApp webhook self-heal worker disabled",
    errorMessage: "WhatsApp webhook self-heal poll failed",
  },
  {
    name: "whatsapp-order-confirmations",
    intervalMs: 1_000,
    enabled: () => true,
    run: processWhatsAppOrderConfirmationsQueue,
    disabledMessage: "",
    errorMessage: "WhatsApp order confirmation queue poll failed",
  },
  {
    name: "meta-webhook-subscriptions",
    intervalMs: 60_000,
    enabled: () => Boolean(process.env.MENA_META_WEBHOOK_VERIFY_TOKEN?.trim()),
    run: processMetaWebhookSubscriptionQueue,
    disabledMessage:
      "Meta webhook subscription reconciliation disabled because the verification token is not configured",
    errorMessage: "Meta webhook subscription reconciliation failed",
  },
  {
    name: "product-extraction",
    intervalMs: 3_000,
    enabled: () =>
      process.env.WHATSAPP_PRODUCT_EXTRACTION_WORKER_ENABLED !== "false",
    run: processWhatsAppProductExtractionQueue,
    disabledMessage: "WhatsApp product extraction worker disabled",
    errorMessage: "WhatsApp product extraction queue poll failed",
  },
  {
    name: "product-extraction-media-relink",
    intervalMs: 60_000,
    enabled: () =>
      process.env.WHATSAPP_PRODUCT_EXTRACTION_WORKER_ENABLED !== "false",
    run: relinkCompletedExtractionMedia,
    disabledMessage: "Product extraction media relink worker disabled",
    errorMessage: "Product extraction media relink poll failed",
  },
  {
    // Selecting a WhatsApp group is the merchant's opt-in to extracting products
    // from it, so the queue is filled without anyone pressing a button. Runs
    // slower than the extraction worker it feeds: queueing is a scan, not a
    // deadline.
    name: "product-extraction-queue",
    // More scans increase DB work. Vision pacing is per process, not global.
    // Require an explicit deployment opt-in; keep quota checks unchanged.
    intervalMs: process.env.WHATSAPP_PRODUCT_FAST_QUEUE === "true" ? 15_000 : 60_000,
    enabled: () =>
      process.env.WHATSAPP_PRODUCT_AUTOQUEUE_WORKER_ENABLED !== "false",
    run: autoQueueWhatsAppProductExtractions,
    disabledMessage: "WhatsApp product auto-queue worker disabled",
    errorMessage: "WhatsApp product auto-queue pass failed",
  },
  {
    name: "media-download",
    intervalMs: 3_000,
    enabled: () =>
      process.env.WHATSAPP_MEDIA_DOWNLOAD_WORKER_ENABLED !== "false",
    run: processWhatsAppMediaDownloadQueue,
    disabledMessage: "WhatsApp media download worker disabled",
    errorMessage: "WhatsApp media download queue poll failed",
  },
  {
    name: "media-thumbnails",
    intervalMs: 5_000,
    enabled: () =>
      process.env.WHATSAPP_MEDIA_THUMBNAIL_WORKER_ENABLED !== "false",
    run: processWhatsAppMediaThumbnailQueue,
    disabledMessage: "WhatsApp thumbnail worker disabled",
    errorMessage: "WhatsApp thumbnail worker poll failed",
  },
  {
    name: "order-buyer-notifications",
    intervalMs: 10_000,
    enabled: () =>
      process.env.ORDER_BUYER_NOTIFICATIONS_WORKER_ENABLED !== "false",
    run: processOrderBuyerNotifications,
    disabledMessage: "Order buyer notifications worker disabled",
    errorMessage: "Order buyer notifications poll failed",
  },
  {
    name: "whatsapp-media-retention",
    intervalMs: 6 * 60 * 60 * 1000,
    enabled: () =>
      process.env.WHATSAPP_MEDIA_RETENTION_WORKER_ENABLED !== "false",
    run: runWhatsAppMediaRetention,
    disabledMessage: "WhatsApp media retention worker disabled",
    errorMessage: "WhatsApp media retention pass failed",
  },
  {
    // Push alerts are the only channel that reaches a merchant who is not
    // looking at the app, so this polls as often as the customer-facing queues.
    // Disabled without EXPO_PUSH_ACCESS_TOKEN: every send would fail, and
    // enqueueing is suppressed too, so nothing accumulates while it is off.
    name: "push-notifications",
    intervalMs: 3_000,
    enabled: () =>
      process.env.PUSH_NOTIFICATION_WORKER_ENABLED !== "false" &&
      isPushDeliveryConfigured(),
    run: processPushNotificationQueue,
    disabledMessage:
      "Push notification worker disabled because EXPO_PUSH_ACCESS_TOKEN is not configured",
    errorMessage: "Push notification queue poll failed",
  },
  {
    name: "push-receipts",
    intervalMs: 60_000,
    enabled: () =>
      process.env.PUSH_NOTIFICATION_WORKER_ENABLED !== "false" &&
      isPushDeliveryConfigured(),
    run: processPushReceiptQueue,
    disabledMessage: "Push receipt worker disabled",
    errorMessage: "Push receipt poll failed",
  },
  {
    // Tokens outlive the app that created them only until the device is gone.
    // The client re-registers on every cold start, which refreshes
    // `last_seen_at`, so a token unseen for this long belongs to a device that
    // no longer exists — and without this pass the table only ever grows.
    name: "push-token-retention",
    intervalMs: 6 * 60 * 60_000,
    // Token cleanup does not need Expo delivery to be configured or enabled.
    enabled: () => true,
    run: pruneStalePushTokens,
    disabledMessage: "Push token retention worker disabled",
    errorMessage: "Push token retention purge failed",
  },
  {
    // Settled rows are kept only so a repeated dedupe bucket still collides;
    // purging them hourly is what keeps that constraint from growing forever.
    name: "push-notification-retention",
    intervalMs: 60 * 60 * 1000,
    // Settled outbox/receipt cleanup is independent of Expo send credentials.
    enabled: () => true,
    run: async () => {
      const outbox = await purgeSettledPushNotifications();
      const receipts = await purgeSettledPushReceipts();
      return outbox + receipts;
    },
    disabledMessage: "",
    errorMessage: "Push notification retention purge failed",
  },
  {
    name: "rate-limit-retention",
    intervalMs: 60 * 60 * 1000,
    enabled: () => resolveRateLimitStoreMode() === "postgres",
    run: () => purgeExpiredRateLimitCounters(pool),
    disabledMessage: "",
    errorMessage: "Rate limit counter retention purge failed",
  },
];

/**
 * One pass over the same list the loops use, for a caller with no timer.
 *
 * This is the body behind `POST /api/internal/worker-tick` and behind
 * `MENA_WORKER_RUN_ONCE=true` in `worker.ts`. It is not a second registration of
 * the queues and must never become one: a list kept twice is a queue that stops
 * running in whichever copy nobody reads, which is the failure this whole module
 * exists to prevent.
 */
// Seed the first offset from the current UTC minute so cold-start one-shot runs
// (`MENA_WORKER_RUN_ONCE=true` or serverless cron) rotate across workers instead
// of always starting at index 0.
let workerPassRotationOffset: number | null = null;

export async function runAppWorkersOnce(
  options: {
    only?: readonly string[] | null;
    budgetMs?: number;
    shouldContinue?: () => boolean;
    nowMs?: number;
  } = {},
): Promise<WorkerPassResult> {
  const only = options.only && options.only.length > 0 ? options.only : null;
  if (workerPassRotationOffset === null && workers.length > 0) {
    workerPassRotationOffset =
      Math.floor((options.nowMs ?? Date.now()) / 60_000) % workers.length;
  }
  const startOffset = only ? 0 : (workerPassRotationOffset ?? 0);
  if (!only && workers.length > 0) {
    workerPassRotationOffset = (startOffset + 1) % workers.length;
  }
  if (!(await processSchemaGate.shouldRun())) {
    const selected = only
      ? workers.filter((w) => only.includes(w.name))
      : workers;
    return {
      ran: [],
      disabled: selected.filter((w) => !w.enabled()).map((w) => w.name),
      busy: [],
      deferred: selected.filter((w) => w.enabled()).map((w) => w.name),
      failed: [],
      schemaBehind: [...processSchemaGate.snapshot().missing],
      processed: 0,
      durationMs: 0,
    };
  }
  return runWorkerPass({
    definitions: workers.map((worker) => ({
      ...worker,
      run: async () => {
        try {
          return await worker.run();
        } catch (error) {
          processSchemaGate.noteError(error);
          throw error;
        }
      },
    })),
    only,
    budgetMs: options.budgetMs,
    shouldContinue: options.shouldContinue,
    startOffset,
  });
}

const WORKER_IDLE_BACKOFF_MAX_MS: Partial<Record<WorkerName, number>> = {
  // High-frequency queues back off gently while empty and snap straight back to
  // their base interval the moment a pass processes work. All listed workers
  // return a numeric processed count (`> 0` when busy, `0` when idle).
  "whatsapp-webhook-inbox": 5_000,
  "whatsapp-auto-replies": 4_000,
  "whatsapp-order-confirmations": 4_000,
  "meta-auto-replies": 12_000,
  "meta-order-confirmations": 12_000,
  "product-publication": 12_000,
  "product-extraction": 12_000,
  "media-download": 12_000,
  "media-thumbnails": 15_000,
  "push-notifications": 12_000,
};

export function startAppWorkerLoops(selectedName = "all"): AppWorkerLoops {
  if (
    selectedName !== "all" &&
    !workers.some((worker) => worker.name === selectedName)
  ) {
    throw new Error(`Unknown MENA_WORKER_NAME: ${selectedName}`);
  }

  const selectedWorkers =
    selectedName === "all"
      ? workers
      : workers.filter((worker) => worker.name === selectedName);
  const handles: BackgroundWorkerLoopHandle[] = [];

  for (const worker of selectedWorkers) {
    if (!worker.enabled()) {
      if (worker.disabledMessage) logger.info(worker.disabledMessage);
      continue;
    }

    const maxIdleIntervalMs = WORKER_IDLE_BACKOFF_MAX_MS[worker.name];
    logger.info({ worker: worker.name }, "Background worker started");
    handles.push(
      startBackgroundWorkerLoop(
        worker.name,
        async () => {
          const processed = await worker.run();
          return typeof processed === "number" && processed > 0 ? processed : 0;
        },
        (error, context) => {
          logger.error(
            {
              err: error,
              worker: worker.name,
              // How many passes in a row have failed. The loop reports a
              // repeating fault in full once in a while, so this is what tells
              // a reader whether the line above is the whole story.
              consecutiveErrors: context?.consecutiveErrors ?? 1,
            },
            worker.errorMessage,
          );
        },
        worker.intervalMs,
        worker.name === "media-download",
        {
          beforeRun: () => processSchemaGate.shouldRun(),
          suppressErrorLog: (error) => processSchemaGate.noteError(error),
          maxIdleIntervalMs,
          // A full successful media batch merits another poll now. Empty,
          // partial, deferred and failed passes still sleep; AI loops never hot-drain.
          shouldDrainImmediately: (processed) =>
            worker.name === "media-download" && processed >= 24,
        },
      ),
    );
  }

  return {
    async stop() {
      await Promise.all(handles.map((handle) => handle.stop()));
    },
  };
}
