import { and, eq, gt, lt, sql } from "drizzle-orm";
import {
  db,
  menaMetaConnections,
  menaWhatsAppConnections,
  workspaceSubscriptionUsage,
  workspaceSubscriptions,
} from "@workspace/db";
import {
  planOrFree,
  paymentsEnabled,
  subscriptionPlans,
  type SubscriptionChannel,
  type SubscriptionMeter,
} from "./plan-catalog.ts";
import {
  aiUsageBreakdown,
  resolveVisionGroupingMaxQuotaShare,
  visionDailyBudget,
  entitlementsForRow,
  resolveEntitlements,
  resolveMeteredShareLimit,
  type SubscriptionStatus,
} from "./entitlements.ts";
import type { AiCallPurpose } from "./metered-ai-provider.ts";
import { ensureSubscription } from "./entitlement-store.ts";
import {
  notifyQuotaExhausted,
  notifySubscriptionWarning,
} from "./push-notifications.ts";
import { logger } from "./logger.ts";
import {
  planQuotaApproaching,
  planQuotaExhaustedAlert,
} from "./quota-alert-policy.ts";

export {
  subscriptionPlans,
  type SubscriptionChannel,
  type SubscriptionMeter,
} from "./plan-catalog.ts";
export type { SubscriptionStatus } from "./entitlements.ts";

async function channelUsage(workspaceId: string) {
  const [meta] = await db
    .select({
      pageId: menaMetaConnections.pageId,
      instagramUserId: menaMetaConnections.instagramUserId,
    })
    .from(menaMetaConnections)
    .where(eq(menaMetaConnections.workspaceId, workspaceId))
    .limit(1);
  const [whatsapp] = await db
    .select({ workspaceId: menaWhatsAppConnections.workspaceId })
    .from(menaWhatsAppConnections)
    .where(eq(menaWhatsAppConnections.workspaceId, workspaceId))
    .limit(1);
  return {
    facebook: Boolean(meta?.pageId),
    instagram: Boolean(meta?.instagramUserId),
    whatsapp: Boolean(whatsapp),
  };
}

export async function getSubscriptionOverview(workspaceId: string) {
  const now = new Date();
  const subscription = await ensureSubscription(workspaceId);
  const entitlements = entitlementsForRow(subscription, now);
  const plan = entitlements.plan;
  const planId = plan.id;
  const periodKey = entitlements.periodKey;
  const [usage] = await db
    .select()
    .from(workspaceSubscriptionUsage)
    .where(
      and(
        eq(workspaceSubscriptionUsage.workspaceId, workspaceId),
        eq(workspaceSubscriptionUsage.periodKey, periodKey),
      ),
    )
    .limit(1);
  const channels = await channelUsage(workspaceId);

  return {
    planId,
    planName: plan.name,
    status:
      subscription.status === "trialing" && planId === "free"
        ? "free"
        : subscription.status,
    trialEndsAt: subscription.trialEndsAt?.toISOString() ?? null,
    paymentAvailable: paymentsEnabled(),
    source: entitlements.source,
    periodKey,
    periodStart: entitlements.periodStart?.toISOString() ?? null,
    periodEnd: entitlements.periodEnd?.toISOString() ?? null,
    usage: {
      postsCreated: usage?.postsCreated ?? 0,
      aiGenerations: usage?.aiGenerations ?? 0,
      aiBreakdown: aiUsageBreakdown(usage, plan.limits.aiGenerations),
      channels: Object.values(channels).filter(Boolean).length,
    },
    plans: subscriptionPlans,
  };
}

