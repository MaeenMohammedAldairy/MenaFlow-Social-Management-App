import { FREE_PLAN_ID, TRIAL_PLAN_ID } from "../lib/plan-catalog.ts";
import { recoverExtractionQuotaPause } from "../lib/whatsapp-extraction-quota-recovery.ts";
import { getWhatsAppLinkReviewSummary } from "../lib/whatsapp-link-review-queries.ts";
import { aiUsageBreakdown, entitlementsForRow, visionDailyBudget } from "../lib/entitlements.ts";
import { randomUUID } from "node:crypto";
import { Router, type IRouter, type Request } from "express";
import { ipKeyGenerator } from "express-rate-limit";
import {
  and,
  count,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNotNull,
  like,
  lt,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import {
  db,
  menaOperatorAuditEvents,
  menaMetaAutoReplyJobs,
  menaMetaConnections,
  menaMetaInboxItems,
  menaOrders,
  menaWhatsAppAutoReplyEvents,
  menaWhatsAppConnections,
  menaWhatsAppDirectMessages,
  menaWhatsAppMessageMedia,
  pushNotificationOutbox,
  pushNotificationTokens,
  pushReceipts,
  whatsappProductExtractionJobs,
  workspaceMembers,
  workspaceSubscriptions,
  workspaceSubscriptionUsage,
  workspaces,
} from "@workspace/db";
import { getAuth } from "@clerk/express";
import { backgroundWorkerSnapshots } from "../lib/background-worker-loop";
import {
  collectOwnerAlerts,
  dispatchOwnerCriticalAlerts,
} from "../lib/owner-alert-check.ts";
import { runWithConcurrency } from "../lib/concurrency.ts";
import { metaAutoReplyPausedCodes } from "../lib/meta-auto-reply";
import {
  clampOwnerLimit,
  createAuthAttemptTracker,
  escapeLikePattern,
  formatOwnerActor,
  ownerUsagePeriodKey,
  parseOwnerWindow,
  resolveOwnerConsoleAccess,
  workspaceUsagePeriodKeyForSubscription,
} from "../lib/owner-console.ts";
import { isLocalAuthDisabled } from "../lib/owner-access";
import {
  describePlanActivation,
  parsePlanActivation,
} from "../lib/plan-activation.ts";
import { logger } from "../lib/logger";

/**
 * Owner console API — internal, with one deliberate write.
 *
 * Every read route answers aggregate numbers and identifiers only: no customer
 * messages, no phone numbers, no encrypted bodies.
 *
 * The writes are `POST /workspaces/:id/subscription` (manual plan activation)
 * and `POST /extraction/jobs/:id/requeue` (putting a dead extraction job back
 * in its queue). Merchants pay by transfer, so the operator has to flip the
 * plan by hand; doing that in a SQL editor left no record of who acted or why.
 * Both write their business row and `mena_operator_audit_events` row in one
 * transaction. The subscription route requires a payment reference and never
 * touches usage counters; the requeue refuses a job a worker is running.
 */
const router: IRouter = Router();

const OVERVIEW_QUERY_CONCURRENCY = 4;

const failedStatuses = ["failed", "unknown"] as const;

const authAttempts = createAuthAttemptTracker();

function authAttemptKey(req: Request): string {
  const ip = req.ip?.trim();
  return ip ? ipKeyGenerator(ip, 56) : "unknown";
}

/** Gate for every console request; also mounted on the session probe. */
router.use((req, res, next) => {
  const key = authAttemptKey(req);
  if (authAttempts.isBlocked(key)) {
    res.status(429).json({ error: "محاولات دخول كثيرة. انتظر عشر دقائق." });
    return;
  }
  const access = resolveOwnerConsoleAccess({
    userId: isLocalAuthDisabled() ? null : (getAuth(req).userId ?? null),
    authorization: req.get("authorization") ?? undefined,
  });
  if (access.mode === "disabled") {
    // Behave exactly like a route that does not exist.
    res.status(404).json({ error: "Not found" });
    return;
  }
  if (!access.allowed) {
    authAttempts.recordFailure(key);
    res
      .status(401)
      .set("WWW-Authenticate", 'Bearer realm="owner-console"')
      .json({ error: "تحتاج صلاحية مالك المشروع." });
    return;
  }
  authAttempts.clear(key);
  res.locals["ownerMode"] = access.mode;
  res.locals["ownerUserId"] = access.userId;
  next();
});

router.get("/session", (_req, res) => {
  res.json({
    mode: res.locals["ownerMode"],
    scope: "read+subscription-write",
    serverTime: new Date().toISOString(),
  });
});

/**
 * Operational alerts for the owner console's red banner.
 *
 * The console is the one place the operator looks before a merchant complains,
 * so this answers a single question: is anything in this deployment silently
 * broken? The rules live in lib/owner-alerts.ts so they can be tested without a
 * database; this handler only gathers what they need.
 *
 * Not a monitoring product: no history, no paging, no thresholds beyond the
 * staleness the Workers page already uses. Those belong to Sentry and an uptime
 * check, which the plan adds separately.
 */
router.get("/alerts", async (_req, res) => {
  const alerts = await collectOwnerAlerts(process.env);

  res.json({
    generatedAt: new Date().toISOString(),
    alerts,
    critical: alerts.filter((entry) => entry.severity === "critical").length,
    warnings: alerts.filter((entry) => entry.severity === "warning").length,
  });
  // Fire-and-forget: a webhook that hangs or fails must not delay or break
  // the console response. The notifier throttles to one send per 10 minutes
  // and also runs on the background timer in `lib/owner-alert-check.ts`.
  void dispatchOwnerCriticalAlerts(alerts, process.env).catch(
    (error: unknown) => {
      logger.warn(
        { err: error },
        "Critical owner alert webhook dispatch failed",
      );
    },
  );
});

function intValue(value: unknown): number {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed)
    ? Math.trunc(parsed)
    : 0;
}

