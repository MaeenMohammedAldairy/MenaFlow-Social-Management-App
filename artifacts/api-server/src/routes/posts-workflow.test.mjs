import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

async function loadPostsWorkflow(deps) {
  const routes = [];
  let savedRow = null;
  globalThis.__pwfTest = { routes, ...deps };
  const stubs = {
    express: `
      const __t = globalThis.__pwfTest;
      export const Router = () => ({
        get: (path, ...fns) => __t.routes.push({ method: "GET", path, handler: fns.at(-1) }),
        put: (path, ...fns) => __t.routes.push({ method: "PUT", path, handler: fns.at(-1) }),
      });
    `,
    "drizzle-orm": `export const eq = () => ({});`,
    "@workspace/db": `
      const __t = globalThis.__pwfTest;
      export const menaContentSettings = { __t: "settings" };
      export const menaMetaConnections = { __t: "meta" };
      export const db = {
        select: () => ({
          from: (tbl) => ({
            where: () => ({
              limit: async () => (tbl.__t === "meta" ? (__t.meta ? [__t.meta] : []) : (__t.settings ? [__t.settings] : [])),
            }),
          }),
        }),
        insert: () => ({
          values: (row) => ({
            onConflictDoUpdate: () => ({
              returning: async () => {
                __t.onSave?.(row);
                return [row];
              },
            }),
          }),
        }),
      };
    `,
    "../lib/owner-access": `export const requireOwnerId = () => "owner-1";`,
    "../lib/workspace-context": `
      export const requireWorkspace = (_q, _s, n) => n();
      export const requestWorkspaceId = () => "ws-1";
    `,
    "../lib/meta-channel-routing": `
      export const unconnectedMetaChannels = (channels, conn) =>
        channels.filter((c) => (c === "facebook" ? !conn?.pageId : !conn?.instagramUserId));
    `,
    "../lib/post-channels": `
      export const normalizeChannels = (v) => (Array.isArray(v) ? v : []);
    `,
    "../lib/logger.ts": `export const logger = { error() {} };`,
  };
  globalThis.__pwfTest.onSave = (row) => {
    savedRow = row;
  };
  const result = await build({
    entryPoints: [new URL("./posts-workflow.ts", import.meta.url).pathname],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "pwf-stub",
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
  delete globalThis.__pwfTest;
  return {
    get: routes.find((r) => r.method === "GET").handler,
    put: routes.find((r) => r.method === "PUT").handler,
    getSaved: () => savedRow,
  };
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

test("auto-publish settings returns defaults, rejects invalid/unconnected channels, and preserves enabledAt", async () => {
  const existingEnabledAt = new Date("2026-12-01T00:00:00Z");
  let ctx = await loadPostsWorkflow({ settings: null, meta: null });
  let res = mockRes();
  await ctx.get({}, res);
  assert.deepEqual(res.body, { enabled: false, channels: [], enabledAt: null });

  res = mockRes();
  await ctx.put({ body: { enabled: true, channels: [] } }, res);
  assert.equal(res.statusCode, 400);

  res = mockRes();
  await ctx.put({ body: { enabled: true, channels: ["tiktok"] } }, res);
  assert.equal(res.statusCode, 400);

  res = mockRes();
  await ctx.put({ body: { enabled: true, channels: ["instagram"] } }, res);
  assert.equal(res.statusCode, 400);

  ctx = await loadPostsWorkflow({
    settings: { autoPublishEnabled: true, enabledAt: existingEnabledAt },
    meta: { pageId: "pg-1", instagramUserId: null },
  });
  res = mockRes();
  await ctx.put({ body: { enabled: true, channels: ["facebook"] } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.enabledAt, existingEnabledAt.toISOString());
  assert.equal(ctx.getSaved().enabledAt, existingEnabledAt);
});
