import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const socialEntry = path.join(here, "social.ts");

let bundleSeq = 0;

async function loadSocialRouter() {
  const routes = [];
  const state = {
    ownerId: "user-b",
    workspaceId: "ws-b",
    role: "owner",
    selectQueue: [],
    lockOps: [],
    evolutionRequests: [],
    connectionStates: {},
    allocationAllowed: true,
    pairingCode: "1234-5678",
    pairingQrBase64: null,
  };
  globalThis.__socialWaTest = { routes, state };

  const stubs = {
    express: `
      const s = globalThis.__socialWaTest;
      export const Router = () => ({
        get: (p, ...h) => s.routes.push({ method: "GET", path: p, handlers: h }),
        post: (p, ...h) => s.routes.push({ method: "POST", path: p, handlers: h }),
        put: (p, ...h) => s.routes.push({ method: "PUT", path: p, handlers: h }),
        delete: (p, ...h) => s.routes.push({ method: "DELETE", path: p, handlers: h }),
      });
    `,
    "drizzle-orm": `
      export const and = (...a) => a;
      export const eq = (a, b) => [a, b];
      export const inArray = (a, b) => [a, b];
      export const ne = (a, b) => [a, b];
      export const sql = (strings, ...vals) => ({ strings, vals });
    `,
    "@workspace/db": `
      const nextRows = () => globalThis.__socialWaTest.state.selectQueue.shift() ?? [];
      const chain = () => {
        const c = {
          from: () => c,
          where: () => c,
          innerJoin: () => c,
          limit: async () => nextRows(),
          then: (resolve, reject) => Promise.resolve(nextRows()).then(resolve, reject),
        };
        return c;
      };
      export const db = {
        select: () => chain(),
        update: () => ({
          set: () => ({
            where: () => ({
              returning: async () => [{ instanceName: "menaflow-shared" }],
            }),
          }),
        }),
      };
      export const pool = {
        connect: async () => ({
          query: async (sqlText, params) => {
            globalThis.__socialWaTest.state.lockOps.push({
              op: sqlText.includes("unlock") ? "unlock" : "lock",
              key: params?.[0],
            });
          },
          release: () => {
            globalThis.__socialWaTest.state.lockOps.push({ op: "release" });
          },
        }),
      };
      export const menaMetaConnections = {};
      export const menaMetaWebhookSubscriptions = {};
      export const menaWhatsAppConnections = {
        workspaceId: "workspace_id",
        status: "status",
        instanceName: "instance_name",
        phoneNumber: "phone_number",
      };
      export const menaWhatsAppGroups = {};
      export const menaWhatsAppLinkCandidates = {};
      export const menaWhatsAppMessageMedia = {};
      export const menaWhatsAppMessages = {};
      export const productExtractionSuggestions = {};
      export const whatsappProductExtractionJobs = {};
      export const menaWhatsAppGroupJids = {};
      export const menaWhatsAppGroupSelections = {};
      export const menaInboundWebhookEvents = {};
      export const workspaceMembers = {
        workspaceId: "workspace_id",
        userId: "user_id",
        role: "role",
      };
    `,
    "../lib/channel-allocation.ts": `
      export const allocateChannel = async (_ws, _kind, fn) => {
        if (!globalThis.__socialWaTest.state.allocationAllowed) {
          return { allowed: false, used: 3, limit: 3 };
        }
        await fn({
          insert: () => ({ values: () => ({ onConflictDoUpdate: async () => {} }) }),
        });
        return { allowed: true };
      };
    `,
    "../lib/owner-access": `
      export const requestOwnerId = () => globalThis.__socialWaTest.state.ownerId;
      export const requireOwnerId = () => globalThis.__socialWaTest.state.ownerId;
    `,
    "../lib/workspace-context": `
      export const requireWorkspace = (_req, _res, next) => next();
      export const requestWorkspaceId = () => globalThis.__socialWaTest.state.workspaceId;
      export const requestWorkspaceContext = () => ({
        workspaceId: globalThis.__socialWaTest.state.workspaceId,
        userId: globalThis.__socialWaTest.state.ownerId,
        role: globalThis.__socialWaTest.state.role,
      });
    `,
    "../lib/meta-oauth": `export const metaAuthorizationStatus = () => ({});`,
    "../lib/whatsapp-message-scope": `
      export const filterHistoryRecordsForGroup = (x) => x;
      export const extractRemoteJidFromEnvelope = () => null;
    `,
    "../lib/whatsapp-evolution": `
      export class EvolutionApiError extends Error {
        constructor(statusCode, message) { super(message); this.statusCode = statusCode; }
      }
      export const configureWhatsAppWebhook = async () => {};
      export const clearConnectionStateCache = () => {};
      export const evolutionConnectionState = async (name) => {
        const val = globalThis.__socialWaTest.state.connectionStates[name];
        if (val === undefined) throw new EvolutionApiError(404, "NOT_FOUND");
        return val;
      };
      export const evolutionRequest = async (reqPath, opts) => {
        globalThis.__socialWaTest.state.evolutionRequests.push({ path: reqPath, method: opts?.method ?? "GET" });
        return {};
      };
      export const mapEvolutionConnectionState = (s) => (s === "open" ? "connected" : "disconnected");
    `,
    "../lib/whatsapp-orphan-instance-sweep": `export const sweepOrphanWhatsAppInstances = async () => ({});`,
    "../lib/subscription-denial.ts": `export const subscriptionDenial = () => ({ status: 403, body: { code: "CHANNEL_LIMIT_REACHED" } });`,
    "./whatsapp-groups": `export const connectedWhatsAppForWorkspace = async () => ({});`,
    "./whatsapp-route-errors": `
      export const evolutionErrorResponse = (res, err) => {
        res.status(err?.statusCode ?? 500).json({ error: String(err?.message ?? err) });
      };
    `,
    "../lib/whatsapp-pairing": `
      export const pairingCodeFrom = () => globalThis.__socialWaTest.state.pairingCode;
      export const pairingQrBase64From = () => globalThis.__socialWaTest.state.pairingQrBase64;
    `,
    "../lib/subscriptions": `
      export const canConnectChannel = async () => ({ allowed: true });
      export const notifyQuotaApproaching = async () => {};
    `,
    "../lib/whatsapp-connection-reactivation.ts": `export const mayReactivateWhatsAppConnection = async () => true;`,
    "../lib/logger.ts": `export const logger = { debug() {}, info() {}, warn() {}, error() {} };`,
    "../lib/whatsapp-group-selection-save.ts": `export const saveWhatsAppGroupSelections = async () => new Map();`,
  };

  const result = await build({
    entryPoints: [socialEntry],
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

function findRoute(routes, method, routePath) {
  const route = routes.find(
    (entry) => entry.method === method && entry.path === routePath,
  );
  assert.ok(route, `missing ${method} ${routePath}`);
  return route;
}

test("WhatsApp connect, group-selections, and delete require workspace owner role", async () => {
  const { routes, state } = await loadSocialRouter();
  state.role = "member";
  for (const [method, routePath] of [
    ["POST", "/social/whatsapp/connect"],
    ["PUT", "/social/whatsapp/group-selections"],
    ["DELETE", "/social/whatsapp"],
  ]) {
    const route = findRoute(routes, method, routePath);
    const res = makeRes();
    let nextCalled = false;
    route.handlers[1]({}, res, () => {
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

test("POST /social/whatsapp/connect blocks unrelated user from joining another workspace's active instance", async () => {
  const { routes, state } = await loadSocialRouter();
  const route = findRoute(routes, "POST", "/social/whatsapp/connect");

  state.selectQueue.push(
    [], // existingConnection for ws-b
    [
      {
        workspaceId: "ws-a",
        status: "connected",
        instanceName: "menaflow-shared",
      },
    ], // phoneOwners
    [], // callerOwnedMemberships for user-b -> not owner of ws-a
  );
  state.connectionStates["menaflow-shared"] = "open";

  const res = makeRes();
  await route.handlers.at(-1)({ body: { phoneNumber: "+967777187184" } }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "WHATSAPP_PHONE_IN_USE");
  assert.equal(state.evolutionRequests.length, 0);
});

test("POST /social/whatsapp/connect refuses overwriting an already-open connection with a different number", async () => {
  const { routes, state } = await loadSocialRouter();
  const route = findRoute(routes, "POST", "/social/whatsapp/connect");

  state.selectQueue.push(
    [
      {
        workspaceId: "ws-b",
        ownerId: "user-b",
        instanceName: "menaflow-old",
        phoneNumber: "+967700000001",
        status: "connected",
      },
    ], // existingConnection
    [], // phoneOwners for new number
  );
  state.connectionStates["menaflow-old"] = "open";

  const res = makeRes();
  await route.handlers.at(-1)({ body: { phoneNumber: "+967777187184" } }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(state.evolutionRequests.length, 0);
});

test("POST /social/whatsapp/connect does not delete a legacy instance when channel allocation is denied", async () => {
  const { routes, state } = await loadSocialRouter();
  const route = findRoute(routes, "POST", "/social/whatsapp/connect");

  state.allocationAllowed = false;
  state.selectQueue.push(
    [
      {
        workspaceId: "ws-b",
        ownerId: "user-b",
        instanceName: "menaflow-legacy",
        phoneNumber: "+967777187184",
        status: "disconnected",
      },
    ], // existingConnection (legacy workspace-derived name)
    [], // phoneOwners
  );

  const res = makeRes();
  await route.handlers.at(-1)({ body: { phoneNumber: "+967777187184" } }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "CHANNEL_LIMIT_REACHED");
  assert.equal(
    state.evolutionRequests.some((r) => r.method === "DELETE"),
    false,
    "legacy Evolution instance must not be deleted when quota denies connect",
  );
});

test("POST /social/whatsapp/connect returns qrCodeBase64 alongside the pairing code", async () => {
  const { routes, state } = await loadSocialRouter();
  const route = findRoute(routes, "POST", "/social/whatsapp/connect");

  state.pairingCode = "1234-5678";
  state.pairingQrBase64 = "aGVsbG8td29ybGQ=";
  state.selectQueue.push(
    [], // existingConnection for ws-b
    [], // phoneOwners
  );

  const res = makeRes();
  await route.handlers.at(-1)({ body: { phoneNumber: "+967777187184" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.state, "connecting");
  assert.equal(res.body.pairingCode, "1234-5678");
  assert.equal(res.body.qrCodeBase64, "aGVsbG8td29ybGQ=");
});

test("POST /social/whatsapp/connect accepts a QR-only pairing response", async () => {
  const { routes, state } = await loadSocialRouter();
  const route = findRoute(routes, "POST", "/social/whatsapp/connect");

  // WhatsApp sometimes withholds the numeric code and returns only the QR
  // image. The contract promises at least one of the two, so a QR-only
  // response must succeed instead of failing with 422.
  state.pairingCode = null;
  state.pairingQrBase64 = "aGVsbG8td29ybGQ=";
  state.selectQueue.push(
    [], // existingConnection for ws-b
    [], // phoneOwners
  );

  const res = makeRes();
  await route.handlers.at(-1)({ body: { phoneNumber: "+967777187184" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.state, "connecting");
  assert.equal(res.body.pairingCode, null);
  assert.equal(res.body.qrCodeBase64, "aGVsbG8td29ybGQ=");
});

test("DELETE /social/whatsapp takes phone->workspace locks and keeps a shared Evolution instance alive", async () => {
  const { routes, state } = await loadSocialRouter();
  const route = findRoute(routes, "DELETE", "/social/whatsapp");

  state.selectQueue.push(
    [{ phoneNumber: "+967777187184" }], // initial read for lock key
    [
      {
        workspaceId: "ws-b",
        instanceName: "menaflow-shared",
        phoneNumber: "+967777187184",
        status: "connected",
      },
    ], // locked re-read
    [{ workspaceId: "ws-a" }, { workspaceId: "ws-b" }], // otherActiveConnections
  );

  const res = makeRes();
  await route.handlers.at(-1)({ query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.evolutionInstanceDeleted, false);
  assert.equal(state.evolutionRequests.length, 0);
  assert.deepEqual(
    state.lockOps.map((entry) => entry.op),
    ["lock", "lock", "unlock", "unlock", "release"],
  );
  assert.equal(state.lockOps[0].key, "menaflow:whatsapp-phone:967777187184");
  assert.equal(state.lockOps[1].key, "menaflow:whatsapp-pairing:ws-b");
  assert.equal(state.lockOps[2].key, "menaflow:whatsapp-pairing:ws-b");
  assert.equal(state.lockOps[3].key, "menaflow:whatsapp-phone:967777187184");
});
