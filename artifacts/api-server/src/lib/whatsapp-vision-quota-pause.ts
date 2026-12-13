/**
 * Durable record of «this workspace's vision grouping may not ask the AI meter
 * until T», and the counters that decide whether it would be refused.
 *
 * The pause itself is decided in `whatsapp-vision-grouping-policy.ts`. It used
 * to live only in the memory of the process that was refused, which had two
 * consequences: a deploy forgot it, so the first pass of every new process paid
 * one refused metered call and one log line per workspace; and two replicas
 * each paid it. The refusal is a billing state, not a property of a process, so
 * it is written next to the subscription it belongs to.
 *
 * Read on startup and periodically while the workspace is paused. A read or write that fails is not allowed to
 * change the decision: the in-memory pause still protects the process that made
 * it, and a missing column (a migration not applied yet) must not stop photos
 * from being grouped from the fingerprints already stored.
 *
 * A pause expires, and the quota it was waiting for is usually still spent: the
 * next call would be refused again. So the same read looks at the counters —
 * the usage row against the plan's limit — and `readVisionGroupingQuotaHeadroom`
 * reads them alone before the first call of a pass. Two plain reads, against
 * the row lock, two writes and a refused `SubscriptionAiQuotaError` that asking
 * the meter costs. The meter stays the only authority: when the counters say
 * there is room, or cannot be read at all, it is asked as before.
 */

import { and, eq } from "drizzle-orm";
import {
  db,
  workspaceSubscriptionUsage,
  workspaceSubscriptions,
} from "@workspace/db";
import {
  entitlementsForRow,
  resolveMeteredShareLimit,
  visionDailyBudget,
  type SubscriptionRow,
} from "./entitlements.ts";
import type { VisionGroupingQuotaHeadroom } from "./whatsapp-vision-grouping-policy.ts";

/** The stored pause and the counters, as one process needs them once. */
export type VisionGroupingQuotaState = {
  /** The stored pause, or null when there is none that has not already expired. */
  pausedUntil: Date | null;
  /** What the meter would compare a call against; null when there is no subscription row yet. */
  headroom: VisionGroupingQuotaHeadroom | null;
};

const subscriptionColumns = {
  planId: workspaceSubscriptions.planId,
  status: workspaceSubscriptions.status,
  trialEndsAt: workspaceSubscriptions.trialEndsAt,
  currentPeriodStart: workspaceSubscriptions.currentPeriodStart,
  currentPeriodEnd: workspaceSubscriptions.currentPeriodEnd,
};

async function readHeadroom(
  workspaceId: string,
  subscription: SubscriptionRow,
  maxShare: number,
  now: Date,
): Promise<VisionGroupingQuotaHeadroom> {
  const entitlements = entitlementsForRow(subscription, now);
  const [usage] = await db
    .select({
      aiGenerations: workspaceSubscriptionUsage.aiGenerations,
      aiVisionGrouping: workspaceSubscriptionUsage.aiVisionGrouping,
    })
    .from(workspaceSubscriptionUsage)
    .where(
      and(
        eq(workspaceSubscriptionUsage.workspaceId, workspaceId),
        eq(workspaceSubscriptionUsage.periodKey, entitlements.periodKey),
      ),
    )
    .limit(1);
  const planLimit = entitlements.plan.limits.aiGenerations;
  if (usage && usage.aiGenerations >= planLimit) {
    return { used: usage.aiGenerations, shareLimit: planLimit };
  }
  const day = visionDailyBudget(now);
  if (day) {
    const [today] = await db.select({aiVisionGrouping:workspaceSubscriptionUsage.aiVisionGrouping})
      .from(workspaceSubscriptionUsage).where(and(
        eq(workspaceSubscriptionUsage.workspaceId, workspaceId),
        eq(workspaceSubscriptionUsage.periodKey, day.periodKey),
      )).limit(1);
    const used = today?.aiVisionGrouping ?? 0;
    if (used >= day.limit) return {used,shareLimit:day.limit};
  }
  return {
    used: usage?.aiVisionGrouping ?? 0,
    shareLimit: resolveMeteredShareLimit(planLimit, maxShare),
  };
}

export async function readVisionGroupingQuotaState(
  workspaceId: string,
  maxShare: number,
  now: Date = new Date(),
): Promise<VisionGroupingQuotaState> {
  const [row] = await db
    .select({
      visionQuotaPausedUntil: workspaceSubscriptions.visionQuotaPausedUntil,
      ...subscriptionColumns,
    })
    .from(workspaceSubscriptions)
    .where(eq(workspaceSubscriptions.workspaceId, workspaceId))
    .limit(1);
  if (!row) return { pausedUntil: null, headroom: null };
  const { visionQuotaPausedUntil, ...subscription } = row;
  const headroom = await readHeadroom(workspaceId, subscription, maxShare, now);
  // A legacy pause, refund or new billing period must not block available units.
  return {
    pausedUntil:
      headroom.used >= headroom.shareLimit &&
      visionQuotaPausedUntil &&
      visionQuotaPausedUntil.getTime() > now.getTime()
        ? visionQuotaPausedUntil
        : null,
    headroom,
  };
}

/**
 * Whether the meter would refuse a vision call right now, read from the
 * counters instead of asked by taking a unit. Null when there is no
 * subscription row yet: the meter creates it, so it is the one to ask.
 *
 * Throws when the counters cannot be read. The caller treats that as «not
 * known» and asks the meter — a failed read must never pause grouping.
 */
export async function readVisionGroupingQuotaHeadroom(
  workspaceId: string,
  maxShare: number,
  now: Date = new Date(),
): Promise<VisionGroupingQuotaHeadroom | null> {
  const [subscription] = await db
    .select(subscriptionColumns)
    .from(workspaceSubscriptions)
    .where(eq(workspaceSubscriptions.workspaceId, workspaceId))
    .limit(1);
  if (!subscription) return null;
  return readHeadroom(workspaceId, subscription, maxShare, now);
}

export async function writeVisionGroupingQuotaPause(
  workspaceId: string,
  pausedUntil: Date,
): Promise<void> {
  await db
    .update(workspaceSubscriptions)
    .set({
      visionQuotaPausedUntil: pausedUntil,
      updatedAt: new Date(),
    })
    .where(eq(workspaceSubscriptions.workspaceId, workspaceId));
}
