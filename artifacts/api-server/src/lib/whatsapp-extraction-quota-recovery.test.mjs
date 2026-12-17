import assert from "node:assert/strict";
import { mock, test } from "node:test";

const table = (name) =>
  new Proxy(
    { name },
    {
      get: (target, key) => (key === "name" ? target.name : (row) => row[key]),
    },
  );
const jobs = table("jobs"),
  subscriptions = table("subscriptions"),
  usage = table("usage");
const rows = { jobs: [], subscriptions: [], usage: [] };
const value = (item, row) => (typeof item === "function" ? item(row) : item);
class Select {
  constructor(projection) {
    this.projection = projection;
  }
  from(source) {
    this.name = source.name;
    return this;
  }
  where(predicate) {
    this.predicate = predicate;
    return this;
  }
  for() {
    return this;
  }
  orderBy(field) {
    this.ordering = field;
    return this;
  }
  limit(n) {
    let matched = rows[this.name].filter(this.predicate);
    if (this.ordering)
      matched = [...matched].sort((a, b) =>
        String(value(this.ordering, a)).localeCompare(
          String(value(this.ordering, b)),
        ),
      );
    let projected = this.projection
      ? matched.map((row) =>
          Object.fromEntries(
            Object.entries(this.projection).map(([key, field]) => [
              key,
              value(field, row),
            ]),
          ),
        )
      : matched;
    if (this.distinct)
      projected = [
        ...new Map(projected.map((row) => [JSON.stringify(row), row])).values(),
      ];
    return Promise.resolve(projected.slice(0, n));
  }
}
const database = {
  select: (projection) => new Select(projection),
  selectDistinct: (projection) =>
    Object.assign(new Select(projection), { distinct: true }),
  update: (source) => ({
    set: (changes) => ({
      where: (predicate) => {
        for (const row of rows[source.name].filter(predicate)) {
          const next = Object.fromEntries(
            Object.entries(changes).map(([key, v]) => [key, value(v, row)]),
          );
          Object.assign(row, next);
        }
        return Promise.resolve();
      },
    }),
  }),
  transaction: (fn) => fn(database),
};
const drizzle = await import("drizzle-orm");
mock.module("drizzle-orm", {
  namedExports: {
    ...drizzle,
    and:
      (...parts) =>
      (row) =>
        parts.filter(Boolean).every((p) => p(row)),
    or:
      (...parts) =>
      (row) =>
        parts.filter(Boolean).some((p) => p(row)),
    eq: (a, b) => (row) => value(a, row) === value(b, row),
    gt: (a, b) => (row) => value(a, row) > value(b, row),
    asc: (field) => field,
    sql: (parts, ...args) => {
      const template = parts.join("?");
      if (
        template.startsWith("case when") &&
        template.includes("PAUSED_AI_QUOTA")
      )
        return (row) =>
          args[0](row) === "PAUSED_AI_QUOTA" ? null : args[1](row);
      if (template.startsWith("case when") && template.includes(" like "))
        return (row) =>
          (args[0](row) ?? "").startsWith(args[1].slice(0, -1))
            ? null
            : args[2](row);
      if (template.includes(" like "))
        return (row) => (args[0](row) ?? "").startsWith(args[1].slice(0, -1));
      throw new Error(`unexpected sql: ${template}`);
    },
  },
});
mock.module("@workspace/db", {
  namedExports: {
    db: database,
    whatsappProductExtractionJobs: jobs,
    workspaceSubscriptions: subscriptions,
    workspaceSubscriptionUsage: usage,
  },
});
const {
  hasActiveExtractionQuotaPause,
  recoverExtractionQuotaPause,
  recoverStaleExtractionQuotaPauses,
} = await import("./whatsapp-extraction-quota-recovery.ts");
const now = new Date("2026-12-14T20:00:00Z"),
  later = new Date("2026-12-14T22:00:00Z");
