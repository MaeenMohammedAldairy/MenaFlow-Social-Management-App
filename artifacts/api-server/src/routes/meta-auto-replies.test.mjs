import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import express from "express";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * `/api/social/meta-auto-replies` (GET/PUT) and `.../test`.
 *
 * The reply text is covered by `lib/meta-auto-reply.test.mjs`; what is pinned
 * here is the route's policy, which is where a merchant could otherwise turn on
 * automatic replies to comments from strangers:
 *
 *  - settings are validated as a whole, and `enabled` with no channel is a 400
 *    rather than a silent no-op;
 *  - enabling requires a linked Meta account, a ready channel (token, webhook
 *    subscription, AI key, permission) and a test already run with these exact
 *    settings — the same contract as the WhatsApp channel;
 *  - turning replies off settles queued jobs as `AUTOMATION_DISABLED`.
 *
 * The route is bundled for real and served over Express; every collaborator is
 * replaced, so no database row, Meta call or AI provider is involved.
 */

const here = path.dirname(fileURLToPath(import.meta.url));

const SETTINGS = {
  enabled: false,
  facebookMessagesEnabled: false,
  facebookCommentsEnabled: false,
  instagramMessagesEnabled: false,
  instagramCommentsEnabled: false,
  language: "ar",
  tone: "friendly_professional",
  instructions: "رد مهذب",
};

