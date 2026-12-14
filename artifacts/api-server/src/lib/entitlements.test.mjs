import assert from "node:assert/strict";
import test from "node:test";
import {
  calendarPeriodBounds,
  calendarPeriodKey,
  resolveEntitlements,
  resolveMeteredShareLimit,
  trialHasExpired,
} from "./entitlements.ts";
import {
  FREE_PLAN_ID,
  TRIAL_DAYS,
  TRIAL_PLAN_ID,
  planOrFree,
  subscriptionPlans,
  trialEndsAt,
  UNLIMITED_PLAN_LIMIT,
} from "./plan-catalog.ts";

const now = new Date("2026-11-22T10:00:00.000Z");
const dayMs = 24 * 60 * 60 * 1000;

function state(overrides = {}) {
  return {
    planId: "starter",
    status: "active",
    trialEndsAt: null,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    ...overrides,
  };
}

test("an active trial grants the trial plan limits, not the stored plan", () => {
  const entitlements = resolveEntitlements(
    state({
      planId: "free",
      status: "trialing",
      trialEndsAt: new Date(now.getTime() + 2 * dayMs),
    }),
    now,
  );

  assert.equal(entitlements.source, "trial");
  assert.equal(entitlements.plan.id, TRIAL_PLAN_ID);
  assert.deepEqual(entitlements.plan.limits, {
    postsCreated: 500,
    aiGenerations: 500,
    channels: 3,
  });
});

test("an expired trial falls back to the free plan without changing the row", () => {
  const entitlements = resolveEntitlements(
    state({
      planId: "growth",
      status: "trialing",
      trialEndsAt: new Date(now.getTime() - dayMs),
    }),
    now,
  );

  assert.equal(entitlements.source, "free");
  assert.equal(entitlements.plan.id, FREE_PLAN_ID);
  // The free plan is unlimited; the fallback must not restore an old finite cap.
  assert.equal(entitlements.plan.limits.aiGenerations, UNLIMITED_PLAN_LIMIT);
  assert.equal(entitlements.plan.limits.postsCreated, UNLIMITED_PLAN_LIMIT);
  assert.equal(entitlements.plan.limits.channels, UNLIMITED_PLAN_LIMIT);
});

test("only a trialing row whose end date has passed counts as expired", () => {
  const ended = new Date(now.getTime() - 1);
  assert.equal(
    trialHasExpired({ status: "trialing", trialEndsAt: ended }, now),
    true,
  );
  assert.equal(
    trialHasExpired({ status: "trialing", trialEndsAt: now }, now),
    true,
  );
  assert.equal(
    trialHasExpired(
      { status: "trialing", trialEndsAt: new Date(now.getTime() + dayMs) },
      now,
    ),
    false,
  );
  assert.equal(
    trialHasExpired({ status: "trialing", trialEndsAt: null }, now),
    false,
  );
  assert.equal(
    trialHasExpired({ status: "active", trialEndsAt: ended }, now),
    false,
  );
  assert.equal(
    trialHasExpired({ status: "canceled", trialEndsAt: ended }, now),
    false,
  );
});

test("a paid plan uses its own limits", () => {
  const entitlements = resolveEntitlements(state({ planId: "growth" }), now);

  assert.equal(entitlements.source, "plan");
  assert.equal(entitlements.plan.id, "growth");
  assert.equal(entitlements.plan.limits.aiGenerations, 500);
});

test("a paid plan with a billing period uses a billing period key", () => {
  const periodStart = new Date("2026-11-20T00:00:00.000Z");
  const periodEnd = new Date("2026-12-20T00:00:00.000Z");
  const entitlements = resolveEntitlements(
    state({
      planId: "starter",
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
    }),
    now,
  );

  assert.equal(entitlements.periodKey, "billing:2026-11-20");
  assert.equal(
    entitlements.periodStart?.toISOString(),
    periodStart.toISOString(),
  );
  assert.equal(entitlements.periodEnd?.toISOString(), periodEnd.toISOString());
});

test("past due and canceled fall back to free limits", () => {
  for (const status of ["past_due", "canceled", "trialing"]) {
    const entitlements = resolveEntitlements(
      state({ planId: "growth", status, trialEndsAt: null }),
      now,
    );
    assert.equal(entitlements.plan.id, FREE_PLAN_ID, status);
    assert.equal(entitlements.source, "free", status);
  }
});