router.get("/overview", async (_req, res) => {
  const now = new Date();
  const since24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const since30d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const periodKey = ownerUsagePeriodKey(now);

  const [
    workspaceTotals,
    distribution,
    usage,
    whatsappConnections,
    metaConnections,
    orderTotals,
    metaInbox24h,
    directMessages24h,
    whatsappAutoReplies,
    metaAutoReplies,
    whatsappBacklog,
    metaBacklog,
    extractionHealth,
    mediaHealth,
    pushTokenHealth,
    pushOutboxHealth,
    pushReceiptHealth,
  ] = await runWithConcurrency(
    [
      () =>
        db
          .select({
            total: count(),
            last30: sql<number>`(count(*) filter (where ${workspaces.createdAt} >= ${since30d}))::int`,
          })
          .from(workspaces),
      () =>
        db
          .select({
            planId: workspaceSubscriptions.planId,
            status: sql<string>`case
              when ${workspaceSubscriptions.status} = 'trialing' and
                (${workspaceSubscriptions.trialEndsAt} is null or ${workspaceSubscriptions.trialEndsAt} <= ${now}) then 'trial_expired'
              when ${workspaceSubscriptions.status} = 'active' and ${workspaceSubscriptions.currentPeriodEnd} <= ${now} then 'expired'
              else coalesce(${workspaceSubscriptions.status}, 'missing') end`,
            total: count(),
          })
          .from(workspaces)
          .leftJoin(workspaceSubscriptions, eq(workspaces.id, workspaceSubscriptions.workspaceId))
          .groupBy(workspaceSubscriptions.planId, sql`2`),
      () =>
        db
          .select({
            aiGenerations: sql<number>`coalesce(sum(${workspaceSubscriptionUsage.aiGenerations}), 0)`,
            postsCreated: sql<number>`coalesce(sum(${workspaceSubscriptionUsage.postsCreated}), 0)`,
          })
          .from(workspaceSubscriptionUsage)
          .leftJoin(
            workspaceSubscriptions,
            eq(
              workspaceSubscriptionUsage.workspaceId,
              workspaceSubscriptions.workspaceId,
            ),
          )
          // Paid workspaces with an open billing period count into `billing:YYYY-MM-DD`;
          // everyone else counts into the current UTC calendar month (same rule as
          // `resolveEntitlements` and `mena_enforce_post_subscription_limit`).
          .where(sql`${workspaceSubscriptionUsage.periodKey} = (
        case
          when ${workspaceSubscriptions.status} = 'active'
            and ${workspaceSubscriptions.currentPeriodEnd} > ${now}
            and ${workspaceSubscriptions.currentPeriodStart} is not null
          then 'billing:' || to_char(${workspaceSubscriptions.currentPeriodStart} at time zone 'UTC', 'YYYY-MM-DD')
          else ${periodKey}
        end
      )`),
      () =>
        db
          .select({
            total: count(),
            autoReplyEnabled: sql<number>`(count(*) filter (where ${menaWhatsAppConnections.autoReplyEnabled}))::int`,
          })
          .from(menaWhatsAppConnections),
      () =>
        db
          .select({
            total: count(),
            expired: sql<number>`(count(*) filter (where ${menaMetaConnections.accessTokenExpiresAt} is not null and ${menaMetaConnections.accessTokenExpiresAt} <= ${now}))::int`,
          })
          .from(menaMetaConnections),
      () =>
        db
          .select({
            total: count(),
            last30: sql<number>`(count(*) filter (where ${menaOrders.createdAt} >= ${since30d}))::int`,
          })
          .from(menaOrders),
      () =>
        db
          .select({ total: count() })
          .from(menaMetaInboxItems)
          .where(gte(menaMetaInboxItems.createdAt, since24h)),
      () =>
        db
          .select({ total: count() })
          .from(menaWhatsAppDirectMessages)
          .where(
            and(
              eq(menaWhatsAppDirectMessages.direction, "inbound"),
              gte(menaWhatsAppDirectMessages.createdAt, since24h),
            ),
          ),
      () =>
        db
          .select({ status: menaWhatsAppAutoReplyEvents.status, total: count() })
          .from(menaWhatsAppAutoReplyEvents)
          .where(gte(menaWhatsAppAutoReplyEvents.createdAt, since24h))
          .groupBy(menaWhatsAppAutoReplyEvents.status),
      () =>
        db
          .select({ status: menaMetaAutoReplyJobs.status, total: count() })
          .from(menaMetaAutoReplyJobs)
          .where(gte(menaMetaAutoReplyJobs.createdAt, since24h))
          .groupBy(menaMetaAutoReplyJobs.status),
      () =>
        db
          .select({ total: count() })
          .from(menaWhatsAppAutoReplyEvents)
          .where(
            and(
              eq(menaWhatsAppAutoReplyEvents.status, "queued"),
              lte(menaWhatsAppAutoReplyEvents.nextRunAt, now),
            ),
          ),
      () =>
        db
          .select({ total: count() })
          .from(menaMetaAutoReplyJobs)
          .where(
            and(
              eq(menaMetaAutoReplyJobs.status, "queued"),
              lte(menaMetaAutoReplyJobs.nextRunAt, now),
            ),
          ),
      () =>
        db
          .select({
            queued: sql<number>`(count(*) filter (where ${whatsappProductExtractionJobs.status} in ('pending', 'processing', 'waiting_media', 'waiting_association')))::int`,
            quotaPaused: sql<number>`(count(*) filter (where ${whatsappProductExtractionJobs.reasonCode} = 'PAUSED_AI_QUOTA'))::int`,
            failed24h: sql<number>`(count(*) filter (where ${whatsappProductExtractionJobs.status} = 'failed' and ${whatsappProductExtractionJobs.updatedAt} >= ${since24h}))::int`,
            completed24h: sql<number>`(count(*) filter (where ${whatsappProductExtractionJobs.status} in ('complete', 'review') and ${whatsappProductExtractionJobs.updatedAt} >= ${since24h}))::int`,
          })
          .from(whatsappProductExtractionJobs),
      () =>
        db
          .select({
            pending: sql<number>`(count(*) filter (where ${menaWhatsAppMessageMedia.downloadStatus} = 'pending'))::int`,
            failed24h: sql<number>`(count(*) filter (where ${menaWhatsAppMessageMedia.downloadStatus} = 'failed' and ${menaWhatsAppMessageMedia.updatedAt} >= ${since24h}))::int`,
          })
          .from(menaWhatsAppMessageMedia),
      () =>
        db
          .select({
            activeTokens: sql<number>`(count(*) filter (where ${pushNotificationTokens.enabled}))::int`,
          })
          .from(pushNotificationTokens),
      () =>
        db
          .select({
            queued: sql<number>`(count(*) filter (where ${pushNotificationOutbox.status} in ('queued', 'processing', 'sending')))::int`,
            failed24h: sql<number>`(count(*) filter (where ${pushNotificationOutbox.status} = 'failed' and ${pushNotificationOutbox.updatedAt} >= ${since24h}))::int`,
            unknown24h: sql<number>`(count(*) filter (where ${pushNotificationOutbox.status} = 'unknown' and ${pushNotificationOutbox.updatedAt} >= ${since24h}))::int`,
          })
          .from(pushNotificationOutbox),
      () =>
        db
          .select({
            pending: sql<number>`(count(*) filter (where ${pushReceipts.status} = 'pending'))::int`,
            error24h: sql<number>`(count(*) filter (where ${pushReceipts.status} = 'error' and ${pushReceipts.updatedAt} >= ${since24h}))::int`,
            expired24h: sql<number>`(count(*) filter (where ${pushReceipts.status} = 'expired' and ${pushReceipts.updatedAt} >= ${since24h}))::int`,
          })
          .from(pushReceipts),
    ],
    OVERVIEW_QUERY_CONCURRENCY,
  );

  // Show the plan providing limits now, not an expired paid plan still on file.
  const plans = new Map<string, number>();
  const statuses = new Map<string, number>();
  for (const row of distribution) {
    const planId = row.status === "trialing" ? TRIAL_PLAN_ID
      : row.status === "active" && row.planId ? row.planId : FREE_PLAN_ID;
    const total = intValue(row.total);
    plans.set(planId, (plans.get(planId) ?? 0) + total);
    statuses.set(row.status, (statuses.get(row.status) ?? 0) + total);
  }

  res.json({
    generatedAt: now.toISOString(),
    period: periodKey,
    workspaces: {
      total: intValue(workspaceTotals[0]?.total),
      last30Days: intValue(workspaceTotals[0]?.last30),
      byPlan: Array.from(plans, ([planId, total]) => ({ planId, total })),
      byStatus: Array.from(statuses, ([status, total]) => ({ status, total })),
    },
    usage: {
      aiGenerations: intValue(usage[0]?.aiGenerations),
      postsCreated: intValue(usage[0]?.postsCreated),
    },
    channels: {
      whatsapp: {
        total: intValue(whatsappConnections[0]?.total),
        autoReplyEnabled: intValue(whatsappConnections[0]?.autoReplyEnabled),
      },
      meta: {
        total: intValue(metaConnections[0]?.total),
        expiredTokens: intValue(metaConnections[0]?.expired),
      },
    },
    orders: {
      total: intValue(orderTotals[0]?.total),
      last30Days: intValue(orderTotals[0]?.last30),
    },
    inbox: {
      metaItems24h: intValue(metaInbox24h[0]?.total),
      whatsappInbound24h: intValue(directMessages24h[0]?.total),
    },
    autoReplies: {
      whatsapp24h: whatsappAutoReplies.map((row) => ({
        status: row.status,
        total: intValue(row.total),
      })),
      meta24h: metaAutoReplies.map((row) => ({
        status: row.status,
        total: intValue(row.total),
      })),
      backlog: {
        whatsapp: intValue(whatsappBacklog[0]?.total),
        meta: intValue(metaBacklog[0]?.total),
      },
    },
    extractions: {
      queued: intValue(extractionHealth[0]?.queued),
      quotaPaused: intValue(extractionHealth[0]?.quotaPaused),
      failed24h: intValue(extractionHealth[0]?.failed24h),
      completed24h: intValue(extractionHealth[0]?.completed24h),
    },
    mediaDownloads: {
      pending: intValue(mediaHealth[0]?.pending),
      failed24h: intValue(mediaHealth[0]?.failed24h),
    },
    push: {
      activeTokens: intValue(pushTokenHealth[0]?.activeTokens),
      outboxQueued: intValue(pushOutboxHealth[0]?.queued),
      outboxFailed24h: intValue(pushOutboxHealth[0]?.failed24h),
      outboxUnknown24h: intValue(pushOutboxHealth[0]?.unknown24h),
      receiptsPending: intValue(pushReceiptHealth[0]?.pending),
      receiptsError24h: intValue(pushReceiptHealth[0]?.error24h),
      receiptsExpired24h: intValue(pushReceiptHealth[0]?.expired24h),
    },
  });
});

