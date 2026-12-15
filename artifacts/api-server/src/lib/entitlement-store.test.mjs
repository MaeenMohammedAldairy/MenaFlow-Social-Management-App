/**
 * `entitlement-store.ts` — the subscription row every metered call starts from.
 *
 * Two behaviours here are invisible until they are wrong, and both were wrong
 * before:
 *
 *  1. A workspace with no subscription row used to fail every AI call with a
 *     500. `ensureSubscription` now creates the free row and leaves a trace.
 *  2. An ended trial used to stay `trialing` forever while the resolver served
 *     free limits, so the owner console and every report disagreed with the app.
 *     The transition is persisted once, guarded by the old status.
 *
 * The database is the in-memory fake, so what is under test is the policy: which
 * row is created, which row is rewritten, and which is left alone.
 */

import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { installDrizzleMock, installFakeDb } from "./test-support/fake-db.mjs";

await installDrizzleMock();

const NOW = new Date("2026-12-15T12:00:00.000Z");
const workspaceId = "workspace-1";

/** A row as Drizzle would return it. */
function row(overrides = {}) {
  return {
    id: `subscription:${workspaceId}`,
    workspaceId,
    planId: "free",
    status: "active",
    trialEndsAt: null,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    paymentProvider: null,
    providerSubscriptionId: null,
    visionQuotaPausedUntil: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

const warnings = [];
const infos = [];
mock.module("./logger.ts", {
  namedExports: {
    logger: {
      info(entry) {
        infos.push(entry);
      },
      warn(entry) {
        warnings.push(entry);
      },
      error() {},
    },
  },
});

// Registered once, before the module under test is imported: `mock.module`
// only affects modules that resolve afterwards, so a fake installed inside a
// test would leave `entitlement-store.ts` bound to the real `@workspace/db`.
const db = installFakeDb({ workspaceSubscriptions: [] });
const { ensureSubscription, findSubscription, loadEntitlements } =
  await import("./entitlement-store.ts");
const { entitlementsForRow } = await import("./entitlements.ts");
const { FREE_PLAN_ID } = await import("./plan-catalog.ts");

/** Seed the table and clear what the previous test did. */
function seed(rows) {
  db.state.tables.workspaceSubscriptions = rows;
  db.state.log.length = 0;
  warnings.length = 0;
  infos.length = 0;
}

test("a workspace with no subscription row is given the free plan, with a trace", async () => {
  seed([]);

  const created = await ensureSubscription(workspaceId, NOW);
  assert.equal(created.planId, FREE_PLAN_ID);
  assert.equal(created.status, "active");
  assert.equal(created.id, `subscription:${workspaceId}`);
  assert.equal(created.workspaceId, workspaceId);

  // The row is really in the table, not just returned: the next caller reads it.
  assert.equal(db.state.tables.workspaceSubscriptions.length, 1);
  assert.equal(
    warnings.some((entry) => entry?.event === "subscription.self_healed"),
    true,
    "a row created for an existing workspace must be traceable",
  );
});

test("an existing row is returned as it is, without a second insert", async () => {
  const existing = row({ planId: "growth", status: "active" });
  seed([existing]);

  const found = await ensureSubscription(workspaceId, NOW);
  assert.equal(found.planId, "growth");
  assert.equal(db.state.tables.workspaceSubscriptions.length, 1);
  assert.deepEqual(warnings, []);
});

test("a trial that has ended is persisted as canceled exactly once", async () => {
  const expired = row({
    planId: "growth",
    status: "trialing",
    trialEndsAt: new Date(NOW.getTime() - 24 * 60 * 60 * 1000),
  });
  seed([expired]);

  const first = await ensureSubscription(workspaceId, NOW);
  assert.equal(first.status, "canceled");
  assert.equal(first.trialEndsAt.getTime(), expired.trialEndsAt.getTime());
  assert.equal(
    infos.some((entry) => entry?.event === "subscription.trial_expired"),
    true,
  );

  // The guard is the old status, so a second pass is a no-op: the transition is
  // written once, not on every metered call. Start from a clean log so the
  // assertion is about the second pass, not the first.
  db.state.log.length = 0;
  infos.length = 0;
  const second = await ensureSubscription(workspaceId, NOW);
  assert.equal(second.status, "canceled");
  assert.deepEqual(
    db.state.log.filter((entry) => entry.op === "update"),
    [],
    "an already-canceled row must not be rewritten",
  );
  assert.deepEqual(
    infos.filter((entry) => entry?.event === "subscription.trial_expired"),
    [],
    "the transition is logged once, not on every pass",
  );
});

test("a trial still running, and a non-trial row, are left untouched", async () => {
  const running = row({
    planId: "growth",
    status: "trialing",
    trialEndsAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
  });
  seed([running]);
  const served = await ensureSubscription(workspaceId, NOW);
  assert.equal(served.status, "trialing");
  assert.deepEqual(
    db.state.log.filter((entry) => entry.op === "update"),
    [],
    "a running trial must not be rewritten",
  );

  // A row whose status is not `trialing` is not a trial, however stale its
  // trialEndsAt looks: rewriting it would invent a transition that never
  // happened.
  const active = row({ status: "active", trialEndsAt: new Date(0) });
  seed([active]);
  const kept = await ensureSubscription(workspaceId, NOW);
  assert.equal(kept.status, "active");
});

test("findSubscription returns null when the workspace has no row", async () => {
  seed([]);
  assert.equal(await findSubscription(workspaceId), null);
});

test("loadEntitlements serves free limits for an ended trial, not the trial plan", async () => {
  // The whole reason the transition is persisted: the resolver would otherwise
  // keep serving growth limits to a trial that ended days ago.
  seed([
    row({
      planId: "growth",
      status: "canceled",
      trialEndsAt: new Date(NOW.getTime() - 24 * 60 * 60 * 1000),
    }),
  ]);
  const { entitlements, subscription } = await loadEntitlements(
    workspaceId,
    NOW,
  );
  assert.equal(subscription.status, "canceled");
  assert.equal(entitlements.plan.id, FREE_PLAN_ID);
  assert.equal(entitlements.source, "free");

  // And the resolver agrees with the store, so the two cannot drift apart.
  const resolved = entitlementsForRow(subscription, NOW);
  assert.equal(resolved.plan.id, entitlements.plan.id);
});
