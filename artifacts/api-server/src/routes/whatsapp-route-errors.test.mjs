import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

class FakeEvolutionApiError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

async function loadEvolutionErrorResponse() {
  globalThis.__wreTest = { EvolutionApiError: FakeEvolutionApiError };
  const stubs = {
    "../lib/whatsapp-evolution": `export const EvolutionApiError = globalThis.__wreTest.EvolutionApiError;`,
    "../lib/logger.ts": `export const logger = { error() {} };`,
  };
  const result = await build({
    entryPoints: [
      new URL("./whatsapp-route-errors.ts", import.meta.url).pathname,
    ],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "wre-stub",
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
  delete globalThis.__wreTest;
  return mod.evolutionErrorResponse;
}

test("evolutionErrorResponse maps EvolutionApiError statuses and unexpected errors cleanly", async () => {
  const evolutionErrorResponse = await loadEvolutionErrorResponse();
  const capture = (error) => {
    const res = {
      statusCode: 0,
      body: undefined,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
      },
    };
    evolutionErrorResponse(res, error, "test-op");
    return res;
  };

  for (const code of [404, 409, 422, 502, 503, 504]) {
    const res = capture(new FakeEvolutionApiError(code, "upstream"));
    assert.equal(res.statusCode, code);
    assert.equal(typeof res.body.error, "string");
    assert.ok(res.body.error.length > 0);
  }

  // The provider refusing our key must not look like an expired merchant login.
  for (const code of [401, 403]) {
    const res = capture(new FakeEvolutionApiError(code, "upstream"));
    assert.equal(res.statusCode, 503);
    assert.match(res.body.error, /الدعم/);
  }

  const unexpected = capture(new Error("boom"));
  assert.equal(unexpected.statusCode, 500);
  assert.doesNotMatch(unexpected.body.error, /boom/);
});
