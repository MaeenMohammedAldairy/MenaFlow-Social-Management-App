import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync(new URL("./posts-read.ts", import.meta.url), "utf8");
const spec = readFileSync(
  new URL("../../../../lib/api-spec/openapi.yaml", import.meta.url),
  "utf8",
);

test("posts-read exposes a single-post GET endpoint after static routes", () => {
  assert.match(route, /router\.get\("\/posts\/:id", requireWorkspace/);
  assert.match(route, /المنشور غير موجود في مساحة العمل الحالية/);
  const eventsIndex = route.indexOf('router.get("/posts/events"');
  const singleIndex = route.indexOf('router.get("/posts/:id"');
  assert.ok(eventsIndex > -1 && singleIndex > -1, "routes must exist");
  assert.ok(
    singleIndex > eventsIndex,
    "single-post route must be registered after /posts/events to avoid shadowing static routes",
  );
});

test("post history reads activity events only after matching post and workspace", () => {
  const historyIndex = route.indexOf('router.get("/posts/:id/history"');
  const singleIndex = route.indexOf('router.get("/posts/:id"');
  assert.ok(historyIndex > -1 && singleIndex > -1);
  assert.ok(
    historyIndex < singleIndex,
    "history endpoint must precede the detail route",
  );
  const historyRoute = route.slice(historyIndex, singleIndex);
  assert.match(historyRoute, /eq\(posts\.workspaceId, workspaceId\)/);
  assert.match(
    historyRoute,
    /eq\(menaPostActivityEvents\.workspaceId, workspaceId\)/,
  );
  assert.match(historyRoute, /eq\(menaPostActivityEvents\.postId, postId\)/);
  assert.match(historyRoute, /\.limit\(100\)/);
});

test("openapi declares GET /posts/{id}", () => {
  assert.match(spec, /\/posts\/\{id\}:\n\s+get:\n\s+operationId: getPost/);
  assert.match(spec, /operationId: getPost[\s\S]*?operationId: updatePost/);
});

test("generated API contract exposes post history types and client operation", () => {
  assert.match(
    spec,
    /\/posts\/\{id\}\/history:[\s\S]*?operationId: getPostHistory/,
  );
  assert.match(spec, /PostHistoryResponse:[\s\S]*?PostHistoryEvent/);
  const client = readFileSync(
    new URL(
      "../../../../lib/api-client-react/src/generated/api.ts",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(client, /export const getPostHistory = async \(id: string/);
});

test("generated api client exposes getPost()", () => {
  const client = readFileSync(
    new URL(
      "../../../../lib/api-client-react/src/generated/api.ts",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(client, /export const getPost = async \(id: string/);
  assert.match(client, /export function useGetPost/);
});

test("GET /posts applies bounded limit/offset pagination and truncation headers", () => {
  const listStart = route.indexOf('router.get("/posts", requireWorkspace');
  const nextRoute = route.indexOf('router.post("/posts/known-ids"');
  assert.ok(listStart > -1 && nextRoute > listStart);
  const listRoute = route.slice(listStart, nextRoute);
  assert.match(listRoute, /\.limit\(limit \+ 1\)/);
  assert.match(listRoute, /\.offset\(offset\)/);
  assert.match(listRoute, /X-Posts-Limit/);
  assert.match(listRoute, /X-Posts-Truncated/);
  assert.match(route, /POSTS_LIST_MAX_LIMIT = 500/);
  // An unbounded offset is a cheap database load: PostgreSQL discards every
  // skipped row, so a large `offset` is paid for in full. The cursor endpoint
  // is the tool for deep navigation; this path must stay shallow.
  assert.match(route, /POSTS_MAX_OFFSET = 10_000/);
  assert.match(route, /Math\.min\(value, POSTS_MAX_OFFSET\)/);
});
