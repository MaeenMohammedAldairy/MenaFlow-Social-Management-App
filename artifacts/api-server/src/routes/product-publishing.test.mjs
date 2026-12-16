import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

async function loadProductPublishing(deps) {
  const routes = [];
  globalThis.__prodPubTest = { routes, ...deps };
  const stubs = {
    express: `
      const __t = globalThis.__prodPubTest;
      export const Router = () => ({
        get: (path, ...fns) => __t.routes.push({ method: "GET", path, handler: fns.at(-1) }),
        post: (path, ...fns) => __t.routes.push({ method: "POST", path, handler: fns.at(-1) }),
      });
    `,
    "drizzle-orm": `const op = () => ({}); export const and = op, asc = op, eq = op, inArray = op;`,
    "@workspace/db": `
      const __t = globalThis.__prodPubTest;
      export const menaMetaConnections = {}, productPublicationJobs = {}, products = {};
      export const db = {
        select: () => ({
          from: () => ({
            where: () => ({
              orderBy: async () => __t.existingJobs ?? [],
            }),
          }),
        }),
      };
    `,
    "../lib/product-publication-enqueue.ts": `export const enqueueProductPublications = async () => [], retryProductPublications = async () => [];`,
    "../lib/meta-oauth.ts": `export const missingMetaIntegrationPermissions = () => [];`,
    "../lib/product-publishing-logic.ts": `
      const __t = globalThis.__prodPubTest;
      export const buildProductPublicationMatrix = (ids, targets) => ids.flatMap((productId) => targets.map((t) => ({ productId, ...t })));
      export const samePublicationMatrix = () => __t.sameMatrix ?? true;
      export const describeInFlightPublications = () => "";
      export const inFlightPublicationPairs = () => [];
    `,
    "../lib/product-draft-policy.ts": `export const missingProductFieldMessages = () => [], productPublicationBlockers = () => [];`,
    "../lib/workspace-context.ts": `export const requireWorkspace = (_q, _s, n) => n(); export const requestWorkspaceId = () => "ws-1"; export const requestWorkspaceUserId = () => "u-1";`,
    "../lib/owner-access.ts": `export const requireOwnerId = () => "owner-1";`,
    "../lib/product-intake-service.ts": `export const requireProductWriter = (_q, _s, n) => n();`,
    "../lib/product-publishing.ts": `export const processProductPublicationQueue = async () => {};`,
    "../lib/product-post-text.ts": `export const productPostText = () => "", validateProductPostText = () => ({ ok: true });`,
    "../lib/subscriptions.ts": `export const getSubscriptionOverview = async () => ({});`,
    "../lib/logger.ts": `export const logger = { info() {}, warn() {}, error() {} };`,
  };
  const result = await build({
    entryPoints: [new URL("./product-publishing.ts", import.meta.url).pathname],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "prodpub-stub",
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
  delete globalThis.__prodPubTest;
  return routes.find(
    (r) => r.method === "POST" && r.path === "/social/products/publish",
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

test("POST /social/products/publish rejects invalid payloads and enforces idempotent replay vs 409 key conflict", async () => {
  let handler = await loadProductPublishing({ existingJobs: [] });
  for (const body of [
    {},
    {
      requestKey: "short",
      productIds: ["p1"],
      targets: [{ channel: "facebook", accountId: "a1" }],
    },
    {
      requestKey: "req-key-1234",
      productIds: [],
      targets: [{ channel: "facebook", accountId: "a1" }],
    },
    {
      requestKey: "req-key-1234",
      productIds: ["p1", "p1"],
      targets: [{ channel: "facebook", accountId: "a1" }],
    },
    {
      requestKey: "req-key-1234",
      productIds: ["p1"],
      targets: [{ channel: "tiktok", accountId: "a1" }],
    },
    {
      requestKey: "req-key-1234",
      productIds: ["p1"],
      targets: [
        { channel: "facebook", accountId: "a1" },
        { channel: "facebook", accountId: "a1" },
      ],
    },
  ]) {
    const res = mockRes();
    await handler({ body }, res);
    assert.equal(res.statusCode, 400);
  }

  const job = {
    id: "j1",
    productId: "p1",
    channel: "facebook",
    accountId: "a1",
    status: "queued",
    postId: null,
    permalink: null,
    lastError: null,
    attempts: 0,
    startedAt: null,
    completedAt: null,
    createdAt: new Date("2026-12-16T00:00:00Z"),
  };
  const validBody = {
    requestKey: "req-key-1234",
    productIds: ["p1"],
    targets: [{ channel: "facebook", accountId: "a1" }],
  };

  handler = await loadProductPublishing({
    existingJobs: [job],
    sameMatrix: true,
  });
  let res = mockRes();
  await handler({ body: validBody }, res);
  assert.equal(res.statusCode, 202);
  assert.equal(res.body.summary.inProgress, 1);

  handler = await loadProductPublishing({
    existingJobs: [job],
    sameMatrix: false,
  });
  res = mockRes();
  await handler({ body: validBody }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "PRODUCT_PUBLICATION_KEY_CONFLICT");
});
