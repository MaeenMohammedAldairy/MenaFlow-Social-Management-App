import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

async function loadProductPostText(deps) {
  const routes = [];
  globalThis.__pptTest = { routes, ...deps };
  const stubs = {
    express: `
      const __t = globalThis.__pptTest;
      export const Router = () => ({
        post: (path, ...fns) => __t.routes.push({ method: "POST", path, handler: fns.at(-1) }),
        put: (path, ...fns) => __t.routes.push({ method: "PUT", path, handler: fns.at(-1) }),
      });
    `,
    "drizzle-orm": `const op = () => ({}); export const and = op, eq = op;`,
    "@workspace/db": `
      const __t = globalThis.__pptTest;
      export const products = {}, workspaces = {};
      export const db = {
        select: () => ({
          from: () => ({
            where: () => ({ limit: async () => __t.product ? [__t.product] : [] }),
          }),
        }),
      };
    `,
    "../lib/workspace-context": `export const requireWorkspace = (_q, _s, n) => n(); export const requestWorkspaceId = () => "ws-1";`,
    "../lib/owner-access": `export const requireOwnerId = () => "owner-1";`,
    "../lib/product-intake-service.ts": `export const requireProductWriter = (_q, _s, n) => n();`,
    "../lib/product-draft-policy": `
      const __t = globalThis.__pptTest;
      export const productPublicationBlockers = () => __t.blockers ?? [];
      export const missingProductFieldMessages = (b) => b;
    `,
    "../lib/product-price-format.ts": `export const formatProductPrice = () => "10 USD";`,
    "../lib/product-post-text.ts": `
      export const INSTAGRAM_CAPTION_LIMIT = 2200;
      export const finalizeProductPostText = (t) => t;
      export const productPostText = () => "";
      export const validateProductPostText = () => ({ ok: true, problems: [] });
    `,
    "../lib/metered-ai-provider.ts": `
      export class SubscriptionAiQuotaError extends Error {}
      export const callMeteredAiProvider = async () => ({ text: "hi" });
      export const textAiProviderOptions = () => ({});
    `,
    "../lib/ai-route-error.ts": `export const classifyAiRouteError = () => ({ status: 502, body: {} }), sanitizeAiGeneratedPostDraft = (t) => t;`,
    "../lib/subscription-denial.ts": `export const errorPayload = () => ({}), errorStatus = () => 402, subscriptionDenial = () => ({ status: 402, body: {} });`,
    "../lib/logger.ts": `export const logger = { info() {}, warn() {}, error() {} };`,
  };
  const result = await build({
    entryPoints: [new URL("./product-post-text.ts", import.meta.url).pathname],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "ppt-stub",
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
  delete globalThis.__pptTest;
  return routes.find(
    (r) =>
      r.method === "POST" &&
      r.path === "/social/products/:id/post-text/generate",
  ).handler;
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

test("POST /social/products/:id/post-text/generate validates tone/channels, 404, and incomplete products (409)", async () => {
  let handler = await loadProductPostText({ product: null });
  let res = mockRes();
  await handler({ params: { id: "   " }, body: {} }, res);
  assert.equal(res.statusCode, 400);

  res = mockRes();
  await handler({ params: { id: "p1" }, body: { tone: "sarcastic" } }, res);
  assert.equal(res.statusCode, 400);

  res = mockRes();
  await handler(
    { params: { id: "p1" }, body: { channels: ["snapchat"] } },
    res,
  );
  assert.equal(res.statusCode, 400);

  res = mockRes();
  await handler({ params: { id: "p1" }, body: {} }, res);
  assert.equal(res.statusCode, 404);

  handler = await loadProductPostText({
    product: { id: "p1", name: "Item" },
    blockers: ["description", "price"],
  });
  res = mockRes();
  await handler({ params: { id: "p1" }, body: {} }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "PRODUCT_FIELDS_INCOMPLETE");
  assert.deepEqual(res.body.missingFields, ["description", "price"]);
});
