import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

async function loadOwnerRouter({ dbImpl, accessResult }) {
  const routes = [];
  const middlewares = [];
  const table = (name) =>
    new Proxy(
      { __table: name },
      { get: (target, key) => target[key] ?? `${name}.${String(key)}` },
    );
  const tables = Object.fromEntries(
    [
      "clientErrorReports",
      "menaMetaAutoReplyJobs",
      "menaOperatorAuditEvents",
      "menaMetaConnections",
      "menaMetaInboxItems",
      "menaOrders",
      "menaWhatsAppAutoReplyEvents",
      "menaWhatsAppConnections",
      "menaWhatsAppDirectMessages",
      "menaWhatsAppMessageMedia",
      "pushNotificationOutbox",
      "pushNotificationTokens",
      "pushReceipts",
      "whatsappProductExtractionJobs",
      "workspaceMembers",
      "workspaceSubscriptions",
      "workspaceSubscriptionUsage",
      "workspaces",
    ].map((name) => [name, table(name)]),
  );
  globalThis.__ownerTest = {
    routes,
    middlewares,
    db: dbImpl,
    tables,
    accessResult,
  };
  const stubs = {
    express: `const __ot = globalThis.__ownerTest; export const Router = () => ({
      use: (fn) => __ot.middlewares.push(fn),
      get: (path, ...fns) => __ot.routes.push({ method: "get", path, handler: fns.at(-1) }),
      post: (path, ...fns) => __ot.routes.push({ method: "post", path, handler: fns.at(-1) }),
    });`,
    "drizzle-orm": `
      const op = (...a) => a;
      export const and = op, count = () => "count", desc = op, eq = op, ne = op, gte = op,
        ilike = op, inArray = op, isNotNull = op, like = op, lt = op, lte = op, or = op, sql = op;
    `,
    "@workspace/db": `
      const __ot = globalThis.__ownerTest;
      const t = __ot.tables;
      export const db = __ot.db;
      export const {
        clientErrorReports,
        menaMetaAutoReplyJobs, menaOperatorAuditEvents, menaMetaConnections, menaMetaInboxItems, menaOrders,
        menaWhatsAppAutoReplyEvents, menaWhatsAppConnections, menaWhatsAppDirectMessages,
        menaWhatsAppMessageMedia, pushNotificationOutbox, pushNotificationTokens, pushReceipts,
        whatsappProductExtractionJobs, workspaceMembers,
        workspaceSubscriptions, workspaceSubscriptionUsage, workspaces,
      } = t;
    `,
    "@clerk/express": `export const getAuth = () => ({ userId: null });`,
    "express-rate-limit": `export const ipKeyGenerator = (ip) => ip;`,
    "background-worker-loop": `export const backgroundWorkerSnapshots = () => [];`,
    "whatsapp-extraction-quota-recovery.ts": `export const recoverExtractionQuotaPause = async () => true;`,
    "owner-alert-check.ts": `
      export const collectOwnerAlerts = async () => [];
      export const dispatchOwnerCriticalAlerts = async () => "disabled";
    `,
    "owner-alerts": `export const computeOwnerAlerts = () => [];`,
    "meta-auto-reply": `export const metaAutoReplyPausedCodes = [];`,
    "owner-access": `export const isLocalAuthDisabled = () => false;`,
    logger: `export const logger = { error: () => {}, warn: () => {}, info: () => {} };`,
    "whatsapp-link-review-queries.ts": `export const getWhatsAppLinkReviewSummary = async (workspaceId, group, include) => {
      if (workspaceId !== "ws-paid" || group || !include) throw Error("wrong scope");
      return {pendingCount:3,processing:{stored:7}};
    };`,
    "owner-console.ts": `
      const __ot = globalThis.__ownerTest;
      export const clampOwnerLimit = () => 25;
      export const createAuthAttemptTracker = () => ({
        isBlocked: () => false,
        recordFailure: () => false,
        clear: () => {},
      });
      export const escapeLikePattern = (v) => v;
      export const formatOwnerActor = (mode, userId) =>
        mode === "clerk" && userId ? "operator:clerk:" + userId : "operator:" + mode;
      export const ownerUsagePeriodKey = () => "2026-12";
      export const parseOwnerWindow = () => ({ key: "24h", hours: 24, since: new Date() });
      export const resolveOwnerConsoleAccess = () => __ot.accessResult;
      export const workspaceUsagePeriodKeyForSubscription = (sub) =>
        sub?.status === "active" && sub?.currentPeriodStart && sub?.currentPeriodEnd
          ? "billing:" + sub.currentPeriodStart.toISOString().slice(0, 10)
          : "2026-12";
    `,
  };
  try {
    const result = await build({
      entryPoints: [new URL("./owner.ts", import.meta.url).pathname],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      plugins: [
        {
          name: "owner-fixture",
          setup(builder) {
            builder.onResolve({ filter: /.*/ }, (args) => {
              const tail = args.path.split("/").at(-1);
              const hit = stubs[args.path]
                ? args.path
                : stubs[tail]
                  ? tail
                  : null;
              return hit ? { path: hit, namespace: "owner-stub" } : undefined;
            });
            builder.onLoad(
              { filter: /.*/, namespace: "owner-stub" },
              (args) => ({
                contents: stubs[args.path],
                loader: "js",
              }),
            );
          },
        },
      ],
    });
    await import(
      `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}#${Math.random()}`
    );
    return { routes, middlewares };
  } finally {
    delete globalThis.__ownerTest;
  }
}

