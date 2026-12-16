import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const HERE = path.dirname(fileURLToPath(import.meta.url));

async function loadAppWithFakeRateLimitPool() {
  const hitsByNamespace = new Map();
  let failAllQueries = false;

  globalThis.__appRateLimitTest = {
    hitsByNamespace,
    get failAllQueries() {
      return failAllQueries;
    },
  };

  const stubs = {
    "@workspace/db": `
      const __st = globalThis.__appRateLimitTest;
      export const db = { execute: async () => ({ rows: [] }) };
      export const pool = {
        query: async (sql, params = []) => {
          if (__st.failAllQueries) {
            throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
          }
          if (sql.includes("INSERT INTO public.mena_rate_limit_counters")) {
            const keyHash = String(params[0]);
            const next = (__st.hitsByNamespace.get(keyHash) ?? 0) + 1;
            __st.hitsByNamespace.set(keyHash, next);
            return { rows: [{ hits: next, reset_at: new Date(Date.now() + 60_000) }] };
          }
          return { rows: [] };
        },
      };
    `,
    "./routes": `
      import express from "express";
      const r = express.Router();
      r.get("/owner/session", (_req, res) => res.json({ ok: true }));
      r.post("/ai/content", (_req, res) => res.json({ content: "ok" }));
      export default r;
    `,
    "./routes/health": `
      import express from "express";
      const r = express.Router();
      r.get("/healthz", (_req, res) => res.json({ status: "ok" }));
      export default r;
    `,
    "./routes/worker-tick": `
      import express from "express";
      export default express.Router();
    `,
    "./routes/legal-pages": `
      import express from "express";
      export default express.Router();
    `,
    "pino-http": `
      export default function pinoHttp() {
        return (_req, _res, next) => next();
      }
    `,
    logger: `
      export const logger = {
        info: () => {},
        warn: () => {},
        error: () => {},
        debug: () => {},
        child: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
      };
    `,
  };

  const tempDir = await mkdtemp(path.join(HERE, ".app-rl-test-"));
  try {
    const result = await build({
      entryPoints: [path.resolve(HERE, "../app.ts")],
      bundle: true,
      packages: "external",
      platform: "node",
      format: "esm",
      write: false,
      plugins: [
        {
          name: "app-rate-limit-fixture",
          setup(builder) {
            builder.onResolve({ filter: /.*/ }, (args) => {
              if (stubs[args.path]) {
                return { path: args.path, namespace: "app-rl-stub" };
              }
              const tail = args.path.split("/").at(-1)?.replace(/\.ts$/, "");
              if (tail === "logger") {
                return { path: "logger", namespace: "app-rl-stub" };
              }
              return undefined;
            });
            builder.onLoad(
              { filter: /.*/, namespace: "app-rl-stub" },
              (args) => ({
                contents: stubs[args.path],
                loader: "js",
                resolveDir: path.resolve(HERE, ".."),
              }),
            );
          },
        },
      ],
    });
    const outFile = path.join(tempDir, "app-bundle.mjs");
    await writeFile(outFile, result.outputFiles[0].contents);
    const mod = await import(`${pathToFileURL(outFile).href}#${Math.random()}`);
    return {
      app: mod.default,
      hitsByNamespace,
      setFailAllQueries: (val) => {
        failAllQueries = val;
      },
      cleanup: () => rm(tempDir, { recursive: true, force: true }),
    };
  } finally {
    delete globalThis.__appRateLimitTest;
  }
}

test("app skips apiRateLimit for /owner, adds headers/code on /ai/content 429, and fails closed with 503 on store outage", async () => {
  const envKeys = [
    "NODE_ENV",
    "MENA_AUTH_DISABLED",
    "MENA_OWNER_EMAIL",
    "MENA_RATE_LIMIT_STORE",
    "MENA_OWNER_CONSOLE_TOKEN",
  ];
  const savedEnv = new Map(envKeys.map((k) => [k, process.env[k]]));

  process.env.NODE_ENV = "development";
  process.env.MENA_AUTH_DISABLED = "true";
  process.env.MENA_OWNER_EMAIL = "owner@example.com";
  process.env.MENA_RATE_LIMIT_STORE = "postgres";
  process.env.MENA_OWNER_CONSOLE_TOKEN = "owner-console-test-secret-0123456789";

  let server;
  let cleanup;
  try {
    const loaded = await loadAppWithFakeRateLimitPool();
    const { app, hitsByNamespace, setFailAllQueries } = loaded;
    cleanup = loaded.cleanup;
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => {
      server.once("listening", () => resolve());
    });
    const base = `http://127.0.0.1:${server.address().port}`;

    // 1. /api/owner/session uses the in-memory limiter (0 Postgres hits), NOT api store
    const ownerRes = await fetch(`${base}/api/owner/session`);
    assert.equal(ownerRes.status, 200);
    assert.equal(hitsByNamespace.size, 0);

    // 2. /api/ai/content hits api + ai-content up to limit 8, then returns 429 with RateLimit headers & AI_RATE_LIMITED
    for (let i = 0; i < 8; i += 1) {
      const ok = await fetch(`${base}/api/ai/content`, { method: "POST" });
      assert.equal(ok.status, 200);
    }
    const limited = await fetch(`${base}/api/ai/content`, { method: "POST" });
    assert.equal(limited.status, 429);
    assert.ok(
      limited.headers.get("ratelimit") ||
        limited.headers.get("ratelimit-limit"),
      "aiContentRateLimit should emit standard RateLimit headers",
    );
    assert.equal((await limited.json()).code, "AI_RATE_LIMITED");

    // 3. Health probe AND owner console stay up when Postgres is unreachable; Postgres-backed routes fail closed with 503
    setFailAllQueries(true);
    const healthRes = await fetch(`${base}/api/healthz`);
    assert.equal(healthRes.status, 200);

    const ownerDuringOutage = await fetch(`${base}/api/owner/session`);
    assert.equal(ownerDuringOutage.status, 200);

    const failClosed = await fetch(`${base}/api/ai/content`, {
      method: "POST",
    });
    assert.equal(failClosed.status, 503);
    assert.equal((await failClosed.json()).code, "SERVICE_UNAVAILABLE");
  } finally {
    if (server) {
      await new Promise((resolve) => {
        server.close(() => resolve());
      });
    }
    if (cleanup) {
      await cleanup();
    }
    for (const [k, v] of savedEnv) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
