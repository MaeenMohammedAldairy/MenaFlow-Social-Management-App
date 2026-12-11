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
  entitlementsForRow,
  resolveEntitlements,
  resolveMeteredShareLimit,
  type SubscriptionStatus,
} from "./entitlements.ts";
import { ensureSubscription } from "./entitlement-store.ts";
import {
  notifyQuotaExhausted,
  notifySubscriptionWarning,
} from "./push-notifications";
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

export async function consumeSubscriptionUsage(
  workspaceId: string,
  meter: SubscriptionMeter,
  options?: {
    /**
     * Optional sub-budget share (0..1) of the plan limit for optional background
     * work (e.g. vision grouping), reserving the rest for buyer-facing replies
     * and product extraction. Enforced atomically in the same UPDATE.
     */
    maxShare?: number;
  },
): Promise<{
  allowed: boolean;
  used: number;
  /** The ceiling that was enforced — the plan's, or a sub-budget's share of it. */
  limit: number;
  /** The plan's own limit for the meter, whatever ceiling was enforced. */
  planLimit: number;
  periodKey: string;
}> {
  const now = new Date();
  // A missing row is a self-healing condition, not a 500 for the merchant.
  await ensureSubscription(workspaceId);

  const outcome = await db.transaction(async (transaction) => {
    const [subscription] = await transaction
      .select()
      .from(workspaceSubscriptions)
      .where(eq(workspaceSubscriptions.workspaceId, workspaceId))
      .for("update")
      .limit(1);
    if (!subscription) throw new Error("WORKSPACE_SUBSCRIPTION_MISSING");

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
    const limit = resolveMeteredShareLimit(planLimit, options?.maxShare);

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
              updatedAt: now,
            })
            .where(
              and(
                eq(workspaceSubscriptionUsage.workspaceId, workspaceId),
                eq(workspaceSubscriptionUsage.periodKey, periodKey),
                lt(workspaceSubscriptionUsage.aiGenerations, limit),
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
      return {
        allowed: false,
        used: current?.[meter] ?? 0,
        limit,
        planLimit,
        periodKey,
      };
    }

    return { allowed: true, used: usage.used, limit, planLimit, periodKey };
  });

  if (!outcome.allowed) {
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
): Promise<void> {
  const now = new Date();
  if (meter === "aiGenerations") {
    await db
      .update(workspaceSubscriptionUsage)
      .set({
        aiGenerations: sql`greatest(${workspaceSubscriptionUsage.aiGenerations} - 1, 0)`,
        updatedAt: now,
      })
      .where(
        and(
          eq(workspaceSubscriptionUsage.workspaceId, workspaceId),
          eq(workspaceSubscriptionUsage.periodKey, periodKey),
          gt(workspaceSubscriptionUsage.aiGenerations, 0),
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
