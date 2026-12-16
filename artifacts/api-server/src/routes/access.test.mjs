import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

async function loadAccessRoute(deps) {
  const routes = [];
  const nextErrors = [];
  globalThis.__accessTest = { routes, nextErrors, ...deps };
  const stubs = {
    express: `
      const __t = globalThis.__accessTest;
      export const Router = () => ({
        get: (path, ...fns) => __t.routes.push({ path, handler: fns.at(-1) }),
      });
    `,
    "@workspace/api-zod": `
      export const GetOwnerAccessResponse = { parse: (v) => v };
    `,
    "../lib/onboarding-status": `
      const __t = globalThis.__accessTest;
      export const getWorkspaceOnboardingStatus = (...a) => __t.getStatus(...a);
    `,
    "../lib/workspace-context": `
      const __t = globalThis.__accessTest;
      export const requireWorkspace = (_q, _s, n) => n();
      export const requestWorkspaceContext = () => __t.ctx;
      export const requestWorkspaceId = () => "ws-1";
      export const requestWorkspaceUserId = () => "user-1";
    `,
  };
  const result = await build({
    entryPoints: [new URL("./access.ts", import.meta.url).pathname],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "access-stub",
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
  delete globalThis.__accessTest;
  return { route: routes[0], nextErrors };
}

test("GET /auth/access returns authorization + onboarding and forwards errors", async () => {
  const onboarding = {
    started: false,
    currentStep: "done",
    completed: true,
    socialAccountsCompleted: true,
  };
  const { route } = await loadAccessRoute({
    ctx: { workspaceId: "ws-1" },
    getStatus: async (ws, user) => {
      assert.equal(ws, "ws-1");
      assert.equal(user, "user-1");
      return onboarding;
    },
  });
  let body;
  await route.handler(
    {},
    {
      json(v) {
        body = v;
      },
    },
    (err) => {
      throw err;
    },
  );
  assert.deepEqual(body, { authorized: true, onboarding });

  const boom = new Error("db down");
  const failing = await loadAccessRoute({
    ctx: null,
    getStatus: async () => {
      throw boom;
    },
  });
  let caught;
  await failing.route.handler({}, { json() {} }, (err) => {
    caught = err;
  });
  assert.equal(caught, boom);
});