async function withMetaAutoReplyRoute(run) {
  globalThis.__metaAutoReplyTest = {
    ownerId: "owner-1",
    workspaceId: "workspace-1",
    connection: {
      pageId: "page-1",
      instagramUserId: "ig-1",
      grantedPermissions: [],
      authorizationVerifiedAt: new Date("2026-12-01T00:00:00Z"),
      accessTokenExpiresAt: null,
    },
    subscriptions: [
      {
        platform: "facebook",
        accountId: "page-1",
        subscribedFields: ["messages", "feed"],
        subscribedAt: new Date("2026-12-01T00:00:00Z"),
      },
      {
        platform: "instagram",
        accountId: "ig-1",
        subscribedFields: ["messages", "comments"],
        subscribedAt: new Date("2026-12-01T00:00:00Z"),
      },
    ],
    existingSettings: null,
    saved: [],
    jobsSettled: [],
    reply: "وعليكم السلام، سنوافيك قريبًا.",
  };
  const dir = await mkdtemp(path.join(here, ".meta-auto-reply-route-test-"));
  const outfile = path.join(dir, "route.mjs");
  const stubs = {
    "@workspace/db": `
      const x = globalThis.__metaAutoReplyTest;
      const table = (name) => ({ name });
      export const menaMetaAutoReplyJobs = table("menaMetaAutoReplyJobs");
      export const menaMetaAutoReplySettings = table("menaMetaAutoReplySettings");
      export const menaMetaConnections = table("menaMetaConnections");
      export const menaMetaInboxItems = table("menaMetaInboxItems");
      export const menaMetaWebhookSubscriptions = table("menaMetaWebhookSubscriptions");
      export const productPublicationJobs = table("productPublicationJobs");
      export const posts = table("posts");
      export const productPosts = table("productPosts");
      export const products = table("products");
      const rowsFor = (name) => {
        if (name === "menaMetaConnections") return x.connection ? [x.connection] : [];
        if (name === "menaMetaWebhookSubscriptions") return x.subscriptions;
        if (name === "menaMetaAutoReplySettings") {
          return x.existingSettings ? [x.existingSettings] : [];
        }
        return [];
      };
      export const db = {
        select() {
          return { from: (t) => {
            const rows = rowsFor(t.name);
            return {
              where() { return this; },
              groupBy() { return this; },
              limit() { return rows; },
              then(resolve) { return resolve(rows); },
            };
          } };
        },
        insert(t) {
          return { values() {
            return {
              onConflictDoUpdate() {
                return { returning() { x.saved.push(t.name); return [{ ...x.existingSettings, ...x.pendingValues }]; } };
              },
            };
          } };
        },
        update() {
          return { set(patch) {
            return {
              where() { return this; },
              then(resolve) { x.jobsSettled.push(patch); return resolve(); },
            };
          } };
        },
        transaction(operation) {
          return operation({
            insert(t) {
              return { values(v) {
                x.pendingValues = v;
                return { onConflictDoUpdate() { return { returning() { x.saved.push(t.name); return [v]; } }; } };
              } };
            },
            update() {
              return { set(patch) {
                return { where() { return this; }, then(resolve) { x.jobsSettled.push(patch); return resolve(); } };
              } };
            },
          });
        },
      };
    `,
    "../lib/owner-access": `
      const x = globalThis.__metaAutoReplyTest;
      export const requireOwnerId = (_req, res) => {
        if (!x.ownerId) {
          res.status(401).json({ error: "سجّل الدخول أولاً." });
          return null;
        }
        return x.ownerId;
      };
    `,
    "../lib/workspace-context": `
      const x = globalThis.__metaAutoReplyTest;
      export const requireWorkspace = (_req, _res, next) => next();
      export const requestWorkspaceId = () => x.workspaceId;
    `,
    "../lib/whatsapp-auto-reply-policy": `
      export const autoReplySettingsHash = (settings) =>
        settings.language + "|" + settings.tone + "|" + settings.instructions;
    `,
    "../lib/meta-auto-reply": `
      const x = globalThis.__metaAutoReplyTest;
      export const generateMetaAutoReply = async () => x.reply;
      export const metaPostSearchText = (message) => message;
      export const requestedMetaProductImages = () => false;
    `,
    "../lib/auto-reply-catalog": `
      export const resolveAutoReplyCatalogContext = async () => ({
        matchingProduct: null,
        catalogSummary: [],
        matchingProductCandidates: [],
        totalVerifiedProducts: 0,
        isNewArrivalsQuery: false,
      });
      export const toMetaAutoReplyProductContext = (product) => product;
    `,
    "../lib/meta-oauth": `
      export const missingMetaIntegrationPermissions = () => [];
      export const metaAutoReplyPermission = () => "pages_manage_engagement";
    `,
    "../lib/inbound-diagnostics": `
      export const metaInboundDiagnostics = (input) => ({
        lastInboxItemAt: input.lastInboxItemAt,
        inboxItemCount: input.inboxItemCount,
        verifyTokenConfigured: input.verifyTokenConfigured,
        appSecretConfigured: input.appSecretConfigured,
        queuedJobErrorCodes: input.queuedJobErrorCodes,
      });
    `,
    "../lib/inbound-delivery-log": `
      export const fetchInboundWebhookAttempts = async () => [];
    `,
    "./product-route-helpers": `
      export const mediaRequestOrigin = () => null;
      export const mediaUrls = () => [];
      export const productMediaPreviews = () => [];
    `,
    "../lib/ai-route-error": `
      export const classifyAiRouteError = (error, fallback) => ({
        status: error instanceof Error && error.message.startsWith("MISSING_") ? 503 : 502,
        reason: error instanceof Error ? error.message : "PROVIDER_ERROR",
        message: fallback ?? "تعذّر إنشاء الرد التجريبي الآن. أعد المحاولة بعد قليل.",
      });
    `,
    "../lib/logger": `
      export const logger = { error() {}, warn() {}, info() {} };
    `,
    "../lib/value-utils.ts": `
      export const isRecord = (value) => Boolean(value && typeof value === "object" && !Array.isArray(value));
    `,
  };
  const plugin = {
    name: "isolated-meta-auto-reply-dependencies",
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
  const openaiKey = process.env.OPENAI_API_KEY;
  const verifyToken = process.env.MENA_META_WEBHOOK_VERIFY_TOKEN;
  process.env.OPENAI_API_KEY = "test-key";
  process.env.MENA_META_WEBHOOK_VERIFY_TOKEN = "verify-token";
  let server;
  try {
    const built = await build({
      entryPoints: [path.join(here, "meta-auto-replies.ts")],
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
    await run(`http://127.0.0.1:${port}/api`);
  } finally {
    if (openaiKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = openaiKey;
    if (verifyToken === undefined)
      delete process.env.MENA_META_WEBHOOK_VERIFY_TOKEN;
    else process.env.MENA_META_WEBHOOK_VERIFY_TOKEN = verifyToken;
    if (server) {
      await new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    }
    delete globalThis.__metaAutoReplyTest;
    await rm(dir, { recursive: true, force: true });
  }
}

const put = (base, payload) =>
  fetch(`${base}/social/meta-auto-replies`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });

test("an anonymous caller is refused", async () => {
  await withMetaAutoReplyRoute(async (base) => {
    globalThis.__metaAutoReplyTest.ownerId = null;
    assert.equal((await fetch(`${base}/social/meta-auto-replies`)).status, 401);
    assert.equal((await put(base, SETTINGS)).status, 401);
    assert.equal(
      (
        await fetch(`${base}/social/meta-auto-replies/test`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...SETTINGS, message: "مرحبا" }),
        })
      ).status,
      401,
    );
  });
});

