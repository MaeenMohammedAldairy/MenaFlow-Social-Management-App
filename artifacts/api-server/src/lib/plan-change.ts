/**
 * Self-service plan changes — the policy, kept out of HTTP and SQL.
 *
 * There is no payment provider in this deployment, so a switch the workspace
 * owner makes from the settings screen is free and instant: the row changes in
 * one transaction with an audit row, the same guarantee the operator's manual
 * activation (`plan-activation.ts`) has. When a provider arrives, paid
 * selections move behind checkout and this module keeps the transition rules.
 *
 * Three rules, in order of what they preserve:
 *
 *  - To free: the row becomes plainly free — trial ended, paid period and
 *    provider marks cleared. Remaining paid time is forfeited; the audit row's
 *    `before` is what a dispute reads.
 *  - Paid to paid inside an open period: only `plan_id` moves. The period and
 *    its usage bucket stay (paid time is never shortened), so a downgrade can
 *    land the workspace already over the new limits — reported as a warning,
 *    not refused; the counters decide at the next operation.
 *  - To a paid plan without an open period (trial, free, or an expired
 *    period): a new calendar-month period starts now, marked `self_service`
 *    so it never reads as an operator-recorded transfer — and only when the
 *    deployment has explicitly allowed it. There is no payment provider here,
 *    so the default is to refuse a paid activation a merchant can grant
 *    himself; `MENA_ENABLE_SELF_SERVICE_PAID_PLANS` is the operator's opt-in
 *    for an arrangement settled offline. Switching between two paid plans
 *    inside an already-paid period is never gated: that is a change of tier,
 *    not a new entitlement.
 *
 * Everything here is pure so the rules can be read and tested on their own.
 */
import { entitlementsForRow, type SubscriptionRow } from "./entitlements.ts";
import { isPlanId, planOrFree, type PlanId } from "./plan-catalog.ts";
import { addCalendarMonths } from "./plan-activation.ts";

/** The subscription row's fields the rules read — plus what a patch writes. */
export type PlanChangeRow = SubscriptionRow & {
  paymentProvider: string | null;
  providerSubscriptionId: string | null;
};

export interface PlanChangeUsage {
  postsCreated: number;
  aiGenerations: number;
}

export interface PlanChangeInput {
  row: PlanChangeRow;
  targetPlanId: unknown;
  /** Usage in the row's current period bucket — the one a kept period keeps. */
  usage: PlanChangeUsage;
  /** Injectable so a test can pin the period it is asserting. */
  now?: Date;
  /**
   * Whether this deployment permits a *new* paid period to start without a
   * payment. Injected from the environment by the route; the rules below are
   * the same either way, only the gate moves.
   */
  allowSelfServicePaid?: boolean;
}

export type PlanChangeErrorCode =
  | "PLAN_UNKNOWN"
  | "PLAN_ALREADY_ACTIVE"
  | "PLAN_PAID_REQUIRES_PAYMENT";

export interface PlanChangePatch {
  planId: PlanId;
  status: "active";
  trialEndsAt: Date | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  paymentProvider: string | null;
  providerSubscriptionId: string | null;
}

export type PlanChangeResult =
  | {
      ok: true;
      patch: PlanChangePatch;
      /**
       * True when the usage bucket survives the switch and the workspace is
       * already at or over the new plan's limits — the UI must say so before
       * the user confirms, and after it the next metered operation will deny.
       */
      usageExceedsNewLimit: boolean;
    }
  | { ok: false; code: PlanChangeErrorCode; message: string };

/** A month is a calendar month: 31 Jan + one month is 28/29 Feb, not 3 March. */
export const SELF_SERVICE_PERIOD_MONTHS = 1;

/**
 * Whether a merchant may start a paid period without paying.
 *
 * Read here rather than in the route so the policy stays pure and testable, the
 * same shape as `resolveVisionGroupingMaxQuotaShare`. Default is off: the
 * entitlement a paid plan grants is worth real money, and nothing in this
 * deployment collects it.
 */
export function selfServicePaidPlansEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return ["1", "true", "yes"].includes(
    (env.MENA_ENABLE_SELF_SERVICE_PAID_PLANS ?? "").trim().toLowerCase(),
  );
}

export function computePlanChange(input: PlanChangeInput): PlanChangeResult {
  const now = input.now ?? new Date();

  if (!isPlanId(input.targetPlanId)) {
    return {
      ok: false,
      code: "PLAN_UNKNOWN",
      message: `Unknown plan. Valid plans: free, starter, growth.`,
    };
  }
  const targetPlanId = input.targetPlanId;

  // The plan the workspace *serves today* (an active trial serves the trial
  // plan regardless of `plan_id`), so re-selecting it is a no-op the same way
  // the settings screen already renders it as "الخطة الحالية".
  const effective = entitlementsForRow(input.row, now);
  if (effective.plan.id === targetPlanId) {
    return {
      ok: false,
      code: "PLAN_ALREADY_ACTIVE",
      message: "That plan is already the active one.",
    };
  }

  if (targetPlanId === "free") {
    return {
      ok: true,
      patch: {
        planId: "free",
        status: "active",
        trialEndsAt: null,
        currentPeriodStart: null,
        currentPeriodEnd: null,
        paymentProvider: null,
        providerSubscriptionId: null,
      },
      usageExceedsNewLimit: false,
    };
  }

  const targetPlan = planOrFree(targetPlanId);
  const openPaidPeriod =
    input.row.status === "active" &&
    input.row.currentPeriodStart !== null &&
    input.row.currentPeriodEnd !== null &&
    input.row.currentPeriodEnd > now;

  if (openPaidPeriod) {
    // Keep the period untouched: switching starter↔growth mid-period must
    // neither extend nor shorten paid time, and the usage bucket the merchant
    // already spent stays the bucket that counts.
    const limits = targetPlan.limits;
    const usageExceedsNewLimit =
      input.usage.postsCreated >= limits.postsCreated ||
      input.usage.aiGenerations >= limits.aiGenerations;
    return {
      ok: true,
      patch: {
        planId: targetPlanId,
        status: "active",
        trialEndsAt: null,
        currentPeriodStart: input.row.currentPeriodStart,
        currentPeriodEnd: input.row.currentPeriodEnd,
        paymentProvider: input.row.paymentProvider,
        providerSubscriptionId: input.row.providerSubscriptionId,
      },
      usageExceedsNewLimit,
    };
  }

  if (!input.allowSelfServicePaid) {
    // No open paid period and no payment: the only honest answer is to refuse.
    // The alternative — granting the plan and hoping an invoice follows — is
    // how a workspace ends up with an entitlement nobody paid for.
    return {
      ok: false,
      code: "PLAN_PAID_REQUIRES_PAYMENT",
      message:
        "A paid plan needs a payment. Set MENA_ENABLE_SELF_SERVICE_PAID_PLANS only when payments are settled outside the app.",
    };
  }

  const periodStart = now;
  return {
    ok: true,
    patch: {
      planId: targetPlanId,
      status: "active",
      trialEndsAt: null,
      currentPeriodStart: periodStart,
      currentPeriodEnd: addCalendarMonths(
        periodStart,
        SELF_SERVICE_PERIOD_MONTHS,
      ),
      paymentProvider: "self_service",
      providerSubscriptionId: null,
    },
    usageExceedsNewLimit: false,
  };
}