type AutoReplyDecisionBreakdown = {
  grounded: number;
  corrected: number;
  clarification: number;
  withheld: number;
};

/**
 * Decision telemetry written by the self-correcting pipeline ("did the reply
 * pass on the first try, need one correction pass, ask a clarifying question,
 * or get withheld?"). Reads a column added by
 * 20261211031130_auto_reply_decision.sql, so a database that has not had it
 * applied throws and this returns null instead of taking the whole console page
 * down with it.
 */
const AUTO_REPLY_DECISION_TABLES = {
  whatsapp: "public.mena_whatsapp_auto_reply_events",
  meta: "public.mena_meta_auto_reply_jobs",
} as const;

async function autoReplyDecisionBreakdown(
  channel: keyof typeof AUTO_REPLY_DECISION_TABLES,
  since: Date,
): Promise<AutoReplyDecisionBreakdown | null> {
  try {
    const result = await db.execute(sql`
      select auto_reply_decision as decision, count(*)::integer as total
      from ${sql.raw(AUTO_REPLY_DECISION_TABLES[channel])}
      where created_at >= ${since.toISOString()}::timestamptz
        and auto_reply_decision is not null
      group by auto_reply_decision
    `);
    const rows =
      (result as unknown as {
        rows?: Array<{ decision: string | null; total: number | string }>;
      })?.rows ?? [];
    const breakdown: AutoReplyDecisionBreakdown = {
      grounded: 0,
      corrected: 0,
      clarification: 0,
      withheld: 0,
    };
    for (const row of rows) {
      const key = row.decision as keyof AutoReplyDecisionBreakdown | null;
      if (key && key in breakdown) breakdown[key] += intValue(row.total);
    }
    return breakdown;
  } catch (error) {
    logger.warn(
      { err: error, channel },
      "auto_reply_decision telemetry unavailable (migration pending?)",
    );
    return null;
  }
}

