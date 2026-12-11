/**
 * Manual plan activation — the policy, kept out of HTTP and SQL.
 *
 * This deployment has no payment provider. A merchant pays by transfer or a
 * local wallet, sends the receipt, and the operator activates the plan by hand.
 * That makes two things matter more than they would in a checkout flow: the
 * operator has to say what would be charged for, and the workspace should start
 * a paid period at the moment the operator says it does — not at a moment the
 * renewal worker invents later.
 *
 * Everything here is pure so the rules can be read and tested on their own:
 * what a period is, what a reference is, and which transition is legal.
 */
import { isPlanId, planOrFree, type PlanId } from "./plan-catalog.ts";

/** A month is a calendar month: 31 Jan + one month is 28/29 Feb, not 3 March. */
export function addCalendarMonths(from: Date, months: number): Date {
  const result = new Date(from.getTime());
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  // Clamp instead of overflowing: 31 Jan + 1 month ends on the last day of Feb.
  const lastDayOfMonth = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate();
  result.setUTCDate(Math.min(day, lastDayOfMonth));
  return result;
}

export interface PlanActivationInput {
  planId: unknown;
  months: unknown;
  /** What the operator was told: wallet transfer number, message date, "cash". */
  reference: unknown;
  /** Injectable so a test can pin the period it is asserting. */
  now?: Date;
}

export interface PlanActivationRequest {
  planId: PlanId;
  months: number;
  reference: string;
  periodStart: Date;
  periodEnd: Date;
}

export type PlanActivationResult =
  | { ok: true; request: PlanActivationRequest }
  | { ok: false; code: PlanActivationErrorCode; message: string };

export type PlanActivationErrorCode =
  | "PLAN_UNKNOWN"
  | "PLAN_FREE_NOT_ACTIVATABLE"
  | "MONTHS_INVALID"
  | "REFERENCE_REQUIRED";

/**
 * Longest period one confirmation may cover. A year is the longest a merchant
 * would prepay, and the bound keeps a typo (1000 months) from granting a
 * workspace paid limits for a lifetime.
 */
export const MAX_ACTIVATION_MONTHS = 12;

/**
 * A reference is required. Without one the record says "the plan changed" but
 * not "because this transfer arrived", which is the half of the record that
 * makes it useful when a merchant disputes a charge.
 */
export const MAX_REFERENCE_LENGTH = 200;

export function parsePlanActivation(
  input: PlanActivationInput,
): PlanActivationResult {
  if (!isPlanId(input.planId)) {
    return {
      ok: false,
      code: "PLAN_UNKNOWN",
      message: `Unknown plan. Valid plans: free, starter, growth.`,
    };
  }
  // Free is what every workspace falls back to; "activating" it would write a
  // paid period for a plan that grants nothing and charge the operator's
  // attention to a no-op. Use cancellation for that, when it exists.
  if (input.planId === "free") {
    return {
      ok: false,
      code: "PLAN_FREE_NOT_ACTIVATABLE",
      message:
        "The free plan cannot be activated; it is the fallback, not a purchase.",
    };
  }
  const months = input.months;
  if (
    typeof months !== "number" ||
    !Number.isInteger(months) ||
    months < 1 ||
    months > MAX_ACTIVATION_MONTHS
  ) {
    return {
      ok: false,
      code: "MONTHS_INVALID",
      message: `Months must be a whole number from 1 to ${MAX_ACTIVATION_MONTHS}.`,
    };
  }
  if (
    typeof input.reference !== "string" ||
    input.reference.trim().length === 0
  ) {
    return {
      ok: false,
      code: "REFERENCE_REQUIRED",
      message:
        "A payment reference is required (transfer number, message date, or «نقداً»).",
    };
  }
  const reference = input.reference.trim().slice(0, MAX_REFERENCE_LENGTH);
  const periodStart = input.now ?? new Date();
  return {
    ok: true,
    request: {
      planId: input.planId,
      months,
      reference,
      periodStart,
      periodEnd: addCalendarMonths(periodStart, months),
    },
  };
}

/** What the console shows before the operator confirms. No surprise on submit. */
export function describePlanActivation(input: {
  planId: PlanId;
  months: number;
  periodStart: Date;
}): { planName: string; priceUsd: number; totalUsd: number } {
  const plan = planOrFree(input.planId);
  return {
    planName: plan.name,
    priceUsd: plan.monthlyPriceUsd,
    totalUsd: plan.monthlyPriceUsd * input.months,
  };
}
