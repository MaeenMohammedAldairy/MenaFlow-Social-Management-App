import assert from "node:assert/strict";
import { mock, test } from "node:test";
import "./test-support/ts-extension-hooks.mjs";
import express from "express";

// Keep the entire worker graph away from any real database, while exercising the
// actual registration and loop instead of testing only source text.
const previousDatabaseUrl = process.env.DATABASE_URL;
const previousNodeEnv = process.env.NODE_ENV;
const previousAllowLocalDb = process.env.MENA_ALLOW_LOCAL_DB;
process.env.NODE_ENV = "development";
process.env.MENA_ALLOW_LOCAL_DB = "true";
process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:1/worker_test";
const schemaReadiness = await import("./schema-readiness.ts");
let calls = 0;
const mediaMock = mock.module("./whatsapp-media-download.ts", {
  namedExports: {
    processWhatsAppMediaDownloadQueue: async () => {
      calls += 1;
      return 1;
    },
    processWhatsAppMediaThumbnailQueue: async () => 0,
  },
});
const schemaMock = mock.module("./schema-readiness.ts", {
  namedExports: {
    ...schemaReadiness,
    processSchemaGate: {
      shouldRun: async () => true,
      noteError: () => false,
      snapshot: () => ({ missing: [] }),
    },
  },
});
const { startAppWorkerLoops } = await import("./app-workers.ts");
const { backgroundWorkerSnapshots, staleBackgroundWorkers } =
  await import("./background-worker-loop.ts");
const { computeOwnerAlerts } = await import("./owner-alerts.ts");
const { db, pool } = await import("@workspace/db");
const { default: healthRouter } = await import("../routes/health.ts");

function restoreEnvironment(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

test("one shared media worker runs regardless of the obsolete inline switch", async (t) => {
  const previousInline =
    process.env.WHATSAPP_MEDIA_DOWNLOAD_INLINE_WORKER_ENABLED;
  const previousEnabled = process.env.WHATSAPP_MEDIA_DOWNLOAD_WORKER_ENABLED;
  t.after(async () => {
    restoreEnvironment(
      "WHATSAPP_MEDIA_DOWNLOAD_INLINE_WORKER_ENABLED",
      previousInline,
    );
    restoreEnvironment(
      "WHATSAPP_MEDIA_DOWNLOAD_WORKER_ENABLED",
      previousEnabled,
    );
    restoreEnvironment("DATABASE_URL", previousDatabaseUrl);
    restoreEnvironment("NODE_ENV", previousNodeEnv);
    restoreEnvironment("MENA_ALLOW_LOCAL_DB", previousAllowLocalDb);
    schemaMock.restore();
    mediaMock.restore();
    await pool.end();
  });

  process.env.WHATSAPP_MEDIA_DOWNLOAD_WORKER_ENABLED = "true";
  for (const inline of ["true", "false"]) {
    process.env.WHATSAPP_MEDIA_DOWNLOAD_INLINE_WORKER_ENABLED = inline;
    const before = calls;
    const loops = startAppWorkerLoops("media-download");
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    await loops.stop();
    assert.equal(calls, before + 1, `inline=${inline} should run exactly once`);
  }
  assert.equal(
    backgroundWorkerSnapshots().filter(
      (worker) => worker.name === "media-download",
    ).length,
    1,
  );
  assert.equal(
    backgroundWorkerSnapshots().some(
      (worker) => worker.name === "evolution-media-download",
    ),
    false,
  );

  // Exercise the actual readiness endpoint while the registered loop is active.
  const databaseMock = mock.method(db, "execute", async () => ({ rows: [] }));
  const loops = startAppWorkerLoops("media-download");
  const app = express();
  app.use("/api", healthRouter);
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise((resolve, reject) => {
      server.once("listening", resolve);
      server.once("error", reject);
    });
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/api/readyz`,
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    const media = body.workers.filter(
      (worker) => worker.name === "media-download",
    );
    assert.equal(media.length, 1);
    assert.ok(media[0].lastRunFinishedAt);
    assert.equal(media[0].stale, false);
    assert.equal(
      body.workers.some((worker) => worker.name === "evolution-media-download"),
      false,
    );
    assert.deepEqual(body.staleWorkers, []);

    // If the worker stops making progress beyond `maxIdleIntervalMs * 3 + 15s`
    // (12_000 * 3 + 15_000 = 51_000ms for backed-off idle media-download), both
    // monitoring surfaces use the same name and do not false-alarm during normal backoff.
    const backedOffStillHealthy = backgroundWorkerSnapshots(
      Date.parse(media[0].lastRunFinishedAt) + 24_001,
    );
    assert.deepEqual(staleBackgroundWorkers(backedOffStillHealthy), []);
    const stale = backgroundWorkerSnapshots(
      Date.parse(media[0].lastRunFinishedAt) + 51_001,
    );
    assert.deepEqual(staleBackgroundWorkers(stale), ["media-download"]);
    const alerts = computeOwnerAlerts({
      databaseOk: true,
      schemaPresent: true,
      workers: stale,
      env: { EXPO_PUSH_ACCESS_TOKEN: "test" },
    });
    assert.deepEqual(
      alerts.map((alert) => alert.code),
      ["worker-stale:media-download"],
    );
  } finally {
    await loops.stop();
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    databaseMock.mock.restore();
  }

  process.env.WHATSAPP_MEDIA_DOWNLOAD_WORKER_ENABLED = "false";
  const before = calls;
  const disabled = startAppWorkerLoops("media-download");
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  await disabled.stop();
  assert.equal(
    calls,
    before,
    "the actual worker switch must still disable downloads",
  );
});