/** Evaluate against committed usage, not a reservation which could be refunded. */
export async function notifyQuotaApproaching(
  workspaceId: string,
  meter: "postsCreated" | "aiGenerations" | "channels",
): Promise<void> {
  try {
    const overview = await getSubscriptionOverview(workspaceId);
    const limit = overview.plans.find((plan) => plan.id === overview.planId)
      ?.limits[meter];
    const used = overview.usage[meter];
    if (limit !== undefined && planQuotaApproaching(used, limit)) {
      await notifySubscriptionWarning(workspaceId, {
        eventType: "subscription_warning",
        kind: "quota",
        meter,
        used,
        limit,
        periodKey: overview.periodKey,
        at: new Date(),
      });
    }
  } catch (error) {
    logger.warn(
      { err: error, workspaceId, meter },
      "Could not notify about approaching quota",
    );
  }
}

/** Notify only after confirming the current plan, rather than guessing from a trigger error. */
export async function notifyPostQuotaDenial(
  workspaceId: string,
): Promise<void> {
  try {
    const overview = await getSubscriptionOverview(workspaceId);
    const limit = overview.plans.find((plan) => plan.id === overview.planId)
      ?.limits.postsCreated;
    if (limit !== undefined && overview.usage.postsCreated >= limit) {
      await notifyQuotaExhausted({
        workspaceId,
        meter: "postsCreated",
        used: overview.usage.postsCreated,
        limit,
        periodKey: overview.periodKey,
      });
    }
  } catch (error) {
    // Alerts must never change the result of the original write.
    logger.warn(
      { err: error, workspaceId },
      "Could not notify about post quota denial",
    );
  }
}

const purposeCounters = {
  vision_grouping: "aiVisionGrouping",
  product_extraction: "aiProductExtraction",
  auto_reply: "aiAutoReply",
  content: "aiContent",
} as const satisfies Record<AiCallPurpose, keyof typeof workspaceSubscriptionUsage>;

