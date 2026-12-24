import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { elements, ts } from "./jsx-scan.mjs";

/*
 * Render hygiene: the things that produce console warnings, broken
 * reconciliation, or a screen reader that lies. All measurable from the tree.
 *
 *   1. a `.map()` that returns JSX needs a `key`
 *   2. a FlatList needs a `keyExtractor`
 *   3. a list inside a list turns off virtualization for the inner one
 *   4. a toggle must announce whether it is on
 *
 * Not checked, deliberately: `accessibilityState={{ disabled }}` next to a
 * `disabled` prop. React Native's Pressable already folds the prop into the
 * state (Pressable.js: `disabled != null ? {...state, disabled} : state` in
 * 0.88), so requiring both by hand would add noise, not clarity. This was
 * checked rather than assumed — the sweep first reported 96 offenders, and the
 * library source retired the finding.
 */

const ROOT = new URL("..", import.meta.url).pathname;
const FLOOR_MAPS = 40;

function walk(dir = ROOT) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    out.push(
      ...(statSync(full).isDirectory()
        ? walk(full)
        : entry.endsWith(".tsx")
          ? [full]
          : []),
    );
  }
  return out;
}

const isJsx = (node) =>
  ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node);
const nameOf = (node) =>
  node.tagName?.getText?.() ?? node.openingElement?.tagName?.getText?.() ?? "";
const attrs = (node) =>
  node.attributes?.properties ??
  node.openingElement?.attributes?.properties ??
  [];
const hasAttr = (node, name) =>
  attrs(node).some(
    (attr) => ts.isJsxAttribute(attr) && attr.name.getText() === name,
  );

function lineOf(source, node) {
  return source.slice(0, node.getStart()).split("\n").length;
}

/** Walk a JSX subtree looking for anything. */
function any(node, predicate) {
  if (predicate(node)) return true;
  let found = false;
  const visit = (child) => {
    if (found) return;
    if (predicate(child)) {
      found = true;
      return;
    }
    ts.forEachChild(child, visit);
  };
  ts.forEachChild(node, visit);
  return found;
}

export function listProblems(source, fileName = "sample.tsx") {
  const file = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const problems = [];
  let maps = 0;

  const visit = (node, insideList) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText().endsWith(".map")
    ) {
      const callback = node.arguments[0];
      if (
        callback &&
        (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))
      ) {
        const returnsJsx = any(callback.body, isJsx);
        if (returnsJsx) {
          maps += 1;
          if (
            !any(
              callback.body,
              (child) => isJsx(child) && hasAttr(child, "key"),
            )
          ) {
            problems.push(
              `${fileName}:${lineOf(source, node)} .map() returns JSX with no key`,
            );
          }
        }
      }
    }

    if (isJsx(node)) {
      const name = nameOf(node);
      if (name === "FlatList" || name === "SectionList") {
        if (!hasAttr(node, "keyExtractor")) {
          problems.push(
            `${fileName}:${lineOf(source, node)} ${name} without keyExtractor`,
          );
        }
        if (insideList) {
          problems.push(
            `${fileName}:${lineOf(source, node)} ${name} nested in ${insideList}`,
          );
        }
        ts.forEachChild(node, (child) => visit(child, name));
        return;
      }
      if (name === "Pressable") {
        const role = attrs(node).find(
          (a) =>
            ts.isJsxAttribute(a) && a.name.getText() === "accessibilityRole",
        );
        const roleText = role?.initializer?.getText() ?? "";
        if (/"(switch|checkbox|radio|tab)"/.test(roleText)) {
          const state = attrs(node).find(
            (a) =>
              ts.isJsxAttribute(a) && a.name.getText() === "accessibilityState",
          );
          const stateText = state?.initializer?.getText() ?? "";
          if (!/checked|selected/.test(stateText)) {
            problems.push(
              `${fileName}:${lineOf(source, node)} a ${roleText} toggle never says checked or selected`,
            );
          }
        }
      }
    }
    ts.forEachChild(node, (child) => visit(child, insideList));
  };

  visit(file, null);
  return { problems, maps };
}

test("lists keep their keys and their toggles keep their state", () => {
  const offenders = [];
  for (const file of walk()) {
    const source = readFileSync(file, "utf8");
    try {
      for (const problem of listProblems(source, file.replace(ROOT, ""))
        .problems) {
        offenders.push(problem);
      }
    } catch (error) {
      offenders.push(
        `${file.replace(ROOT, "")} — could not parse: ${error.message}`,
      );
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `render hygiene:\n  ${offenders.join("\n  ")}`,
  );
});

test("the sweep found the maps it is supposed to judge", () => {
  let maps = 0;
  for (const file of walk()) {
    maps += listProblems(
      readFileSync(file, "utf8"),
      file.replace(ROOT, ""),
    ).maps;
  }
  assert.ok(
    maps >= FLOOR_MAPS,
    `only ${maps} JSX maps found (floor ${FLOOR_MAPS})`,
  );
});

test("the rules bite", () => {
  assert.deepEqual(
    listProblems(`const a = items.map((item) => <View>{item.name}</View>);`)
      .problems,
    ["sample.tsx:1 .map() returns JSX with no key"],
  );
  assert.deepEqual(
    listProblems(
      `const a = items.map((item) => <View key={item.id}>{item.name}</View>);`,
    ).problems,
    [],
  );
  assert.deepEqual(
    listProblems(`<FlatList data={rows} renderItem={render} />`).problems,
    ["sample.tsx:1 FlatList without keyExtractor"],
  );
  assert.deepEqual(
    listProblems(`<Pressable accessibilityRole="checkbox" onPress={x} />`)
      .problems,
    ['sample.tsx:1 a "checkbox" toggle never says checked or selected'],
  );
  assert.deepEqual(
    listProblems(
      `<Pressable accessibilityRole="checkbox" accessibilityState={{ checked }} onPress={x} />`,
    ).problems,
    [],
  );
});
