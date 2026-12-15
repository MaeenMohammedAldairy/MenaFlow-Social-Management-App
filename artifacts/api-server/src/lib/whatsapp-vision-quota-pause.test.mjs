/**
 * The durable pause, and the counter read that precedes the meter.
 *
 * The pass must reach the same verdict from the counters that the meter
 * reaches under its lock — same plan, same period, same ceiling — or the
 * pre-check would either pause a workspace with room left, or ask the meter
 * for one without. These tests pin the three: the period is the plan's own
 * (a billing period for an active subscription, the calendar month otherwise),
 * the plan is the one the row resolves to (trial, paid, free), and the ceiling
 * is the share of that plan's limit.
 */

import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { UNLIMITED_PLAN_LIMIT } from "./plan-catalog.ts";

const rows = { subscriptions: [], usage: [] };
const updates = [];

const table = (name) =>
  new Proxy(
    { __table: name },
    {
      get: (target, field) =>
        field === "__table" ? target.__table : (row) => row[field],
    },
  );
const workspaceSubscriptions = table("subscriptions");
const workspaceSubscriptionUsage = table("usage");

class Query {
  constructor(projection) {
    this.projection = projection;
  }
  from(source) {
    this.table = source.__table;
    return this;
  }
  where(predicate) {
    this.predicate = predicate;
    return this;
  }
  limit(max) {
    this.max = max;
    return this;
  }
  then(resolve, reject) {
    let selected = (rows[this.table] ?? []).filter((row) =>
      this.predicate ? this.predicate(row) : true,
    );
    if (this.projection) {
      selected = selected.map((row) =>
        Object.fromEntries(
          Object.entries(this.projection).map(([key, field]) => [
            key,
            typeof field === "function" ? field(row) : field,
          ]),
        ),
      );
    }
    return Promise.resolve(selected.slice(0, this.max ?? selected.length)).then(
      resolve,
      reject,
    );
  }
}

const drizzle = await import("drizzle-orm");
const value = (field, row) =>
  typeof field === "function" ? field(row) : field;
mock.module("drizzle-orm", {
  namedExports: {
    ...drizzle,
    and:
      (...items) =>
      (row) =>
        items.filter(Boolean).every((predicate) => predicate(row)),
    eq: (left, right) => (row) => value(left, row) === value(right, row),
  },
});
mock.module("@workspace/db", {
  namedExports: {
    db: {
      select: (projection) => new Query(projection),
      update: (source) => ({
        set: (values) => ({
          where: async () => {
            updates.push({ table: source.__table, values });
          },
        }),
      }),
    },
    workspaceSubscriptions,
    workspaceSubscriptionUsage,
  },
});

const {
  readVisionGroupingQuotaHeadroom,
  readVisionGroupingQuotaState,
  writeVisionGroupingQuotaPause,
} = await import("./whatsapp-vision-quota-pause.ts");

const now = new Date("2026-12-08T21:00:00.000Z");
const workspaceId = "workspace-1";
const hourMs = 60 * 60 * 1000;

function subscription(overrides = {}) {
  return {
    workspaceId,
    planId: "growth",
    status: "active",
    trialEndsAt: null,
    currentPeriodStart: new Date("2026-12-01T00:00:00.000Z"),
    currentPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
    visionQuotaPausedUntil: null,
    ...overrides,
  };
}

test("the headroom is the usage of the plan's own period against vision's share of it", async () => {
  rows.subscriptions = [subscription()];
  // Two rows for the workspace: the billing period's, which an active
  // subscription resolves to, and the calendar month's.
  rows.usage = [
    {
      workspaceId,
      periodKey: "billing:2026-12-01",
      aiGenerations: 210,
      aiVisionGrouping: 12,
    },
    {
      workspaceId,
      periodKey: "2026-12",
      aiGenerations: 7,
      aiVisionGrouping: 3,
    },
  ];

  const quotaState = await readVisionGroupingQuotaState(workspaceId, 0.2, now);
  assert.equal(quotaState.pausedUntil, null);
  assert.deepEqual(quotaState.headroom, { used: 12, shareLimit: 100 });
  assert.deepEqual(
    await readVisionGroupingQuotaHeadroom(workspaceId, 0.2, now),
    {
      used: 12,
      shareLimit: 100,
    },
  );
});

test("a trial reads the calendar month against the trial plan", async () => {
  rows.subscriptions = [
    subscription({
      planId: "free",
      status: "trialing",
      trialEndsAt: new Date(now.getTime() + 2 * 24 * hourMs),
    }),
  ];
  rows.usage = [
    {
      workspaceId,
      periodKey: "billing:2026-12-01",
      aiGenerations: 210,
      aiVisionGrouping: 12,
    },
    {
      workspaceId,
      periodKey: "2026-12",
      aiGenerations: 7,
      aiVisionGrouping: 3,
    },
  ];

  assert.deepEqual(
    await readVisionGroupingQuotaHeadroom(workspaceId, 0.2, now),
    {
      used: 3,
      // The trial plan is growth, whatever the row says.
      shareLimit: 100,
    },
  );
});

