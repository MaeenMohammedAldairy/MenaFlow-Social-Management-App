import assert from "node:assert/strict";
import test from "node:test";

import {
  computePlanChange,
  selfServicePaidPlansEnabled,
} from "./plan-change.ts";

/** A row as the route would read it: paid growth, period open, no trial. */
const now = new Date("2026-12-14T12:00:00.000Z");
const openPeriod = {
  start: new Date("2026-12-01T00:00:00.000Z"),
  end: new Date("2027-01-01T00:00:00.000Z"),
};

const growthRow = {
  planId: "growth",
  status: "active",
  trialEndsAt: null,
  currentPeriodStart: openPeriod.start,
  currentPeriodEnd: openPeriod.end,
  paymentProvider: "manual",
  providerSubscriptionId: "receipt-42",
};

const trialRow = {
  planId: "growth",
  status: "trialing",
  trialEndsAt: new Date("2026-12-19T12:00:00.000Z"),
  currentPeriodStart: null,
  currentPeriodEnd: null,
  paymentProvider: null,
  providerSubscriptionId: null,
};

const freeRow = {
  planId: "free",
  status: "active",
  trialEndsAt: null,
  currentPeriodStart: null,
  currentPeriodEnd: null,
  paymentProvider: null,
  providerSubscriptionId: null,
};

const noUsage = { postsCreated: 0, aiGenerations: 0 };

test("an unknown plan id is rejected", () => {
  const result = computePlanChange({
    row: growthRow,
    targetPlanId: "enterprise",
    usage: noUsage,
    now,
  });
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.code, "PLAN_UNKNOWN");
});

test("re-selecting the effective plan is a no-op, not a new period", () => {
  const active = computePlanChange({
    row: growthRow,
    targetPlanId: "growth",
    usage: noUsage,
    now,
  });
  assert.equal(active.ok === false && active.code, "PLAN_ALREADY_ACTIVE");

  // An active trial serves the trial plan, so growth reads as current even
  // though the row could say otherwise — matching the disabled card in the UI.
  const trial = computePlanChange({
    row: trialRow,
    targetPlanId: "growth",
    usage: noUsage,
    now,
  });
  assert.equal(trial.ok === false && trial.code, "PLAN_ALREADY_ACTIVE");

  const free = computePlanChange({
    row: freeRow,
    targetPlanId: "free",
    usage: noUsage,
    now,
  });
  assert.equal(free.ok === false && free.code, "PLAN_ALREADY_ACTIVE");
});

