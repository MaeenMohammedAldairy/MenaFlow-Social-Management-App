import {
  FREE_PLAN_ID,
  planOrFree,
  TRIAL_PLAN_ID,
  type SubscriptionPlan,
  UNLIMITED_PLAN_LIMIT,
} from "./plan-catalog.ts";

export type SubscriptionStatus =
  "trialing" | "active" | "canceled" | "past_due";

/** Only the fields the rules need, so this module stays free of database imports. */
export type SubscriptionRow = {
  planId: string;
  status: SubscriptionStatus | string;
  trialEndsAt: Date | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
};

export type SubscriptionState = {
  planId: string;
  status: SubscriptionStatus;
  trialEndsAt: Date | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
};

export type EntitlementSource = "trial" | "plan" | "free";

export type Entitlements = {
  plan: SubscriptionPlan;
  status: SubscriptionStatus;
  /** Where the limits came from: an active trial, a paid plan, or the fallback. */
  source: EntitlementSource;
  trialEndsAt: Date | null;
  /** Key of the row in `mena_workspace_subscription_usage`. */
  periodKey: string;
  periodStart: Date | null;
  periodEnd: Date | null;
};

/**
 * Quota period for workspaces without a billing period: the UTC calendar month.
 * Everything that needs a period key goes through here so the app, the workers
 * and the owner console cannot drift apart.
 */
export function calendarPeriodKey(now: Date): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function calendarPeriodBounds(now: Date): {
  start: Date;
  end: Date;
} {
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0),
  );
  const end = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0, 0),
  );
  return { start, end };
}

function billingPeriodKey(periodStart: Date): string {
  return `billing:${periodStart.toISOString().slice(0, 10)}`;
}

/**
 * A trial whose end date has passed is over, even if nobody wrote that down.
 * The store uses this to persist the transition once, instead of leaving a row
 * that says `trialing` forever while the resolver silently serves free limits.
 */
export function trialHasExpired(
  state: Pick<SubscriptionState, "status" | "trialEndsAt">,
  now: Date,
): boolean {
  return (
    state.status === "trialing" &&
    Boolean(state.trialEndsAt) &&
    (state.trialEndsAt as Date).getTime() <= now.getTime()
  );
}

/**
 * Pure resolution of "what may this workspace do right now". No database access,
 * so every state can be exercised directly in a unit test.
 */
export function resolveEntitlements(
  state: SubscriptionState,
  now: Date,
): Entitlements {
  const trialActive = Boolean(state.trialEndsAt && state.trialEndsAt > now);

  if (state.status === "trialing" && trialActive) {
    const bounds = calendarPeriodBounds(now);
    return {
      plan: planOrFree(TRIAL_PLAN_ID),
      status: state.status,
      source: "trial",
      trialEndsAt: state.trialEndsAt,
      periodKey: calendarPeriodKey(now),
      periodStart: bounds.start,
      periodEnd: bounds.end,
    };
  }

  if (state.status === "active") {
    const periodOpen = !state.currentPeriodEnd || state.currentPeriodEnd > now;
    // A billing-period bucket exists only when both bounds are set and the
    // period has not ended. Without the end-date check, an `active` row whose
    // renewal never arrived kept paid limits forever against a frozen
    // `billing:<old-start>` row. Must stay branch-for-branch identical to
    // `mena_enforce_post_subscription_limit()` in supabase/migrations/ (checked
    // by scripts/plan-limit-guard.test.mjs and subscription-trigger.postgres.test.mjs).
    if (periodOpen && state.currentPeriodStart && state.currentPeriodEnd) {
      return {
        plan: planOrFree(state.planId),
        status: state.status,
        source: "plan",
        trialEndsAt: state.trialEndsAt,
        periodKey: billingPeriodKey(state.currentPeriodStart),
        periodStart: state.currentPeriodStart,
        periodEnd: state.currentPeriodEnd,
      };
    }
    if (periodOpen) {
      const bounds = calendarPeriodBounds(now);
      return {
        plan: planOrFree(state.planId),
        status: state.status,
        source: "plan",
        trialEndsAt: state.trialEndsAt,
        periodKey: calendarPeriodKey(now),
        periodStart: bounds.start,
        periodEnd: bounds.end,
      };
    }
  }

  // Expired trial, expired billing period, past due, canceled or unknown:
  // free limits on the current UTC calendar month.
  const bounds = calendarPeriodBounds(now);
  return {
    plan: planOrFree(FREE_PLAN_ID),
    status: state.status,
    source: "free",
    trialEndsAt: state.trialEndsAt,
    periodKey: calendarPeriodKey(now),
    periodStart: bounds.start,
    periodEnd: bounds.end,
  };
}