test("a canceled subscription has the free plan's share, however it was paid", async () => {
  rows.subscriptions = [subscription({ status: "canceled" })];
  rows.usage = [
    {
      workspaceId,
      periodKey: "2026-12",
      aiGenerations: 7,
      aiVisionGrouping: 3,
    },
  ];

  assert.deepEqual(
    await readVisionGroupingQuotaHeadroom(workspaceId, 0.2, now),
    {
      used: 3,
      // The free plan is unlimited, so its share of the ceiling is unlimited
      // too: 3 spent cannot approach it, and vision never pauses on free.
      shareLimit: UNLIMITED_PLAN_LIMIT,
    },
  );
});

test("the share is the ceiling, floored and never below zero; without one, the plan", async () => {
  rows.subscriptions = [subscription()];
  rows.usage = [];

  assert.equal(
    (await readVisionGroupingQuotaHeadroom(workspaceId, 0, now)).shareLimit,
    0,
  );
  assert.equal(
    (await readVisionGroupingQuotaHeadroom(workspaceId, 0.333, now)).shareLimit,
    166,
  );
  assert.equal(
    (await readVisionGroupingQuotaHeadroom(workspaceId, 1, now)).shareLimit,
    500,
  );
  // Nothing spent yet is a reading of zero, not a failure to read.
  assert.deepEqual(
    await readVisionGroupingQuotaHeadroom(workspaceId, 0.2, now),
    {
      used: 0,
      shareLimit: 100,
    },
  );
});

test("no subscription row yet is not a reading: the meter creates it", async () => {
  rows.subscriptions = [];

  assert.equal(
    await readVisionGroupingQuotaHeadroom(workspaceId, 0.2, now),
    null,
  );
  assert.deepEqual(await readVisionGroupingQuotaState(workspaceId, 0.2, now), {
    pausedUntil: null,
    headroom: null,
  });
});

test("a stored pause counts until it is in the past", async () => {
  const later = new Date(now.getTime() + hourMs);
  rows.subscriptions = [subscription({ visionQuotaPausedUntil: later })];
  rows.usage = [
    { workspaceId, periodKey: "billing:2026-12-01", aiGenerations: 137 },
  ];
  const legacy = await readVisionGroupingQuotaState(workspaceId, 0.2, now);
  assert.equal(legacy.pausedUntil, null);
  assert.deepEqual(legacy.headroom, { used: 0, shareLimit: 100 });
  rows.usage[0].aiVisionGrouping = 100;
  assert.equal(
    (await readVisionGroupingQuotaState(workspaceId, 0.2, now)).pausedUntil,
    later,
  );
  rows.subscriptions = [
    subscription({ visionQuotaPausedUntil: new Date(now.getTime() - 1_000) }),
  ];
  assert.equal(
    (await readVisionGroupingQuotaState(workspaceId, 0.2, now)).pausedUntil,
    null,
  );
});

test("the pause is written next to the subscription it belongs to", async () => {
  updates.length = 0;
  const until = new Date(now.getTime() + 6 * hourMs);

  await writeVisionGroupingQuotaPause(workspaceId, until);

  assert.equal(updates.length, 1);
  assert.equal(updates[0].table, "subscriptions");
  assert.equal(updates[0].values.visionQuotaPausedUntil, until);
  assert.ok(updates[0].values.updatedAt instanceof Date);
});

test("a spent overall plan still blocks vision even without a single vision call", async () => {
  rows.subscriptions = [subscription()];
  rows.usage = [
    {
      workspaceId,
      periodKey: "billing:2026-12-01",
      aiGenerations: 500,
      aiVisionGrouping: 0,
    },
  ];
  assert.deepEqual(
    await readVisionGroupingQuotaHeadroom(workspaceId, 0.2, now),
    { used: 500, shareLimit: 500 },
  );
});

test("the daily vision ceiling preflights the same UTC day without reducing plan headroom tomorrow", async () => {
  const before = process.env.AI_VISION_GROUPING_DAILY_CALLS;
  try {
    process.env.AI_VISION_GROUPING_DAILY_CALLS = "2";
    rows.subscriptions = [subscription()];
    rows.usage = [
      {
        workspaceId,
        periodKey: "vision-day:2026-12-08",
        aiGenerations: 2,
        aiVisionGrouping: 2,
      },
    ];
    assert.deepEqual(
      await readVisionGroupingQuotaHeadroom(workspaceId, 0.2, now),
      { used: 2, shareLimit: 2 },
    );
    assert.deepEqual(
      await readVisionGroupingQuotaHeadroom(
        workspaceId,
        0.2,
        new Date("2026-12-09T00:00:00Z"),
      ),
      { used: 0, shareLimit: 100 },
    );
  } finally {
    if (before === undefined) delete process.env.AI_VISION_GROUPING_DAILY_CALLS;
    else process.env.AI_VISION_GROUPING_DAILY_CALLS = before;
  }
});
