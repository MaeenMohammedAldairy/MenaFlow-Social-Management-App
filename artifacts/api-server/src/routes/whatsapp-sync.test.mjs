import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import express from "express";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * `/api/social/whatsapp/...` — the sync trigger, settings, status and the
 * Evolution webhook entry point.
 *
 * `lib/whatsapp-sync.ts` owns the run machinery and has its own suites; what is
 * pinned here is the route's half:
 *
 *  - the Evolution webhook is authenticated by the shared secret and answers
 *    401 on a wrong key *before* any instance lookup, so a misconfigured
 *    Evolution cannot silently look like "nothing arrived";
 *  - the webhook is idempotent: a redelivered event is `200 {duplicate:true}`,
 *    and a persistence failure is a 500 rather than a false success;
 *  - sync settings accept only the four known boolean keys — an unknown key is
 *    refused rather than ignored, which is how a typo silently disables a
 *    setting the merchant believed they changed;
 *  - only the workspace owner may change sync settings or cancel a run.
 *
 * The route is bundled for real and served over Express; every collaborator is
 * replaced, so no database row, Evolution call or Clerk session is involved.
 */

const here = path.dirname(fileURLToPath(import.meta.url));

async function withWhatsAppSyncRoute(run) {
  globalThis.__syncTest = {
    ownerId: "owner-1",
    userId: "user-1",
    workspaceId: "workspace-1",
    role: "owner",
    connection: {
      instanceName: "instance-1",
      status: "connected",
      phoneNumber: "+967770000000",
    },
    rows: [],
    updates: [],
    updateResults: [],
    enqueued: [],
    enqueueOk: true,
    webhookSecret: "secret",
    operatorAllowed: false,
  };
  const dir = await mkdtemp(path.join(here, ".sync-route-test-"));
  const outfile = path.join(dir, "route.mjs");
  const stubs = {
    "@workspace/db": `
      const x = globalThis.__syncTest;
      const table = (name) => ({ name });
      export const menaWhatsAppConnections = table("menaWhatsAppConnections");
      export const menaWhatsAppGroups = table("menaWhatsAppGroups");
      export const menaWhatsAppGroupJids = table("menaWhatsAppGroupJids");
      export const menaWhatsAppGroupSelections = table("menaWhatsAppGroupSelections");
      export const menaWhatsAppMessages = table("menaWhatsAppMessages");
      export const menaWhatsAppSyncStates = table("menaWhatsAppSyncStates");
      export const posts = table("posts");
      export const productExtractionSources = table("productExtractionSources");
      const rowsFor = (name) => {
        if (name === "menaWhatsAppConnections") return x.connection ? [x.connection] : [];
        if (name === "menaWhatsAppSyncStates") return x.updateResults.length ? x.updateResults.shift() : [];
        return x.rows;
      };
      export const db = {
        select() {
          return { from: (t) => {
            const rows = rowsFor(t.name);
            return {
              where() { return this; },
              limit() { return rows; },
              then(resolve) { return resolve(rows); },
            };
          } };
        },
        update(t) {
          return { set(patch) {
            return {
              where() { return this; },
              returning() {
                x.updates.push({ table: t.name, patch });
                return x.updateResults.length ? x.updateResults.shift() : [];
              },
              then(resolve) { x.updates.push({ table: t.name, patch }); return resolve(); },
            };
          } };
        },
      };
    `,
    "@clerk/express": `
      const x = globalThis.__syncTest;
      export const getAuth = () => ({ userId: x.userId });
    `,
    "../lib/owner-access": `
      const x = globalThis.__syncTest;
      export const isLocalAuthDisabled = () => false;
      export const requireOwnerId = (_req, res) => {
        if (!x.ownerId) {
          res.status(401).json({ error: "سجّل الدخول أولاً." });
          return null;
        }
        return x.ownerId;
      };
    `,
    "../lib/owner-console.ts": `
      const x = globalThis.__syncTest;
      export const resolveOwnerConsoleAccess = () => ({
        allowed: x.operatorAllowed,
        mode: x.operatorAllowed ? "token" : "disabled",
        reason: x.operatorAllowed ? "ok" : "disabled",
        userId: x.operatorAllowed ? "operator" : null,
      });
    `,
    "../lib/workspace-context": `
      const x = globalThis.__syncTest;
      export const requireWorkspace = (_req, _res, next) => next();
      export const requestWorkspaceId = () => x.workspaceId;
      export const requestWorkspaceContext = () => ({
        workspaceId: x.workspaceId,
        userId: x.userId,
        role: x.role,
      });
    `,
    "../lib/whatsapp-evolution": `
      const x = globalThis.__syncTest;
      export class EvolutionApiError extends Error {
        constructor(statusCode) { super("evolution"); this.statusCode = statusCode; }
      }
      export const verifyWhatsAppWebhookSecret = (key) => key === x.webhookSecret;
      export const whatsappWebhookUrl = () => "https://evolution.test/webhook";
    `,
    "../lib/whatsapp-group-identity": `
      export const resolveWhatsAppGroupSyncTargets = (groups) => groups;
    `,
    "../lib/whatsapp-sync-status": `
      export const buildWhatsAppSyncStatusGroups = () => [];
    `,
    "../lib/whatsapp-sync-options": `
      export const hasEnabledWhatsAppSyncType = (options) =>
        Boolean(options.syncMessagesEnabled || options.syncImagesEnabled || options.syncVideosEnabled);
    `,
    "../lib/sync-run-control": `
      export const mapWithConcurrency = async (items, fn) => Promise.all(items.map(fn));
      export const resolveSyncGroupConcurrency = () => 2;
      export const resolveSyncHeartbeatMs = () => 1000;
    `,
    "../lib/whatsapp-sync": `
      export const ensureSyncState = async () => ({});
      export const updateSyncState = async () => {};
      export const cancelStaleWhatsAppSyncs = async () => {};
      export const createWhatsAppHistorySharedScanCache = () => ({});
      export const syncGroupHistory = async () => ({});
      export const touchWhatsAppSyncStatesHeartbeat = async () => {};
      export const trackActiveWhatsAppSyncStates = () => {};
      export const WHATSAPP_SYNC_STALE_THRESHOLD_MS = 1000;
      export const DEFAULT_WHATSAPP_HISTORY_IMPORT_LIMIT = 500;
      export const MAX_WHATSAPP_HISTORY_IMPORT_LIMIT = 2000;
    `,
    "../lib/inbound-webhook-diagnostics": `
      export const describeWhatsAppInboundOutcome = (outcome) => ({
        event: outcome,
        deliveryConfirmed: outcome === "ACCEPTED",
      });
      export const logInboundWebhookOutcome = () => {};
    `,
    "../lib/inbound-delivery-log": `
      export const recordInboundWebhookAttempt = async () => {};
    `,
    "../lib/whatsapp-webhook-self-heal": `
      export const repairWhatsAppInbound = async () => ({ reconfigured: true });
      export const orphanCleanupFromSweep = async () => ({});
    `,
    "../lib/whatsapp-orphan-instance-sweep": `
      export const sweepOrphanWhatsAppInstances = async () => ({});
    `,
    "../lib/whatsapp-orphan-instance-policy": `
      export const whatsappPhoneDigits = (value) => value;
    `,
    "../lib/whatsapp-webhook-inbox.ts": `
      const x = globalThis.__syncTest;
      export const enqueueWhatsAppWebhookDelivery = async (body) => {
        x.enqueued.push(body);
        if (x.enqueueThrows) throw new Error("persist failed");
        return x.enqueueOk;
      };
    `,
    "../lib/logger.ts": `
      export const logger = { error() {}, warn() {}, info() {} };
    `,
  };
  const plugin = {
    name: "isolated-sync-dependencies",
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
  let server;
  try {
    const built = await build({
      entryPoints: [path.join(here, "whatsapp-sync.ts")],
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
    app.use((req, _res, next) => {
      req.log = { warn() {}, error() {} };
      next();
    });
    app.use("/api", route);
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => {
      server.once("listening", resolve);
    });
    const { port } = server.address();
    await run(`http://127.0.0.1:${port}/api`);
  } finally {
    if (server) {
      await new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    }
    delete globalThis.__syncTest;
    await rm(dir, { recursive: true, force: true });
  }
}

const post = (base, pathname, payload, headers = {}) =>
  fetch(`${base}/social/whatsapp${pathname}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(payload),
  });

const put = (base, pathname, payload) =>
  fetch(`${base}/social/whatsapp${pathname}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });

test("the Evolution webhook refuses a wrong secret before any lookup", async () => {
  await withWhatsAppSyncRoute(async (base) => {
    const wrong = await post(
      base,
      "/webhook",
      { event: "messages.upsert" },
      { "x-evolution-api-key": "wrong" },
    );
    assert.equal(wrong.status, 401);
    assert.deepEqual(await wrong.json(), { ok: false });
    assert.deepEqual(globalThis.__syncTest.enqueued, []);

    const accepted = await post(
      base,
      "/webhook",
      { event: "messages.upsert" },
      { "x-evolution-api-key": "secret" },
    );
    assert.equal(accepted.status, 200);
    assert.deepEqual(await accepted.json(), { ok: true });
    assert.equal(globalThis.__syncTest.enqueued.length, 1);
  });
});

test("a redelivered webhook event is acknowledged as a duplicate, not re-enqueued", async () => {
  await withWhatsAppSyncRoute(async (base) => {
    globalThis.__syncTest.enqueueOk = false;
    const res = await post(
      base,
      "/webhook",
      { event: "messages.upsert" },
      { "x-evolution-api-key": "secret" },
    );
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, duplicate: true });
    assert.deepEqual(globalThis.__syncTest.enqueued, [
      { event: "messages.upsert" },
    ]);
  });
});