router.get("/auto-replies", async (req, res) => {
  const window = parseOwnerWindow(req.query["window"]);
  const now = new Date();

  const [whatsappStatuses, whatsappErrors, metaStatuses, metaErrors] =
    await Promise.all([
      db
        .select({ status: menaWhatsAppAutoReplyEvents.status, total: count() })
        .from(menaWhatsAppAutoReplyEvents)
        .where(gte(menaWhatsAppAutoReplyEvents.createdAt, window.since))
        .groupBy(menaWhatsAppAutoReplyEvents.status),
      db
        .select({
          errorCode: menaWhatsAppAutoReplyEvents.errorCode,
          total: count(),
        })
        .from(menaWhatsAppAutoReplyEvents)
        .where(
          and(
            gte(menaWhatsAppAutoReplyEvents.createdAt, window.since),
            isNotNull(menaWhatsAppAutoReplyEvents.errorCode),
          ),
        )
        .groupBy(menaWhatsAppAutoReplyEvents.errorCode)
        .orderBy(desc(count()))
        .limit(10),
      db
        .select({ status: menaMetaAutoReplyJobs.status, total: count() })
        .from(menaMetaAutoReplyJobs)
        .where(gte(menaMetaAutoReplyJobs.createdAt, window.since))
        .groupBy(menaMetaAutoReplyJobs.status),
      db
        .select({ errorCode: menaMetaAutoReplyJobs.errorCode, total: count() })
        .from(menaMetaAutoReplyJobs)
        .where(
          and(
            gte(menaMetaAutoReplyJobs.createdAt, window.since),
            isNotNull(menaMetaAutoReplyJobs.errorCode),
          ),
        )
        .groupBy(menaMetaAutoReplyJobs.errorCode)
        .orderBy(desc(count()))
        .limit(10),
    ]);

  const [whatsappBacklog, metaBacklog, whatsappOldest, metaOldest] =
    await Promise.all([
      db
        .select({ total: count() })
        .from(menaWhatsAppAutoReplyEvents)
        .where(
          and(
            eq(menaWhatsAppAutoReplyEvents.status, "queued"),
            lte(menaWhatsAppAutoReplyEvents.nextRunAt, now),
          ),
        ),
      db
        .select({ total: count() })
        .from(menaMetaAutoReplyJobs)
        .where(
          and(
            eq(menaMetaAutoReplyJobs.status, "queued"),
            lte(menaMetaAutoReplyJobs.nextRunAt, now),
          ),
        ),
      db
        .select({
          oldest: sql<string | null>`min(${menaWhatsAppAutoReplyEvents.nextRunAt})`,
        })
        .from(menaWhatsAppAutoReplyEvents)
        .where(eq(menaWhatsAppAutoReplyEvents.status, "queued")),
      db
        .select({
          oldest: sql<string | null>`min(${menaMetaAutoReplyJobs.nextRunAt})`,
        })
        .from(menaMetaAutoReplyJobs)
        .where(eq(menaMetaAutoReplyJobs.status, "queued")),
    ]);

  const [whatsappRecent, metaRecent] = await Promise.all([
    db
      .select({
        id: menaWhatsAppAutoReplyEvents.id,
        workspaceId: menaWhatsAppAutoReplyEvents.workspaceId,
        workspaceName: workspaces.name,
        status: menaWhatsAppAutoReplyEvents.status,
        errorCode: menaWhatsAppAutoReplyEvents.errorCode,
        completedAt: menaWhatsAppAutoReplyEvents.completedAt,
      })
      .from(menaWhatsAppAutoReplyEvents)
      .leftJoin(
        workspaces,
        eq(workspaces.id, menaWhatsAppAutoReplyEvents.workspaceId),
      )
      .where(
        and(
          gte(menaWhatsAppAutoReplyEvents.createdAt, window.since),
          inArray(menaWhatsAppAutoReplyEvents.status, failedStatuses),
        ),
      )
      .orderBy(desc(menaWhatsAppAutoReplyEvents.createdAt))
      .limit(15),
    db
      .select({
        id: menaMetaAutoReplyJobs.id,
        workspaceId: menaMetaAutoReplyJobs.workspaceId,
        workspaceName: workspaces.name,
        status: menaMetaAutoReplyJobs.status,
        errorCode: menaMetaAutoReplyJobs.errorCode,
        completedAt: menaMetaAutoReplyJobs.completedAt,
      })
      .from(menaMetaAutoReplyJobs)
      .leftJoin(workspaces, eq(workspaces.id, menaMetaAutoReplyJobs.workspaceId))
      .where(
        and(
          gte(menaMetaAutoReplyJobs.createdAt, window.since),
          or(
            inArray(menaMetaAutoReplyJobs.status, failedStatuses),
            // A workspace that ran out of AI quota stops before sending, so the
            // job is "skipped" rather than "failed": still a queue problem the
            // owner has to see.
            and(
              eq(menaMetaAutoReplyJobs.status, "skipped"),
              or(
                ...metaAutoReplyPausedCodes.map((code) =>
                  like(menaMetaAutoReplyJobs.errorCode, `${code}%`),
                ),
                // Withheld replies awaiting merchant review: the owner should
                // see their rate per tone/instructions tuple, not nothing.
                eq(menaMetaAutoReplyJobs.errorCode, "AUTO_REPLY_FACTS_UNVERIFIED"),
              ),
            ),
          ),
        ),
      )
      .orderBy(desc(menaMetaAutoReplyJobs.createdAt))
      .limit(15),
  ]);

  const [whatsappDecisions, metaDecisions, whatsappWithheldRows, metaWithheldRows] =
    await Promise.all([
      autoReplyDecisionBreakdown("whatsapp", window.since),
      autoReplyDecisionBreakdown("meta", window.since),
      db
        .select({ total: count() })
        .from(menaWhatsAppAutoReplyEvents)
        .where(
          and(
            gte(menaWhatsAppAutoReplyEvents.createdAt, window.since),
            eq(
              menaWhatsAppAutoReplyEvents.errorCode,
              "AUTO_REPLY_FACTS_UNVERIFIED",
            ),
          ),
        ),
      db
        .select({ total: count() })
        .from(menaMetaAutoReplyJobs)
        .where(
          and(
            gte(menaMetaAutoReplyJobs.createdAt, window.since),
            eq(menaMetaAutoReplyJobs.errorCode, "AUTO_REPLY_FACTS_UNVERIFIED"),
          ),
        ),
    ]);

  res.json({
    window: window.key,
    since: window.since.toISOString(),
    whatsapp: {
      byStatus: whatsappStatuses.map((row) => ({
        status: row.status,
        total: intValue(row.total),
      })),
      topErrors: whatsappErrors.map((row) => ({
        errorCode: row.errorCode ?? "—",
        total: intValue(row.total),
      })),
      withheld: intValue(whatsappWithheldRows[0]?.total),
      decisions: whatsappDecisions,
      backlog: intValue(whatsappBacklog[0]?.total),
      oldestPendingAt: whatsappOldest[0]?.oldest ?? null,
      recentFailures: whatsappRecent,
    },
    meta: {
      byStatus: metaStatuses.map((row) => ({
        status: row.status,
        total: intValue(row.total),
      })),
      topErrors: metaErrors.map((row) => ({
        errorCode: row.errorCode ?? "—",
        total: intValue(row.total),
      })),
      withheld: intValue(metaWithheldRows[0]?.total),
      decisions: metaDecisions,
      backlog: intValue(metaBacklog[0]?.total),
      oldestPendingAt: metaOldest[0]?.oldest ?? null,
      recentFailures: metaRecent,
    },
  });
});

