import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

async function loadOwnerAlertCheck(deps) {
  const calls = [];
  globalThis.__oacTest = { ...deps, calls };
  const stubs = {
    "drizzle-orm": `export const sql = (strings) => strings.join("?");`,
    "@workspace/db": `
      const __d = globalThis.__oacTest;
      export const db = { execute: (...a) => __d.execute(...a) };
    `,
    "./background-worker-loop": `
      const __d = globalThis.__oacTest;
      export const backgroundWorkerSnapshots = () => __d.snapshots ?? [];
    `,
    "./client-error-reports.ts": `
      const __d = globalThis.__oacTest;
      export const clientCrashSummary = async () => ({ occurrences: __d.crashes ?? 0 });
    `,
    "./logger": `export const logger = { warn: () => {}, info: () => {}, error: () => {} };`,
    "./owner-alerts": `
      const __d = globalThis.__oacTest;
      export const computeOwnerAlerts = (input) => {
        __d.calls.push(input);
        return __d.alerts ?? [];
      };
    `,
  };
  const result = await build({
    entryPoints: [new URL("./owner-alert-check.ts", import.meta.url).pathname],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "oac-stub",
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
  delete globalThis.__oacTest;
  return { mod, calls };
}

test("collectOwnerAlerts reports databaseOk=false when DB is unreachable and dispatch skips without URL", async () => {
  const { mod, calls } = await loadOwnerAlertCheck({
    execute: async () => {
      throw new Error("ECONNREFUSED");
    },
    alerts: [
      {
        code: "db-down",
        severity: "critical",
        message: "DB down",
        hint: "Check Postgres",
      },
    ],
  });
  const alerts = await mod.collectOwnerAlerts({});
  assert.equal(alerts.length, 1);
  assert.equal(calls[0].databaseOk, false);
  assert.equal(calls[0].schemaPresent, false);
  assert.equal(await mod.dispatchOwnerCriticalAlerts(alerts, {}), "disabled");
});
