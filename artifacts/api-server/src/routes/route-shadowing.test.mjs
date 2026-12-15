import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * A route written with a parameter must not capture a sibling literal path.
 *
 * Express matches in registration order, across routers and across files, and
 * every product router is mounted on the same `/api` prefix. So
 * `GET /social/products/:id` registered in `product-catalog.ts` — which mounts
 * before `product-extractions.ts` — also answers `change-proposals`,
 * `extraction-metrics`, `whatsapp-extractions` and `publish-jobs`: four
 * endpoints that already worked, 404'd.
 *
 * That is not hypothetical. It happened while adding the per-product detail
 * route, and only reading the mount order by hand caught it. Nothing in the
 * suite would have: `route-guards.test.mjs` checks that routes are *guarded*,
 * not that they are *reachable*.
 */

const ROUTES_DIR = path.dirname(fileURLToPath(import.meta.url));

const read = (name) => readFileSync(path.join(ROUTES_DIR, name), "utf8");

/** `import xRouter from "./file"` — the only form these files use. */
function aliases(source) {
  const map = new Map();
  for (const match of source.matchAll(
    /import\s+(\w+)\s+from\s+"\.\/([^"]+)"/g,
  )) {
    map.set(match[1], match[2]);
  }
  return map;
}

/**
 * Mount order as `{ file, prefix }`, read from the server rather than listed
 * here: a hand-maintained copy goes stale the first time a router moves, and
 * goes stale silently.
 *
 * The prefix matters. `owner.ts` is mounted at `/owner`, so its
 * `GET /workspaces/:id` answers `/api/owner/workspaces/:id` and cannot touch
 * `/api/workspaces/current`. Ignoring that reported a conflict that does not
 * exist — a false alarm is how a guard gets deleted.
 */
function mountOrder() {
  const index = read("index.ts");
  const indexAliases = aliases(index);
  const productAliases = aliases(read("products.ts"));
  const productMounts = [
    ...read("products.ts").matchAll(/router\.use\(\s*(\w+)\s*\)/g),
  ];
  const order = [];
  for (const match of index.matchAll(
    /router\.use\(\s*(?:"([^"]*)"\s*,\s*)?(\w+)\s*\)/g,
  )) {
    const prefix = match[1] ?? "";
    const variable = match[2];
    if (variable === "productsRouter") {
      for (const inner of productMounts) {
        const file = productAliases.get(inner[1]);
        if (file) order.push({ file, prefix });
      }
      continue;
    }
    const file = indexAliases.get(variable);
    if (file) order.push({ file, prefix });
  }
  return order;
}

/** `router.get("/x/:id", …)` in one file, in source order, prefix applied. */
function registrationsIn(file, prefix) {
  const source = read(`${file}.ts`)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  const found = [];
  for (const match of source.matchAll(
    /router\.(get|post|put|patch|delete)\(\s*\n?\s*"([^"]+)"/g,
  )) {
    found.push({
      file,
      method: match[1].toUpperCase(),
      routePath: `${prefix}${match[2]}`,
    });
  }
  return found;
}

const segments = (routePath) => routePath.split("/").filter(Boolean);

/**
 * True when Express, having matched `earlier`, would never reach `later`.
 *
 * The request path is only known when it has no parameters of its own, so a
 * parameterised `later` is skipped rather than guessed at. For a concrete
 * `later`, `earlier` captures it exactly when every segment of `earlier` is
 * either the same literal or a parameter — and at least one is a parameter,
 * because two identical registrations are a different bug.
 */
function captures(earlier, later) {
  const left = segments(earlier);
  const right = segments(later);
  if (left.length !== right.length) return false;
  if (right.some((segment) => segment.startsWith(":"))) return false;
  let parameterised = false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a.startsWith(":")) {
      parameterised = true;
      continue;
    }
    if (a !== b) return false;
  }
  return parameterised;
}

const order = mountOrder();
const routes = order.flatMap((entry) =>
  registrationsIn(entry.file, entry.prefix),
);

test("the mount order and route table are actually read", () => {
  // A scanner that silently found nothing would report "no conflicts" forever.
  assert.ok(
    order.length > 10,
    `expected the mounted routers, got ${order.length}`,
  );
  assert.ok(
    routes.length > 50,
    `expected the route table, got ${routes.length}`,
  );
  assert.ok(
    routes.some((route) => route.routePath.startsWith("/owner/")),
    "the /owner prefix must be applied, not dropped",
  );
});

test("no parameterised route captures a literal sibling registered later", () => {
  const conflicts = [];
  for (let index = 0; index < routes.length; index += 1) {
    const earlier = routes[index];
    for (const later of routes.slice(index + 1)) {
      if (earlier.method !== later.method) continue;
      if (!captures(earlier.routePath, later.routePath)) continue;
      conflicts.push(
        `${earlier.method} ${earlier.routePath} (${earlier.file}) captures ` +
          `${later.routePath} (${later.file})`,
      );
    }
  }
  assert.deepEqual(conflicts, []);
});

test("the detector recognises the pair that shipped", () => {
  // Unit-checked against the real regression: a broken `captures` would pass the
  // suite above by finding no conflicts at all.
  assert.equal(
    captures("/social/products/:id", "/social/products/publish-jobs"),
    true,
  );
  assert.equal(
    captures(
      "/social/products/:id/verify",
      "/social/products/publish-jobs/retry",
    ),
    false,
    "differing literals must not be reported",
  );
  assert.equal(
    captures("/owner/workspaces/:id", "/workspaces/current"),
    false,
    "a mounted prefix changes the path",
  );
  assert.equal(
    captures("/social/products/:id", "/social/products/import-post/:postId"),
    false,
    "a parameterised later has no known path to capture",
  );
  assert.equal(captures("/social/products/:id", "/social/products"), false);
  assert.equal(
    captures("/social/products/:id", "/social/products/:id/changes"),
    false,
  );
  assert.equal(
    captures("/social/products/change-proposals", "/social/products/:id"),
    false,
  );
});
