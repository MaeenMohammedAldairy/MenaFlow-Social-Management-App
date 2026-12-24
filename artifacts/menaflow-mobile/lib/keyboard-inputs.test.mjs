import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { elements, propText } from "./jsx-scan.mjs";

/*
 * A text input needs something to keep it out of the keyboard's way. The app
 * wires `react-native-keyboard-controller` at the root and `Page` opts into
 * `automaticallyAdjustKeyboardInsets`, which covers most screens without them
 * having to say so. What was not covered: a control that lives in the page
 * chrome rather than in a scroll container.
 *
 * The direct WhatsApp inbox was exactly that — `Page scroll={false}`, a chat
 * ScrollView above, and a reply composer below it with nothing lifting it, so
 * the input and its send button sat under the keyboard on iOS.
 *
 * The rule is therefore geometric, and geometry is why this guard parses JSX
 * instead of matching text: a dock and a search field inside a list look the
 * same in source, and the regex version of this test flagged two search fields
 * that are perfectly fine inside a FlatList header. Reading the real tree tells
 * them apart — an input inside a scroll container or a keyboard-aware wrapper
 * is fine; an input in the chrome of a page that does not scroll is not.
 */

const ROOT = new URL("..", import.meta.url).pathname;

const INPUTS = new Set(["TextInput", "CairoTextInput"]);
const SCROLLERS = new Set([
  "ScrollView",
  "FlatList",
  "SectionList",
  "KeyboardAwareScrollViewCompat",
]);
const KEYBOARD_AWARE = new Set([
  "KeyboardAvoidingView",
  "KeyboardStickyView",
  "KeyboardAwareScrollViewCompat",
]);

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

/**
 * Content handed to a list as `header={...}` / `ListHeaderComponent={...}` is
 * still inside that list — it scrolls with it. The JSX sits in a prop, and the
 * list itself may live in another component (ContentScreen passes its search
 * field into ContentPostList's FlatList), so the ancestor chain stops at the
 * prop. This looks through it.
 */
function handedToListChrome(input) {
  return input.ancestors.some((ancestor) =>
    ancestor.props.some((attr) => {
      const name = attr.name?.getText?.() ?? "";
      if (!/^(header|ListHeaderComponent|ListFooterComponent)$/.test(name))
        return false;
      const initializer = attr.initializer;
      if (!initializer) return false;
      return (
        initializer.pos <= input.node.pos && input.node.end <= initializer.end
      );
    }),
  );
}

/**
 * Each problem found, as a sentence. `ancestors` are outermost-first, so the
 * nearest scroll container or Page is the last match in the chain.
 */
export function unguardedInputs(source, fileName = "sample.tsx") {
  const problems = [];
  for (const input of elements(source, fileName)) {
    if (!INPUTS.has(input.name)) continue;
    const chain = [...input.ancestors, input];

    if (chain.some((item) => KEYBOARD_AWARE.has(item.name))) continue;

    const scrollHost = [...chain]
      .reverse()
      .find((item) => SCROLLERS.has(item.name));
    if (scrollHost) continue;
    if (handedToListChrome(input)) continue;

    const page = [...chain].reverse().find((item) => item.name === "Page");
    if (!page || propText(page.node, "scroll") !== "false") continue;

    problems.push(
      `input in the chrome of a non-scrolling <Page> (line ${lineOf(source, input.node)})`,
    );
  }
  return problems;
}

function lineOf(source, node) {
  return source.slice(0, node.getStart()).split("\n").length;
}

test("an input outside a scroll container sits in a keyboard-aware parent", () => {
  const offenders = [];
  for (const file of tsxFiles()) {
    const source = readFileSync(file, "utf8");
    try {
      for (const problem of unguardedInputs(source, file)) {
        offenders.push(`${file.replace(ROOT, "")} — ${problem}`);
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
    `inputs a keyboard can cover:\n  ${offenders.join("\n  ")}`,
  );
});

test("the scan tells a dock apart from a field inside a list", () => {
  const dock = `
    <Page scroll={false}>
      <ScrollView><Text>رسائل</Text></ScrollView>
      <View>
        <CairoTextInput value={draft} />
      </View>
    </Page>`;
  assert.equal(unguardedInputs(dock).length, 1);

  const dockHandled = `
    <Page scroll={false}>
      <KeyboardAvoidingView>
        <ScrollView><Text>رسائل</Text></ScrollView>
        <CairoTextInput value={draft} />
      </KeyboardAvoidingView>
    </Page>`;
  assert.deepEqual(unguardedInputs(dockHandled), []);

  const searchInList = `
    <Page scroll={false}>
      <FlatList ListHeaderComponent={<CairoTextInput value={query} />} />
    </Page>`;
  assert.deepEqual(unguardedInputs(searchInList), []);

  const searchInPassedHeader = `
    <Page scroll={false}>
      <ContentPostList header={<View><CairoTextInput value={query} /></View>} />
    </Page>`;
  assert.deepEqual(unguardedInputs(searchInPassedHeader), []);

  const scrollingPage = `
    <Page>
      <CairoTextInput value={name} />
    </Page>`;
  assert.deepEqual(unguardedInputs(scrollingPage), []);
});