test("an unknown plan id degrades to free instead of throwing", () => {
  const entitlements = resolveEntitlements(
    state({ planId: "enterprise-typo" }),
    now,
  );

  assert.equal(entitlements.plan.id, FREE_PLAN_ID);
});

test("the free month window is the UTC calendar month", () => {
  assert.equal(calendarPeriodKey(now), "2026-11");

  const lastMoment = new Date("2026-11-30T23:59:59.999Z");
  assert.equal(calendarPeriodKey(lastMoment), "2026-11");
  assert.equal(
    calendarPeriodKey(new Date("2026-12-01T00:00:00.000Z")),
    "2026-12",
  );

  const bounds = calendarPeriodBounds(now);
  assert.equal(bounds.start.toISOString(), "2026-11-01T00:00:00.000Z");
  assert.equal(bounds.end.toISOString(), "2026-12-01T00:00:00.000Z");
});

test("the catalog is the single definition the rest of the system consumes", () => {
  assert.deepEqual(
    subscriptionPlans.map((plan) => plan.id),
    ["free", "starter", "growth"],
  );
  assert.equal(planOrFree("nope").id, FREE_PLAN_ID);
  assert.equal(TRIAL_DAYS, 7);
  assert.equal(trialEndsAt(now).getTime() - now.getTime(), TRIAL_DAYS * dayMs);
  for (const plan of subscriptionPlans) {
    assert.ok(plan.limits.channels >= 1, plan.id);
    assert.ok(plan.limits.postsCreated > 0, plan.id);
    assert.ok(plan.limits.aiGenerations > 0, plan.id);
  }
});

test("an active subscription whose billing period has ended falls back to free on the current month", () => {
  const entitlements = resolveEntitlements(
    state({
      planId: "growth",
      status: "active",
      currentPeriodStart: new Date("2026-09-20T00:00:00.000Z"),
      currentPeriodEnd: new Date("2026-10-20T00:00:00.000Z"),
    }),
    now,
  );
  assert.equal(entitlements.source, "free");
  assert.equal(entitlements.plan.id, FREE_PLAN_ID);
  assert.equal(entitlements.periodKey, "2026-11");
});

test("an active subscription with only one period bound uses the current calendar month", () => {
  for (const bounds of [
    {
      currentPeriodStart: new Date("2026-11-20T00:00:00.000Z"),
      currentPeriodEnd: null,
    },
    {
      currentPeriodStart: null,
      currentPeriodEnd: new Date("2026-12-20T00:00:00.000Z"),
    },
  ]) {
    const entitlements = resolveEntitlements(state(bounds), now);
    assert.equal(entitlements.source, "plan");
    assert.equal(entitlements.periodKey, "2026-11");
  }
});

test("an optional feature's ceiling is its share of the plan, floored, never below zero", () => {
  // Growth's 500 at the default 20% is the 100 that refused the live workspace.
  assert.equal(resolveMeteredShareLimit(500, 0.2), 100);
  // The free plan's 10 leaves vision 2.
  assert.equal(resolveMeteredShareLimit(10, 0.2), 2);
  // An unlimited plan has no budget for a share to protect: its share of the
  // ceiling stays unlimited too, so vision never pauses on a free workspace.
  assert.equal(
    resolveMeteredShareLimit(UNLIMITED_PLAN_LIMIT, 0.2),
    UNLIMITED_PLAN_LIMIT,
  );
  // Floored, not rounded.
  assert.equal(resolveMeteredShareLimit(500, 0.333), 166);
  // A share of zero disables the feature; one of the whole plan leaves it all.
  assert.equal(resolveMeteredShareLimit(500, 0), 0);
  assert.equal(resolveMeteredShareLimit(500, 1), 500);
  // Out-of-range shares are clamped, as the meter always clamped them.
  assert.equal(resolveMeteredShareLimit(500, 1.5), 500);
  assert.equal(resolveMeteredShareLimit(500, -1), 0);
  // Without a share the ceiling is the plan's own limit.
  assert.equal(resolveMeteredShareLimit(500, undefined), 500);
  // A share that is not a number enforces nothing extra.
  assert.equal(resolveMeteredShareLimit(500, Number.NaN), 500);
});
