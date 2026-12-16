import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import express from "express";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// The real `/readyz` handler is bundled; the database, the schema gate and the
// worker loop are replaced so the test never touches a pool or live process
// state. What is under test is the shape of the public payload: a probe that
// answers unauthenticated must not publish a worker's error text, because that
// text is a Drizzle `Failed query: …` string carrying table and column names.
const here = path.dirname(fileURLToPath(import.meta.url));

const worker = (overrides = {}) => ({
  name: "media-download",
  intervalMs: 30_000,
  startedAt: "2026-12-15T00:00:00.000Z",
  running: false,
  lastRunStartedAt: "2026-12-15T00:00:05.000Z",
  lastRunFinishedAt: "2026-12-15T00:00:06.000Z",
  lastRunDurationMs: 1_000,
  consecutiveErrors: 1,
  lastError:
    "Failed query: select * from mena_whatsapp_message_media where id = $1",
  lastErrorAt: "2026-12-15T00:00:06.000Z",
  stale: false,
  ...overrides,
});

async function withHealthRoute(
  { snapshots, shouldRun = true, missing, execute },
  run,
) {
  globalThis.__healthTest = {
    execute,
    snapshots,
    shouldRun,
    missing,
  };
  const dir = await mkdtemp(path.join(here, ".health-route-test-"));
  const outfile = path.join(dir, "route.mjs");
  const stubs = {
    "drizzle-orm":
      "export const sql = (parts, ...values) => ({ query: parts.join('?'), values });",
    "@workspace/db":
      "const x = globalThis.__healthTest; export const db = { execute: (...a) => x.execute(...a) };",
    "@workspace/api-zod":
      "export const HealthCheckResponse = { parse: (value) => value };",
    "../lib/background-worker-loop": `
      const x = globalThis.__healthTest;
      export const backgroundWorkerSnapshots = () => x.snapshots;
      export const staleBackgroundWorkers = (snapshots) =>
        snapshots.filter((entry) => entry.stale).map((entry) => entry.name);
    `,
    "../lib/logger":
      "export const logger = { error: () => {}, warn: () => {} };",
    "../lib/schema-readiness.ts": `
      const x = globalThis.__healthTest;
      export const MISSING_SCHEMA_HINT = "apply migrations";
      export const processSchemaGate = {
        shouldRun: () => x.shouldRun,
        snapshot: () => ({ missing: x.missing ?? [] }),
        noteError: () => false,
      };
    `,
  };
  const plugin = {
    name: "isolated-health-dependencies",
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
      entryPoints: [path.join(here, "health.ts")],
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
    delete globalThis.__healthTest;
    await rm(dir, { recursive: true, force: true });
  }
}

test("/healthz stays a trivial liveness answer", async () => {
  await withHealthRoute(
    { snapshots: [], execute: async () => ({ rows: [] }) },
    async (base) => {
      const res = await fetch(`${base}/healthz`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { status: "ok" });
    },
  );
});

test("/readyz publishes worker health without the error text that names the schema", async () => {
  await withHealthRoute(
    { snapshots: [worker()], execute: async () => ({ rows: [] }) },
    async (base) => {
      const res = await fetch(`${base}/readyz`);
      assert.equal(res.status, 200);
      const body = await res.json();

      assert.equal(body.status, "ok");
      assert.deepEqual(body.staleWorkers, []);
      assert.equal(body.workers.length, 1);

      const published = body.workers[0];
      assert.equal(published.name, "media-download");
      assert.equal(published.consecutiveErrors, 1);
      assert.equal(published.intervalMs, 30_000);
      assert.equal(published.running, false);
      assert.equal("lastError" in published, false);
      assert.equal("lastErrorAt" in published, false);
      // The fixture carried the message; the projection is what removed it.
      assert.doesNotMatch(JSON.stringify(body), /Failed query/);
    },
  );
});

test("/readyz names stale workers, because staleness needs no error text", async () => {
  await withHealthRoute(
    {
      snapshots: [
        worker({ stale: true, lastError: "Failed query: update mena_posts" }),
      ],
      execute: async () => ({ rows: [] }),
    },
    async (base) => {
      const res = await fetch(`${base}/readyz`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.deepEqual(body.staleWorkers, ["media-download"]);
      assert.equal("lastError" in body.workers[0], false);

      // Strict mode is the opt-in an uptime monitor needs; the default stays a
      // 200 so a cold-starting instance does not flap the probe.
      const strict = await fetch(`${base}/readyz?strict=1`);
      assert.equal(strict.status, 503);
      const strictBody = await strict.json();
      assert.equal(strictBody.reason, "stale-workers");
      assert.deepEqual(strictBody.staleWorkers, ["media-download"]);
      assert.equal("workers" in strictBody, false);
    },
  );
});

test("/readyz answers 503 with the missing columns while the schema is behind", async () => {
  await withHealthRoute(
    {
      snapshots: [],
      shouldRun: false,
      missing: ["mena_posts.scheduled_at"],
      execute: async () => ({ rows: [] }),
    },
    async (base) => {
      const res = await fetch(`${base}/readyz`);
      assert.equal(res.status, 503);
      const body = await res.json();
      assert.deepEqual(body.missingSchema, ["mena_posts.scheduled_at"]);
      assert.equal(body.action, "apply migrations");
    },
  );
});

test("/readyz omits missingSchema details when NODE_ENV is production", async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    await withHealthRoute(
      {
        snapshots: [],
        shouldRun: false,
        missing: ["mena_posts.scheduled_at"],
        execute: async () => ({ rows: [] }),
      },
      async (base) => {
        const res = await fetch(`${base}/readyz`);
        assert.equal(res.status, 503);
        const body = await res.json();
        assert.equal(body.reason, "schema-behind");
        assert.equal("missingSchema" in body, false);
        assert.equal(body.action, "apply migrations");
      },
    );
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test("/readyz answers 503 without detail when the database is unreachable", async () => {
  await withHealthRoute(
    {
      snapshots: [],
      execute: async () => {
        throw new Error("connection refused");
      },
    },
    async (base) => {
      const res = await fetch(`${base}/readyz`);
      assert.equal(res.status, 503);
      assert.deepEqual(await res.json(), { status: "error" });
    },
  );
});