/**
 * Extraction jobs across workspaces, newest first. The operator's view of
 * the queue that merchants never see: which jobs are stuck, dead-lettered, or
 * waiting on media — and the requeue action below for the dead ones.
 */
router.get("/extraction/jobs", async (req, res) => {
  try {
    const limit = clampOwnerLimit(req.query["limit"]);
    const status =
      typeof req.query["status"] === "string"
        ? req.query["status"].trim().slice(0, 32)
        : "";
    const jobs = await db
      .select({
        id: whatsappProductExtractionJobs.id,
        workspaceId: whatsappProductExtractionJobs.workspaceId,
        messageId: whatsappProductExtractionJobs.messageId,
        status: whatsappProductExtractionJobs.status,
        stage: whatsappProductExtractionJobs.stage,
        attempts: whatsappProductExtractionJobs.attempts,
        reasonCode: whatsappProductExtractionJobs.reasonCode,
        lastError: whatsappProductExtractionJobs.lastError,
        deadLetterAt: whatsappProductExtractionJobs.deadLetterAt,
        nextRunAt: whatsappProductExtractionJobs.nextRunAt,
        lastAttemptAt: whatsappProductExtractionJobs.lastAttemptAt,
        createdAt: whatsappProductExtractionJobs.createdAt,
        updatedAt: whatsappProductExtractionJobs.updatedAt,
      })
      .from(whatsappProductExtractionJobs)
      .where(
        status
          ? eq(whatsappProductExtractionJobs.status, status as never)
          : undefined,
      )
      .orderBy(desc(whatsappProductExtractionJobs.createdAt))
      .limit(limit + 1);
    const hasMore = jobs.length > limit;
    res.json({
      jobs: hasMore ? jobs.slice(0, limit) : jobs,
      hasMore,
    });
  } catch (error) {
    logger.error({ error }, "OWNER_EXTRACTION_JOBS_FAILED");
    res.status(500).json({ error: "فشل تحميل وظائف الاستخراج." });
  }
});

/**
 * Puts a dead-lettered (or failed) extraction job back in the queue with its
 * attempts reset — the operator's manual version of the merchant pressing
 * «استخراج المنتجات» again. A job a worker is actively running is refused:
 * its outcome belongs to that claim, and resetting it mid-flight would let
 * two workers save suggestions for the same message.
 *
 * The reset and its audit row commit together, so a requeue the operator did
 * cannot vanish from the record while the job silently retries.
 */