test("switching to free ends the trial and clears the paid period", () => {
  const result = computePlanChange({
    row: trialRow,
    targetPlanId: "free",
    usage: { postsCreated: 12, aiGenerations: 30 },
    now,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.patch, {
    planId: "free",
    status: "active",
    trialEndsAt: null,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    paymentProvider: null,
    providerSubscriptionId: null,
  });
  // Free is unlimited: there is no bucket to be over.
  assert.equal(result.usageExceedsNewLimit, false);
});

test("a paid switch during a trial starts a self-service month from now", () => {
  const result = computePlanChange({
    row: trialRow,
    targetPlanId: "starter",
    usage: { postsCreated: 40, aiGenerations: 500 },
    now,
    allowSelfServicePaid: true,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.patch.planId, "starter");
  assert.equal(result.patch.status, "active");
  assert.equal(result.patch.trialEndsAt, null);
  assert.equal(result.patch.currentPeriodStart, now);
  assert.equal(
    result.patch.currentPeriodEnd?.toISOString(),
    "2027-01-14T12:00:00.000Z",
  );
  assert.equal(result.patch.paymentProvider, "self_service");
  assert.equal(result.patch.providerSubscriptionId, null);
  // The calendar bucket is left behind, so old usage does not warn.
  assert.equal(result.usageExceedsNewLimit, false);
});

test("paid to paid keeps the period and warns when usage meets the new limits", () => {
  const over = computePlanChange({
    row: growthRow,
    targetPlanId: "starter",
    usage: { postsCreated: 500, aiGenerations: 480 },
    now,
  });
  assert.equal(over.ok, true);
  if (!over.ok) return;
  assert.equal(over.patch.planId, "starter");
  assert.equal(over.patch.currentPeriodStart, openPeriod.start);
  assert.equal(over.patch.currentPeriodEnd, openPeriod.end);
  assert.equal(over.patch.paymentProvider, "manual");
  assert.equal(over.patch.providerSubscriptionId, "receipt-42");
  assert.equal(over.usageExceedsNewLimit, true);

  const under = computePlanChange({
    row: growthRow,
    targetPlanId: "starter",
    usage: { postsCreated: 99, aiGenerations: 10 },
    now,
  });
  assert.equal(under.ok, true);
  if (!under.ok) return;
  assert.equal(under.usageExceedsNewLimit, false);

  // The AI meter alone is enough to trip the warning.
  const aiOver = computePlanChange({
    row: growthRow,
    targetPlanId: "starter",
    usage: { postsCreated: 5, aiGenerations: 100 },
    now,
  });
  assert.equal(aiOver.ok && aiOver.usageExceedsNewLimit, true);

  // Upgrading into roomier limits never warns.
  const up = computePlanChange({
    row: {
      ...growthRow,
      planId: "starter",
      paymentProvider: "self_service",
      providerSubscriptionId: null,
    },
    targetPlanId: "growth",
    usage: { postsCreated: 100, aiGenerations: 100 },
    now,
  });
  assert.equal(up.ok && up.usageExceedsNewLimit, false);
});

test("downgrading to free mid-period forfeits the paid period", () => {
  const result = computePlanChange({
    row: growthRow,
    targetPlanId: "free",
    usage: { postsCreated: 500, aiGenerations: 500 },
    now,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.patch.planId, "free");
  assert.equal(result.patch.currentPeriodStart, null);
  assert.equal(result.patch.currentPeriodEnd, null);
  assert.equal(result.patch.paymentProvider, null);
  assert.equal(result.usageExceedsNewLimit, false);
});

test("a paid switch without an open period starts a fresh month", () => {
  // Expired period: the row still says active but the end has passed.
  const expired = computePlanChange({
    row: {
      ...growthRow,
      currentPeriodEnd: new Date("2026-12-10T00:00:00.000Z"),
    },
    targetPlanId: "starter",
    usage: { postsCreated: 499, aiGenerations: 499 },
    now,
    allowSelfServicePaid: true,
  });
  assert.equal(expired.ok, true);
  if (!expired.ok) return;
  assert.equal(expired.patch.currentPeriodStart, now);
  assert.equal(
    expired.patch.currentPeriodEnd?.toISOString(),
    "2027-01-14T12:00:00.000Z",
  );
  assert.equal(expired.patch.paymentProvider, "self_service");
  assert.equal(expired.usageExceedsNewLimit, false);

  // Free workspace (no period at all) behaves the same.
  const fromFree = computePlanChange({
    row: freeRow,
    targetPlanId: "growth",
    usage: { postsCreated: 400, aiGenerations: 400 },
    now,
    allowSelfServicePaid: true,
  });
  assert.equal(fromFree.ok, true);
  if (!fromFree.ok) return;
  assert.equal(fromFree.patch.currentPeriodStart, now);
  assert.equal(fromFree.patch.paymentProvider, "self_service");

  // A canceled or past-due row is not an open period either.
  const pastDue = computePlanChange({
    row: { ...growthRow, status: "past_due" },
    targetPlanId: "starter",
    usage: noUsage,
    now,
    allowSelfServicePaid: true,
  });
  assert.equal(pastDue.ok && pastDue.patch.paymentProvider, "self_service");
});

test("a paid plan without an open period is refused unless the deployment opts in", () => {
  // Trial, free and an expired period all reach the same branch: none of them
  // has paid, so none of them may become paid for free.
  for (const row of [trialRow, freeRow, { ...growthRow, status: "past_due" }]) {
    const refused = computePlanChange({
      row,
      targetPlanId: "starter",
      usage: noUsage,
      now,
    });
    assert.equal(refused.ok, false);
    assert.equal(
      refused.ok === false && refused.code,
      "PLAN_PAID_REQUIRES_PAYMENT",
    );
  }

  // Opting in restores the self-service month; the rules themselves did not move.
  const allowed = computePlanChange({
    row: freeRow,
    targetPlanId: "starter",
    usage: noUsage,
    now,
    allowSelfServicePaid: true,
  });
  assert.equal(allowed.ok && allowed.patch.paymentProvider, "self_service");

  // A switch between two paid plans inside an already-paid period is a change of
  // tier, not a new entitlement, so the gate never applies to it.
  const tierChange = computePlanChange({
    row: growthRow,
    targetPlanId: "starter",
    usage: noUsage,
    now,
  });
  assert.equal(tierChange.ok, true);
});

test("the opt-in reads the environment and defaults to off", () => {
  assert.equal(selfServicePaidPlansEnabled({}), false);
  assert.equal(
    selfServicePaidPlansEnabled({ MENA_ENABLE_SELF_SERVICE_PAID_PLANS: "" }),
    false,
  );
  assert.equal(
    selfServicePaidPlansEnabled({ MENA_ENABLE_SELF_SERVICE_PAID_PLANS: "0" }),
    false,
  );
  assert.equal(
    selfServicePaidPlansEnabled({ MENA_ENABLE_SELF_SERVICE_PAID_PLANS: "1" }),
    true,
  );
  assert.equal(
    selfServicePaidPlansEnabled({
      MENA_ENABLE_SELF_SERVICE_PAID_PLANS: " true ",
    }),
    true,
  );
  assert.equal(
    selfServicePaidPlansEnabled({ MENA_ENABLE_SELF_SERVICE_PAID_PLANS: "yes" }),
    true,
  );
  assert.equal(
    selfServicePaidPlansEnabled({
      MENA_ENABLE_SELF_SERVICE_PAID_PLANS: "TRUE",
    }),
    true,
  );
});

test("the new period clamps to the end of the calendar month", () => {
  const result = computePlanChange({
    row: freeRow,
    targetPlanId: "starter",
    usage: noUsage,
    now: new Date("2027-01-31T12:00:00.000Z"),
    allowSelfServicePaid: true,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(
    result.patch.currentPeriodEnd?.toISOString(),
    "2027-02-28T12:00:00.000Z",
  );
});
