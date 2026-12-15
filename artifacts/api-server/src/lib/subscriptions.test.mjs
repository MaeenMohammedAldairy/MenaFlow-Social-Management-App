import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

async function loadSubscriptions({
  subscriptionRow,
  updateReturning,
  selectUsage,
  channels,
  notifyCalls,
}) {
  const table = (name) =>
    new Proxy(
      { __table: name },
      { get: (target, key) => target[key] ?? `${name}.${String(key)}` },
    );
  const tables = Object.fromEntries(
    [
      "menaMetaConnections",
      "menaWhatsAppConnections",
      "workspaceSubscriptionUsage",
      "workspaceSubscriptions",
    ].map((name) => [name, table(name)]),
  );

  const dbOps = {
    updateSets: [],
    transaction: async (fn) =>
      fn({
        select: () => {
          let tbl = "";
          const chain = {
            from: (t) => {
              tbl = t.__table;
              return chain;
            },
            where: () => chain,
            for: () => chain,
            limit: () => chain,
            then: (resolve) =>
              resolve(
                tbl === "workspaceSubscriptions"
                  ? [subscriptionRow]
                  : [selectUsage ?? { aiGenerations: 10, postsCreated: 5 }],
              ),
          };
          return chain;
        },
        insert: () => ({
          values: () => ({ onConflictDoNothing: async () => undefined }),
        }),
        update: () => ({
          set: (values) => {
            dbOps.updateSets.push(values);
            return {
              where: () => ({ returning: async () => updateReturning }),
            };
          },
        }),
      }),
    select: () => {
      let tbl = "";
      const chain = {
        from: (t) => {
          tbl = t.__table;
          return chain;
        },
        where: () => chain,
        limit: () => chain,
        then: (resolve) => {
          if (tbl === "menaMetaConnections") {
            return resolve([channels?.meta ?? {}]);
          }
          if (tbl === "menaWhatsAppConnections") {
            return resolve(channels?.whatsapp ? [{ workspaceId: "ws1" }] : []);
          }
          return resolve([]);
        },
      };
      return chain;
    },
    update: () => ({
      set: (values) => {
        dbOps.updateSets.push(values);
        return { where: async () => undefined };
      },
    }),
  };

  globalThis.__subsTest = {
    db: dbOps,
    tables,
    notifyQuotaExhausted: async (p) => {
      notifyCalls.push(p);
    },
  };
  const stubs = {
    logger: `export const logger = { warn() {} };`,
    "drizzle-orm": `export const and=(...a)=>a, eq=(...a)=>a, gt=(...a)=>a, lt=(...a)=>a, sql=(s,...v)=>({s,v});`,
    "@workspace/db": `
      const f = globalThis.__subsTest;
      export const db = f.db;
      export const { menaMetaConnections, menaWhatsAppConnections, workspaceSubscriptionUsage, workspaceSubscriptions } = f.tables;
    `,
    "entitlement-store": `const __st = globalThis.__subsTest; export const ensureSubscription = async () => __st.subRow;`,
    "push-notifications": `const __st = globalThis.__subsTest; export const notifyQuotaExhausted = (...a) => __st.notifyQuotaExhausted(...a); export const notifySubscriptionWarning = async () => {};`,
    "plan-catalog.ts": `
      export const FREE_PLAN_ID = "free";
      export const TRIAL_PLAN_ID = "growth";
      export const subscriptionPlans = [{ id: "free", name: "مجانية", limits: { postsCreated: 5, aiGenerations: 10, channels: 1 } }, { id: "growth", name: "النمو", limits: { postsCreated: 100, aiGenerations: 200, channels: 3 } }];
      export const planOrFree = (id) => subscriptionPlans.find((p) => p.id === id) ?? subscriptionPlans[0];
      export const paymentsEnabled = () => false;
    `,
    "entitlements.ts": `
      export const aiUsageBreakdown = () => ({});
      export const resolveVisionGroupingMaxQuotaShare = () => 0.5;
      export const visionDailyBudget = () => null;
      export const calendarPeriodKey = () => "2026-12";
      export const trialHasExpired = () => false;
      export const entitlementsForRow = (row) => ({
        plan: { id: row.planId, limits: { postsCreated: 5, aiGenerations: 10, channels: row.planId === "free" ? 1 : 3 } },
        periodKey: "2026-12",
        source: "free",
        periodStart: null,
        periodEnd: null,
      });
      export const resolveEntitlements = (row) => ({
        plan: { id: row.planId, limits: { postsCreated: 5, aiGenerations: 10, channels: 1 } },
        periodKey: "2026-12",
      });
      // The pure arithmetic the meter shares with the vision pre-check; the real
      // one, so the bundled meter computes the same ceiling it does in production.
      export const resolveMeteredShareLimit = (planLimit, maxShare) =>
        maxShare !== undefined && Number.isFinite(maxShare) && Number.isFinite(planLimit) && planLimit > 0
          ? Math.max(0, Math.floor(planLimit * Math.max(0, Math.min(1, maxShare))))
          : planLimit;
    `,
  };
  globalThis.__subsTest.subRow = subscriptionRow;
  try {
    const result = await build({
      entryPoints: [new URL("./subscriptions.ts", import.meta.url).pathname],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      plugins: [
        {
          name: "subs-fixture",
          setup(builder) {
            builder.onResolve({ filter: /.*/ }, (args) => {
              const tail = args.path.split("/").at(-1);
              const bareTail = tail?.replace(/\.ts$/, "");
              const hit = stubs[args.path]
                ? args.path
                : stubs[tail]
                  ? tail
                  : stubs[bareTail]
                    ? bareTail
                    : null;
              return hit ? { path: hit, namespace: "subs-stub" } : undefined;
            });
            builder.onLoad(
              { filter: /.*/, namespace: "subs-stub" },
              (args) => ({
                contents: stubs[args.path],
                loader: "js",
              }),
            );
          },
        },
      ],
    });
    const mod = await import(
      `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}#${Math.random()}`
    );
    return { mod, dbOps };
  } finally {
    delete globalThis.__subsTest;
  }
}

