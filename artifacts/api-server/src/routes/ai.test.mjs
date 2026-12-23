import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import express from "express";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * `POST /api/ai/content` — the endpoint that spends a workspace's AI quota.
 *
 * The metering itself is covered by `lib/metered-ai-provider.test.mjs`; what is
 * pinned here is the route's half of the contract, which is where a quota
 * refusal becomes an HTTP answer the app can read:
 *
 *  - a quota refusal is the subscription-denial envelope (with `usage`/`limit`),
 *    not a generic 500, so the app can say "you are out of generations";
 *  - a misconfigured model name is `AI_MODEL_NAME_INVALID`, distinct from a
 *    provider outage, because one is an operator fix and the other is a retry;
 *  - a generated draft is sanitized before it leaves the process.
 *
 * The route is bundled for real and served over Express; every collaborator is
 * replaced, so no provider key, quota row or network call is involved.
 */

const here = path.dirname(fileURLToPath(import.meta.url));

async function withAiRoute(run) {
  globalThis.__aiTest = {
    userId: "user-1",
    workspaceId: "workspace-1",
    rejectBody: false,
    // Set by a test to choose what the metered provider does.
    providerError: null,
    quotaError: null,
    generated: {
      content: "مسودة",
      provider: "gemini",
      model: "gemini-2.5-flash",
    },
    sanitized: [],
  };
  const dir = await mkdtemp(path.join(here, ".ai-route-test-"));
  const outfile = path.join(dir, "route.mjs");
  const stubs = {
    "@workspace/api-zod": `
      const x = globalThis.__aiTest;
      export const GenerateAiContentBody = {
        safeParse: (value) => ({ success: !x.rejectBody, data: value }),
      };
      export const GenerateAiContentResponse = { parse: (value) => value };
    `,
    "../lib/metered-ai-provider.ts": `
      const x = globalThis.__aiTest;
      export class SubscriptionAiQuotaError extends Error {
        constructor(used, limit) {
          super("SUBSCRIPTION_LIMIT_REACHED");
          this.used = used;
          this.limit = limit;
        }
      }
      export const textAiProviderOptions = (options) => options;
      export const callMeteredAiProvider = async (workspaceId, options, guard) => {
        if (x.quotaError) throw new SubscriptionAiQuotaError(x.quotaError.used, x.quotaError.limit);
        if (x.providerError) throw x.providerError;
        try { await guard?.(x.generated); }
        catch (error) { x.refused = true; throw error; }
        return x.generated;
      };
    `,
    "../lib/subscription-denial.ts": `
      export const errorPayload = (code, message) => ({ error: message, code });
      export const errorStatus = (code) => (code === "AI_MODEL_NAME_INVALID" ? 503 : 502);
      // Same shape as lib/subscription-denial.ts: the quota's used becomes usage.
      export const subscriptionDenial = (meter, quota) => ({
        status: 429,
        body: {
          error: "بلغت الحد الشهري لتوليد المحتوى في خطتك الحالية.",
          code: "SUBSCRIPTION_LIMIT_REACHED",
          meter,
          usage: quota?.used,
          limit: quota?.limit,
        },
      });
    `,
    "../lib/ai-route-error.ts": `
      const x = globalThis.__aiTest;
      export const sanitizeAiGeneratedPostDraft = (content) => {
        x.sanitized.push(content);
        return String(content).trim();
      };
      export const classifyAiRouteError = (error, fallback) => ({
        reason: error instanceof Error && error.message.startsWith("MISSING_") ? error.message : "PROVIDER_ERROR",
        status: 502,
        message: fallback,
      });
    `,
    "../lib/owner-access": `
      const x = globalThis.__aiTest;
      export const requestOwnerId = () => x.userId;
    `,
    "../lib/workspace-context": `
      const x = globalThis.__aiTest;
      export const requireWorkspace = (_req, _res, next) => next();
      export const requestWorkspaceId = () => x.workspaceId;
    `,
  };
  const plugin = {
    name: "isolated-ai-dependencies",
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
      entryPoints: [path.join(here, "ai.ts")],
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
    // pino-http owns `req.log` in production; the route logs through it.
    app.use((req, _res, next) => {
      req.log = { warn() {} };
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
    delete globalThis.__aiTest;
    await rm(dir, { recursive: true, force: true });
  }
}

const body = {
  idea: "إطلاق منتج جديد",
  tone: "friendly",
  channel: "instagram",
};

test("an anonymous caller is refused before any quota is touched", async () => {
  await withAiRoute(async (base) => {
    globalThis.__aiTest.userId = null;
    const res = await fetch(`${base}/ai/content`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 401);
  });
});

test("an invalid body is a 400, not a provider call", async () => {
  await withAiRoute(async (base) => {
    globalThis.__aiTest.rejectBody = true;
    const res = await fetch(`${base}/ai/content`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 400);
  });
});

test("a successful generation is sanitized and returns the provider metadata", async () => {
  await withAiRoute(async (base) => {
    globalThis.__aiTest.generated = {
      content: "  مسودة مسوّدة  ",
      provider: "gemini",
      model: "gemini-2.5-flash",
    };
    const res = await fetch(`${base}/ai/content`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 200);
    const payload = await res.json();
    assert.equal(payload.content, "مسودة مسوّدة");
    assert.equal(payload.provider, "gemini");
    assert.equal(payload.model, "gemini-2.5-flash");
    assert.deepEqual(globalThis.__aiTest.sanitized, ["  مسودة مسوّدة  "]);
  });
});

test("a quota refusal is the subscription-denial envelope with the usage numbers", async () => {
  await withAiRoute(async (base) => {
    globalThis.__aiTest.quotaError = { used: 100, limit: 100 };
    const res = await fetch(`${base}/ai/content`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 429);
    const payload = await res.json();
    assert.equal(payload.code, "SUBSCRIPTION_LIMIT_REACHED");
    assert.equal(payload.meter, "aiGenerations");
    assert.equal(payload.usage, 100);
    assert.equal(payload.limit, 100);
  });
});

test("a misconfigured model is distinct from a provider outage", async () => {
  await withAiRoute(async (base) => {
    globalThis.__aiTest.providerError = new Error("AI model name is invalid");
    const model = await fetch(`${base}/ai/content`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(model.status, 503);
    assert.equal((await model.json()).code, "AI_MODEL_NAME_INVALID");

    // Same route, different cause: a provider failure is retryable and must not
    // be reported as a configuration error the merchant cannot act on.
    globalThis.__aiTest.providerError = new Error("upstream 500");
    const outage = await fetch(`${base}/ai/content`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(outage.status, 502);
    assert.equal((await outage.json()).code, "AI_PROVIDER_ERROR");
  });
});

test("empty sanitized marketing copy is rejected inside the refundable guard", async () => {
  await withAiRoute(async (base) => {
    globalThis.__aiTest.generated = {
      content: "   ",
      provider: "gemini",
      model: "test",
    };
    const res = await fetch(`${base}/ai/content`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 502);
    assert.equal(globalThis.__aiTest.refused, true);
  });
});