router.post("/extraction/jobs/:id/requeue", async (req, res) => {
  try {
    const jobId = req.params["id"] ?? "";
    if (!jobId || jobId.length > 200) {
      res.status(400).json({ error: "معرّف الوظيفة غير صالح." });
      return;
    }
    const actor = formatOwnerActor(
      String(res.locals["ownerMode"] ?? "unknown"),
      typeof res.locals["ownerUserId"] === "string"
        ? res.locals["ownerUserId"]
        : null,
    );
    const now = new Date();
    const outcome = await db.transaction(async (transaction) => {
      const [before] = await transaction
        .select()
        .from(whatsappProductExtractionJobs)
        .where(eq(whatsappProductExtractionJobs.id, jobId))
        .for("update")
        .limit(1);
      if (!before) return { kind: "missing" as const };
      if (before.status === "processing") {
        return { kind: "processing" as const, status: before.status };
      }
      const [after] = await transaction
        .update(whatsappProductExtractionJobs)
        .set({
          status: "pending",
          stage: "received",
          attempts: 0,
          lastError: null,
          deadLetterAt: null,
          claimToken: null,
          nextRunAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(whatsappProductExtractionJobs.id, jobId),
            ne(whatsappProductExtractionJobs.status, "processing"),
          ),
        )
        .returning();
      if (!after) return { kind: "processing" as const, status: before.status };
      await transaction.insert(menaOperatorAuditEvents).values({
        id: `audit:${before.workspaceId}:${randomUUID()}`,
        actor,
        action: "extraction.job_requeue",
        workspaceId: before.workspaceId,
        before,
        after,
        reference: null,
        createdAt: now,
      });
      return { kind: "ok" as const, job: after };
    });
    if (outcome.kind === "missing") {
      res.status(404).json({ error: "لم يتم العثور على الوظيفة." });
      return;
    }
    if (outcome.kind === "processing") {
      res.status(409).json({
        error: "الوظيفة قيد المعالجة حاليًا ولا يمكن إعادة جدولةها.",
        code: "EXTRACTION_JOB_PROCESSING",
      });
      return;
    }
    res.json({ job: outcome.job });
  } catch (error) {
    logger.error({ error }, "OWNER_EXTRACTION_JOB_REQUEUE_FAILED");
    res.status(500).json({ error: "فشلت إعادة جدولة الوظيفة." });
  }
});

router.get("/workers", async (_req, res) => {
  const startedAt = Date.now();
  let databaseMs: number | null = null;
  let databaseOk = false;
  try {
    await db.execute(sql`select 1`);
    databaseMs = Date.now() - startedAt;
    databaseOk = true;
  } catch (error) {
    logger.error({ err: error }, "Owner console database probe failed");
  }
  const workers = backgroundWorkerSnapshots();
  res.json({
    generatedAt: new Date().toISOString(),
    database: { ok: databaseOk, latencyMs: databaseMs },
    workers,
    attention: workers.filter(
      (worker) => worker.stale || worker.consecutiveErrors > 0,
    ).length,
  });
});

function effectiveSubscription(row: Parameters<typeof entitlementsForRow>[0] | undefined, now: Date) {
  if (!row) return { planId: FREE_PLAN_ID, status: "missing" };
  const { plan, source } = entitlementsForRow(row, now);
  const status = source === "free" && row.status === "trialing" ? "trial_expired"
    : source === "free" && row.status === "active" ? "expired" : row.status;
  return { planId: plan.id, status };
}

router.get("/workspaces", async (req, res) => {
  const limit = clampOwnerLimit(req.query["limit"]);
  const search =
    typeof req.query["search"] === "string"
      ? req.query["search"].trim().slice(0, 80)
      : "";
  const now = new Date();

  const rows = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      createdAt: workspaces.createdAt,
      createdBy: workspaces.createdBy,
    })
    .from(workspaces)
    .where(
      search ? ilike(workspaces.name, `%${escapeLikePattern(search)}%`) : undefined,
    )
    .orderBy(desc(workspaces.createdAt))
    .limit(limit + 1);
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const ids = page.map((row) => row.id);

  if (ids.length === 0) {
    res.json({ items: [], hasMore: false });
    return;
  }

  const [subscriptions, members, whatsapp, meta] = await Promise.all([
    db
      .select({
        workspaceId: workspaceSubscriptions.workspaceId,
        planId: workspaceSubscriptions.planId,
        status: workspaceSubscriptions.status,
        trialEndsAt: workspaceSubscriptions.trialEndsAt,
        currentPeriodStart: workspaceSubscriptions.currentPeriodStart,
        currentPeriodEnd: workspaceSubscriptions.currentPeriodEnd,
      })
      .from(workspaceSubscriptions)
      .where(inArray(workspaceSubscriptions.workspaceId, ids)),
    db
      .select({ workspaceId: workspaceMembers.workspaceId, total: count() })
      .from(workspaceMembers)
      .where(inArray(workspaceMembers.workspaceId, ids))
      .groupBy(workspaceMembers.workspaceId),
    db
      .select({
        workspaceId: menaWhatsAppConnections.workspaceId,
        instanceName: menaWhatsAppConnections.instanceName,
        status: menaWhatsAppConnections.status,
        autoReplyEnabled: menaWhatsAppConnections.autoReplyEnabled,
      })
      .from(menaWhatsAppConnections)
      .where(inArray(menaWhatsAppConnections.workspaceId, ids)),
    db
      .select({
        workspaceId: menaMetaConnections.workspaceId,
        pageName: menaMetaConnections.pageName,
        accessTokenExpiresAt: menaMetaConnections.accessTokenExpiresAt,
      })
      .from(menaMetaConnections)
      .where(inArray(menaMetaConnections.workspaceId, ids)),
  ]);

  const subscriptionByWorkspace = new Map(
    subscriptions.map((entry) => [entry.workspaceId, entry]),
  );
  const periodKeyByWorkspace = new Map(
    ids.map((id) => [
      id,
      workspaceUsagePeriodKeyForSubscription(
        subscriptionByWorkspace.get(id),
        now,
      ),
    ]),
  );
  const periodKeys = Array.from(new Set(periodKeyByWorkspace.values()));
  const usage = await db
    .select({
      workspaceId: workspaceSubscriptionUsage.workspaceId,
      periodKey: workspaceSubscriptionUsage.periodKey,
      aiGenerations: workspaceSubscriptionUsage.aiGenerations,
      postsCreated: workspaceSubscriptionUsage.postsCreated,
    })
    .from(workspaceSubscriptionUsage)
    .where(
      and(
        inArray(workspaceSubscriptionUsage.workspaceId, ids),
        inArray(workspaceSubscriptionUsage.periodKey, periodKeys),
      ),
    );

  res.json({
    hasMore,
    items: page.map((row) => {
      const subscription = subscriptionByWorkspace.get(row.id);
      const effective = effectiveSubscription(subscription, now);
      const expectedPeriodKey = periodKeyByWorkspace.get(row.id);
      const usageRow = usage.find(
        (entry) =>
          entry.workspaceId === row.id &&
          entry.periodKey === expectedPeriodKey,
      );
      const connection = whatsapp.find((entry) => entry.workspaceId === row.id);
      const metaRow = meta.find((entry) => entry.workspaceId === row.id);
      return {
        id: row.id,
        name: row.name,
        createdAt: row.createdAt,
        planId: effective.planId,
        subscriptionStatus: effective.status,
        trialEndsAt: subscription?.trialEndsAt ?? null,
        members: intValue(
          members.find((entry) => entry.workspaceId === row.id)?.total,
        ),
        aiGenerations: intValue(usageRow?.aiGenerations),
        postsCreated: intValue(usageRow?.postsCreated),
        whatsapp: connection
          ? {
              instanceName: connection.instanceName,
              status: connection.status,
              autoReplyEnabled: connection.autoReplyEnabled,
            }
          : null,
        metaPage: metaRow?.pageName ?? null,
      };
    }),
  });
});