test("a persistence failure is a 500, never a false success", async () => {
  await withWhatsAppSyncRoute(async (base) => {
    globalThis.__syncTest.enqueueThrows = true;
    const res = await post(
      base,
      "/webhook",
      { event: "messages.upsert" },
      { "x-evolution-api-key": "secret" },
    );
    assert.equal(res.status, 500);
    assert.deepEqual(await res.json(), { ok: false });
  });
});

test("sync settings accept only the four known boolean keys", async () => {
  await withWhatsAppSyncRoute(async (base) => {
    for (const payload of [
      {},
      { autoSyncEnabled: "yes" },
      { typoMessagesEnabled: true },
      [],
      "nope",
    ]) {
      const res = await put(base, "/sync-settings", payload);
      assert.equal(res.status, 400, JSON.stringify(payload));
    }
    assert.deepEqual(globalThis.__syncTest.updates, []);

    globalThis.__syncTest.updateResults = [
      [
        {
          autoSyncEnabled: true,
          syncMessagesEnabled: true,
          syncImagesEnabled: false,
          syncVideosEnabled: false,
        },
      ],
    ];
    const saved = await put(base, "/sync-settings", { autoSyncEnabled: true });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).autoSyncEnabled, true);
    const update = globalThis.__syncTest.updates.at(-1);
    assert.equal(update.table, "menaWhatsAppConnections");
    assert.equal(update.patch.autoSyncEnabled, true);
  });
});