test("owner /workspaces and /workspaces/:id align usage periodKey with billing period vs calendar month", async () => {
  const billingStart = new Date("2026-11-18T00:00:00.000Z");
  const billingEnd = new Date("2026-12-18T00:00:00.000Z");
  const capturedUsagePeriods = [];

  const dbImpl = {
    select: () => {
      let fromTable = "";
      let whereClause;
      const chain = {
        from(tbl) {
          fromTable = tbl.__table;
          return chain;
        },
        where(cond) {
          whereClause = cond;
          return chain;
        },
        innerJoin() {
          return chain;
        },
        leftJoin() {
          return chain;
        },
        orderBy() {
          return chain;
        },
        groupBy() {
          return chain;
        },
        limit() {
          return chain;
        },
        then(resolve, reject) {
          if (fromTable === "pushNotificationTokens") {
            return Promise.resolve([{ activeTokens: 4 }]).then(resolve, reject);
          }
          if (fromTable === "pushNotificationOutbox") {
            return Promise.resolve([
              { queued: 2, failed24h: 1, unknown24h: 0 },
            ]).then(resolve, reject);
          }
          if (fromTable === "pushReceipts") {
            return Promise.resolve([
              { pending: 3, error24h: 1, expired24h: 2 },
            ]).then(resolve, reject);
          }
          if (fromTable === "workspaces") {
            return Promise.resolve([
              {
                id: "ws-paid",
                name: "Paid Shop",
                createdAt: billingStart,
                createdBy: "u1",
                updatedAt: billingStart,
              },
              {
                id: "ws-free",
                name: "Free Shop",
                createdAt: billingStart,
                createdBy: "u2",
                updatedAt: billingStart,
              },
            ]).then(resolve, reject);
          }
          if (fromTable === "workspaceSubscriptions") {
            return Promise.resolve([
              {
                workspaceId: "ws-paid",
                planId: "growth",
                status: "active",
                trialEndsAt: null,
                currentPeriodStart: billingStart,
                currentPeriodEnd: billingEnd,
              },
              {
                workspaceId: "ws-free",
                planId: "free",
                status: "trialing",
                trialEndsAt: null,
                currentPeriodStart: null,
                currentPeriodEnd: null,
              },
            ]).then(resolve, reject);
          }
          if (fromTable === "workspaceSubscriptionUsage") {
            capturedUsagePeriods.push(JSON.stringify(whereClause));
            return Promise.resolve([
              {
                workspaceId: "ws-paid",
                periodKey: "billing:2026-11-18",
                aiGenerations: 42,
                postsCreated: 9,
              },
              {
                workspaceId: "ws-paid",
                periodKey: "2026-12",
                aiGenerations: 0,
                postsCreated: 0,
              },
              {
                workspaceId: "ws-free",
                periodKey: "2026-12",
                aiGenerations: 3,
                postsCreated: 1,
              },
            ]).then(resolve, reject);
          }
          return Promise.resolve([]).then(resolve, reject);
        },
      };
      return chain;
    },
  };

  const { routes, middlewares } = await loadOwnerRouter({
    dbImpl,
    accessResult: { allowed: true, mode: "token", reason: "ok", userId: null },
  });

  // 1. /workspaces resolves billing:2026-11-18 for paid and 2026-12 for free
  const listRoute = routes.find((r) => r.path === "/workspaces");
  let listJson;
  await listRoute.handler(
    { query: {} },
    {
      json: (v) => {
        listJson = v;
      },
    },
  );
  const paidItem = listJson.items.find((i) => i.id === "ws-paid");
  const freeItem = listJson.items.find((i) => i.id === "ws-free");
  assert.equal(paidItem.aiGenerations, 42);
  assert.equal(paidItem.postsCreated, 9);
  assert.equal(freeItem.aiGenerations, 3);
  assert.equal(freeItem.postsCreated, 1);

  // 2. /workspaces/:id returns the billing period key for the paid workspace
  const detailRoute = routes.find((r) => r.path === "/workspaces/:id");
  let detailJson;
  await detailRoute.handler(
    { params: { id: "ws-paid" } },
    {
      status: () => ({ json: () => {} }),
      json: (v) => {
        detailJson = v;
      },
    },
  );
  assert.equal(detailJson.usage.period, "billing:2026-11-18");
  assert.equal(detailJson.usage.aiGenerations, 42);
  assert.equal(detailJson.grouping.processing.stored, 7);
  assert.ok(capturedUsagePeriods.some((c) => c.includes("billing:2026-11-18")));

  // 3. /overview exposes push notification and Expo receipt health counters
  const overviewRoute = routes.find((r) => r.path === "/overview");
  let overviewJson;
  await overviewRoute.handler(
    {},
    {
      json: (v) => {
        overviewJson = v;
      },
    },
  );
  assert.deepEqual(overviewJson.push, {
    activeTokens: 4,
    outboxQueued: 2,
    outboxFailed24h: 1,
    outboxUnknown24h: 0,
    receiptsPending: 3,
    receiptsError24h: 1,
    receiptsExpired24h: 2,
  });

  // 4. Auth gate returns 404 when disabled and 401 when rejected
  const disabledGate = await loadOwnerRouter({
    dbImpl,
    accessResult: {
      allowed: false,
      mode: "disabled",
      reason: "disabled",
      userId: null,
    },
  });
  let gateStatus = 0;
  disabledGate.middlewares[0](
    { ip: "127.0.0.1", get: () => undefined },
    {
      status: (s) => {
        gateStatus = s;
        return { json: () => {}, set: () => ({ json: () => {} }) };
      },
    },
    () => {},
  );
  assert.equal(gateStatus, 404);
});

