import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

async function loadPostsPublishing(deps) {
  const routes = [];
  globalThis.__ppTest = { routes, ...deps };
  const stubs = {
    express: `
      const __t = globalThis.__ppTest;
      export const Router = () => ({
        post: (path, ...fns) => __t.routes.push({ path, handler: fns.at(-1) }),
      });
    `,
    "drizzle-orm": `const op = () => ({}); export const and = op, eq = op, inArray = op;`,
    "@workspace/db": `
      const __t = globalThis.__ppTest;
      export const posts = {}, menaMetaConnections = {}, menaPostActivityEvents = {};
      export const db = {
        select: () => ({
          from: () => ({
            where: () => ({ limit: async () => __t.row ? [__t.row] : [] }),
          }),
        }),
      };
    `,
    "@workspace/api-zod": `
      export const UpdatePostParams = {
        safeParse: (p) => p?.id && p.id !== "bad!" ? { success: true, data: p } : { success: false },
      };
    `,
    "../lib/product-publication-verification.ts": `export const saveFacebookVerification = async () => {};`,
    "../lib/owner-access.ts": `export const requireOwnerId = () => "owner-1";`,
    "../lib/workspace-context.ts": `export const requireWorkspace = (_q, _s, n) => n(); export const requestWorkspaceId = () => "ws-1";`,
    "../lib/value-utils.ts": `export const recordOrEmpty = (v) => (v && typeof v === "object" ? v : {});`,
    "../lib/meta-publishing.ts": `export const verifyFacebookPublishStatus = async () => ({ status: "unknown" });`,
    "../lib/publish-retry.ts": `
      export const canVerifyFacebookOutcome = () => false;
      export const parsePublishRequestBody = (b) => b?.invalid ? null : (b ?? {});
    `,
    "../lib/post-readiness.ts": `export const postReadinessMessage = () => "not ready"; export const instagramCaptionForPost = () => "";`,
    "../lib/post-events.ts": `export const notifyPostsChanged = () => {};`,
    "../lib/post-publish.ts": `export const markPostPublishFailed = async () => {}, publishClaimedPost = async () => {}, summarizePublishResults = () => ({});`,
    "../lib/post-channels.ts": `
      export const normalizeChannels = (v) => (Array.isArray(v) ? v : []);
      export const publishableChannels = (v) => v;
    `,
    "../lib/post-publish-recovery.ts": `export const STALE_PUBLISHING_AFTER_MS = 60_000;`,
    "../lib/logger.ts": `export const logger = { info() {}, warn() {}, error() {} };`,
    "../lib/post-activity.ts": `export const makePostActivityEvent = () => ({});`,
    "../lib/posthog.ts": `export const capturePostHogEvent = () => {}, MenaFlowEvent = {};`,
    "./posts-domain.ts": `export const postReadinessIssueForRow = () => null, responseForRow = async (r) => r;`,
    "../lib/post-write-policy.ts": `
      export const MANUAL_PUBLISH_STATUSES = ["approved"];
      export const canManuallyPublishStatus = (s) => s === "approved";
    `,
  };
  const result = await build({
    entryPoints: [new URL("./posts-publishing.ts", import.meta.url).pathname],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "pp-stub",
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
  delete globalThis.__ppTest;
  return (path) => routes.find((r) => r.path === path).handler;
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

test("posts-publishing validates request body, post id, 404, unapproved draft (409), and unsupported channels", async () => {
  let get = await loadPostsPublishing({ row: null });
  let publish = get("/posts/:id/publish");
  let verify = get("/posts/:id/verify-facebook");

  let res = mockRes();
  await verify({ params: { id: "bad!" } }, res);
  assert.equal(res.statusCode, 400);

  res = mockRes();
  await verify({ params: { id: "p-1" } }, res);
  assert.equal(res.statusCode, 404);

  res = mockRes();
  await publish({ params: { id: "p-1" }, body: { invalid: true } }, res);
  assert.equal(res.statusCode, 400);

  res = mockRes();
  await publish({ params: { id: "p-1" }, body: {} }, res);
  assert.equal(res.statusCode, 404);

  get = await loadPostsPublishing({
    row: { id: "p-1", status: "draft", channels: ["facebook"] },
  });
  res = mockRes();
  await get("/posts/:id/publish")({ params: { id: "p-1" }, body: {} }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.code, "POST_NOT_APPROVED");

  get = await loadPostsPublishing({
    row: { id: "p-1", status: "approved", channels: ["tiktok"] },
  });
  res = mockRes();
  await get("/posts/:id/publish")({ params: { id: "p-1" }, body: {} }, res);
  assert.equal(res.statusCode, 400);
});
