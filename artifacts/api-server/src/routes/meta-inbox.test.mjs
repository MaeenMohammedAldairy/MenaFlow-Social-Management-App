import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import express from "express";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * `GET /api/social/meta-inbox` — the unified Meta inbox page.
 *
 * `lib/meta-inbox-pagination.ts` covers the cursor codec and the cooldown map
 * is exported for direct unit use; what is pinned here is the route's half:
 *
 *  - the filters and the page size are validated before any query, and a
 *    malformed cursor is a 400 rather than a 500 from `JSON.parse`;
 *  - `hasMore`/`nextCursor` are derived from one extra row, so a page that
 *    exactly fills the limit is not reported as having more;
 *  - a participant name is looked up at most once per cooldown, so a missing
 *    profile cannot turn every page load into a Graph request;
 *  - a fact-checked auto-reply draft is surfaced, and a truncated/invalid one
 *    is dropped rather than rendered.
 *
 * The route is bundled for real and served over Express; every collaborator is
 * replaced, so no database row, Clerk session or Graph request is involved.
 */

const here = path.dirname(fileURLToPath(import.meta.url));

async function withMetaInboxRoute(run) {
  globalThis.__inboxTest = {
    ownerId: "owner-1",
    workspaceId: "workspace-1",
    tables: {},
    graphCalls: [],
    graphBody: { name: "سارة علي", username: "sara" },
    graphStatus: 200,
  };
  const dir = await mkdtemp(path.join(here, ".inbox-route-test-"));
  const outfile = path.join(dir, "route.mjs");
  const stubs = {
    "@workspace/db": `
      const x = globalThis.__inboxTest;
      const table = (name) => ({ name });
      export const menaMetaAutoReplyJobs = table("menaMetaAutoReplyJobs");
      export const menaMetaConnections = table("menaMetaConnections");
      export const menaMetaInboxItems = table("menaMetaInboxItems");
      export const menaMetaWebhookSubscriptions = table("menaMetaWebhookSubscriptions");
      const project = (fields, rows) => {
        if (fields && "lastEventAt" in fields) {
          const latest = rows.reduce(
            (max, row) => (row.occurredAt && (!max || row.occurredAt > max) ? row.occurredAt : max),
            null,
          );
          return [{ lastEventAt: latest }];
        }
        if (!fields) return rows;
        return rows.map((row) => {
          const picked = {};
          for (const [key, column] of Object.entries(fields)) {
            // A whole-table selection (item: menaMetaInboxItems) yields the
            // row itself; a named column yields that column.
            if (column && typeof column === "object" && "name" in column) {
              picked[key] = row;
            } else if (key in row) {
              picked[key] = row[key];
            }
          }
          return picked;
        });
      };
      export const db = {
        select(fields) {
          return { from: (t) => {
            const rows = project(fields, x.tables[t.name] ?? []);
            return {
              where() { return this; },
              orderBy() { return this; },
              leftJoin() { return this; },
              limit() { return rows; },
              then(resolve) { return resolve(rows); },
            };
          } };
        },
        update() {
          return { set() { return this; }, where() { return this; }, then(r) { return r(); } };
        },
      };
    `,
    "../lib/owner-access": `
      const x = globalThis.__inboxTest;
      export const requireOwnerId = (_req, res) => {
        if (!x.ownerId) {
          res.status(401).json({ error: "سجّل الدخول أولاً." });
          return null;
        }
        return x.ownerId;
      };
    `,
    "../lib/workspace-context": `
      const x = globalThis.__inboxTest;
      export const requireWorkspace = (_req, _res, next) => next();
      export const requestWorkspaceId = () => x.workspaceId;
    `,
    "../lib/meta-connection-token.ts": `
      export const metaConnectionAccessToken = async () => "meta-token";
    `,
    "../lib/meta-graph-config": `
      export const getMetaGraphVersion = () => "v21.0";
    `,
    "../lib/logger.ts": `
      export const logger = { error() {}, warn() {}, info() {} };
    `,
  };
  const plugin = {
    name: "isolated-inbox-dependencies",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => {
        const tail = args.path.split("/").at(-1);
        const hit = stubs[args.path] ? args.path : stubs[tail] ? tail : null;
        return hit ? { path: hit, namespace: "mock" } : undefined;
      });
      builder.onLoad({ filter: /.*/, namespace: "mock" }, (args) => ({
        contents: stubs[args.path],
        loader: "js",
      }));
    },
  };
  const realFetch = globalThis.fetch;
  let server;
  let module;
  try {
    const built = await build({
      entryPoints: [path.join(here, "meta-inbox.ts")],
      bundle: true,
      write: false,
      format: "esm",
      platform: "node",
      packages: "external",
      outfile,
      plugins: [plugin],
      logLevel: "silent",
    });
    await writeFile(outfile, built.outputFiles[0].contents);
    module = await import(pathToFileURL(outfile).href);
    const app = express();
    app.use(express.json());
    app.use("/api", module.default);
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => {
      server.once("listening", resolve);
    });
    const { port } = server.address();
    globalThis.fetch = async (url, options) => {
      const target = String(url);
      if (!target.includes("graph.facebook.com")) {
        return realFetch(url, options);
      }
      globalThis.__inboxTest.graphCalls.push(target);
      return {
        ok: globalThis.__inboxTest.graphStatus === 200,
        status: globalThis.__inboxTest.graphStatus,
        json: async () => globalThis.__inboxTest.graphBody,
      };
    };
    await run(`http://127.0.0.1:${port}/api`, module);
  } finally {
    globalThis.fetch = realFetch;
    if (server) {
      await new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    }
    delete globalThis.__inboxTest;
    await rm(dir, { recursive: true, force: true });
  }
}