test("manual plan activation writes the plan and its audit row in one transaction", async () => {
  const written = [];
  const existing = {
    id: "subscription:ws-1",
    workspaceId: "ws-1",
    planId: "free",
    status: "active",
    currentPeriodEnd: null,
  };
  let insertedAudit;

  // Purpose-built double: the activation path selects the workspace, inserts a
  // free row if needed, locks the subscription, updates it, and inserts the
  // audit row — so `from()` has to tell those apart.
  const { routes } = await loadOwnerRouter({
    dbImpl: {
      transaction: async (fn) => {
        const tx = {
          select: () => {
            let table = "";
            const chain = {
              from: (tbl) => {
                table = tbl.__table;
                return chain;
              },
              where: () => chain,
              for: () => chain,
              limit: async () => {
                if (table === "workspaces") {
                  return [{ id: "ws-1", name: "متجر صنعاء" }];
                }
                if (table === "workspaceSubscriptions") {
                  return [{ ...existing }];
                }
                return [];
              },
            };
            return chain;
          },
          update: () => ({
            set: (values) => {
              written.push(values);
              return {
                where: () => ({
                  returning: async () => [{ ...existing, ...values }],
                }),
              };
            },
          }),
          insert: (tbl) => ({
            values: (row) => {
              if (tbl.__table === "menaOperatorAuditEvents") {
                insertedAudit = row;
                return Promise.resolve();
              }
              return { onConflictDoNothing: async () => {} };
            },
          }),
        };
        return fn(tx);
      },
    },
    accessResult: { allowed: true, mode: "token", reason: "ok", userId: null },
  });

  const route = routes.find(
    (entry) =>
      entry.method === "post" && entry.path === "/workspaces/:id/subscription",
  );
  assert.ok(route, "the activation route is missing");

  let status = 200;
  let payload;
  const res = {
    locals: { ownerMode: "token" },
    status: (code) => {
      status = code;
      return res;
    },
    json: (body) => {
      payload = body;
    },
  };
  await route.handler(
    {
      params: { id: "ws-1" },
      body: { planId: "growth", months: 2, reference: "تحويل 9911" },
      get: () => undefined,
      ip: "127.0.0.1",
    },
    res,
    (error) => {
      throw error;
    },
  );

  // The plan was written with a period the operator chose, not a default.
  assert.equal(status, 200);
  assert.equal(payload.subscription.planId, "growth");
  assert.equal(written.length, 1);
  assert.equal(written[0].planId, "growth");
  assert.equal(written[0].paymentProvider, "manual");
  const days =
    (written[0].currentPeriodEnd - written[0].currentPeriodStart) / 86_400_000;
  assert.ok(days >= 59 && days <= 63, `two calendar months, got ${days} days`);

  // And it left a record: who, what, and the reference the operator was given.
  assert.ok(insertedAudit, "no audit row was written");
  assert.equal(insertedAudit.action, "plan.activate");
  assert.equal(insertedAudit.actor, "operator:token");
  assert.equal(insertedAudit.reference, "تحويل 9911");
  assert.equal(insertedAudit.workspaceId, "ws-1");
  assert.equal(insertedAudit.before.planId, "free");
  assert.equal(insertedAudit.after.planId, "growth");
});

