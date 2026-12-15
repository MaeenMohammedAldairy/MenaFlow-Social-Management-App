import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import express from "express";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * `/api/social/whatsapp/auto-reply-settings` and `.../auto-reply-test`.
 *
 * The generation itself is covered by `lib/whatsapp-auto-reply.test.mjs`; what
 * is pinned here is the route's policy, which is where a merchant could
 * otherwise turn on automatic sending to a phone that is not connected:
 *
 *  - settings are validated as a whole (enabled + language + tone + bounded
 *    instructions), and an unknown value is a 400, not a stored row;
 *  - enabling requires a live `open` provider state, an AI key, and a test
 *    already run with *these* settings — the last one is the guard that stops a
 *    half-configured reply from going out to real customers;
 *  - turning replies off settles queued events as `AUTO_REPLY_DISABLED`, so a
 *    reply composed before the switch is not sent after it;
 *  - the test endpoint is rate limited per workspace.
 *
 * The route is bundled for real and served over Express; every collaborator is
 * replaced, so no database row, Evolution call or AI provider is involved.
 */

const here = path.dirname(fileURLToPath(import.meta.url));

const SETTINGS = {
  enabled: false,
  language: "ar",
  tone: "friendly_professional",
  instructions: "رد مهذب",
};

async function withAutoReplyRoute(run) {
  globalThis.__autoReplyTest = {
    ownerId: "owner-1",
    workspaceId: "workspace-1",
    connection: {
      instanceName: "instance-1",
      phoneNumber: "+967770000000",
      status: "connected",
      autoReplyEnabled: false,
      autoReplyLanguage: "ar",
      autoReplyTone: "friendly_professional",
      autoReplyInstructions: null,
      autoReplyTestedHash: null,
    },
    providerState: "open",
    aiKey: "key",
    updates: [],
    reply: "وعليكم السلام، سنوافيك قريبًا.",
  };
  const dir = await mkdtemp(path.join(here, ".auto-reply-route-test-"));
  const outfile = path.join(dir, "route.mjs");
  const stubs = {
    "@workspace/db": `
      const x = globalThis.__autoReplyTest;
      const table = (name) => ({ name });
      export const menaWhatsAppAutoReplyEvents = table("menaWhatsAppAutoReplyEvents");
      export const menaWhatsAppConnections = table("menaWhatsAppConnections");
      export const menaWhatsAppDirectMessages = table("menaWhatsAppDirectMessages");
      export const db = {
        select() {
          return { from: () => {
            const rows = x.connection ? [x.connection] : [];
            return {
              where() { return this; },
              groupBy() { return this; },
              limit() { return rows; },
              then(resolve) { return resolve(rows); },
            };
          } };
        },
        update(table) {
          return { set(patch) {
            return {
              where() { return this; },
              returning() {
                x.updates.push({ table: table.name, patch });
                return [ { ...x.connection, ...patch } ];
              },
              then(resolve) { x.updates.push({ table: table.name, patch }); return resolve(); },
            };
          } };
        },
      };
    `,
    "../lib/owner-access": `
      const x = globalThis.__autoReplyTest;
      export const requireOwnerId = (_req, res) => {
        if (!x.ownerId) {
          res.status(401).json({ error: "سجّل الدخول أولاً." });
          return null;
        }
        return x.ownerId;
      };
    `,
    "../lib/workspace-context": `
      const x = globalThis.__autoReplyTest;
      export const requireWorkspace = (_req, _res, next) => next();
      export const requestWorkspaceId = () => x.workspaceId;
    `,
    "../lib/whatsapp-auto-reply-policy": `
      export const autoReplySettingsHash = (settings) =>
        settings.language + "|" + settings.tone + "|" + settings.instructions;
    `,
    "../lib/whatsapp-auto-reply": `
      const x = globalThis.__autoReplyTest;
      export const generateWhatsAppAutoReply = async () => x.reply;
    `,
    "../lib/meta-auto-reply": `
      export const metaPostSearchText = (message) => message;
    `,
    "../lib/auto-reply-catalog": `
      export const resolveAutoReplyCatalogContext = async () => ({
        matchingProduct: null,
        catalogSummary: [],
        matchingProductCandidates: [],
        totalVerifiedProducts: 0,
        isNewArrivalsQuery: false,
      });
      export const toWhatsAppAutoReplyProductContext = (product) => product;
    `,
    "../lib/whatsapp-evolution": `
      const x = globalThis.__autoReplyTest;
      export class EvolutionApiError extends Error {
        constructor(statusCode) { super("evolution"); this.statusCode = statusCode; }
      }
      export const evolutionConnectionState = async () => x.providerState;
      export const resolveWhatsAppWebhookSecret = () => "secret";
      export const whatsappWebhookUrl = () => "https://example.test/webhook";
    `,
    "../lib/inbound-diagnostics": `
      export const whatsAppInboundDiagnostics = (input) => ({
        lastDirectMessageAt: input.lastDirectMessageAt,
        directMessageCount: input.directMessageCount,
        autoReplyEventCounts: input.autoReplyEventCounts,
        webhookSecretConfigured: input.webhookSecretConfigured,
        webhookUrl: input.webhookUrl,
        webhookUrlError: input.webhookUrlError,
        webhookAttempts: input.webhookAttempts,
        queuedReplyErrorCodes: input.queuedReplyErrorCodes,
      });
    `,
    "../lib/inbound-delivery-log": `
      export const fetchInboundWebhookAttempts = async () => [];
    `,
    "../lib/value-utils.ts": `
      export const isRecord = (value) => Boolean(value && typeof value === "object" && !Array.isArray(value));
    `,
    "./whatsapp-route-errors": `
      export const evolutionErrorResponse = (res) => res.status(502).json({ error: "evolution" });
    `,
    "../lib/ai-route-error": `
      export const classifyAiRouteError = (error, fallback) => ({
        status: 502,
        reason: "PROVIDER_ERROR",
        message: fallback,
      });
    `,
    "../lib/logger.ts": `
      export const logger = { error() {}, warn() {}, info() {} };
    `,
  };
  const plugin = {
    name: "isolated-auto-reply-dependencies",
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
  // The route reads the provider keys from the environment at request time, so
  // the fixture has to control them rather than a plain object field.
  const openaiKey = process.env.OPENAI_API_KEY;
  const geminiKey = process.env.GEMINI_API_KEY;
  process.env.OPENAI_API_KEY = "test-key";
  delete process.env.GEMINI_API_KEY;
  let server;
  try {
    const built = await build({
      entryPoints: [path.join(here, "whatsapp-auto-replies.ts")],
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
    if (geminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = geminiKey;
    if (server) {
      await new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    }
    delete globalThis.__autoReplyTest;
    await rm(dir, { recursive: true, force: true });
  }
}

const put = (base, payload) =>
  fetch(`${base}/social/whatsapp/auto-reply-settings`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });

const postTest = (base, payload) =>
  fetch(`${base}/social/whatsapp/auto-reply-test`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });

test("an anonymous caller is refused on all three handlers", async () => {
  await withAutoReplyRoute(async (base) => {
    globalThis.__autoReplyTest.ownerId = null;
    assert.equal(
      (await fetch(`${base}/social/whatsapp/auto-reply-settings`)).status,
      401,
    );
    assert.equal((await put(base, SETTINGS)).status, 401);
    assert.equal(
      (await postTest(base, { ...SETTINGS, customerMessage: "مرحبا" })).status,
      401,
    );
  });
});

test("a workspace with no WhatsApp connection gets a 404", async () => {
  await withAutoReplyRoute(async (base) => {
    globalThis.__autoReplyTest.connection = null;
    assert.equal(
      (await fetch(`${base}/social/whatsapp/auto-reply-settings`)).status,
      404,
    );
    assert.equal((await put(base, SETTINGS)).status, 404);
    assert.equal(
      (await postTest(base, { ...SETTINGS, customerMessage: "مرحبا" })).status,
      404,
    );
  });
});

test("settings are validated as a whole before anything is written", async () => {
  await withAutoReplyRoute(async (base) => {
    for (const payload of [
      { ...SETTINGS, language: "klingon" },
      { ...SETTINGS, tone: "shy" },
      { ...SETTINGS, enabled: "yes" },
      { ...SETTINGS, instructions: "x".repeat(2001) },
      "not-an-object",
    ]) {
      const res = await put(base, payload);
      assert.equal(res.status, 400, JSON.stringify(payload).slice(0, 40));
    }
    assert.deepEqual(globalThis.__autoReplyTest.updates, []);
  });
});

test("enabling requires a live connection, an AI key and a prior test", async () => {
  await withAutoReplyRoute(async (base) => {
    const enabled = { ...SETTINGS, enabled: true };

    globalThis.__autoReplyTest.providerState = "close";
    const closed = await put(base, enabled);
    assert.equal(closed.status, 409);

    globalThis.__autoReplyTest.providerState = "open";
    delete process.env.OPENAI_API_KEY;
    const noAi = await put(base, enabled);
    assert.equal(noAi.status, 503);

    process.env.OPENAI_API_KEY = "test-key";
    const untested = await put(base, enabled);
    assert.equal(untested.status, 409);
    assert.match((await untested.json()).error, /اختبر الرد/);

    assert.deepEqual(globalThis.__autoReplyTest.updates, []);
  });
});

test("a tested configuration is stored, and disabling settles queued replies", async () => {
  await withAutoReplyRoute(async (base) => {
    const enabled = { ...SETTINGS, enabled: true };
    const hash = "ar|friendly_professional|رد مهذب";
    globalThis.__autoReplyTest.connection.autoReplyTestedHash = hash;

    const saved = await put(base, enabled);
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), {
      enabled: true,
      language: "ar",
      tone: "friendly_professional",
      instructions: "رد مهذب",
    });
    const connectionUpdate = globalThis.__autoReplyTest.updates.find(
      (entry) => entry.table === "menaWhatsAppConnections",
    );
    assert.equal(connectionUpdate.patch.autoReplyEnabled, true);

    // Turning replies off must not leave a composed reply queued to send.
    const disabled = await put(base, { ...SETTINGS, enabled: false });
    assert.equal(disabled.status, 200);
    const settled = globalThis.__autoReplyTest.updates.find(
      (entry) => entry.table === "menaWhatsAppAutoReplyEvents",
    );
    assert.equal(settled.patch.status, "failed");
    assert.equal(settled.patch.errorCode, "AUTO_REPLY_DISABLED");
  });
});

test("the test endpoint generates a reply, records the tested hash and is rate limited", async () => {
  await withAutoReplyRoute(async (base) => {
    const invalid = await postTest(base, { ...SETTINGS, customerMessage: "" });
    assert.equal(invalid.status, 400);

    const first = await postTest(base, {
      ...SETTINGS,
      customerMessage: "هل يتوفر المنتج؟",
    });
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), {
      reply: "وعليكم السلام، سنوافيك قريبًا.",
    });
    const tested = globalThis.__autoReplyTest.updates.find(
      (entry) => entry.table === "menaWhatsAppConnections",
    );
    assert.equal(
      tested.patch.autoReplyTestedHash,
      "ar|friendly_professional|رد مهذب",
    );

    // Five tests per minute per workspace: the sixth is refused.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      assert.equal(
        (await postTest(base, { ...SETTINGS, customerMessage: "مرحبا" }))
          .status,
        200,
      );
    }
    const limited = await postTest(base, {
      ...SETTINGS,
      customerMessage: "مرحبا",
    });
    assert.equal(limited.status, 429);
  });
});