/**
 * Manual plan activation — the only write on this surface.
 *
 * Why it exists: there is no payment provider here. The merchant pays by
 * transfer or a local wallet and the operator records it. Before this route the
 * operator edited `mena_workspace_subscriptions` directly, which is why
 * activation left no answer to "who changed this, when, and on what receipt".
 *
 * The transaction does three things and nothing else:
 *  1. lock the subscription row (create the free one if the workspace has none),
 *  2. write `plan_id`, `active`, and the paid period the operator chose,
 *  3. append the audit row with the previous values.
 *
 * It does not reset usage counters: the paid period gets its own
 * `billing:<periodStart>` bucket, so the month a merchant already used on the
 * free plan is not granted again.
 */
router.post("/workspaces/:id/subscription", async (req, res, next) => {
  try {
    const workspaceId = req.params["id"] ?? "";
    const parsed = parsePlanActivation({
      planId: req.body?.planId,
      months: req.body?.months,
      reference: req.body?.reference,
    });
    if (!parsed.ok) {
      res.status(422).json({ error: parsed.message, code: parsed.code });
      return;
    }
    const { request } = parsed;
    const actor = formatOwnerActor(
      String(res.locals["ownerMode"] ?? "unknown"),
      typeof res.locals["ownerUserId"] === "string"
        ? res.locals["ownerUserId"]
        : null,
    );
    const now = request.periodStart;

    const outcome = await db.transaction(async (transaction) => {
      const [workspace] = await transaction
        .select({ id: workspaces.id, name: workspaces.name })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId))
        .limit(1);
      if (!workspace) return { kind: "missing" as const };

      // A workspace that never called the billing endpoints has no row; the app
      // creates one on first use, but the operator may get there first.
      await transaction
        .insert(workspaceSubscriptions)
        .values({
          id: `subscription:${workspaceId}`,
          workspaceId,
          planId: "free",
          status: "active",
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing();

      const [before] = await transaction
        .select()
        .from(workspaceSubscriptions)
        .where(eq(workspaceSubscriptions.workspaceId, workspaceId))
        .for("update")
        .limit(1);
      if (!before) return { kind: "missing" as const };

      // Activating over a paid period that still runs must not shorten it. A
      // merchant who paid until March and gets a one-month starter period has
      // lost paid time, and no later read would show it — this is the cheapest
      // place to refuse it.
      const existingPeriodEnd = before.currentPeriodEnd;
      if (
        before.status === "active" &&
        existingPeriodEnd !== null &&
        existingPeriodEnd > now &&
        request.periodEnd <= existingPeriodEnd
      ) {
        return { kind: "shorter-period" as const, currentPeriodEnd: existingPeriodEnd };
      }

      const [after] = await transaction
        .update(workspaceSubscriptions)
        .set({
          planId: request.planId,
          status: "active",
          currentPeriodStart: request.periodStart,
          currentPeriodEnd: request.periodEnd,
          // Kept until a provider exists; the audit row holds the reference.
          paymentProvider: "manual",
          providerSubscriptionId: request.reference,
          updatedAt: now,
        })
        .where(eq(workspaceSubscriptions.workspaceId, workspaceId))
        .returning();

      await recoverExtractionQuotaPause(transaction, workspaceId, after, now);

      await transaction.insert(menaOperatorAuditEvents).values({
        // Random suffix: two activations in the same millisecond would collide
        // on the primary key and turn a retry into a 500.
        id: `audit:${workspaceId}:${randomUUID()}`,
        actor,
        action: "plan.activate",
        workspaceId,
        before,
        after,
        reference: request.reference,
        createdAt: now,
      });
      return { kind: "ok" as const, workspace, before, after };
    });

    if (outcome.kind === "missing") {
      res.status(404).json({ error: "المساحة غير موجودة." });
      return;
    }
    if (outcome.kind === "shorter-period") {
      res.status(409).json({
        error:
          "الاشتراك المدفوع ساري حتى تاريخ أبعد من الفترة المطلوبة. اختر مدة لا تنتهي قبل ذلك.",
        code: "PAID_PERIOD_WOULD_SHRINK",
        currentPeriodEnd: outcome.currentPeriodEnd,
      });
      return;
    }
    logger.info(
      {
        event: "owner.plan_activated",
        workspaceId,
        planId: request.planId,
        months: request.months,
      },
      "Operator activated a plan manually",
    );
    res.json({
      subscription: outcome.after,
      summary: {
        ...describePlanActivation({
          planId: request.planId,
          months: request.months,
          periodStart: request.periodStart,
        }),
        periodStart: request.periodStart,
        periodEnd: request.periodEnd,
      },
    });
  } catch (error) {
    next(error);
  }
});