test("a member cannot change sync settings", async () => {
  await withWhatsAppSyncRoute(async (base) => {
    globalThis.__syncTest.role = "member";
    const res = await put(base, "/sync-settings", { autoSyncEnabled: true });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "WORKSPACE_MANAGEMENT_REQUIRED");
  });
});

test("sync-cancel validates its payload and reports a finished run", async () => {
  await withWhatsAppSyncRoute(async (base) => {
    const invalid = await post(base, "/sync-cancel", {
      groupId: "",
      startedAt: "nope",
    });
    assert.equal(invalid.status, 400);

    const finished = await post(base, "/sync-cancel", {
      groupId: "group-1",
      startedAt: "2026-12-10T00:00:00.000Z",
    });
    assert.equal(finished.status, 409);
  });
});

test("sync-now validates the history window and refuses a disconnected account", async () => {
  await withWhatsAppSyncRoute(async (base) => {
    const badWindow = await post(base, "/sync-now", {
      includeHistory: true,
      historyDays: 14,
      groupJid: "g1@s.whatsapp.net",
    });
    assert.equal(badWindow.status, 400);

    const badLimit = await post(base, "/sync-now", {
      includeHistory: true,
      historyLimit: 999999,
      groupJid: "g1@s.whatsapp.net",
    });
    assert.equal(badLimit.status, 400);

    globalThis.__syncTest.connection = {
      ...globalThis.__syncTest.connection,
      status: "disconnected",
    };
    const disconnected = await post(base, "/sync-now", {});
    assert.equal(disconnected.status, 409);
    assert.equal((await disconnected.json()).code, "WHATSAPP_NOT_CONNECTED");
  });
});
