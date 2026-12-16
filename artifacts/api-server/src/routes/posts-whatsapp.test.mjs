import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

async function loadPostsDelete(deps) {
  const routes = [];
  const notified = [];
  globalThis.__pdTest = { routes, notified, ...deps };
  const stubs = {
    express: `
      const __t = globalThis.__pdTest;
      export const Router = () => ({
        delete: (path, ...fns) => __t.routes.push({ path, handler: fns.at(-1) }),
      });
    `,
    "drizzle-orm": `const op = () => ({}); export const and = op, eq = op, ne = op;`,
    "@workspace/api-zod": `
      export const DeletePostParams = {
        safeParse: (p) => p?.id && p.id !== "bad!" ? { success: true, data: p } : { success: false },
      };
    `,
    "@workspace/db": `
      const __t = globalThis.__pdTest;
      export const posts = {};
      export const db = {
        delete: () => ({
          where: () => ({ returning: async () => __t.deleted ?? [] }),
        }),
        select: () => ({
          from: () => ({
            where: () => ({ limit: async () => __t.existing ? [__t.existing] : [] }),
          }),
        }),
      };
    `,
    "../lib/owner-access.ts": `export const requireOwnerId = () => "owner-1";`,
    "../lib/workspace-context.ts": `
      export const requireWorkspace = (_q, _s, n) => n();
      export const requestWorkspaceId = () => "ws-1";
    `,
    "../lib/post-events.ts": `
      const __t = globalThis.__pdTest;
      export const notifyPostsChanged = (id) => __t.notified.push(id);
    `,
    "../lib/logger.ts": `export const logger = { error() {} };`,
  };
  const result = await build({
    entryPoints: [new URL("./posts-whatsapp.ts", import.meta.url).pathname],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "pd-stub",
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
  delete globalThis.__pdTest;
  return { handler: routes[0].handler, notified };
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

test("DELETE /posts/:id validates id, refuses publishing posts (409), handles 404, and notifies on delete", async () => {
  let ctx = await loadPostsDelete({ deleted: [], existing: null });
  let res = mockRes();
  await ctx.handler({ params: { id: "bad!" } }, res);
  assert.equal(res.statusCode, 400);

  res = mockRes();
  await ctx.handler({ params: { id: "post-1" } }, res);
  assert.equal(res.statusCode, 404);

  ctx = await loadPostsDelete({
    deleted: [],
    existing: { status: "publishing" },
  });
  res = mockRes();
  await ctx.handler({ params: { id: "post-1" } }, res);
  assert.equal(res.statusCode, 409);

  ctx = await loadPostsDelete({ deleted: [{ id: "post-1" }] });
  res = mockRes();
  await ctx.handler({ params: { id: "post-1" } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { success: true });
  assert.deepEqual(ctx.notified, ["owner-1", "ws-1"]);
});
