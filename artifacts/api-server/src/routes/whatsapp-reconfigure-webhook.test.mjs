import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const routeEntry = path.join(here, "whatsapp-sync.ts");
const selfHealEntry = path.join(
  here,
  "..",
  "lib",
  "whatsapp-webhook-self-heal.ts",
);

let bundleSeq = 0;

async function loadWhatsAppSyncRouter() {
  const routes = [];
  const state = {
    userId: "user-merchant",
    role: "owner",
    operatorAllowed: false,
    connection: {
      instanceName: "menaflow-ws1",
      phoneNumber: "+967777187184",
    },
    sweepCalls: [],
    repairCalls: [],
    sweepResult: {
      attempted: true,
      deleted: 0,
      failed: 0,
      skipped: 3,
      outcomes: [
        {
          instanceName: "menaflow-ws1",
          phoneNumber: "967777187184",
          connectionStatus: "open",
          action: "skipped",
          reason: "KEEP_ACTIVE_INSTANCE",
        },
        {
          instanceName: "menaflow-other-tenant",
          phoneNumber: "967700000000",
          connectionStatus: "open",
          action: "skipped",
          reason: "CLAIMED_BY_WORKSPACE",
        },
        {
          instanceName: "menaflow-other-phone",
          phoneNumber: "967711111111",
          connectionStatus: "open",
          action: "skipped",
          reason: "PHONE_NUMBER_MISMATCH",
        },
      ],
    },
    repairResult: {
      repairStartedAt: new Date("2026-12-15T00:00:00.000Z"),
      deletedInstanceNames: [],
      reconfiguredInstanceNames: ["menaflow-ws1"],
      sweep: null,
      configurationCode: null,
      reconfigureFailures: [],
    },
  };
  globalThis.__waReconfigureTest = { routes, state };

  const stubs = {
    express: `
      const s = globalThis.__waReconfigureTest;
      export const Router = () => ({
        get: (p, ...h) => s.routes.push({ method: "GET", path: p, handlers: h }),
        post: (p, ...h) => s.routes.push({ method: "POST", path: p, handlers: h }),
        put: (p, ...h) => s.routes.push({ method: "PUT", path: p, handlers: h }),
        patch: (p, ...h) => s.routes.push({ method: "PATCH", path: p, handlers: h }),
        delete: (p, ...h) => s.routes.push({ method: "DELETE", path: p, handlers: h }),
      });
    `,
    "drizzle-orm": `
      export const and = (...a) => a;
      export const eq = (a, b) => [a, b];
      export const inArray = (a, b) => [a, b];
      export const ne = (a, b) => [a, b];
      export const or = (...a) => a;
      export const sql = (strings, ...vals) => ({ strings, vals });
    `,
    "@clerk/express": `
      export const getAuth = () => ({ userId: globalThis.__waReconfigureTest.state.userId });
    `,
    "@workspace/db": `
      const chain = () => {
        const c = {
          from: () => c,
          where: () => c,
          limit: async () => {
            const row = globalThis.__waReconfigureTest.state.connection;
            return row ? [row] : [];
          },
        };
        return c;
      };
      export const db = { select: () => chain() };
      export const menaWhatsAppConnections = { instanceName: "instance_name", phoneNumber: "phone_number", workspaceId: "workspace_id" };
      export const menaWhatsAppGroups = {};
      export const menaWhatsAppGroupJids = {};
      export const menaWhatsAppGroupSelections = {};
      export const menaWhatsAppMessages = {};
      export const menaWhatsAppSyncStates = {};
      export const posts = {};
      export const productExtractionSources = {};
    `,
    "../lib/owner-access": `
      export const isLocalAuthDisabled = () => false;
      export const requireOwnerId = () => globalThis.__waReconfigureTest.state.userId;
    `,
    "../lib/owner-console.ts": `
      export const resolveOwnerConsoleAccess = () => ({
        allowed: globalThis.__waReconfigureTest.state.operatorAllowed,
        mode: "clerk",
        reason: globalThis.__waReconfigureTest.state.operatorAllowed ? "ok" : "rejected",
        userId: globalThis.__waReconfigureTest.state.userId,
      });
    `,
    "../lib/workspace-context": `
      export const requireWorkspace = (_req, _res, next) => next();
      export const requestWorkspaceContext = () => ({
        workspaceId: "ws-1",
        userId: globalThis.__waReconfigureTest.state.userId,
        role: globalThis.__waReconfigureTest.state.role,
      });
      export const requestWorkspaceId = () => "ws-1";
    `,
    "../lib/whatsapp-evolution": `
      export class EvolutionApiError extends Error {
        constructor(statusCode, message) {
          super(message);
          this.statusCode = statusCode;
        }
      }
      export const verifyWhatsAppWebhookSecret = () => true;
      export const whatsappWebhookUrl = () => "https://api.example.com/api/social/whatsapp/webhook";
    `,
    "../lib/whatsapp-orphan-instance-sweep": `
      export const sweepOrphanWhatsAppInstances = async (input) => {
        const s = globalThis.__waReconfigureTest.state;
        s.sweepCalls.push(input);
        return s.sweepResult;
      };
    `,
    "../lib/whatsapp-webhook-self-heal": `
      export const orphanCleanupFromSweep = (sweep) => ({
        attempted: sweep?.attempted ?? false,
        deleted: sweep?.deleted ?? 0,
        failed: sweep?.failed ?? 0,
        skipped: sweep?.skipped ?? 0,
        instances: sweep?.outcomes ?? [],
      });
      export const repairWhatsAppInbound = async (input) => {
        const s = globalThis.__waReconfigureTest.state;
        s.repairCalls.push(input);
        return s.repairResult;
      };
    `,
    "../lib/whatsapp-sync": `
      export const ensureSyncState = async () => ({});
      export const updateSyncState = async () => {};
      export const cancelStaleWhatsAppSyncs = async () => {};
      export const createWhatsAppHistorySharedScanCache = () => ({});
      export const syncGroupHistory = async () => ({});
      export const touchWhatsAppSyncStatesHeartbeat = async () => {};
      export const trackActiveWhatsAppSyncStates = () => {};
      export const WHATSAPP_SYNC_STALE_THRESHOLD_MS = 60000;
      export const DEFAULT_WHATSAPP_HISTORY_IMPORT_LIMIT = 50;
      export const MAX_WHATSAPP_HISTORY_IMPORT_LIMIT = 500;
    `,
    "../lib/whatsapp-group-identity": `export const resolveWhatsAppGroupSyncTargets = async () => [];`,
    "../lib/whatsapp-sync-status": `export const buildWhatsAppSyncStatusGroups = () => [];`,
    "../lib/whatsapp-sync-options": `export const hasEnabledWhatsAppSyncType = () => false;`,
    "../lib/sync-run-control": `
      export const mapWithConcurrency = async () => [];
      export const resolveSyncGroupConcurrency = () => 1;
      export const resolveSyncHeartbeatMs = () => 60000;
    `,
    "../lib/inbound-webhook-diagnostics": `
      export const describeWhatsAppInboundOutcome = () => ({});
      export const logInboundWebhookOutcome = () => {};
    `,
    "../lib/inbound-delivery-log": `export const recordInboundWebhookAttempt = async () => {};`,
    "../lib/whatsapp-webhook-inbox.ts": `export const enqueueWhatsAppWebhookDelivery = async () => true;`,
    "../lib/logger.ts": `export const logger = { debug() {}, info() {}, warn() {}, error() {} };`,
  };

  const result = await build({
    entryPoints: [routeEntry],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    plugins: [
      {
        name: "stub",
        setup(b) {
          b.onResolve({ filter: /.*/ }, (args) => {
            if (Object.prototype.hasOwnProperty.call(stubs, args.path)) {
              return { path: args.path, namespace: "stub" };
            }
            return null;
          });
          b.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
            contents: stubs[args.path],
            loader: "js",
          }));
        },
      },
    ],
  });
  await import(
    `data:text/javascript;base64,${Buffer.from(`${result.outputFiles[0].text}\n// run ${++bundleSeq}`).toString("base64")}`
  );
  return { routes, state };
}

function makeRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

test("POST /social/whatsapp/reconfigure-webhook rejects non-operator users", async () => {
  const { routes, state } = await loadWhatsAppSyncRouter();
  const route = routes.find(
    (entry) =>
      entry.method === "POST" &&
      entry.path === "/social/whatsapp/reconfigure-webhook",
  );
  assert.ok(route);

  state.operatorAllowed = false;
  const res = makeRes();
  await route.handlers.at(-1)({}, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "OPERATOR_ACCESS_REQUIRED");
  assert.equal(state.sweepCalls.length, 0);
  assert.equal(state.repairCalls.length, 0);
});

test("POST /social/whatsapp/reconfigure-webhook scopes the sweep and filters cross-workspace outcomes", async () => {
  const { routes, state } = await loadWhatsAppSyncRouter();
  const route = routes.find(
    (entry) =>
      entry.method === "POST" &&
      entry.path === "/social/whatsapp/reconfigure-webhook",
  );
  assert.ok(route);

  state.operatorAllowed = true;
  const res = makeRes();
  await route.handlers.at(-1)({}, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(state.sweepCalls.length, 1);
  assert.deepEqual(state.sweepCalls[0], {
    workspaceId: "ws-1",
    keepInstanceName: "menaflow-ws1",
    phoneNumber: "+967777187184",
    trigger: "webhook_reconfigure",
  });
  assert.equal(state.repairCalls.length, 1);
  assert.equal(state.repairCalls[0].plan.needsSweep, false);
  assert.deepEqual(
    res.body.orphanCleanup.instances.map((entry) => entry.instanceName),
    ["menaflow-ws1"],
  );
});

test("POST /social/whatsapp/reconfigure-webhook returns an error when reconfiguration fails", async () => {
  const { routes, state } = await loadWhatsAppSyncRouter();
  const route = routes.find(
    (entry) =>
      entry.method === "POST" &&
      entry.path === "/social/whatsapp/reconfigure-webhook",
  );
  assert.ok(route);

  state.operatorAllowed = true;
  state.repairResult = {
    repairStartedAt: null,
    deletedInstanceNames: [],
    reconfiguredInstanceNames: [],
    sweep: null,
    configurationCode: null,
    reconfigureFailures: [
      {
        instanceName: "menaflow-ws1",
        code: "EVOLUTION_API_UNREACHABLE",
        statusCode: 502,
      },
    ],
  };

  const res = makeRes();
  await route.handlers.at(-1)({}, res);
  assert.equal(res.statusCode, 502);
  assert.equal(res.body.code, "EVOLUTION_API_UNREACHABLE");
});

test("repairWhatsAppInbound records reconfigureFailures when configureWhatsAppWebhook throws", async () => {
  const stubs = {
    "drizzle-orm": `export const and = () => {}; export const desc = () => {}; export const eq = () => {}; export const gte = () => {}; export const inArray = () => {}; export const sql = () => {};`,
    "@workspace/db": `export const db = {}; export const menaInboundWebhookEvents = {}; export const menaWhatsAppConnections = {}; export const pool = {};`,
    "./logger.ts": `export const logger = { debug() {}, info() {}, warn() {}, error() {} };`,
    "./whatsapp-evolution.ts": `
      export class EvolutionApiError extends Error {
        constructor(statusCode, message) {
          super(message);
          this.statusCode = statusCode;
        }
      }
      export const resolveWhatsAppWebhookSecret = () => "secret-at-least-24-chars-long";
      export const whatsappWebhookUrl = () => "https://api.example.com/api/social/whatsapp/webhook";
      export const configureWhatsAppWebhook = async () => {
        throw new EvolutionApiError(504, "EVOLUTION_API_TIMEOUT");
      };
      export const evolutionConnectionState = async () => "open";
      export const evolutionRequest = async () => ({});
    `,
    "./inbound-webhook-diagnostics.ts": `export const isInboundWebhookRejection = () => false;`,
    "./whatsapp-pending-unlink.ts": `export const finishPendingWhatsAppUnlinks = async () => 0;`,
    "./whatsapp-orphan-instance-sweep.ts": `export const sweepOrphanWhatsAppInstances = async () => { throw new Error("unexpected sweep"); };`,
  };

  const result = await build({
    entryPoints: [selfHealEntry],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    plugins: [
      {
        name: "stub",
        setup(b) {
          b.onResolve({ filter: /.*/ }, (args) => {
            if (Object.prototype.hasOwnProperty.call(stubs, args.path)) {
              return { path: args.path, namespace: "stub" };
            }
            return null;
          });
          b.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
            contents: stubs[args.path],
            loader: "js",
          }));
        },
      },
    ],
  });
  const mod = await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`
  );
  const repaired = await mod.repairWhatsAppInbound({
    trigger: "support",
    plan: {
      action: "reconfigure",
      reasons: [],
      needsSweep: false,
      needsReconfigure: false,
    },
    probe: {
      windowMs: 0,
      unknownInstanceNames: [],
      rejectedSecretCount: 0,
      lastRejectedAt: null,
      lastAcceptedAt: null,
      activeConnections: [
        {
          workspaceId: "ws-1",
          instanceName: "menaflow-ws1",
          phoneNumber: "+967777187184",
        },
      ],
    },
    forceReconfigure: true,
  });
  assert.deepEqual(repaired.reconfiguredInstanceNames, []);
  assert.deepEqual(repaired.reconfigureFailures, [
    {
      instanceName: "menaflow-ws1",
      code: "EVOLUTION_API_TIMEOUT",
      statusCode: 504,
    },
  ]);
});

test("WhatsApp sync mutations require the workspace owner role", async () => {
  const { routes, state } = await loadWhatsAppSyncRouter();
  state.role = "member";
  for (const [method, routePath] of [
    ["POST", "/social/whatsapp/sync-cancel"],
    ["POST", "/social/whatsapp/sync-now"],
    ["PUT", "/social/whatsapp/sync-settings"],
  ]) {
    const route = routes.find(
      (entry) => entry.method === method && entry.path === routePath,
    );
    assert.ok(route, `missing route ${method} ${routePath}`);
    const ownerGuard = route.handlers[1];
    const res = makeRes();
    let nextCalled = false;
    ownerGuard({}, res, () => {
      nextCalled = true;
    });
    assert.equal(
      nextCalled,
      false,
      `${method} ${routePath} should block member`,
    );
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, "WORKSPACE_MANAGEMENT_REQUIRED");
  }
});
