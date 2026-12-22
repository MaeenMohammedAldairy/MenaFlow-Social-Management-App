import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

async function loadProductManagement(deps) {
  const routes = [];
  globalThis.__pmMgmtTest = { routes, ...deps };
  const stubs = {
    express: `
      const __t = globalThis.__pmMgmtTest;
      export const Router = () => ({
        get: (path, ...fns) => __t.routes.push({ method: "GET", path, handler: fns.at(-1) }),
        post: (path, ...fns) => __t.routes.push({ method: "POST", path, handler: fns.at(-1) }),
        put: (path, ...fns) => __t.routes.push({ method: "PUT", path, handler: fns.at(-1) }),
        delete: (path, ...fns) => __t.routes.push({ method: "DELETE", path, handler: fns.at(-1) }),
      });
    `,
    "drizzle-orm": `const op = () => ({}); export const and = op, desc = op, eq = op, ne = op, or = op, sql = op;`,
    "@workspace/db": `
      const __t = globalThis.__pmMgmtTest;
      export const menaInventoryMovements = {}, menaProductSuppliers = {}, posts = {}, productPosts = {}, products = {};
      export const db = {
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => __t.existing ? [__t.existing] : [],
              orderBy: () => ({ limit: async () => __t.movements ?? [] }),
            }),
          }),
        }),
      };
    `,
    "../lib/meta-inbox-utils.ts": `export const metaString = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);`,
    "../lib/owner-access.ts": `export const requireOwnerId = () => "owner-1";`,
    "../lib/ai-route-error.ts": `export const classifyAiRouteError = () => ({ status: 502, body: {} });`,
    "../lib/product-utils.ts": `export const normalizedProductName = (v) => String(v ?? "").toLowerCase();`,
    "../lib/product-draft-policy.ts": `export const reviewedProductPriceMetadata = () => ({});`,
    "../lib/product-extraction.ts": `export const extractWhatsAppProductCandidates = async () => ({ candidates: [] });`,
    "../lib/meta-post-media.ts": `export const storeMetaPostImage = async () => null;`,
    "../lib/product-validation.ts": `
      const __t = globalThis.__pmMgmtTest;
      export const PRODUCT_SKU_CONFLICT_MESSAGE = "dup";
      export const isProductSkuConflict = () => false;
      export const parseProductInput = (b) => __t.parseInput ? __t.parseInput(b) : b?.valid ?? null;
      export const productFactsChanged = () => false;
      export const publishedPostProductDraft = () => ({});
      export const resolveVerifiedAt = () => null;
    `,
    "../lib/workspace-context.ts": `export const requireWorkspace = (_q, _s, n) => n(); export const requestWorkspaceId = () => "ws-1";`,
    "../lib/product-intake-policy.ts": `export const buildChangeDiff = () => [], matchProductCandidate = () => null, requiresOverrideReason = () => false;`,
    "../lib/product-intake-service.ts": `export const recordProductChanges = async () => {}, requireProductWriter = (_q, _s, n) => n();`,
    "../lib/post-events.ts": `export const notifyPostsChanged = () => {};`,
    "./product-route-helpers.ts": `export const mediaUrls = (v) => v ?? [], mediaRequestOrigin = () => undefined, catalogProductResponse = (p) => p;`,
    "../lib/logger.ts": `export const logger = { info() {}, warn() {}, error() {} };`,
  };
  const result = await build({
    entryPoints: [new URL("./product-management.ts", import.meta.url).pathname],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "pmgmt-stub",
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
  delete globalThis.__pmMgmtTest;
  return (method, path) =>
    routes.find((r) => r.method === method && r.path === path).handler;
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

test("POST /social/products rejects invalid payloads, malformed importedMetaPost, >20 media, and duplicate SKUs (409)", async () => {
  let create = (await loadProductManagement({ existing: null }))(
    "POST",
    "/social/products",
  );
  let res = mockRes();
  await create({ body: {} }, res);
  assert.equal(res.statusCode, 400);

  res = mockRes();
  await create(
    {
      body: {
        valid: { name: "Shoe", mediaUrls: [] },
        importedMetaPost: { platform: "tiktok", id: "1" },
      },
    },
    res,
  );
  assert.equal(res.statusCode, 400);

  res = mockRes();
  await create(
    {
      body: {
        valid: {
          name: "Shoe",
          mediaUrls: Array.from({ length: 20 }, (_, i) => `m${i}`),
        },
        importedMetaPost: {
          platform: "facebook",
          id: "p1",
          text: "hi",
          imageUrl: "https://cdn.example/new.jpg",
        },
      },
    },
    res,
  );
  assert.equal(res.statusCode, 400);

  create = (await loadProductManagement({ existing: { id: "p-existing" } }))(
    "POST",
    "/social/products",
  );
  res = mockRes();
  await create(
    { body: { valid: { name: "Shoe", sku: "SKU-1", mediaUrls: [] } } },
    res,
  );
  assert.equal(res.statusCode, 409);
});
