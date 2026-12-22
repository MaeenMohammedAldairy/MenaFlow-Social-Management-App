import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import express from "express";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * `GET /api/social/account-details/:platform` — the per-channel insights screen.
 *
 * The Meta Graph mapping is pure and already exercised indirectly; what is
 * pinned here is the route's half of the contract:
 *
 *  - the platform is a closed set, and an unknown one is a 400 rather than a
 *    Facebook call for a platform that does not exist;
 *  - a workspace with no connection gets a 404, and Instagram additionally
 *    requires the professional account link;
 *  - WhatsApp's provider state is mapped to the states the app renders, with a
 *    missing instance reported as `missing` rather than as a generic failure;
 *  - a Meta outage degrades to a 200 with an Arabic issue instead of a 502, so
 *    the merchant still sees the connection and its permissions.
 *
 * The route is bundled for real and served over Express; every collaborator is
 * replaced, so no database row, Clerk session or Graph request is involved.
 */

const here = path.dirname(fileURLToPath(import.meta.url));

/** A thenable query builder: `await db.select()...where()` and `.limit(n)`. */
function query(rows) {
  const builder = {
    where() {
      return builder;
    },
    orderBy() {
      return builder;
    },
    innerJoin() {
      return builder;
    },
    limit() {
      return rows;
    },
    then(resolve) {
      return resolve(rows);
    },
  };
  return builder;
}

async function withAccountDetailsRoute(run) {
  globalThis.__accountTest = {
    ownerId: "owner-1",
    workspaceId: "workspace-1",
    tables: {},
    providerState: "open",
    graphStatus: 200,
    graphBody: {},
    graphCalls: [],
  };
  const dir = await mkdtemp(path.join(here, ".account-route-test-"));
  const outfile = path.join(dir, "route.mjs");
  const stubs = {
    "@workspace/db": `
      const x = globalThis.__accountTest;
      const table = (name) => ({ name });
      export const menaMetaConnections = table("menaMetaConnections");
      export const menaPostActivityEvents = table("menaPostActivityEvents");
      export const menaWhatsAppConnections = table("menaWhatsAppConnections");
      export const menaWhatsAppGroupSelections = table("menaWhatsAppGroupSelections");
      export const menaWhatsAppMessages = table("menaWhatsAppMessages");
      export const menaWhatsAppSyncStates = table("menaWhatsAppSyncStates");
      export const posts = table("posts");
      // Projects the selected fields the way the real Drizzle builder would, so
      // a count() or max() selection does not come back as a bare row.
      const project = (fields, rows) => {
        if (fields && "count" in fields) return [{ count: rows.length }];
        if (fields && "lastSyncedAt" in fields) {
          const latest = rows.reduce(
            (max, row) => (row.lastSyncedAt && (!max || row.lastSyncedAt > max) ? row.lastSyncedAt : max),
            null,
          );
          return [{ lastSyncedAt: latest }];
        }
        if (!fields) return rows;
        return rows.map((row) => {
          const picked = {};
          for (const key of Object.keys(fields)) {
            if (key in row) picked[key] = row[key];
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
              innerJoin() { return this; },
              limit() { return rows; },
              then(resolve) { return resolve(rows); },
            };
          } };
        },
      };
    `,
    "../lib/owner-access": `
      const x = globalThis.__accountTest;
      // Same shape as lib/owner-access.ts: it answers 401 itself, so a null
      // identity must not leave the request hanging.
      export const requireOwnerId = (_req, res) => {
        if (!x.ownerId) {
          res.status(401).json({ error: "سجّل الدخول أولاً." });
          return null;
        }
        return x.ownerId;
      };
    `,
    "../lib/workspace-context": `
      const x = globalThis.__accountTest;
      export const requireWorkspace = (_req, _res, next) => next();
      export const requestWorkspaceId = () => x.workspaceId;
    `,
    "../lib/meta-connection-token.ts": `
      export const metaConnectionAccessToken = async () => "meta-token";
    `,
    "../lib/meta-graph-config": `
      export const getMetaGraphVersion = () => "v21.0";
    `,
    "../lib/whatsapp-evolution": `
      const x = globalThis.__accountTest;
      export class EvolutionApiError extends Error {
        constructor(statusCode) { super("evolution"); this.statusCode = statusCode; }
      }
      export const evolutionConnectionState = async () => x.providerState;
    `,
    "./whatsapp-route-errors": `
      export const evolutionErrorResponse = (res) => res.status(502).json({ error: "evolution" });
    `,
    "../lib/facebook-performance": `
      export const buildFacebookPerformance = () => ({ posts: [] });
    `,
    "../lib/whatsapp-connection-reactivation.ts": `export const mayReactivateWhatsAppConnection = async () => true;`,
    "../lib/logger.ts": `
      export const logger = { error() {}, warn() {}, info() {} };
    `,
  };
  const plugin = {
    name: "isolated-account-dependencies",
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
  try {
    const built = await build({
      entryPoints: [path.join(here, "account-details.ts")],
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
    const route = (await import(pathToFileURL(outfile).href)).default;
    const app = express();
    app.use(express.json());
    app.use("/api", route);
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => {
      server.once("listening", resolve);
    });
    const { port } = server.address();
    // Only Meta's Graph host is stubbed; the test's own HTTP requests to the
    // local Express server must still go through the real fetch.
    globalThis.fetch = async (url, options) => {
      const target = String(url);
      if (!target.includes("graph.facebook.com")) {
        return realFetch(url, options);
      }
      globalThis.__accountTest.graphCalls.push(target);
      return {
        ok: globalThis.__accountTest.graphStatus === 200,
        status: globalThis.__accountTest.graphStatus,
        json: async () => globalThis.__accountTest.graphBody,
      };
    };
    await run(`http://127.0.0.1:${port}/api`);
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
    delete globalThis.__accountTest;
    await rm(dir, { recursive: true, force: true });
  }
}

const get = (base, platform) =>
  fetch(`${base}/social/account-details/${platform}`);

test("an unknown platform is a 400 before any provider is contacted", async () => {
  await withAccountDetailsRoute(async (base) => {
    const res = await get(base, "tiktok");
    assert.equal(res.status, 400);
    assert.deepEqual(globalThis.__accountTest.graphCalls, []);
  });
});

test("an anonymous caller is refused", async () => {
  await withAccountDetailsRoute(async (base) => {
    globalThis.__accountTest.ownerId = null;
    const res = await get(base, "whatsapp");
    assert.equal(res.status, 401);
  });
});

test("whatsapp maps the provider state and reports the saved message count", async () => {
  await withAccountDetailsRoute(async (base) => {
    globalThis.__accountTest.providerState = "open";
    globalThis.__accountTest.tables.menaWhatsAppConnections = [
      {
        instanceName: "instance-1",
        phoneNumber: "+967770000000",
        connectedAt: new Date("2026-12-01T00:00:00Z"),
        autoSyncEnabled: true,
      },
    ];
    globalThis.__accountTest.tables.menaWhatsAppGroupSelections = [
      { groupJid: "g1", groupName: "مجموعة العمل" },
    ];
    globalThis.__accountTest.tables.menaWhatsAppSyncStates = [
      { lastSyncedAt: new Date("2026-12-10T00:00:00Z") },
    ];
    globalThis.__accountTest.tables.menaWhatsAppMessages = [
      {
        id: "m1",
        groupJid: "g1",
        textBody: "مرحبا",
        caption: null,
        messageType: "textMessage",
        messageTimestamp: new Date("2026-12-09T00:00:00Z"),
        createdAt: new Date("2026-12-09T00:00:00Z"),
        source: "whatsapp",
      },
      {
        id: "m2",
        groupJid: "g1",
        textBody: null,
        caption: "صورة",
        messageType: "imageMessage",
        messageTimestamp: null,
        createdAt: new Date("2026-12-08T00:00:00Z"),
        source: "whatsapp",
      },
    ];

    const res = await get(base, "whatsapp");
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.platform, "whatsapp");
    assert.equal(body.connectionState, "connected");
    assert.equal(body.accountName, "+967770000000");
    assert.deepEqual(body.metrics, [
      { key: "messages", label: "الرسائل المحفوظة", value: 2 },
      { key: "groups", label: "المجموعات المحددة", value: 1 },
    ]);
    assert.deepEqual(body.groups, [
      { groupJid: "g1", groupName: "مجموعة العمل" },
    ]);
    assert.equal(body.messages[0].text, "مرحبا");
    assert.equal(body.messages[1].text, "صورة");
  });
});

test("whatsapp reports a missing provider instance instead of failing", async () => {
  await withAccountDetailsRoute(async (base) => {
    globalThis.__accountTest.providerState = "missing";
    globalThis.__accountTest.tables.menaWhatsAppConnections = [
      {
        instanceName: "instance-1",
        phoneNumber: null,
        connectedAt: new Date("2026-12-01T00:00:00Z"),
        autoSyncEnabled: false,
      },
    ];
    const res = await get(base, "whatsapp");
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.connectionState, "missing");
    assert.equal(body.accountName, "instance-1");
    assert.deepEqual(body.permissions.missing, ["اتصال واتساب نشط"]);
  });
});

