// ---------------------------------------------------------------------------
// Prettier drift ratchet.
//
// `pnpm format:check` exists but was wired into neither `verify` nor CI, so
// nothing stopped the tree from drifting: 292 `.ts`/`.tsx` files under
// `artifacts/**` and `lib/**` are not in the project's Prettier style today.
// The `.mjs` half of the tree (tests, scripts, `server/`) was formatted to zero
// and is gated at zero, so a new unformatted `.mjs` file fails immediately.
// Reformatting the remaining 292 in one commit is a diff large enough to hide a
// real change, so that half stays a ratchet — the same shape as the `max-lines`
// ratchet in `eslint.config.mjs` and the contract-coverage ratchet next to this
// file:
//
//   1. The count of unformatted files may not grow. A PR that formats a file it
//      already touches lowers it, which is welcome.
//   2. The list is printed on failure, because a number alone does not tell the
//      next reader which file to run `pnpm format` on.
//
// It runs as a normal `node --test` file, so it is picked up by `pnpm test` and
// `pnpm verify` — and by the CI step that runs the suite — without a new script
// or a change to the workflow.
// ---------------------------------------------------------------------------

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const prettierBin = path.join(
  root,
  "node_modules",
  "prettier",
  "bin",
  "prettier.cjs",
);

/**
 * Highest number of unformatted files reached so far: 292. Lower it, never
 * raise it. Re-baselining upward is how a drift gate becomes decoration.
 */
const MAX_UNFORMATTED = 292;

/** The same globs `pnpm format:check` uses, so the two cannot disagree. */
const GLOBS = [
  "artifacts/**/*.ts",
  "artifacts/**/*.tsx",
  "lib/**/*.ts",
  "lib/**/*.tsx",
  "**/*.mjs",
];

/**
 * `.mjs` was formatted to zero and is held there: a test or script that is not
 * in the project style is a small, obvious fix, so there is no reason to let it
 * accumulate the way the legacy `.ts`/`.tsx` set has.
 */
const MAX_UNFORMATTED_MJS = 0;

let cached = null;

function unformattedFiles() {
  // Prettier over the whole tree takes ~14s, and both tests need the same
  // list; computing it twice would double the cost of every `pnpm test` run.
  if (cached) return cached;
  let stdout;
  try {
    stdout = execFileSync(
      process.execPath,
      [
        prettierBin,
        "--list-different",
        "--no-error-on-unmatched-pattern",
        ...GLOBS,
      ],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (error) {
    // Prettier exits 1 when it lists differences, which is the normal path.
    // Any other exit code (e.g. missing binary or syntax error, status 2) must fail.
    if (error?.status !== 1) throw error;
    stdout = error.stdout ?? "";
  }
  cached = stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return cached;
}

test("prettier drift does not grow", () => {
  const files = unformattedFiles();
  assert.ok(
    files.length <= MAX_UNFORMATTED,
    `${files.length} files are not in the project's Prettier style; at most ${MAX_UNFORMATTED} are allowed.\n` +
      `Run \`pnpm format\` and commit the result, then lower MAX_UNFORMATTED in scripts/prettier-ratchet.test.mjs.\n` +
      files.slice(0, 20).join("\n") +
      (files.length > 20 ? `\n… and ${files.length - 20} more` : ""),
  );
});

test("the .mjs half of the tree is held at zero", () => {
  const mjs = unformattedFiles().filter((file) => file.endsWith(".mjs"));
  assert.ok(
    mjs.length <= MAX_UNFORMATTED_MJS,
    `${mjs.length} .mjs files are not in the project's Prettier style; the limit is ${MAX_UNFORMATTED_MJS}.\n` +
      `Run \`pnpm format\` on:\n${mjs.join("\n")}`,
  );
});

test("the ratchet can see drift, so it cannot pass on an empty set", () => {
  if (MAX_UNFORMATTED === 0) return;
  // A glob that matches nothing, or a Prettier that cannot run, would make the
  // test above pass vacuously — the one failure mode a drift gate cannot have.
  const files = unformattedFiles();
  assert.ok(
    files.length > 0,
    "no unformatted files were found; the globs or the Prettier binary are wrong",
  );
});

test("the .mjs glob is live, so its zero limit cannot pass vacuously", async (t) => {
  // A glob that matches nothing would make the zero limit above pass without
  // looking at any file. Write a uniquely named unformatted `.mjs` probe and
  // assert Prettier lists it through the same glob.
  const probeName = `.prettier-ratchet-probe-${process.pid}-${Date.now()}.mjs`;
  const probe = path.join(root, probeName);
  t.after(() => rm(probe, { force: true }));
  await writeFile(probe, "const   x=1\n");
  let listed = "";
  try {
    execFileSync(
      process.execPath,
      [
        prettierBin,
        "--list-different",
        "--ignore-path",
        path.join(root, ".prettierignore"),
        "**/*.mjs",
      ],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (error) {
    if (error?.status !== 1) throw error;
    listed = error.stdout ?? "";
  }
  assert.ok(
    listed.split("\n").some((line) => line.includes(probeName)),
    "the **/*.mjs glob did not list an unformatted probe file",
  );
});
