import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

async function loadSocialRoute(deps) {
  const routes = [];
  globalThis.__socialTest = { routes, ...deps };
  const stubs = {
    express: `
      const __t = globalThis.__socialTest;
      export const Router = () => ({
        get: (path, ...fns) => __t.routes.push({ method: "GET", path, middlewares: fns.slice(0, -1), handler: fns.at(-1) }),
        post: (path, ...fns) => __t.routes.push({ method: "POST", path, middlewares: fns.slice(0, -1), handler: fns.at(-1) }),
        put: (path, ...fns) => __t.routes.push({ method: "PUT", path, middlewares: fns.slice(0, -1), handler: fns.at(-1) }),
        delete: (path, ...fns) => __t.routes.push({ method: "DELETE", path, middlewares: fns.slice(0, -1), handler: fns.at(-1) }),
      });
    `,
    "drizzle-orm": `const op = () => ({}); export const and = op, eq = op, inArray = op, ne = op, sql = op;`,
    "@workspace/db": `
      const __t = globalThis.__socialTest;
      export const pool = {}, menaMetaConnections = {}, menaMetaWebhookSubscriptions = {},
        menaWhatsAppConnections = {}, menaWhatsAppGroups = {}, menaWhatsAppGroupJids = {},
        menaWhatsAppGroupSelections = {}, menaInboundWebhookEvents = {}, workspaceMembers = {},
        menaWhatsAppLinkCandidates = {}, menaWhatsAppMessageMedia = {},
        menaWhatsAppMessages = {}, productExtractionSuggestions = {},
        whatsappProductExtractionJobs = {};
      export const db = {
        select: () => ({
          from: () => ({
            where: () => ({ limit: async () => __t.waConn ? [__t.waConn] : [] }),
          }),
        }),
      };
    `,
    "../lib/channel-allocation.ts": `export const allocateChannel = async () => ({ allowed: true });`,
    "../lib/owner-access": `
      const __t = globalThis.__socialTest;
      export const requestOwnerId = () => __t.ownerId ?? "owner-1";
      export const requireOwnerId = () => "owner-1";
    `,
    "../lib/workspace-context": `
      const __t = globalThis.__socialTest;
      export const requireWorkspace = (_q, _s, n) => n();
      export const requestWorkspaceContext = () => __t.ctx ?? { role: "owner", workspaceId: "ws-1" };
      export const requestWorkspaceId = () => "ws-1";
    `,
    "../lib/meta-oauth": `export const metaAuthorizationStatus = () => ({ authorizationStatus: "ready" });`,
    "../lib/whatsapp-message-scope": `export const filterHistoryRecordsForGroup = () => [], extractRemoteJidFromEnvelope = () => null;`,
    "../lib/whatsapp-evolution": `
      export class EvolutionApiError extends Error { constructor(s, m) { super(m); this.statusCode = s; } }
      export const configureWhatsAppWebhook = async () => {}, clearConnectionStateCache = () => {},
        evolutionConnectionState = async () => "open", evolutionRequest = async () => ({}),
        mapEvolutionConnectionState = (s) => s;
    `,
    "../lib/whatsapp-orphan-instance-sweep": `export const sweepOrphanWhatsAppInstances = async () => {};`,
    "../lib/whatsapp-instance": `export const whatsappInstanceNameForPhone = (p) => "wa-" + p;`,
    "../lib/subscription-denial.ts": `export const subscriptionDenial = () => ({ status: 402, body: {} });`,
    "./whatsapp-groups": `export const connectedWhatsAppForWorkspace = async () => null;`,
    "./whatsapp-route-errors": `export const evolutionErrorResponse = (res) => res.status(502).json({ error: "err" });`,
    "../lib/value-utils.ts": `export const asRecord = (v) => v, queryString = (v) => (typeof v === "string" ? v : "");`,
    "../lib/whatsapp-pairing": `export const pairingCodeFrom = () => null, pairingQrBase64From = () => null;`,
    "../lib/subscriptions": `export const canConnectChannel = async () => ({ allowed: true }), notifyQuotaApproaching = async () => {};`,
    "../lib/whatsapp-phone-ownership.ts": `
      export const ACTIVE_WHATSAPP_CONNECTION_STATUSES = ["connected"];
      export const canJoinSharedWhatsAppInstance = () => false, decideWhatsAppPhoneOwnership = () => ({}),
        isActiveWhatsAppConnectionStatus = () => true, normalizeWhatsAppPhoneDigits = (p) => p,
        whatsappPhoneLockKey = (digits) => digits;
    `,
    "../lib/whatsapp-connection-reactivation.ts": `export const mayReactivateWhatsAppConnection = async () => true;`,
    "../lib/logger.ts": `export const logger = { info() {}, warn() {}, error() {} };`,
    "../lib/whatsapp-group-selection-save.ts": `export const saveWhatsAppGroupSelections = async () => ({});`,
  };
  const result = await build({
    entryPoints: [new URL("./social.ts", import.meta.url).pathname],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "social-stub",
        setup(b) {
          b.onResolve({ filter: /.*/ }, (args) =>
            stubs[args.path] ? { path: args.path, namespace: "stub" } : null,
          );
          b.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
            contents: stubs[args.path],
            loader: "js",
          }));
        },
      },
    ],
  });
  await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}#${randomUUID()}`
  );
  delete globalThis.__socialTest;
  return (method, path) =>
    routes.find((r) => r.method === method && r.path === path);
}

function mockRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(v) {
      this.body = v;
    },
  };
}

test("social routes enforce owner guard, validate WhatsApp group JIDs/auto-extract subset, and handle idempotent DELETE", async () => {
  const memberGet = await loadSocialRoute({ ctx: { role: "member" } });
  const putMember = memberGet("PUT", "/social/whatsapp/group-selections");
  let res = mockRes();
  let nextCalled = false;
  putMember.middlewares[1]({}, res, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 403);

  const get = await loadSocialRoute({ waConn: null });
  const put = get("PUT", "/social/whatsapp/group-selections").handler;

  for (const body of [
    { groupJids: "not-an-array" },
    { groupJids: ["invalid-jid"] },
    { groupJids: ["123@g.us", "123@g.us"] },
    {
      groupJids: ["123@g.us"],
      productAutoExtractGroupJids: ["999@g.us"],
    },
    {
      groupJids: Array.from({ length: 501 }, (_, i) => `${1000 + i}@g.us`),
    },
  ]) {
    res = mockRes();
    await put({ body }, res);
    assert.equal(res.statusCode, 400);
  }

  const del = get("DELETE", "/social/whatsapp").handler;
  res = mockRes();
  await del({ query: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    disconnected: true,
    alreadyDisconnected: true,
    evolutionInstanceDeleted: false,
  });
});
