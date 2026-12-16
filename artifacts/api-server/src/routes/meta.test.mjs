import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

async function loadMetaRoute(deps) {
  const routes = [];
  globalThis.__metaTest = { routes, ...deps };
  const stubs = {
    express: `
      const __t = globalThis.__metaTest;
      export const Router = () => ({
        get: (path, ...fns) => __t.routes.push({ method: "GET", path, middlewares: fns.slice(0, -1), handler: fns.at(-1) }),
        post: (path, ...fns) => __t.routes.push({ method: "POST", path, middlewares: fns.slice(0, -1), handler: fns.at(-1) }),
        delete: (path, ...fns) => __t.routes.push({ method: "DELETE", path, middlewares: fns.slice(0, -1), handler: fns.at(-1) }),
      });
    `,
    "drizzle-orm": `const op = () => ({}); export const and = op, eq = op, gt = op, lte = op, ne = op;`,
    "@workspace/db": `
      export const menaMetaConnections = {}, menaOAuthStates = {}, workspaceMembers = {};
      export const db = {
        delete: () => ({ where: async () => {} }),
        insert: () => ({ values: async () => {} }),
        select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
      };
    `,
    "@workspace/api-zod": `
      export const PostMetaConnectBody = {
        safeParse: (b) => b && (b.integration === "facebook" || b.integration === "instagram")
          ? { success: true, data: b }
          : { success: false },
      };
      export const PostMetaConnectResponse = { parse: (v) => v };
    `,
    "../lib/channel-allocation.ts": `export const allocateChannel = async () => ({ allowed: true });`,
    "../lib/owner-access": `
      const __t = globalThis.__metaTest;
      export const canManageMetaConnections = (role) => role === "owner";
      export const requestOwnerId = () => __t.ownerId ?? "owner-1";
      export const requireOwnerId = () => "owner-1";
    `,
    "../lib/workspace-context": `
      const __t = globalThis.__metaTest;
      export const requireWorkspace = (_q, _s, n) => n();
      export const requestWorkspaceContext = () => __t.ctx ?? { role: "owner", workspaceId: "ws-1" };
      export const requestWorkspaceId = () => "ws-1";
    `,
    "../lib/subscription-denial.ts": `export const subscriptionDenial = () => ({ status: 402, body: { code: "CHANNEL_LIMIT" } });`,
    "../lib/meta-oauth": `
      export const grantedMetaPermissions = () => [], metaGraphErrorDetails = () => ({}),
        hasGrantedMetaPageListPermission = () => true, metaConnectionConflictDetail = () => "",
        metaConnectionConflictFromError = () => null, metaOAuthScopes = () => ["pages_show_list"],
        missingMetaIntegrationPermissions = () => [], normalizeMetaAccountId = (v) => v;
    `,
    "../lib/value-utils.ts": `export const queryString = (v) => (typeof v === "string" ? v : "");`,
    "../lib/meta-pages": `
      export const buildFacebookPageByIdUrl = () => "", buildMetaPageListUrl = () => "",
        findFacebookPageWithUserTokens = async () => null, grantedFacebookPageIds = () => [],
        inspectFacebookPage = () => ({}), inspectMetaPageList = () => ({}), metaPageListFailureDetail = () => "";
    `,
    "../lib/meta-web-origin": `export const resolveMetaWebReturnOrigin = () => null;`,
    "../lib/meta-graph-config": `export const getMetaGraphVersion = () => "v21.0";`,
    "../lib/meta-token-crypto": `export const encryptMetaToken = (v) => v;`,
    "../lib/meta-webhook-subscriptions": `export const activateMetaWebhookSubscriptionsForConnection = async () => ({});`,
    "../lib/logger": `export const logger = { info() {}, warn() {}, error() {} };`,
    "../lib/subscriptions": `
      const __t = globalThis.__metaTest;
      export const canConnectChannel = async () => __t.channelAccess ?? { allowed: true };
      export const notifyQuotaApproaching = async () => {};
      export const canConnectMetaAccounts = async () => ({ allowed: true });
    `,
  };
  const result = await build({
    entryPoints: [new URL("./meta.ts", import.meta.url).pathname],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "meta-stub",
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
  delete globalThis.__metaTest;
  return routes.find(
    (r) => r.method === "POST" && r.path === "/social/meta/connect",
  );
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

test("POST /social/meta/connect enforces owner role, body validation, app credentials, and channel quota", async (t) => {
  const prevId = process.env.FACEBOOK_APP_ID;
  const prevSecret = process.env.FACEBOOK_APP_SECRET;
  t.after(() => {
    if (prevId === undefined) delete process.env.FACEBOOK_APP_ID;
    else process.env.FACEBOOK_APP_ID = prevId;
    if (prevSecret === undefined) delete process.env.FACEBOOK_APP_SECRET;
    else process.env.FACEBOOK_APP_SECRET = prevSecret;
  });

  // Non-owner blocked by requireMetaConnectionManager middleware (403).
  const memberRoute = await loadMetaRoute({ ctx: { role: "member" } });
  let res = mockRes();
  let nextCalled = false;
  memberRoute.middlewares[1]({}, res, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.code, "WORKSPACE_MANAGEMENT_REQUIRED");

  const ownerRoute = await loadMetaRoute({});
  res = mockRes();
  await ownerRoute.handler({ body: { integration: "x" } }, res);
  assert.equal(res.statusCode, 400);

  delete process.env.FACEBOOK_APP_ID;
  delete process.env.FACEBOOK_APP_SECRET;
  res = mockRes();
  await ownerRoute.handler({ body: { integration: "facebook" } }, res);
  assert.equal(res.statusCode, 503);

  process.env.FACEBOOK_APP_ID = "app-1";
  process.env.FACEBOOK_APP_SECRET = "secret-1";
  const deniedRoute = await loadMetaRoute({
    channelAccess: { allowed: false },
  });
  res = mockRes();
  await deniedRoute.handler({ body: { integration: "facebook" } }, res);
  assert.equal(res.statusCode, 402);
  assert.equal(res.body.code, "CHANNEL_LIMIT");
});