const item = (id, occurredAt, extra = {}) => ({
  id,
  platform: "instagram",
  kind: "comment",
  externalId: `ext-${id}`,
  conversationId: "conv-1",
  parentId: null,
  actorId: `actor-${id}`,
  actorName: null,
  text: "متى يتوفر؟",
  metadata: {},
  occurredAt: new Date(occurredAt),
  replyText: null,
  repliedAt: null,
  replyStatus: null,
  ...extra,
});

const get = (base, query = "") => fetch(`${base}/social/meta-inbox${query}`);

test("invalid filters, page size and cursor are refused before querying", async () => {
  await withMetaInboxRoute(async (base) => {
    for (const query of [
      "?platform=tiktok",
      "?kind=like",
      "?limit=0",
      "?limit=101",
      "?limit=abc",
      "?cursor=not-base64-json",
    ]) {
      const res = await get(base, query);
      assert.equal(res.status, 400, query);
    }
    assert.deepEqual(globalThis.__inboxTest.graphCalls, []);
  });
});

test("an anonymous caller is refused", async () => {
  await withMetaInboxRoute(async (base) => {
    globalThis.__inboxTest.ownerId = null;
    const res = await get(base);
    assert.equal(res.status, 401);
  });
});

test("a full page reports hasMore and a cursor; a short page does not", async () => {
  await withMetaInboxRoute(async (base) => {
    globalThis.__inboxTest.tables.menaMetaInboxItems = [
      item("i1", "2026-12-10T00:00:00Z"),
      item("i2", "2026-12-09T00:00:00Z"),
      item("i3", "2026-12-08T00:00:00Z"),
    ];
    globalThis.__inboxTest.tables.menaMetaConnections = [
      {
        pageId: "page-1",
        instagramUserId: "ig-1",
      },
    ];
    globalThis.__inboxTest.tables.menaMetaWebhookSubscriptions = [];

    const full = await get(base, "?limit=2");
    assert.equal(full.status, 200);
    const fullBody = await full.json();
    assert.equal(fullBody.hasMore, true);
    assert.ok(fullBody.nextCursor);
    assert.equal(fullBody.items.length, 2);

    const last = fullBody.items.at(-1);
    // The cursor names the last row of the page, so the next request continues
    // after it. The fake store holds only what is left, which is what the real
    // where clause would have selected.
    globalThis.__inboxTest.tables.menaMetaInboxItems = [
      item("i3", "2026-12-08T00:00:00Z"),
    ];
    const next = await get(
      base,
      `?limit=2&cursor=${encodeURIComponent(fullBody.nextCursor)}`,
    );
    assert.equal(next.status, 200);
    const nextBody = await next.json();
    assert.equal(nextBody.hasMore, false);
    assert.equal(nextBody.nextCursor, null);
    assert.equal(nextBody.items.length, 1);
    assert.equal(nextBody.items[0].id, "i3");

    // The webhook block is the operator's view of the same route.
    assert.equal(fullBody.webhook.accounts.facebook, "page-1");
    assert.equal(fullBody.webhook.accounts.instagram, "ig-1");
    assert.equal(fullBody.webhook.lastEventAt, "2026-12-10T00:00:00.000Z");
    assert.deepEqual(fullBody.webhook.subscriptions, {});
    assert.equal(last.id, "i2");
  });
});

test("a participant name is resolved once and then skipped until the cooldown lapses", async () => {
  await withMetaInboxRoute(async (base, module) => {
    globalThis.__inboxTest.tables.menaMetaInboxItems = [
      item("i1", "2026-12-10T00:00:00Z"),
    ];
    globalThis.__inboxTest.tables.menaMetaConnections = [
      { pageId: "page-1", instagramUserId: null },
    ];
    globalThis.__inboxTest.tables.menaMetaWebhookSubscriptions = [];

    const first = await (await get(base)).json();
    assert.equal(first.items[0].actorName, "سارة علي");
    assert.equal(globalThis.__inboxTest.graphCalls.length, 1);

    // The name is now stored on the row, so no second lookup is needed; the
    // cooldown is what protects the case where the write did not stick.
    module.recordActorProfileLookupCooldown(
      "workspace-1",
      "instagram",
      "actor-i1",
      60_000,
    );
    globalThis.__inboxTest.tables.menaMetaInboxItems = [
      item("i1", "2026-12-10T00:00:00Z", { actorName: null }),
    ];
    await (await get(base)).json();
    assert.equal(globalThis.__inboxTest.graphCalls.length, 1);
  });
});

test("a saved auto-reply draft is surfaced only when it is well formed", async () => {
  await withMetaInboxRoute(async (base) => {
    globalThis.__inboxTest.tables.menaMetaInboxItems = [
      item("i1", "2026-12-10T00:00:00Z", {
        actorName: "سارة",
        metadata: {
          autoReplyDraft: { text: "سنوافيك قريبًا", code: "OUT_OF_STOCK" },
        },
      }),
      item("i2", "2026-12-09T00:00:00Z", {
        actorName: "سارة",
        metadata: { autoReplyDraft: { text: "x".repeat(4001) } },
      }),
      item("i3", "2026-12-08T00:00:00Z", { actorName: "سارة", metadata: {} }),
    ];
    globalThis.__inboxTest.tables.menaMetaConnections = [];
    globalThis.__inboxTest.tables.menaMetaWebhookSubscriptions = [];

    const body = await (await get(base, "?limit=10")).json();
    assert.deepEqual(body.items[0].autoReplyDraft, {
      text: "سنوافيك قريبًا",
      code: "OUT_OF_STOCK",
      at: null,
    });
    assert.equal(body.items[1].autoReplyDraft, null);
    assert.equal(body.items[2].autoReplyDraft, null);
  });
});