test("settings are validated as a whole and enabling needs a channel", async () => {
  await withMetaAutoReplyRoute(async (base) => {
    for (const payload of [
      { ...SETTINGS, language: "klingon" },
      { ...SETTINGS, tone: "shy" },
      { ...SETTINGS, enabled: "yes" },
      { ...SETTINGS, instructions: "x".repeat(2001) },
      { ...SETTINGS, enabled: true },
      "not-an-object",
    ]) {
      const res = await put(base, payload);
      assert.equal(res.status, 400, JSON.stringify(payload).slice(0, 40));
    }
    const noChannel = await put(base, { ...SETTINGS, enabled: true });
    assert.equal(
      (await noChannel.json()).code,
      "META_AUTO_REPLY_CHANNEL_REQUIRED",
    );
    assert.deepEqual(globalThis.__metaAutoReplyTest.saved, []);
  });
});

test("enabling requires a linked account, a ready channel and a prior test", async () => {
  await withMetaAutoReplyRoute(async (base) => {
    const enabled = {
      ...SETTINGS,
      enabled: true,
      facebookMessagesEnabled: true,
    };

    globalThis.__metaAutoReplyTest.connection = null;
    const unlinked = await put(base, enabled);
    assert.equal(unlinked.status, 409);

    globalThis.__metaAutoReplyTest.connection = {
      pageId: "page-1",
      instagramUserId: null,
      grantedPermissions: [],
      authorizationVerifiedAt: new Date("2026-12-01T00:00:00Z"),
      accessTokenExpiresAt: null,
    };
    globalThis.__metaAutoReplyTest.subscriptions = [];
    const notReady = await put(base, enabled);
    assert.equal(notReady.status, 409);
    assert.equal((await notReady.json()).code, "META_AUTO_REPLY_NOT_READY");

    // Restore a ready channel; the missing piece is now the test hash.
    globalThis.__metaAutoReplyTest.connection = {
      pageId: "page-1",
      instagramUserId: "ig-1",
      grantedPermissions: [],
      authorizationVerifiedAt: new Date("2026-12-01T00:00:00Z"),
      accessTokenExpiresAt: null,
    };
    globalThis.__metaAutoReplyTest.subscriptions = [
      {
        platform: "facebook",
        accountId: "page-1",
        subscribedFields: ["messages", "feed"],
        subscribedAt: new Date("2026-12-01T00:00:00Z"),
      },
    ];
    const untested = await put(base, enabled);
    assert.equal(untested.status, 409);
    assert.equal((await untested.json()).code, "META_AUTO_REPLY_NOT_TESTED");

    assert.deepEqual(globalThis.__metaAutoReplyTest.saved, []);
  });
});

test("a tested configuration is saved, and disabling settles queued jobs", async () => {
  await withMetaAutoReplyRoute(async (base) => {
    globalThis.__metaAutoReplyTest.existingSettings = {
      language: "ar",
      tone: "friendly_professional",
      instructions: "رد مهذب",
      autoReplyTestedHash: "ar|friendly_professional|رد مهذب",
    };
    const enabled = {
      ...SETTINGS,
      enabled: true,
      facebookMessagesEnabled: true,
    };
    const saved = await put(base, enabled);
    assert.equal(saved.status, 200);
    const body = await saved.json();
    assert.equal(body.enabled, true);
    assert.equal(body.facebookMessagesEnabled, true);
    assert.deepEqual(globalThis.__metaAutoReplyTest.saved, [
      "menaMetaAutoReplySettings",
    ]);
    assert.deepEqual(globalThis.__metaAutoReplyTest.jobsSettled, []);

    const disabled = await put(base, { ...SETTINGS, enabled: false });
    assert.equal(disabled.status, 200);
    const settled = globalThis.__metaAutoReplyTest.jobsSettled.at(-1);
    assert.equal(settled.status, "skipped");
    assert.equal(settled.errorCode, "AUTOMATION_DISABLED");
  });
});

test("the test endpoint validates input and reports an unconfigured AI provider", async () => {
  await withMetaAutoReplyRoute(async (base) => {
    const post = (payload) =>
      fetch(`${base}/social/meta-auto-replies/test`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });

    assert.equal((await post({ ...SETTINGS, message: "" })).status, 400);
    assert.equal(
      (await post({ ...SETTINGS, message: "x".repeat(1001) })).status,
      400,
    );
    assert.equal((await post({ message: "مرحبا" })).status, 400);

    delete process.env.OPENAI_API_KEY;
    const unconfigured = await post({ ...SETTINGS, message: "مرحبا" });
    assert.equal(unconfigured.status, 503);
    assert.match((await unconfigured.json()).error, /تعذّر إنشاء الرد التجريبي/);
  });
});