test("instagram requires the professional account link", async () => {
  await withAccountDetailsRoute(async (base) => {
    globalThis.__accountTest.tables.menaMetaConnections = [
      {
        pageId: "page-1",
        pageName: "متجري",
        instagramUserId: null,
        instagramUsername: null,
        connectedAt: new Date("2026-12-01T00:00:00Z"),
      },
    ];
    const res = await get(base, "instagram");
    assert.equal(res.status, 404);
    assert.match((await res.json()).error, /غير مربوط/);
  });
});

test("a Meta outage degrades to a readable issue rather than a 502", async () => {
  await withAccountDetailsRoute(async (base) => {
    globalThis.__accountTest.graphStatus = 500;
    globalThis.__accountTest.graphBody = { error: { message: "server error" } };
    globalThis.__accountTest.tables.menaMetaConnections = [
      {
        pageId: "page-1",
        pageName: "متجري",
        instagramUserId: "ig-1",
        instagramUsername: "store",
        connectedAt: new Date("2026-12-01T00:00:00Z"),
      },
    ];
    const res = await get(base, "facebook");
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.accountId, "page-1");
    assert.equal(body.connectionState, "connected");
    assert.deepEqual(body.metrics, []);
    assert.ok(body.issues.length > 0);
    // Arabic only: the raw Graph message must not reach the merchant.
    for (const issue of body.issues) {
      assert.match(issue, /[؀-ۿ]/);
    }
  });
});