export function entitlementsForRow(
  row: SubscriptionRow,
  now: Date,
): Entitlements {
  return resolveEntitlements(
    {
      planId: row.planId,
      status: row.status as SubscriptionStatus,
      trialEndsAt: row.trialEndsAt,
      currentPeriodStart: row.currentPeriodStart,
      currentPeriodEnd: row.currentPeriodEnd,
    },
    now,
  );
}

/**
 * The ceiling `consumeSubscriptionUsage` enforces for an optional feature's
 * sub-budget: its share of the plan's limit for the meter, floored and never
 * below zero — or the plan's own limit when no share is given. Pure, like the
 * rest of this module, so the meter and a read of the counters that precedes it
 * (`readVisionGroupingQuotaHeadroom`) derive the same ceiling from the same plan.
 */
export function resolveMeteredShareLimit(
  planLimit: number,
  maxShare: number | undefined,
): number {
  // An unlimited plan has no budget for a share to protect: the share's own
  // ceiling stays unlimited too, so vision grouping never pauses on a free
  // workspace and the app can recognise the sentinel in `visionLimit`.
  if (planLimit >= UNLIMITED_PLAN_LIMIT) return planLimit;
  return maxShare !== undefined &&
    Number.isFinite(maxShare) &&
    Number.isFinite(planLimit) &&
    planLimit > 0
    ? Math.max(0, Math.floor(planLimit * Math.max(0, Math.min(1, maxShare))))
    : planLimit;
}

/**
 * Share of a workspace's monthly AI generations optional vision grouping may
 * use (`AI_VISION_GROUPING_MAX_QUOTA_SHARE`, default `0.2`). The remaining 80%
 * stays available to buyer-facing auto-replies and product extraction even if a
 * backlog of orphan photos triggers heavy vision matching. `1` disables the
 * reservation; `0` disables metered vision calls.
 */
export function resolveVisionGroupingMaxQuotaShare(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.AI_VISION_GROUPING_MAX_QUOTA_SHARE?.trim();
  if (!raw) return 0.2;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 0.2;
  return Math.max(0, Math.min(1, parsed));
}

// Optional operational bound on accepted vision attempts, not a price or
// a second billing period. A provider failure refunds plan units, but must
// not allow a broken provider to be retried without limit all day.
export function visionDailyBudget(now: Date, env: NodeJS.ProcessEnv = process.env) {
  const value = env.AI_VISION_GROUPING_DAILY_CALLS?.trim();
  if (!value) return null;
  const limit = /^\d{1,9}$/.test(value) ? Number(value) : 0;
  return { periodKey: `vision-day:${now.toISOString().slice(0,10)}`, limit };
}

/** Older usage and units charged by older workers still count against the plan. */
export function aiUsageBreakdown(
  usage:
    | {
        aiGenerations: number;
        aiVisionGrouping: number;
        aiProductExtraction: number;
        aiAutoReply: number;
        aiContent: number;
      }
    | undefined,
  planLimit: number,
) {
  const total = usage?.aiGenerations ?? 0;
  const visionGrouping = usage?.aiVisionGrouping ?? 0;
  const productExtraction = usage?.aiProductExtraction ?? 0;
  const autoReply = usage?.aiAutoReply ?? 0;
  const content = usage?.aiContent ?? 0;
  return {
    visionGrouping,
    productExtraction,
    autoReply,
    content,
    visionLimit: resolveMeteredShareLimit(
      planLimit,
      resolveVisionGroupingMaxQuotaShare(),
    ),
    unclassified: Math.max(
      0,
      total - visionGrouping - productExtraction - autoReply - content,
    ),
    remaining: Math.max(0, planLimit - total),
  };
}
