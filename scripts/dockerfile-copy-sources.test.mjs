import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Every local `COPY <src> <dest>` in the Dockerfile must name a path that exists
 * in the build context. `COPY --from=<stage>` sources live in another stage and
 * are skipped.
 *
 * Why this exists: `COPY scripts/package.json scripts/` survived the removal of
 * the `@workspace/scripts` package and broke `docker build` at its first step.
 * No test or CI job built the image, so nothing reported it. This check needs no
 * Docker daemon and runs under `pnpm test`.
 */
const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const dockerfile = readFileSync(path.join(repoRoot, "Dockerfile"), "utf8");

function localCopySources(source) {
  const sources = [];
  // Join backslash-continued lines so a multi-line COPY is read as one instruction.
  const instructions = source.replace(/\\\r?\n/g, " ").split(/\r?\n/);
  for (const line of instructions) {
    const match = /^\s*COPY\s+(.+)$/i.exec(line);
    if (!match) continue;
    const args = match[1].split(/\s+/).filter(Boolean);
    if (args.some((arg) => arg.startsWith("--from="))) continue;
    const operands = args.filter((arg) => !arg.startsWith("--"));
    // The last operand is the destination.
    sources.push(...operands.slice(0, -1));
  }
  return sources;
}

test("every local COPY source in the Dockerfile exists in the build context", () => {
  const sources = localCopySources(dockerfile);
  assert.ok(
    sources.length > 0,
    "expected the Dockerfile to contain COPY instructions",
  );
  const missing = sources.filter(
    (source) => !existsSync(path.join(repoRoot, source)),
  );
  assert.deepEqual(
    missing,
    [],
    `Dockerfile COPY sources missing from the repository: ${missing.join(", ")}`,
  );
});

test("the Dockerfile does not reference the removed scripts workspace package", () => {
  assert.doesNotMatch(dockerfile, /scripts\/package\.json/);
});
