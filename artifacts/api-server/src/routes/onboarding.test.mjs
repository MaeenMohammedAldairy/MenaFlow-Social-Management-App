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

async function loadOnboarding(deps) {
  const routes = [];
  const updates = [];
  globalThis.__onbTest = {
    routes,
    updates,
    EvolutionApiError: FakeEvolutionApiError,
    ...deps,
  };
  const stubs = {
    express: `
      const __t = globalThis.__onbTest;
      export const Router = () => ({
        get: (path, ...fns) => __t.routes.push({ method: "GET", path, handler: fns.at(-1) }),
        post: (path, ...fns) => __t.routes.push({ method: "POST", path, handler: fns.at(-1) }),
      });
    `,
    "drizzle-orm": `export const and = () => ({}), eq = () => ({}), isNull = () => ({});`,
    "@workspace/api-zod": `
      export const GetOnboardingStatusResponse = { parse: (v) => v };
      export const UpdateOnboardingProgressResponse = { parse: (v) => v };
      export const UpdateOnboardingProgressBody = {
        safeParse: (b) => b && (b.action === "advance" || b.action === "skip")
          ? { success: true, data: b }
          : { success: false },
      };
      export const hasEligibleSocialConnection = (c) =>
        c.facebook?.authorizationStatus === "ready" ||
        c.instagram?.authorizationStatus === "ready" ||
        c.whatsapp?.connectionState === "connected";
    `,
    "@workspace/db": `
      const __t = globalThis.__onbTest;
      export const menaMetaConnections = { __t: "meta" };
      export const menaWhatsAppConnections = { __t: "wa" };
      export const db = {
        select: () => ({
          from: (tbl) => ({
            where: () => ({
              limit: async () => {
                if (tbl.__t === "meta") return __t.meta ? [__t.meta] : [];
                return __t.wa ? [__t.wa] : [];
              },
            }),
          }),
        }),
        update: () => ({
          set: (values) => ({
            where: async () => { __t.updates.push(values); },
          }),
        }),
      };
    `,
    "../lib/meta-oauth": `
      const __t = globalThis.__onbTest;
      export const metaAuthorizationStatus = () => ({ authorizationStatus: __t.metaStatus ?? "ready" });
    `,
    "../lib/onboarding-status": `
      const __t = globalThis.__onbTest;
      export const applyOnboardingAction = (...a) => __t.applyAction(...a);
      export const getWorkspaceOnboardingStatus = async () => __t.status ?? { started: true, currentStep: "accounts", completed: false, socialAccountsCompleted: true };
      export const socialAccountsCompletedForWorkspace = async () => true;
    `,
    "../lib/whatsapp-evolution": `
      const __t = globalThis.__onbTest;
      export const EvolutionApiError = __t.EvolutionApiError;
      export const evolutionConnectionState = (...a) => __t.waState(...a);
    `,
    "../lib/workspace-context": `
      export const requireWorkspace = (_q, _s, n) => n();
      export const requestWorkspaceId = () => "ws-1";
      export const requestWorkspaceUserId = () => "user-1";
    `,
    "../lib/whatsapp-connection-reactivation.ts": `
      export const mayReactivateWhatsAppConnection = async () => globalThis.__onbOwnsSession ?? true;
    `,
    "../lib/logger.ts": `export const logger = { info() {}, warn() {}, error() {} };`,
  };
  const result = await build({
    entryPoints: [new URL("./onboarding.ts", import.meta.url).pathname],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "onb-stub",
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
  delete globalThis.__onbTest;
  return {
    get: (method, path) =>
      routes.find((r) => r.method === method && r.path === path).handler,
    updates,
  };
}

function mockRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(c) {
      this.statusCode = c;
      return this;
    },
    json(v) {
      this.body = v;
    },
  };
}

test("onboarding progress validates input, handles missing row (409), and completes social setup", async () => {
  const { get } = await loadOnboarding({
    applyAction: async () => null,
    meta: null,
    wa: null,
  });
  const progress = get("POST", "/onboarding/progress");

  let res = mockRes();
  await progress({ body: { action: "invalid" } }, res, () => {});
  assert.equal(res.statusCode, 400);

  res = mockRes();
  await progress({ body: { action: "advance" } }, res, () => {});
  assert.equal(res.statusCode, 409);

  const complete = get("POST", "/onboarding/social-accounts/complete");
  res = mockRes();
  await complete({}, res, () => {});
  assert.equal(res.statusCode, 409);

  // Evolution 502 maps to 503 during WhatsApp verification.
  const transient = await loadOnboarding({
    wa: { instanceName: "inst-1", status: "connecting" },
    waState: async () => {
      throw new FakeEvolutionApiError(502, "bad gateway");
    },
  });
  res = mockRes();
  await transient.get("POST", "/onboarding/social-accounts/complete")(
    {},
    res,
    () => {},
  );
  assert.equal(res.statusCode, 503);

  // Open WhatsApp connection upgrades stored row to connected and returns 200.
  const open = await loadOnboarding({
    wa: { instanceName: "inst-1", status: "connecting" },
    waState: async () => "open",
  });
  res = mockRes();
  await open.get("POST", "/onboarding/social-accounts/complete")(
    {},
    res,
    () => {},
  );
  assert.equal(res.statusCode, 200);
  assert.equal(open.updates[0]?.status, "connected");
});

test("a number linked in another account does not complete this workspace's setup", async (t) => {
  globalThis.__onbOwnsSession = false;
  t.after(() => delete globalThis.__onbOwnsSession);
  const { get, updates } = await loadOnboarding({
    wa: { instanceName: "inst-1", status: "disconnected" },
    waState: async () => "open",
  });
  const res = mockRes();
  await get("POST", "/onboarding/social-accounts/complete")({}, res, () => {});
  assert.equal(res.statusCode, 409);
  assert.deepEqual(updates, []);
});