function reset(planId = "free", used = 586) {
  rows.subscriptions = [
    {
      workspaceId: "ws",
      planId,
      status: "active",
      trialEndsAt: null,
      currentPeriodStart: null,
      currentPeriodEnd: null,
    },
  ];
  rows.usage = [
    { workspaceId: "ws", periodKey: "2026-12", aiGenerations: used },
  ];
  rows.jobs = [
    {
      id: "quota",
      workspaceId: "ws",
      status: "pending",
      reasonCode: "PAUSED_AI_QUOTA",
      lastError: "SUBSCRIPTION_LIMIT_REACHED:aiGenerations",
      nextRunAt: later,
    },
    {
      id: "other-error",
      workspaceId: "ws",
      status: "pending",
      reasonCode: "PAUSED_AI_QUOTA",
      lastError: "MODEL_FAILED",
      nextRunAt: later,
    },
    {
      id: "other-workspace",
      workspaceId: "other",
      status: "pending",
      reasonCode: "PAUSED_AI_QUOTA",
      nextRunAt: later,
    },
    {
      id: "media",
      workspaceId: "ws",
      status: "waiting_media",
      reasonCode: "WAITING_MEDIA",
      nextRunAt: later,
    },
    {
      id: "processing",
      workspaceId: "ws",
      status: "processing",
      reasonCode: "PAUSED_AI_QUOTA",
      nextRunAt: later,
    },
  ];
}
test("available quota wakes only future pending quota jobs, preserving other errors", async () => {
  reset();
  assert.equal(await hasActiveExtractionQuotaPause("ws", now), false);
  assert.equal(rows.jobs[0].nextRunAt, now);
  assert.equal(rows.jobs[0].reasonCode, null);
  assert.equal(rows.jobs[0].lastError, null);
  assert.equal(rows.jobs[1].lastError, "MODEL_FAILED");
  assert.equal(rows.jobs[1].nextRunAt, now);
  for (const job of rows.jobs.slice(2)) assert.equal(job.nextRunAt, later);
});
test("exhausted or unknown quota keeps the pause", async () => {
  reset("growth", 500);
  assert.equal(await hasActiveExtractionQuotaPause("ws", now), true);
  assert.equal(rows.jobs[0].nextRunAt, later);
  rows.subscriptions = [];
  assert.equal(await hasActiveExtractionQuotaPause("ws", now), true);
});
test("plan change recovery and a late denial are both rechecked", async () => {
  reset("growth", 500);
  assert.equal(
    await recoverExtractionQuotaPause(
      database,
      "ws",
      rows.subscriptions[0],
      now,
    ),
    false,
  );
  rows.subscriptions[0].planId = "free";
  assert.equal(
    await recoverExtractionQuotaPause(
      database,
      "ws",
      rows.subscriptions[0],
      now,
    ),
    true,
  );
  rows.jobs[0].nextRunAt = later;
  rows.jobs[0].reasonCode = "PAUSED_AI_QUOTA";
  rows.jobs[0].lastError = "SUBSCRIPTION_LIMIT_REACHED:aiGenerations";
  assert.equal(await hasActiveExtractionQuotaPause("ws", now), false);
  assert.equal(rows.jobs[0].nextRunAt, now);
});
test("missing usage in the new billing period allows recovery", async () => {
  reset("starter", 100);
  rows.subscriptions[0].currentPeriodStart = new Date("2026-12-14T00:00:00Z");
  rows.subscriptions[0].currentPeriodEnd = new Date("2027-01-14T00:00:00Z");
  assert.equal(await hasActiveExtractionQuotaPause("ws", now), false);
});
test("bounded recovery rotates across workspaces including those without a selected group", async () => {
  reset();
  rows.jobs = [];
  rows.subscriptions = [];
  rows.usage = [];
  for (let i = 0; i < 22; i++) {
    const workspaceId = `ws-${String(i).padStart(2, "0")}`;
    rows.subscriptions.push({
      workspaceId,
      planId: "free",
      status: "active",
      trialEndsAt: null,
      currentPeriodStart: null,
      currentPeriodEnd: null,
    });
    rows.jobs.push({
      id: workspaceId,
      workspaceId,
      status: "pending",
      reasonCode: "PAUSED_AI_QUOTA",
      lastError: "SUBSCRIPTION_LIMIT_REACHED:aiGenerations",
      nextRunAt: later,
    });
  }
  await recoverStaleExtractionQuotaPauses(now);
  assert.equal(rows.jobs.filter((row) => row.nextRunAt === now).length, 20);
  await recoverStaleExtractionQuotaPauses(new Date(now.getTime() + 30_000));
  assert.equal(rows.jobs.filter((row) => row.reasonCode === null).length, 20);
  await recoverStaleExtractionQuotaPauses(new Date(now.getTime() + 60_000));
  assert.equal(rows.jobs.filter((row) => row.reasonCode === null).length, 22);
});

test("quota recovery never wakes jobs backed off for transient 429/503 provider throttling", async () => {
  reset("pro", 10);
  rows.jobs = [
    {
      id: "throttled",
      workspaceId: "ws",
      status: "pending",
      reasonCode: "FAILED_MODEL_RESPONSE",
      lastError: "OPENAI_HTTP_429",
      nextRunAt: later,
    },
    {
      id: "sibling-deferred",
      workspaceId: "ws",
      status: "pending",
      reasonCode: null,
      lastError: "GEMINI_HTTP_503",
      nextRunAt: later,
    },
  ];
  assert.equal(await hasActiveExtractionQuotaPause("ws", now), false);
  assert.equal(rows.jobs[0].nextRunAt, later);
  assert.equal(rows.jobs[1].nextRunAt, later);
});
