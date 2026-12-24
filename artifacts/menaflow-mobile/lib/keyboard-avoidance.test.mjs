import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { elements, propText } from "./jsx-scan.mjs";

/*
 * Two keyboard rules, both proven from react-native@0.88.1 source rather than
 * assumed, because both components fail silently — nothing warns, the screen just
 * misbehaves:
 *
 * 1. KeyboardAvoidingView with no `behavior` does nothing. ScrollView.js is not
 *    involved here; KeyboardAvoidingView.js switches on `behavior` and its
 *    `default:` branch (line ~295) renders `{children}` with `style` untouched —
 *    so the keyboard simply covers the field. Every use in this app declares a
 *    behaviour (iOS padding, Android height/undefined); this guard keeps it that
 *    way.
 *
 * 2. A ScrollView with a TextInput inside, without `keyboardShouldPersistTaps`,
 *    eats the first tap. ScrollView.js line 1583: "keyboardShouldPersistTaps is
 *    'never' (the default)", and the taps are swallowed where lines 1590/1673 test
 *    `!keyboardShouldPersistTaps || keyboardShouldPersistTaps === 'never'`. In a
 *    form that means the user taps "حفظ", the keyboard closes, nothing is saved,
 *    and they tap again.
 *
 * What this guard cannot see: a form composed across files, where the TextInput
 * lives in a child component rendered inside a parent's ScrollView. It catches the
 * same-file case, which is where the prop is actually neglected.
 */

const ROOT = new URL("..", import.meta.url).pathname;

/** Scroll containers whose keyboard tap behaviour we can reason about. */
const SCROLL_CONTAINERS = new Set([
  "ScrollView",
  "FlatList",
  "SectionList",
  "VirtualizedList",
  "KeyboardAwareScrollView",
  "KeyboardAwareScrollViewCompat",
]);

const TEXT_INPUTS = new Set(["TextInput", "KeyboardInput"]);

function sources(dir = ROOT, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (entry.endsWith(".tsx")) out.push(full);
  }
  return out;
}

const lineOf = (source, node) =>
  source.slice(0, node.getStart()).split("\n").length;

/** Rule 1 as a pure function, so the guard can be tested on a snippet. */
export function inertAvoidingViews(source) {
  return elements(source, "probe.tsx")
    .filter((el) => el.name === "KeyboardAvoidingView")
    .filter((el) => {
      const behavior = propText(el.node, "behavior");
      return (
        behavior === undefined ||
        behavior === "undefined" ||
        behavior === "false" ||
        behavior === ""
      );
    })
    .map((el) => lineOf(source, el.node));
}

/** Rule 2 as a pure function. */
export function scrollsThatEatTheTap(source) {
  const els = elements(source, "probe.tsx");
  const found = [];
  for (const scroll of els) {
    if (!SCROLL_CONTAINERS.has(scroll.name)) continue;
    const inputs = els.filter(
      (el) =>
        TEXT_INPUTS.has(el.name) &&
        el.ancestors.some((a) => a.node === scroll.node),
    );
    if (!inputs.length) continue;
    if (propText(scroll.node, "keyboardShouldPersistTaps") !== undefined)
      continue;
    found.push(lineOf(source, scroll.node));
  }
  return found;
}

test("keyboard avoidance is actually wired on every view that claims it", () => {
  const offenders = [];
  let avoidingViews = 0;
  for (const file of sources()) {
    const source = readFileSync(file, "utf8");
    avoidingViews += elements(source, file).filter(
      (el) => el.name === "KeyboardAvoidingView",
    ).length;
    for (const line of inertAvoidingViews(source)) {
      offenders.push(`${file.replace(ROOT, "")}:${line}`);
    }
  }
  // floor: if the scanner ever stops seeing these, the guard must not pass on nothing
  assert.ok(
    avoidingViews >= 4,
    `only ${avoidingViews} KeyboardAvoidingView found — scanner broken?`,
  );
  assert.deepEqual(
    offenders,
    [],
    `KeyboardAvoidingView without behavior (inert on iOS):\n  ${offenders.join("\n  ")}`,
  );
});

test("a scrollable form keeps the keyboard up so the first tap lands", () => {
  const offenders = [];
  let scrollsWithInputs = 0;
  for (const file of sources()) {
    const source = readFileSync(file, "utf8");
    const els = elements(source, file);
    for (const scroll of els) {
      if (!SCROLL_CONTAINERS.has(scroll.name)) continue;
      const inputs = els.filter(
        (el) =>
          TEXT_INPUTS.has(el.name) &&
          el.ancestors.some((a) => a.node === scroll.node),
      );
      if (inputs.length) scrollsWithInputs++;
    }
    for (const line of scrollsThatEatTheTap(source))
      offenders.push(`${file.replace(ROOT, "")}:${line}`);
  }
  assert.ok(
    scrollsWithInputs >= 2,
    `only ${scrollsWithInputs} scrollable form found — scanner broken?`,
  );
  assert.deepEqual(
    offenders,
    [],
    `scroll container with inputs missing keyboardShouldPersistTaps:\n  ${offenders.join("\n  ")}`,
  );
});

test("both rules bite on a snippet, and forgive the fixed shape", () => {
  assert.deepEqual(
    inertAvoidingViews(
      "<KeyboardAvoidingView style={s.wrap}>{children}</KeyboardAvoidingView>",
    ),
    [1],
  );
  assert.deepEqual(
    inertAvoidingViews(
      '<KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} />',
    ),
    [],
  );

  assert.deepEqual(
    scrollsThatEatTheTap("<ScrollView><TextInput value={v} /></ScrollView>"),
    [1],
  );
  assert.deepEqual(
    scrollsThatEatTheTap(
      '<ScrollView keyboardShouldPersistTaps="handled"><TextInput value={v} /></ScrollView>',
    ),
    [],
  );
  // a ScrollView with no field in it is not a form and must not be flagged
  assert.deepEqual(
    scrollsThatEatTheTap("<ScrollView><Text>مرحبًا</Text></ScrollView>"),
    [],
  );
});
