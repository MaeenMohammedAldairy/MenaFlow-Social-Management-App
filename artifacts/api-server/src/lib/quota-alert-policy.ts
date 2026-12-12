/**
 * Whether a refused metered call is worth a merchant alert, and with which
 * numbers.
 *
 * `consumeSubscriptionUsage` enforces two different ceilings with separate
 * counters. A core call is refused when the workspace has spent its plan. An
 * optional call — vision grouping — is refused earlier, when vision usage
 * reaches its share of the plan (`AI_VISION_GROUPING_MAX_QUOTA_SHARE`, 20% by
 * default), so that a backlog of orphan photos cannot spend what buyer replies
 * and product extraction still need.
 *
 * The two refusals look identical to the caller: `allowed: false`. They are not
 * identical to the merchant. The first means "upgrade or wait"; the second
 * means "optional photo grouping is off until next period", while every
 * buyer-facing feature still works. Telling him the second with the first's
 * words — and with the share's numbers, which for a free plan read `2/2` —
 * describes a limit he does not have.
 *
 * It also costs him the real warning: the alert is deduplicated per meter per
 * billing period, so a share refusal that fires first consumes the only
 * `aiGenerations` alert of the period, and the actual exhaustion later in the
 * month is never reported at all.
 *
 * The decision is therefore made on the plan limit, never on the ceiling that
 * happened to refuse: alert when the plan itself is spent, and quote the plan.
 */

export type QuotaAlertDecision = {
  /** True when the workspace has no budget left in this meter for the period. */
  notify: boolean;
  /** Generations spent this period, across every purpose. */
  used: number;
  /** The plan's limit for the meter — what the merchant compares `used` with. */
  limit: number;
};

export function planQuotaExhaustedAlert(input: {
  used: number;
  planLimit: number;
}): QuotaAlertDecision {
  const used = Number.isFinite(input.used) ? input.used : null;
  const limit = Number.isFinite(input.planLimit) ? input.planLimit : null;
  // A limit that cannot be read cannot be known to be spent: no alert, rather
  // than a false one sent to every member of the workspace.
  if (used === null || limit === null) {
    return { notify: false, used: used ?? 0, limit: limit ?? 0 };
  }
  return { notify: used >= limit, used, limit };
}

/** Warn before exhaustion, using the whole plan rather than any AI sub-budget. */
export function planQuotaApproaching(used: number, limit: number): boolean {
  return (
    Number.isFinite(used) &&
    Number.isFinite(limit) &&
    limit > 0 &&
    used >= 0 &&
    used < limit &&
    used / limit >= 0.8
  );
}
