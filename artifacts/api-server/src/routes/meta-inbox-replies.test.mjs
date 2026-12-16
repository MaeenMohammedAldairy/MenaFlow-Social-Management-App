import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

async function loadMetaInboxReplies(deps) {
  const routes = [];
  globalThis.__mirTest = { routes, ...deps };
  const stubs = {
    express: `
      const __t = globalThis.__mirTest;
      export const Router = () => ({
        post: (path, ...fns) => __t.routes.push({ path, handler: fns.at(-1) }),
      });
    `,
    "drizzle-orm": `const op = () => ({}); export const and = op, eq = op, sql = op;`,
    "@workspace/db": `
      const __t = globalThis.__mirTest;
      export const menaMetaAutoReplyJobs = { __t: "jobs" };
      export const menaMetaConnections = { __t: "conn" };
      export const menaMetaInboxItems = { __t: "items" };
      export const db = {
        select: () => ({
          from: (tbl) => ({
            where: () => ({
              limit: async () => {
                if (tbl.__t === "items") return __t.item ? [__t.item] : [];
                if (tbl.__t === "conn") return __t.connection ? [__t.connection] : [];
                return [];
              },
            }),
          }),
        }),
        update: () => ({ set: () => ({ where: async () => {} }) }),
        transaction: async (fn) => fn({}),
      };
    `,
    "../lib/meta-inbox-graph": `
      export class MetaInboxGraphError extends Error { constructor(s, c, m) { super(m); this.statusCode = s; this.code = c; } }
      export const metaPageAccessToken = async () => "tok";
      export const sendMetaInboxReply = async () => ({ id: "r1" });
    `,
    "../lib/meta-inbox-reply-reservation": `
      export const confirmMetaInboxReplyNotSent = async () => {};
      export const completeMetaInboxReply = async () => {};
      export const releaseMetaInboxReplyReservation = async () => {};
      export const reserveMetaInboxReply = async () => ({ reserved: true });
    `,
    "../lib/meta-inbox-utils": `export const metaString = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);`,
    "../lib/meta-auto-reply": `export const metaAutoReplyRetryableStatus = () => false;`,
    "../lib/owner-access": `export const requireOwnerId = () => "owner-1";`,
    "../lib/workspace-context": `
      export const requireWorkspace = (_q, _s, n) => n();
      export const requestWorkspaceId = () => "ws-1";
    `,
    "../lib/meta-oauth": `
      const __t = globalThis.__mirTest;
      export const missingMetaIntegrationPermissions = () => __t.missingPerms ?? [];
    `,
    "../lib/logger.ts": `export const logger = { info() {}, warn() {}, error() {} };`,
  };
  const result = await build({
    entryPoints: [new URL("./meta-inbox-replies.ts", import.meta.url).pathname],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "mir-stub",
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
  delete globalThis.__mirTest;
  return routes.find((r) => r.path === "/social/meta-inbox/items/:id/reply")
    .handler;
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

test("POST /social/meta-inbox/items/:id/reply validates text, missing item, duplicate reply, and missing connection", async () => {
  let handler = await loadMetaInboxReplies({ item: null, connection: null });
  let res = mockRes();
  await handler({ params: { id: "i1" }, body: { text: "   " } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, "INVALID_REPLY_TEXT");

  res = mockRes();
  await handler(
    { params: { id: "i1" }, body: { text: "a".repeat(2001) } },
    res,
  );
  assert.equal(res.statusCode, 400);

  res = mockRes();
  await handler({ params: { id: "i1" }, body: { text: "مرحباً" } }, res);
  assert.equal(res.statusCode, 404);

  handler = await loadMetaInboxReplies({
    item: { id: "i1", replyText: "سبق الرد" },
    connection: null,
  });
  res = mockRes();
  await handler({ params: { id: "i1" }, body: { text: "مرحباً" } }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "META_ITEM_ALREADY_REPLIED");

  handler = await loadMetaInboxReplies({
    item: { id: "i1", replyText: null, kind: "message", platform: "facebook" },
    connection: null,
  });
  res = mockRes();
  await handler({ params: { id: "i1" }, body: { text: "مرحباً" } }, res);
  assert.equal(res.statusCode, 409);
});