export async function consumeSubscriptionUsage(
  workspaceId: string,
  meter: SubscriptionMeter,
  options?: { purpose?: AiCallPurpose },
): Promise<{
  allowed: boolean;
  used: number;
  /** The ceiling that was enforced — the plan's, or a sub-budget's share of it. */
  limit: number;
  /** The plan's own limit for the meter, whatever ceiling was enforced. */
  planLimit: number;
  periodKey: string;
}> {
  const runConsumeTx = () =>
    db.transaction(async (transaction) => {
      const [subscription] = await transaction
        .select()
        .from(workspaceSubscriptions)
        .where(eq(workspaceSubscriptions.workspaceId, workspaceId))
        .for("update")
        .limit(1);
      if (!subscription) return null;

      // The lock wait may cross a renewal or UTC daily reset.
      const now = new Date();
      const entitlements = resolveEntitlements(
        {
          planId: subscription.planId,
          status: subscription.status as SubscriptionStatus,
          trialEndsAt: subscription.trialEndsAt,
          currentPeriodStart: subscription.currentPeriodStart,
          currentPeriodEnd: subscription.currentPeriodEnd,
        },
        now,
      );
      const periodKey = entitlements.periodKey;
      const planLimit = entitlements.plan.limits[meter];
      const purpose = options?.purpose ?? "content";
      const counter = purposeCounters[purpose];
      const vision = meter === "aiGenerations" && purpose === "vision_grouping";
      // The workspace subscription row is locked above; the optional UTC
      // day counter and the normal billing reservation commit together.
      const day = vision ? visionDailyBudget(now) : null;
      if (day) {
        const [today] = await transaction.select({used: workspaceSubscriptionUsage.aiVisionGrouping})
          .from(workspaceSubscriptionUsage).where(and(
            eq(workspaceSubscriptionUsage.workspaceId,workspaceId),
            eq(workspaceSubscriptionUsage.periodKey,day.periodKey),
          )).limit(1);
        const used = today?.used ?? 0;
        if (used >= day.limit) return { allowed:false, used, limit:day.limit, planLimit, periodKey, daily:true };
      }
      const limit = vision
        ? resolveMeteredShareLimit(planLimit, resolveVisionGroupingMaxQuotaShare())
        : planLimit;

      await transaction
        .insert(workspaceSubscriptionUsage)
        .values({ workspaceId, periodKey })
        .onConflictDoNothing();

      const [usage] =
        meter === "aiGenerations"
          ? await transaction
              .update(workspaceSubscriptionUsage)
              .set({
                aiGenerations: sql`${workspaceSubscriptionUsage.aiGenerations} + 1`,
                [counter]: sql`${workspaceSubscriptionUsage[counter]} + 1`,
                updatedAt: now,
              })
              .where(
                and(
                  eq(workspaceSubscriptionUsage.workspaceId, workspaceId),
                  eq(workspaceSubscriptionUsage.periodKey, periodKey),
                  lt(workspaceSubscriptionUsage.aiGenerations, planLimit),
                  vision ? lt(workspaceSubscriptionUsage.aiVisionGrouping, limit) : undefined,
                ),
              )
              .returning({ used: workspaceSubscriptionUsage.aiGenerations })
          : await transaction
              .update(workspaceSubscriptionUsage)
              .set({
                postsCreated: sql`${workspaceSubscriptionUsage.postsCreated} + 1`,
                updatedAt: now,
              })
              .where(
                and(
                  eq(workspaceSubscriptionUsage.workspaceId, workspaceId),
                  eq(workspaceSubscriptionUsage.periodKey, periodKey),
                  lt(workspaceSubscriptionUsage.postsCreated, limit),
                ),
              )
              .returning({ used: workspaceSubscriptionUsage.postsCreated });

      if (!usage) {
        const [current] = await transaction
          .select({
            aiGenerations: workspaceSubscriptionUsage.aiGenerations,
            aiVisionGrouping: workspaceSubscriptionUsage.aiVisionGrouping,
            postsCreated: workspaceSubscriptionUsage.postsCreated,
          })
          .from(workspaceSubscriptionUsage)
          .where(
            and(
              eq(workspaceSubscriptionUsage.workspaceId, workspaceId),
              eq(workspaceSubscriptionUsage.periodKey, periodKey),
            ),
          )
          .limit(1);
        const total = current?.[meter] ?? 0;
        const shareOnly = vision && total < planLimit;
        return {
          allowed: false,
          used: shareOnly ? current?.aiVisionGrouping ?? 0 : total,
          limit: shareOnly ? limit : planLimit,
          planLimit,
          periodKey,
        };
      }

      if (day) {
        await transaction.insert(workspaceSubscriptionUsage)
          .values({workspaceId,periodKey:day.periodKey,aiGenerations:1,aiVisionGrouping:1})
          .onConflictDoUpdate({target:[workspaceSubscriptionUsage.workspaceId, workspaceSubscriptionUsage.periodKey],
            set:{aiGenerations:sql`${workspaceSubscriptionUsage.aiGenerations} + 1`,
              aiVisionGrouping:sql`${workspaceSubscriptionUsage.aiVisionGrouping} + 1`,updatedAt:now}});
      }
      // Successful calls drive plan-wide alerts, so both values are plan-wide.
      return { allowed: true, used: usage.used, limit: planLimit, planLimit, periodKey };
    });

  // Skip the extra pre-transaction ensureSubscription round-trip on the warm
  // path; self-heal only when the workspace row is actually missing.
  let outcome = await runConsumeTx();
  if (!outcome) {
    await ensureSubscription(workspaceId);
    outcome = await runConsumeTx();
    if (!outcome) throw new Error("WORKSPACE_SUBSCRIPTION_MISSING");
  }

  if (!outcome.allowed && !outcome.daily) {
    // Enqueued after the transaction commits, not inside it: the insert goes
    // through the shared pool, so running it here would write on a different
    // connection while this one still holds the subscription row lock.
    //
    // Only a spent plan is worth an alert. A refusal from an optional
    // sub-budget (vision grouping's share) leaves the workspace with budget
    // for everything buyer-facing, and the alert is deduplicated per period —
    // spending it here would silence the real exhaustion later in the month.
    // `planQuotaExhaustedAlert` decides, on the plan limit rather than on the
    // ceiling that refused.
    //
    // `notifyQuotaExhausted` never throws, so a failed alert cannot turn a
    // quota denial into a 500 for the merchant.
    const alert = planQuotaExhaustedAlert({
      used: outcome.used,
      planLimit: outcome.planLimit,
    });
    if (alert.notify) {
      await notifyQuotaExhausted({
        workspaceId,
        meter,
        used: alert.used,
        limit: alert.limit,
        periodKey: outcome.periodKey,
      });
    }
  }

  return outcome;
}

