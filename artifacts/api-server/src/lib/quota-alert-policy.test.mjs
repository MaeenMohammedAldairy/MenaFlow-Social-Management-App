import assert from "node:assert/strict";
import test from "node:test";

const { planQuotaExhaustedAlert, planQuotaApproaching } =
  await import("./quota-alert-policy.ts");

test("a spent plan is reported, with the plan's own numbers", () => {
  const decision = planQuotaExhaustedAlert({ used: 100, planLimit: 100 });
  assert.equal(decision.notify, true);
  assert.equal(decision.used, 100);
  // The plan limit, never the ceiling that refused.
  assert.equal(decision.limit, 100);
});

test("a share refusal is not an exhausted plan and is not reported", () => {
  // A free plan allows 10 generations; vision grouping may spend 20% of them,
  // so its ceiling refuses at 2. The merchant still has 8 for replies and
  // extraction, and must not be told his plan is spent — nor lose the period's
  // only quota alert to a limit he does not have.
  const decision = planQuotaExhaustedAlert({ used: 2, planLimit: 10 });
  assert.equal(decision.notify, false);
  assert.equal(decision.limit, 10);
});

test("usage past the plan is still reported", () => {
  // The counter is only incremented under the limit, but a plan downgrade can
  // leave usage above the new ceiling; that is exhausted too.
  assert.equal(
    planQuotaExhaustedAlert({ used: 120, planLimit: 100 }).notify,
    true,
  );
});

test("numbers that are not numbers cannot decide an alert", () => {
  assert.equal(
    planQuotaExhaustedAlert({ used: NaN, planLimit: 10 }).notify,
    false,
  );
  assert.equal(
    planQuotaExhaustedAlert({ used: 10, planLimit: NaN }).notify,
    false,
  );
});

test("near quota warns at 80%, but not on exhaustion or invalid data", () => {
  assert.equal(planQuotaApproaching(7, 10), false);
  assert.equal(planQuotaApproaching(8, 10), true);
  assert.equal(planQuotaApproaching(10, 10), false);
  assert.equal(planQuotaApproaching(0, 0), false);
  assert.equal(planQuotaApproaching(NaN, 10), false);
});