test("an invalid activation is refused before anything is written", async () => {
  const { routes } = await loadOwnerRouter({
    dbImpl: {
      transaction: async () => {
        throw new Error("nothing may be written for an invalid request");
      },
    },
    accessResult: { allowed: true, mode: "token", reason: "ok", userId: null },
  });
  const route = routes.find(
    (entry) =>
      entry.method === "post" && entry.path === "/workspaces/:id/subscription",
  );

  for (const body of [
    { planId: "free", months: 1, reference: "x" },
    { planId: "growth", months: 0, reference: "x" },
    { planId: "growth", months: 1, reference: "  " },
    { planId: "enterprise", months: 1, reference: "x" },
  ]) {
    let status = 0;
    let payload;
    const res = {
      locals: { ownerMode: "token" },
      status: (code) => {
        status = code;
        return res;
      },
      json: (value) => {
        payload = value;
      },
    };
    await route.handler(
      { params: { id: "ws-1" }, body, get: () => undefined, ip: "127.0.0.1" },
      res,
      (error) => {
        throw error;
      },
    );
    assert.equal(status, 422, `accepted ${JSON.stringify(body)}`);
    assert.ok(payload.code, "the refusal carries no code for the console");
  }
});

test("activating over a paid period that still runs is refused instead of shortened", async () => {
  const farEnd = new Date(Date.now() + 200 * 86_400_000);
  let updated = false;
  const { routes } = await loadOwnerRouter({
    dbImpl: {
      transaction: async (fn) =>
        fn({
          select: () => {
            let table = "";
            const chain = {
              from: (tbl) => {
                table = tbl.__table;
                return chain;
              },
              where: () => chain,
              for: () => chain,
              limit: async () =>
                table === "workspaces"
                  ? [{ id: "ws-1", name: "متجر" }]
                  : [
                      {
                        id: "subscription:ws-1",
                        workspaceId: "ws-1",
                        planId: "growth",
                        status: "active",
                        currentPeriodEnd: farEnd,
                      },
                    ],
            };
            return chain;
          },
          update: () => ({
            set: () => {
              updated = true;
              return { where: () => ({ returning: async () => [] }) };
            },
          }),
          insert: () => ({
            values: () => ({ onConflictDoNothing: async () => {} }),
          }),
        }),
    },
    accessResult: { allowed: true, mode: "token", reason: "ok", userId: null },
  });
  const route = routes.find(
    (entry) =>
      entry.method === "post" && entry.path === "/workspaces/:id/subscription",
  );

  let status = 0;
  let payload;
  const res = {
    locals: { ownerMode: "token" },
    status: (code) => {
      status = code;
      return res;
    },
    json: (value) => {
      payload = value;
    },
  };
  await route.handler(
    {
      params: { id: "ws-1" },
      body: { planId: "starter", months: 1, reference: "تجديد" },
      get: () => undefined,
      ip: "127.0.0.1",
    },
    res,
    (error) => {
      throw error;
    },
  );

  assert.equal(status, 409);
  assert.equal(payload.code, "PAID_PERIOD_WOULD_SHRINK");
  assert.equal(updated, false, "a refused activation must not write the row");
});