export async function releaseSubscriptionUsage(
  workspaceId: string,
  meter: SubscriptionMeter,
  periodKey: string,
  purpose: AiCallPurpose = "content",
): Promise<void> {
  const now = new Date();
  if (meter === "aiGenerations") {
    const counter = purposeCounters[purpose];
    await db
      .update(workspaceSubscriptionUsage)
      .set({
        aiGenerations: sql`${workspaceSubscriptionUsage.aiGenerations} - 1`,
        [counter]: sql`${workspaceSubscriptionUsage[counter]} - 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(workspaceSubscriptionUsage.workspaceId, workspaceId),
          eq(workspaceSubscriptionUsage.periodKey, periodKey),
          gt(workspaceSubscriptionUsage.aiGenerations, 0),
          gt(workspaceSubscriptionUsage[counter], 0),
        ),
      );
    return;
  }
  await db
    .update(workspaceSubscriptionUsage)
    .set({
      postsCreated: sql`greatest(${workspaceSubscriptionUsage.postsCreated} - 1, 0)`,
      updatedAt: now,
    })
    .where(
      and(
        eq(workspaceSubscriptionUsage.workspaceId, workspaceId),
        eq(workspaceSubscriptionUsage.periodKey, periodKey),
        gt(workspaceSubscriptionUsage.postsCreated, 0),
      ),
    );
}

export async function canConnectChannel(
  workspaceId: string,
  channel: SubscriptionChannel,
): Promise<{ allowed: boolean; used: number; limit: number }> {
  const subscription = await ensureSubscription(workspaceId);
  const plan = planOrFree(entitlementsForRow(subscription, new Date()).plan.id);

  const channels = await channelUsage(workspaceId);
  if (channels[channel]) {
    return {
      allowed: true,
      used: Object.values(channels).filter(Boolean).length,
      limit: plan.limits.channels,
    };
  }

  const used = Object.values(channels).filter(Boolean).length;
  if (used >= plan.limits.channels) {
    await notifyQuotaExhausted({
      workspaceId,
      meter: "channels",
      used,
      limit: plan.limits.channels,
      periodKey: entitlementsForRow(subscription, new Date()).periodKey,
    });
  }
  return {
    allowed: used < plan.limits.channels,
    used,
    limit: plan.limits.channels,
  };
}

export async function canConnectMetaAccounts(
  workspaceId: string,
  includesInstagram: boolean,
): Promise<{ allowed: boolean; used: number; limit: number }> {
  const subscription = await ensureSubscription(workspaceId);
  const plan = planOrFree(entitlementsForRow(subscription, new Date()).plan.id);

  const channels = await channelUsage(workspaceId);
  const used = Number(channels.whatsapp) + 1 + Number(includesInstagram);
  const currentUsed = Object.values(channels).filter(Boolean).length;
  if (used > plan.limits.channels && currentUsed >= plan.limits.channels) {
    await notifyQuotaExhausted({
      workspaceId,
      meter: "channels",
      used: currentUsed,
      limit: plan.limits.channels,
      periodKey: entitlementsForRow(subscription, new Date()).periodKey,
    });
  }
  return {
    allowed: used <= plan.limits.channels,
    used,
    limit: plan.limits.channels,
  };
}
