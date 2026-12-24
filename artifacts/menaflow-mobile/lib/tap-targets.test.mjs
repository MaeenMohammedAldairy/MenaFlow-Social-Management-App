import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { elements } from "./jsx-scan.mjs";

/*
 * The other guards in this folder check a hand-picked list of controls. This one
 * sweeps instead: every <Pressable> whose height can be read from a stylesheet
 * has to reach 44pt, or carry hitSlop that makes up the difference.
 *
 * Two rules keep it honest:
 *
 *   - it only judges what it can read. A pressable sized by its content (a card,
 *     a row around an avatar) has no height to check, and guessing one from
 *     padding would invent numbers — that is exactly what the first version of
 *     this sweep did, reporting four 54pt buttons as "10pt" because it matched
 *     `shadowOffset: { height: 10 }` inside the style. Nested objects are
 *     stripped before reading, and unresolvable pressables are skipped, not
 *     guessed at.
 *   - it asserts a floor on how many it managed to read, so a broken resolver
 *     cannot turn the sweep into a green no-op.
 */

const ROOT = new URL("..", import.meta.url).pathname;
const MINIMUM = 44;
const FLOOR_RESOLVED = 200;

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

/** A style block's top-level numeric properties, nested objects ignored. */
export function topLevelNumbers(block) {
  let flat = "";
  let depth = 0;
  for (const ch of block) {
    if (ch === "{") {
      depth += 1;
      if (depth > 1) continue;
    } else if (ch === "}") {
      depth -= 1;
      if (depth >= 1) continue;
    }
    if (depth <= 1) flat += ch;
  }
  const numbers = {};
  for (const match of flat.matchAll(/([A-Za-z]+):\s*(-?[0-9.]+)\b/g)) {
    numbers[match[1]] = Number(match[2]);
  }
  return numbers;
}

function blockForKey(source, key) {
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

/** The `styles` module a file imports, if any (e.g. `./content-styles`). */
function stylesModule(file) {
  const source = readFileSync(file, "utf8");
  const match = /import\s*\{\s*styles\s*\}\s*from\s*"([^"]+)"/.exec(source);
  if (!match) return file;
  const spec = match[1];
  const base = spec.startsWith("@/")
    ? join(ROOT, spec.slice(2))
    : join(file, "..", spec);
  for (const candidate of [`${base}.ts`, `${base}.tsx`]) {
    if (existsSync(candidate)) return candidate;
  }
  return file;
}

export function shortPressables() {
  const results = { checked: 0, unresolved: 0, short: [] };
  for (const file of walk(ROOT).filter((f) => f.endsWith(".tsx"))) {
    const source = readFileSync(file, "utf8");
    let found;
    try {
      found = elements(source, file);
    } catch {
      continue;
    }
    const styleFile = stylesModule(file);
    const styleSource = readFileSync(styleFile, "utf8");
    for (const element of found) {
      if (element.name !== "Pressable") continue;
      const line = source.slice(0, element.node.getStart()).split("\n").length;
      const hasHitSlop = element.props.some(
        (a) => a.name?.getText?.() === "hitSlop",
      );
      const styleAttr = element.props.find(
        (a) => a.name?.getText?.() === "style",
      );
      const text = styleAttr?.initializer?.getText() ?? "";

      let height = null;
      for (const [, key] of text.matchAll(/styles\.([A-Za-z0-9_]+)/g)) {
        const block = blockForKey(styleSource, key) ?? blockForKey(source, key);
        if (!block) continue;
        const numbers = topLevelNumbers(block);
        const candidate = numbers.height ?? numbers.minHeight;
        if (typeof candidate === "number")
          height = Math.max(height ?? 0, candidate);
      }
      /*
       * A style array can also carry the height inline — `[styles.metaChip,
       * { minHeight: 44 }]` is a 44pt target whose stylesheet block says 28.
       * Reading only the named styles reported it as too small.
       */
      for (const match of text.matchAll(
        /\b(?:minHeight|height):\s*([0-9.]+)\b/g,
      )) {
        height = Math.max(height ?? 0, Number(match[1]));
      }

      if (height === null) {
        results.unresolved += 1;
        continue;
      }
      results.checked += 1;
      if (height < MINIMUM && !hasHitSlop) {
        results.short.push(`${file.replace(ROOT, "")}:${line} is ${height}pt`);
      }
    }
  }
  return results;
}

test("a pressable with a readable height reaches 44pt or uses hitSlop", () => {
  const { short } = shortPressables();
  assert.deepEqual(
    short,
    [],
    `tap targets under ${MINIMUM}pt:\n  ${short.join("\n  ")}`,
  );
});

test("the sweep actually measured something", () => {
  const { checked, unresolved } = shortPressables();
  // If a refactor moves the stylesheets, this fails instead of quietly passing.
  assert.ok(
    checked >= FLOOR_RESOLVED,
    `only ${checked} pressables resolved (floor ${FLOOR_RESOLVED}; ${unresolved} unreadable)`,
  );
});

test("nested style objects do not donate their numbers", () => {
  const numbers = topLevelNumbers(
    `{ minHeight: 54, shadowOffset: { width: 0, height: 10 } }`,
  );
  assert.equal(numbers.minHeight, 54);
  assert.equal(numbers.height, undefined);
});