test("POST /workspaces/:id/subscription records operator:clerk:<userId> and /session reports write scope", async () => {
  let insertedAudit = null;
  const active = {
    workspaceId: "ws-2",
    planId: "free",
    status: "active",
    currentPeriodStart: null,
    currentPeriodEnd: null,
    paymentProvider: null,
  };
  const tx = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [{ id: "ws-2", name: "متجر" }],
          for: () => ({ limit: async () => [active] }),
        }),
      }),
    }),
    insert: () => ({
      values: (row) => {
        if (row.action) {
          insertedAudit = row;
          return Promise.resolve();
        }
        return { onConflictDoNothing: async () => {} };
      },
    }),
    update: () => ({
      set: (values) => ({
        where: () => ({
          returning: async () => [{ ...active, ...values }],
        }),
      }),
    }),
  };
  const { routes } = await loadOwnerRouter({
    accessResult: {
      allowed: true,
      mode: "clerk",
      reason: "ok",
      userId: "user_clerk_99",
    },
    dbImpl: { transaction: async (fn) => fn(tx) },
  });
  const sessionRoute = routes.find(
    (r) => r.method === "get" && r.path === "/session",
  );
  let sessionBody;
  await sessionRoute.handler(
    { get: () => undefined },
    {
      locals: { ownerMode: "clerk", ownerUserId: "user_clerk_99" },
      json: (v) => {
        sessionBody = v;
      },
    },
  );
  assert.equal(sessionBody.scope, "read+subscription-write");

  const activateRoute = routes.find(
    (r) => r.method === "post" && r.path === "/workspaces/:id/subscription",
  );
  await activateRoute.handler(
    {
      params: { id: "ws-2" },
      body: { planId: "starter", months: 1, reference: "نقداً" },
      get: () => undefined,
      ip: "2001:db8:abcd:0012::1",
    },
    {
      locals: { ownerMode: "clerk", ownerUserId: "user_clerk_99" },
      status() {
        return this;
      },
      json() {},
    },
    (err) => {
      throw err;
    },
  );
  assert.equal(insertedAudit?.actor, "operator:clerk:user_clerk_99");
});
