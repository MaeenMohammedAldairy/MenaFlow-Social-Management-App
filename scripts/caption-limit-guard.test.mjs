import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readdirSync } from "node:fs";

/**
 * Static guard: the Instagram caption limit is one number written twice.
 *
 * It has to exist on both sides of the wire. The server refuses a text past it
 * (`validateProductPostText`, and the queue's last-line-of-defence check); the
 * app counts against it while the merchant types, so the refusal is visible
 * before the tap rather than as a 409 after it. There is no shared constant
 * module between `artifacts/api-server` and `artifacts/menaflow-mobile` — the
 * mobile app depends on `@workspace/legal` and the generated API client, nothing
 * else — and adding a package for a single integer would be its own cost.
 *
 * So the duplication stays, and this file is what keeps it duplication rather
 * than drift. The failure it prevents is silent in both directions: raise the
 * limit on the server after Meta changes it and the counter turns red over a
 * text that would be accepted; lower it and the counter says «fine» until the
 * merchant taps publish and reads a refusal.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));

function findRepoRoot(start) {
  let dir = start;
  for (;;) {
    if (readdirSync(dir).includes("pnpm-workspace.yaml")) return dir;
    const parent = path.dirname(dir);
    assert.notEqual(parent, dir, "could not locate the workspace root");
    dir = parent;
  }
}

const ROOT = findRepoRoot(HERE);

const COPIES = [
  "artifacts/api-server/src/lib/product-post-text.ts",
  "artifacts/menaflow-mobile/lib/catalog-card.ts",
];

/** The declared value, or null when the declaration is not there any more. */
export function captionLimitIn(source) {
  // Anchored to the start of a line so a declaration quoted in a comment
  // («// export const … = 5») is not mistaken for the real one.
  const match = source.match(
    /^[ \t]*export\s+const\s+INSTAGRAM_CAPTION_LIMIT\s*=\s*(\d[\d_]*)\s*;/m,
  );
  return match ? Number(match[1].replace(/_/g, "")) : null;
}

test("both copies of the caption limit declare a usable number", () => {
  for (const relative of COPIES) {
    const value = captionLimitIn(
      readFileSync(path.join(ROOT, relative), "utf8"),
    );
    assert.notEqual(
      value,
      null,
      `${relative} no longer exports INSTAGRAM_CAPTION_LIMIT as a numeric literal — update this guard with it`,
    );
    assert.ok(
      Number.isInteger(value) && value > 0,
      `${relative} declares a caption limit of ${value}`,
    );
  }
});

test("the server and the app agree on the caption limit", () => {
  const [server, mobile] = COPIES.map((relative) =>
    captionLimitIn(readFileSync(path.join(ROOT, relative), "utf8")),
  );
  assert.equal(
    mobile,
    server,
    `the app counts against ${mobile} characters while the server refuses past ${server}; one of them has to change`,
  );
});

// A guard is only worth its silence if it is checked against the shapes it
// claims to read, and against its own rot.
test("the scanner reads the declaration, aliases and all", () => {
  assert.equal(
    captionLimitIn("export const INSTAGRAM_CAPTION_LIMIT = 2200;"),
    2200,
  );
  assert.equal(
    captionLimitIn("export const INSTAGRAM_CAPTION_LIMIT=1_000;"),
    1000,
  );
  assert.equal(
    captionLimitIn("// export const INSTAGRAM_CAPTION_LIMIT = 5;"),
    null,
  );
  assert.equal(
    captionLimitIn("export const INSTAGRAM_CAPTION_LIMIT = MAX;"),
    null,
  );
});
