import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

async function loadDiagnosticsRoute(recordImpl) {
  const routes = [];
  const warnings = [];
  globalThis.__diagTest = { routes, warnings, recordImpl };
  const stubs = {
    express: `
      const __d = globalThis.__diagTest;
      export const Router = () => ({
        post: (path, ...fns) => __d.routes.push({ path, handler: fns.at(-1) }),
      });
    `,
    "../lib/logger": `
      const __d = globalThis.__diagTest;
      export const logger = { warn: (obj, msg) => __d.warnings.push({ obj, msg }) };
    `,
    "../lib/client-error-reports.ts": `
      const __d = globalThis.__diagTest;
      export const recordClientErrorReport = (r) => __d.recordImpl(r);
    `,
  };
  const result = await build({
    entryPoints: [new URL("./diagnostics.ts", import.meta.url).pathname],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "diag-stub",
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
  await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}#${randomUUID()}`
  );
  delete globalThis.__diagTest;
  return { route: routes[0], warnings };
}

function mockRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
    },
  };
}

test("POST /diagnostics/client-errors rejects invalid payloads with 400 and accepts valid ones with 202", async () => {
  const recorded = [];
  const { route } = await loadDiagnosticsRoute(async (report) => {
    recorded.push(report);
  });

  const invalid = mockRes();
  await route.handler({ body: {} }, invalid);
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.body.code, "CLIENT_ERROR_REPORT_INVALID");

  const valid = mockRes();
  await route.handler(
    {
      body: {
        code: "MF-1234",
        name: "TypeError",
        message: "Cannot read properties of undefined",
        platform: "ios",
        appVersion: "1.0.0",
        buildNumber: "1",
      },
    },
    valid,
  );
  assert.equal(valid.statusCode, 202);
  assert.deepEqual(valid.body, { accepted: true });
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].code, "MF-1234");
});

test("POST /diagnostics/client-errors still returns 202 when persistence fails", async () => {
  const { route, warnings } = await loadDiagnosticsRoute(async () => {
    throw new Error("relation does not exist");
  });
  const res = mockRes();
  await route.handler(
    {
      body: {
        code: "MF-9999",
        name: "Error",
        message: "boom",
        platform: "web",
      },
    },
    res,
  );
  assert.equal(res.statusCode, 202);
  assert.equal(warnings.length, 2);
});
