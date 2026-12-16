import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import test from "node:test";
import { build } from "esbuild";

async function loadPostsReadEvents() {
  const routes = [];
  const listeners = new Map();
  let pollerCount = 0;
  globalThis.__prSseTest = {
    routes,
    listeners,
    incPoller: () => {
      pollerCount += 1;
      return () => {
        pollerCount -= 1;
      };
    },
    getPollerCount: () => pollerCount,
  };
  const stubs = {
    express: `
      const __t = globalThis.__prSseTest;
      export const Router = () => ({
        get: (path, ...fns) => __t.routes.push({ path, handler: fns.at(-1) }),
        post: () => {},
      });
    `,
    "drizzle-orm": `
      const op = () => ({});
      export const and = op, asc = op, desc = op, eq = op, gte = op, inArray = op, lte = op, lt = op, or = op, sql = op;
    `,
    "@workspace/db": `
      export const db = {}, menaPostActivityEvents = {}, menaPostMetricSnapshots = {}, menaPostPublications = {}, menaWhatsAppGroupSelections = {}, posts = {};
    `,
    "../lib/owner-access.ts": `export const requireOwnerId = () => "owner-1";`,
    "../lib/workspace-context.ts": `export const requireWorkspace = (_q, _s, n) => n(); export const requestWorkspaceId = (req) => req.workspaceId;`,
    "../lib/post-events.ts": `
      const __t = globalThis.__prSseTest;
      export const subscribeToPostChanges = (key, fn) => {
        if (!__t.listeners.has(key)) __t.listeners.set(key, new Set());
        __t.listeners.get(key).add(fn);
        return () => __t.listeners.get(key)?.delete(fn);
      };
    `,
    "../lib/post-change-poller.ts": `export const retainPostChangePoller = () => globalThis.__prSseTest.incPoller();`,
    "../lib/post-metrics.ts": `export const postMetricsForPostIds = async () => new Map();`,
    "../lib/logger.ts": `export const logger = { error() {}, warn() {}, info() {} };`,
    "../lib/post-history.ts": `export const safePostHistoryDetails = (v) => v;`,
    "../lib/date-values.ts": `export const isoOrNull = (v) => v;`,
    "../lib/post-report-summary.ts": `export const normalizePostReportSummary = () => ({}), parsePostReportRange = () => "7d", postReportCutoff = () => new Date();`,
    "./posts-domain.ts": `export const normalizePostMediaUrls = () => [], toIso = (v) => v, workspaceMediaIds = () => [], responseForRow = (v) => v;`,
  };
  const result = await build({
    entryPoints: [new URL("./posts-read.ts", import.meta.url).pathname],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "pr-sse-stub",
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
  const mod = await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}#${randomUUID()}`
  );
  return {
    handler: routes.find((r) => r.path === "/posts/events").handler,
    reset: mod.resetPostEventsCountersForTest,
    listeners,
    getPollerCount: () => pollerCount,
    cleanup: () => delete globalThis.__prSseTest,
  };
}

function makeSseRes() {
  const ee = new EventEmitter();
  ee.statusCode = 200;
  ee.writableEnded = false;
  ee.destroyed = false;
  ee.writes = [];
  ee.body = undefined;
  ee.status = (code) => {
    ee.statusCode = code;
    return ee;
  };
  ee.set = () => ee;
  ee.flushHeaders = () => {};
  ee.write = (chunk) => {
    if (ee.writableEnded || ee.destroyed) {
      throw new Error("write after end");
    }
    ee.writes.push(chunk);
  };
  ee.json = (body) => {
    ee.body = body;
  };
  return ee;
}

test("GET /posts/events caps concurrent connections per workspace, releases on double-close, and ignores writes after end", async () => {
  const ctx = await loadPostsReadEvents();
  try {
    ctx.reset();
    const open = [];
    for (let i = 0; i < 10; i += 1) {
      const res = makeSseRes();
      ctx.handler({ workspaceId: "ws-sse" }, res);
      assert.equal(res.statusCode, 200);
      open.push(res);
    }

    const overflow = makeSseRes();
    ctx.handler({ workspaceId: "ws-sse" }, overflow);
    assert.equal(overflow.statusCode, 429);
    assert.equal(overflow.body.code, "SSE_TOO_MANY_CONNECTIONS");

    // Closing a stream ended flag prevents listener writes from throwing.
    open[0].writableEnded = true;
    for (const fn of ctx.listeners.get("ws-sse") ?? []) fn();

    // Double close only decrements once.
    open[0].emit("close");
    open[0].emit("close");
    assert.equal(ctx.getPollerCount(), 9);

    const replacement = makeSseRes();
    ctx.handler({ workspaceId: "ws-sse" }, replacement);
    assert.equal(replacement.statusCode, 200);

    for (const res of [...open.slice(1), replacement]) res.emit("close");
    assert.equal(ctx.getPollerCount(), 0);
  } finally {
    ctx.cleanup();
  }
});
