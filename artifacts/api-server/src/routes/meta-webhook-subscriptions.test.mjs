import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

async function loadMetaWebhookSubs(deps) {
  const routes = [];
  globalThis.__mwsTest = { routes, ...deps };
  const stubs = {
    express: `
      const __t = globalThis.__mwsTest;
      export const Router = () => ({
        post: (path, ...fns) => __t.routes.push({ path, handler: fns.at(-1) }),
      });
    `,
    "drizzle-orm": `export const eq = () => ({});`,
    "@workspace/db": `
      const __t = globalThis.__mwsTest;
      export const menaMetaConnections = {};
      export const db = {
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => (__t.connection ? [__t.connection] : []),
            }),
          }),
        }),
      };
    `,
    "../lib/meta-webhook-subscriptions": `
      const __t = globalThis.__mwsTest;
      export const activateMetaWebhookSubscriptionsForConnection = (...a) => __t.activate(...a);
    `,
    "../lib/owner-access": `export const requireOwnerId = () => "owner-1";`,
    "../lib/workspace-context": `
      export const requireWorkspace = (_q, _s, n) => n();
      export const requestWorkspaceId = () => "ws-1";
    `,
  };
  const result = await build({
    entryPoints: [
      new URL("./meta-webhook-subscriptions.ts", import.meta.url).pathname,
    ],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "mws-stub",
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
  delete globalThis.__mwsTest;
  return routes[0];
}

function mockRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
    },
  };
}

test("POST /social/meta-inbox/webhook-subscriptions guards config, connection, token expiry, and maps activation results", async (t) => {
  const prev = process.env.MENA_META_WEBHOOK_VERIFY_TOKEN;
  t.after(() => {
    if (prev === undefined) delete process.env.MENA_META_WEBHOOK_VERIFY_TOKEN;
    else process.env.MENA_META_WEBHOOK_VERIFY_TOKEN = prev;
  });

  delete process.env.MENA_META_WEBHOOK_VERIFY_TOKEN;
  let route = await loadMetaWebhookSubs({ connection: null });
  let res = mockRes();
  await route.handler({}, res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "META_WEBHOOK_NOT_CONFIGURED");

  process.env.MENA_META_WEBHOOK_VERIFY_TOKEN = "verify-secret";
  res = mockRes();
  await route.handler({}, res);
  assert.equal(res.statusCode, 409);

  route = await loadMetaWebhookSubs({
    connection: {
      authorizationVerifiedAt: new Date(),
      accessTokenExpiresAt: new Date(Date.now() - 10_000),
    },
  });
  res = mockRes();
  await route.handler({}, res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "META_REAUTH_REQUIRED");

  const validConn = {
    authorizationVerifiedAt: new Date(),
    accessTokenExpiresAt: new Date(Date.now() + 60_000),
  };
  route = await loadMetaWebhookSubs({
    connection: validConn,
    activate: async () => ({ facebook: { subscribed: true } }),
  });
  res = mockRes();
  await route.handler({}, res);
  assert.equal(res.statusCode, 200);

  route = await loadMetaWebhookSubs({
    connection: validConn,
    activate: async () => ({
      facebook: { subscribed: false, errorCode: "token_expired" },
    }),
  });
  res = mockRes();
  await route.handler({}, res);
  assert.equal(res.statusCode, 409);

  route = await loadMetaWebhookSubs({
    connection: validConn,
    activate: async () => ({
      facebook: { subscribed: false, errorCode: "network_error" },
    }),
  });
  res = mockRes();
  await route.handler({}, res);
  assert.equal(res.statusCode, 502);
});