router.get("/workspaces/:id", async (req, res) => {
  const workspaceId = req.params["id"] ?? "";
  const now = new Date();
  const [[workspace], subscription] = await Promise.all([
    db
      .select({
        id: workspaces.id,
        name: workspaces.name,
        createdAt: workspaces.createdAt,
        createdBy: workspaces.createdBy,
        updatedAt: workspaces.updatedAt,
      })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1),
    db
      .select()
      .from(workspaceSubscriptions)
      .where(eq(workspaceSubscriptions.workspaceId, workspaceId))
      .limit(1),
  ]);
  if (!workspace) {
    res.status(404).json({ error: "المساحة غير موجودة." });
    return;
  }

  const since7d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const periodKey = workspaceUsagePeriodKeyForSubscription(subscription[0], now);
  const day = visionDailyBudget(now);
  const [
    grouping,
    usage,
    members,
    whatsapp,
    meta,
    orders,
    whatsappReplies,
    metaReplies,
  ] = await Promise.all([
    Promise.all([
      getWhatsAppLinkReviewSummary(workspaceId, undefined, true),
      day ? db.select({used:workspaceSubscriptionUsage.aiVisionGrouping})
        .from(workspaceSubscriptionUsage).where(and(
          eq(workspaceSubscriptionUsage.workspaceId,workspaceId),
          eq(workspaceSubscriptionUsage.periodKey,day.periodKey),
        )).limit(1) : [],
    ]).then(([summary, daily]) => ({
      ...summary,
      daily: day ? {limit:day.limit, used:daily[0]?.used ?? 0} : null,
    })).catch(error => {
      logger.warn({err:error}, "Owner grouping summary unavailable");
      return null;
    }),
    db
      .select()
      .from(workspaceSubscriptionUsage)
      .where(
        and(
          eq(workspaceSubscriptionUsage.workspaceId, workspaceId),
          eq(workspaceSubscriptionUsage.periodKey, periodKey),
        ),
      )
      .limit(1),
    db
      .select({ total: count() })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.workspaceId, workspaceId)),
    db
      .select({
        instanceName: menaWhatsAppConnections.instanceName,
        status: menaWhatsAppConnections.status,
        autoReplyEnabled: menaWhatsAppConnections.autoReplyEnabled,
        autoReplyLanguage: menaWhatsAppConnections.autoReplyLanguage,
        autoReplyTestedHash: menaWhatsAppConnections.autoReplyTestedHash,
        connectedAt: menaWhatsAppConnections.connectedAt,
      })
      .from(menaWhatsAppConnections)
      .where(eq(menaWhatsAppConnections.workspaceId, workspaceId))
      .limit(1),
    db
      .select({
        pageName: menaMetaConnections.pageName,
        instagramUsername: menaMetaConnections.instagramUsername,
        accessTokenExpiresAt: menaMetaConnections.accessTokenExpiresAt,
        authorizationVerifiedAt: menaMetaConnections.authorizationVerifiedAt,
      })
      .from(menaMetaConnections)
      .where(eq(menaMetaConnections.workspaceId, workspaceId)),
    db
      .select({ total: count() })
      .from(menaOrders)
      .where(eq(menaOrders.workspaceId, workspaceId)),
    db
      .select({ status: menaWhatsAppAutoReplyEvents.status, total: count() })
      .from(menaWhatsAppAutoReplyEvents)
      .where(
        and(
          eq(menaWhatsAppAutoReplyEvents.workspaceId, workspaceId),
          gte(menaWhatsAppAutoReplyEvents.createdAt, since7d),
        ),
      )
      .groupBy(menaWhatsAppAutoReplyEvents.status),
    db
      .select({ status: menaMetaAutoReplyJobs.status, total: count() })
      .from(menaMetaAutoReplyJobs)
      .where(
        and(
          eq(menaMetaAutoReplyJobs.workspaceId, workspaceId),
          gte(menaMetaAutoReplyJobs.createdAt, since7d),
        ),
      )
      .groupBy(menaMetaAutoReplyJobs.status),
  ]);

  res.json({
    workspace,
    grouping,
    subscription: subscription[0] ?? null,
    effectiveSubscription: effectiveSubscription(subscription[0], now),
    usage: {
      period: periodKey,
      aiBreakdown: subscription[0]
        ? aiUsageBreakdown(usage[0], entitlementsForRow(subscription[0], now).plan.limits.aiGenerations)
        : undefined,
      aiGenerations: intValue(usage[0]?.aiGenerations),
      postsCreated: intValue(usage[0]?.postsCreated),
    },
    members: intValue(members[0]?.total),
    whatsapp: whatsapp[0]
      ? {
          instanceName: whatsapp[0].instanceName,
          status: whatsapp[0].status,
          autoReplyEnabled: whatsapp[0].autoReplyEnabled,
          autoReplyLanguage: whatsapp[0].autoReplyLanguage,
          autoReplyTested: Boolean(whatsapp[0].autoReplyTestedHash),
          connectedAt: whatsapp[0].connectedAt,
        }
      : null,
    meta: meta,
    orders: intValue(orders[0]?.total),
    autoReplies7d: {
      whatsapp: whatsappReplies.map((row) => ({
        status: row.status,
        total: intValue(row.total),
      })),
      meta: metaReplies.map((row) => ({
        status: row.status,
        total: intValue(row.total),
      })),
    },
  });
});

export default router;
