import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

/*
 * An icon-only button with no accessibilityLabel is announced as "زر" and
 * nothing else — the screen reader user learns the position, not the action.
 * A sweep of the app found no such button, so this test exists to keep it that
 * way rather than to fix anything: the day one is added without a label, it
 * fails with the file and line.
 *
 * The check is deliberately literal (scan the JSX text, not an AST): it walks
 * <Pressable> blocks, keeps the ones whose children hold an <Icon> and no
 * <Text>, and requires accessibilityLabel in the opening tag.
 */

const ROOT = new URL("..", import.meta.url).pathname;

/**
 * Blank out comments before scanning, keeping line breaks so reported lines
 * still match the file. A comment that mentions `accessibilityLabel` would
 * otherwise excuse a real button, and one that quotes a `<Pressable` would
 * report a button that does not exist.
 */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|\s)\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, " "));
}

function tsxFiles(dir = ROOT) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...tsxFiles(full));
    else if (entry.endsWith(".tsx")) out.push(full);
  }
  return out;
}

/** The opening tag of the <Pressable> starting at `start`, braces respected. */
function openingTag(source, start) {
  let depth = 0;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") depth -= 1;
    else if (ch === ">" && depth === 0)
      return { tag: source.slice(start, i + 1), end: i + 1 };
  }
  return null;
}

/** Children of the pressable whose opening tag ended at `from`. */
function children(source, from) {
  let level = 1;
  let i = from;
  while (i < source.length) {
    if (source.startsWith("<Pressable", i)) {
      level += 1;
      i += 10;
    } else if (source.startsWith("</Pressable>", i)) {
      level -= 1;
      if (level === 0) return source.slice(from, i);
      i += 12;
    } else i += 1;
  }
  return source.slice(from);
}

function unlabelledIconButtons(source) {
  const found = [];
  for (
    let i = source.indexOf("<Pressable");
    i !== -1;
    i = source.indexOf("<Pressable", i + 1)
  ) {
    const open = openingTag(source, i);
    if (!open) continue;
    const body = children(source, open.end);
    if (!body.includes("<Icon") || body.includes("<Text")) continue;
    if (open.tag.includes("accessibilityLabel")) continue;
    found.push(source.slice(0, i).split("\n").length);
  }
  return found;
}

test("an icon-only button names itself to a screen reader", () => {
  const offenders = [];
  for (const file of tsxFiles()) {
    const source = stripComments(readFileSync(file, "utf8"));
    for (const line of unlabelledIconButtons(source)) {
      offenders.push(`${file.replace(ROOT, "")}:${line}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `icon-only buttons with no accessibilityLabel:\n  ${offenders.join("\n  ")}`,
  );
});

test("the scan can see an unlabelled button", () => {
  // Without this, a broken scan would report zero offenders and look like a pass.
  const sample = `
    <Pressable accessibilityRole="button" onPress={() => go()}>
      <Icon name="x" size={18} color="#000" />
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel="إغلاق" onPress={() => go()}>
      <Icon name="x" size={18} color="#000" />
    </Pressable>
    <Pressable accessibilityRole="button" onPress={() => go()}>
      <Icon name="x" size={18} color="#000" />
      <Text>إغلاق</Text>
    </Pressable>
  `;
  assert.deepEqual(unlabelledIconButtons(sample), [2]);
});
