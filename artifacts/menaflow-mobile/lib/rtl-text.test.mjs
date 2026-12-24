import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

/*
 * This is an Arabic, right-to-left app. `textAlign: "left"` therefore means
 * "start at the far end" — unless the block is deliberately Latin, in which case
 * it says so with `writingDirection: "ltr"`.
 *
 * Three declarations were left over from copy-pasted LTR styles: CairoText
 * rewrites them to `right` at render time, so nothing was visibly broken, but
 * the code claimed an alignment the app never uses. They now read `right`, and
 * this test keeps the two honest cases — Latin input and error details, both
 * marked `ltr` — as the only exceptions.
 */

const ROOT = new URL("..", import.meta.url).pathname;

function sources(dir = ROOT) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sources(full));
    else if (/\.(tsx|ts)$/.test(entry) && !entry.includes(".test."))
      out.push(full);
  }
  return out;
}

/**
 * Comments are blanked before anything is scanned, not just skipped: the first
 * version of this test failed on a comment that *quoted* `textAlign: "left"`
 * while explaining why it had been removed. Line breaks survive the blanking so
 * reported line numbers still point at the real code.
 */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|\s)\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, " "));
}

/** Lines around `offset` that belong to the same object literal. */
function blockAround(source, offset) {
  const before = source.lastIndexOf("{", offset);
  if (before === -1)
    return source.slice(Math.max(0, offset - 200), offset + 200);
  let depth = 0;
  for (let i = before; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(before, i + 1);
    }
  }
  return source.slice(before);
}

export function physicalLeftAlignments(source) {
  const found = [];
  const pattern = /textAlign:\s*["']left["']/g;
  for (let m = pattern.exec(source); m; m = pattern.exec(source)) {
    const block = blockAround(source, m.index);
    if (/writingDirection:\s*["']ltr["']/.test(block)) continue;
    found.push(source.slice(0, m.index).split("\n").length);
  }
  return found;
}

test("Arabic text is not pinned to the physical left", () => {
  const offenders = [];
  for (const file of sources()) {
    const source = stripComments(readFileSync(file, "utf8"));
    for (const line of physicalLeftAlignments(source)) {
      offenders.push(`${file.replace(ROOT, "")}:${line}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `textAlign: "left" outside an ltr block:\n  ${offenders.join("\n  ")}`,
  );
});

test("the scan forgives an ltr block and catches a bare one", () => {
  assert.deepEqual(
    physicalLeftAlignments(
      `const a = {\n  ltrInput: { textAlign: "left", writingDirection: "ltr" },\n};`,
    ),
    [],
  );
  assert.deepEqual(
    physicalLeftAlignments(`const a = {\n  label: { textAlign: "left" },\n};`),
    [2],
  );
});
