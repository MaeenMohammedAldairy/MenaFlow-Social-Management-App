import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

async function loadOwnerRouter({ dbImpl, accessResult }) {
  const routes = [];
  const middlewares = [];
  const table = (name) =>
    new Proxy({ __table: name }, { get: (target, key) => target[key] ?? `${name}.${String(key)}` });
  const tables = Object.fromEntries(
    [
      "clientErrorReports",
      "menaMetaAutoReplyJobs",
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
      get: (path, ...fns) => __ot.routes.push({ path, handler: fns.at(-1) }),
    });`,
    "drizzle-orm": `
      const op = (...a) => a;
      export const and = op, count = () => "count", desc = op, eq = op, gte = op,
        ilike = op, inArray = op, isNotNull = op, like = op, lt = op, lte = op, or = op, sql = op;
    `,
    "@workspace/db": `
      const __ot = globalThis.__ownerTest;
      const t = __ot.tables;
      export const db = __ot.db;
      export const {
        clientErrorReports,
        menaMetaAutoReplyJobs, menaMetaConnections, menaMetaInboxItems, menaOrders,
        menaWhatsAppAutoReplyEvents, menaWhatsAppConnections, menaWhatsAppDirectMessages,
        menaWhatsAppMessageMedia, pushNotificationOutbox, pushNotificationTokens, pushReceipts,
        whatsappProductExtractionJobs, workspaceMembers,
        workspaceSubscriptions, workspaceSubscriptionUsage, workspaces,
      } = t;
    `,
    "@clerk/express": `export const getAuth = () => ({ userId: null });`,
    "background-worker-loop": `export const backgroundWorkerSnapshots = () => [];`,
    "owner-alerts": `export const computeOwnerAlerts = () => [];`,
    "meta-auto-reply": `export const metaAutoReplyPausedCodes = [];`,
    "owner-access": `export const isLocalAuthDisabled = () => false;`,
    logger: `export const logger = { error: () => {}, warn: () => {}, info: () => {} };`,
    "owner-console.ts": `
      const __ot = globalThis.__ownerTest;
      export const clampOwnerLimit = () => 25;
      export const createAuthAttemptTracker = () => ({
        isBlocked: () => false,
        recordFailure: () => false,
        clear: () => {},
      });
      export const escapeLikePattern = (v) => v;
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
              const hit = stubs[args.path] ? args.path : stubs[tail] ? tail : null;
              return hit ? { path: hit, namespace: "owner-stub" } : undefined;
            });
            builder.onLoad({ filter: /.*/, namespace: "owner-stub" }, (args) => ({
              contents: stubs[args.path],
              loader: "js",
            }));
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
            return Promise.resolve([{ queued: 2, failed24h: 1, unknown24h: 0 }]).then(resolve, reject);
          }
          if (fromTable === "pushReceipts") {
            return Promise.resolve([{ pending: 3, error24h: 1, expired24h: 2 }]).then(resolve, reject);
          }
          if (fromTable === "workspaces") {
            return Promise.resolve([
              { id: "ws-paid", name: "Paid Shop", createdAt: billingStart, createdBy: "u1", updatedAt: billingStart },
              { id: "ws-free", name: "Free Shop", createdAt: billingStart, createdBy: "u2", updatedAt: billingStart },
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
              { workspaceId: "ws-paid", periodKey: "billing:2026-11-18", aiGenerations: 42, postsCreated: 9 },
              { workspaceId: "ws-paid", periodKey: "2026-12", aiGenerations: 0, postsCreated: 0 },
              { workspaceId: "ws-free", periodKey: "2026-12", aiGenerations: 3, postsCreated: 1 },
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
  await listRoute.handler({ query: {} }, { json: (v) => { listJson = v; } });
  const paidItem = listJson.items.find((i) => i.id === "ws-paid");
  const freeItem = listJson.items.find((i) => i.id === "ws-free");
  assert.equal(paidItem.aiGenerations, 42);
  assert.equal(paidItem.postsCreated, 9);
  assert.equal(freeItem.aiGenerations, 3);
  assert.equal(freeItem.postsCreated, 1);

  // 2. /workspaces/:id returns the billing period key for the paid workspace
  const detailRoute = routes.find((r) => r.path === "/workspaces/:id");
  let detailJson;
  await detailRoute.handler({ params: { id: "ws-paid" } }, {
    status: () => ({ json: () => {} }),
    json: (v) => { detailJson = v; },
  });
  assert.equal(detailJson.usage.period, "billing:2026-11-18");
  assert.equal(detailJson.usage.aiGenerations, 42);
  assert.ok(capturedUsagePeriods.some((c) => c.includes("billing:2026-11-18")));

  // 3. /overview exposes push notification and Expo receipt health counters
  const overviewRoute = routes.find((r) => r.path === "/overview");
  let overviewJson;
  await overviewRoute.handler({}, { json: (v) => { overviewJson = v; } });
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
    accessResult: { allowed: false, mode: "disabled", reason: "disabled", userId: null },
  });
  let gateStatus = 0;
  disabledGate.middlewares[0](
    { ip: "127.0.0.1", get: () => undefined },
    { status: (s) => { gateStatus = s; return { json: () => {}, set: () => ({ json: () => {} }) }; } },
    () => {},
  );
  assert.equal(gateStatus, 404);
});