test("consumeSubscriptionUsage grants under limit, notifies when exhausted, and releaseSubscriptionUsage decrements", async () => {
  const freeSub = {
    planId: "free",
    status: "active",
    trialEndsAt: null,
    currentPeriodStart: null,
    currentPeriodEnd: null,
  };

  // Allowed path
  const allowedNotify = [];
  const allowed = await loadSubscriptions({
    subscriptionRow: freeSub,
    updateReturning: [{ used: 4 }],
    notifyCalls: allowedNotify,
  });
  const grant = await allowed.mod.consumeSubscriptionUsage(
    "ws1",
    "aiGenerations",
    {
      purpose: "vision_grouping",
    },
  );
  assert.deepEqual(grant, {
    allowed: true,
    used: 4,
    limit: 10,
    planLimit: 10,
    periodKey: "2026-12",
  });
  assert.equal(allowedNotify.length, 0);

  // A share refusal is not a spent plan: 5 of vision's 5 is refused, but the
  // plan still has 4 left, so the merchant is not told his quota is exhausted —
  // and the period's one `aiGenerations` alert is kept for the real exhaustion.
  const shareNotify = [];
  const shareDenied = await loadSubscriptions({
    subscriptionRow: freeSub,
    updateReturning: [],
    selectUsage: { aiGenerations: 6, aiVisionGrouping: 5, postsCreated: 0 },
    notifyCalls: shareNotify,
  });
  const shareOutcome = await shareDenied.mod.consumeSubscriptionUsage(
    "ws1",
    "aiGenerations",
    { purpose: "vision_grouping" },
  );
  assert.deepEqual(shareOutcome, {
    allowed: false,
    used: 5,
    limit: 5,
    planLimit: 10,
    periodKey: "2026-12",
  });
  assert.equal(shareNotify.length, 0);

  // Exhausted path notifies post-transaction
  const deniedNotify = [];
  const denied = await loadSubscriptions({
    subscriptionRow: freeSub,
    updateReturning: [],
    selectUsage: { aiGenerations: 10, postsCreated: 0 },
    notifyCalls: deniedNotify,
  });
  const outcome = await denied.mod.consumeSubscriptionUsage(
    "ws1",
    "aiGenerations",
  );
  assert.deepEqual(outcome, {
    allowed: false,
    used: 10,
    limit: 10,
    planLimit: 10,
    periodKey: "2026-12",
  });
  assert.equal(deniedNotify.length, 1);

  // Release decrements usage and channel gating checks limits
  await allowed.mod.releaseSubscriptionUsage("ws1", "postsCreated", "2026-12");
  assert.equal(allowed.dbOps.updateSets.length, 2);

  const channelCheck = await loadSubscriptions({
    subscriptionRow: freeSub,
    updateReturning: [],
    channels: {
      meta: { pageId: "p1", instagramUserId: null },
      whatsapp: false,
    },
    notifyCalls: [],
  });
  assert.deepEqual(
    await channelCheck.mod.canConnectChannel("ws1", "facebook"),
    {
      allowed: true,
      used: 1,
      limit: 1,
    },
  );
  assert.deepEqual(
    await channelCheck.mod.canConnectChannel("ws1", "whatsapp"),
    {
      allowed: false,
      used: 1,
      limit: 1,
    },
  );
});
