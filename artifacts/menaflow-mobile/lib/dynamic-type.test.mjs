import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { elements, ts } from "./jsx-scan.mjs";

/*
 * Text scales; boxes do not.
 *
 * When a phone is set to larger text, every Text grows by the multiplier and a
 * box with a fixed `height` keeps its size, so the label inside is clipped. The
 * app mostly uses `minHeight`, which is why this is rare — but nine number
 * badges were built as fixed squares (22pt, 27pt, 32pt) holding 12pt labels, and
 * at 200% text they cut their own numbers in half.
 *
 * The rule here is narrow on purpose: a fixed height is a problem only when the
 * element holds text. A 44pt icon box, a 112pt thumbnail and a 6pt dot are all
 * exactly the height they should be.
 */

const ROOT = new URL("..", import.meta.url).pathname;
const FLOOR_FIXED_HEIGHTS = 40;

function walk(dir = ROOT) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (entry.endsWith(".tsx") || entry.endsWith(".ts")) out.push(full);
  }
  return out;
}

/** Nested objects removed, so `shadowOffset: { height: 10 }` donates nothing. */
export function topLevel(text) {
  let flat = "";
  let depth = 0;
  for (const ch of text) {
    if (ch === "{") {
      depth += 1;
      if (depth > 1) continue;
    } else if (ch === "}") {
      depth -= 1;
      if (depth >= 1) continue;
    }
    if (depth <= 1) flat += ch;
  }
  return flat;
}

function blockFor(file, key) {
  const source = readFileSync(file, "utf8");
  const start = source.search(new RegExp(`^\\s{2}${key}: \\{`, "m"));
  if (start < 0) return null;
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  return null;
}

function stylesModule(file) {
  const source = readFileSync(file, "utf8");
  const match = /import\s*\{\s*styles\s*\}\s*from\s*"([^"]+)"/.exec(source);
  if (!match) return file;
  const base = match[1].startsWith("@/")
    ? join(ROOT, match[1].slice(2))
    : join(file, "..", match[1]);
  return (
    [`${base}.ts`, `${base}.tsx`].find((candidate) => existsSync(candidate)) ??
    file
  );
}

function holdsText(node) {
  let found = false;
  const visit = (child) => {
    if (found) return;
    if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) {
      const name =
        child.tagName?.getText?.() ??
        child.openingElement?.tagName?.getText?.();
      if (name === "Text") {
        found = true;
        return;
      }
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

/** Elements with a fixed height under 44pt that also contain text. */
export function clippedBoxes() {
  const clipped = [];
  let fixedHeights = 0;

  for (const file of walk(ROOT).filter((f) => f.endsWith(".tsx"))) {
    const source = readFileSync(file, "utf8");
    let found;
    try {
      found = elements(source, file);
    } catch {
      continue;
    }
    const styleFile = stylesModule(file);
    for (const element of found) {
      const styleAttr = element.props.find(
        (a) => a.name?.getText?.() === "style",
      );
      const text = styleAttr?.initializer?.getText() ?? "";
      if (!text) continue;

      let height = null;
      for (const [, key] of text.matchAll(/styles\.([A-Za-z0-9_]+)/g)) {
        const block = blockFor(styleFile, key) ?? blockFor(file, key);
        if (!block) continue;
        const match = /(?<!\w)height:\s*([0-9.]+)\b/.exec(topLevel(block));
        if (match) height = Math.max(height ?? 0, Number(match[1]));
      }
      // inline heights, same treatment: `{ height: 20 }` counts, a shadowOffset does not
      for (const match of topLevel(text).matchAll(
        /(?<!\w)height:\s*([0-9.]+)\b/g,
      )) {
        height = Math.max(height ?? 0, Number(match[1]));
      }

      if (height === null) continue;
      fixedHeights += 1;
      if (height >= 44 || !holdsText(element.node)) continue;
      const line = source.slice(0, element.node.getStart()).split("\n").length;
      clipped.push(
        `${file.replace(ROOT, "")}:${line} — ${element.name} fixed at ${height}pt holds text`,
      );
    }
  }
  return { clipped, fixedHeights };
}

test("a box holding text is not pinned to a fixed height below 44pt", () => {
  const { clipped } = clippedBoxes();
  assert.deepEqual(
    clipped,
    [],
    `text that cannot grow:\n  ${clipped.join("\n  ")}`,
  );
});

test("the sweep still measures fixed heights", () => {
  const { fixedHeights } = clippedBoxes();
  assert.ok(
    fixedHeights >= FLOOR_FIXED_HEIGHTS,
    `only ${fixedHeights} fixed heights resolved (floor ${FLOOR_FIXED_HEIGHTS})`,
  );
});
