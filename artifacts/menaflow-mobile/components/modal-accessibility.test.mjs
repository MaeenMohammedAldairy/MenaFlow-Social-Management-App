import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

/*
 * 2026-12-08 UI pass: every `<Modal>` in the app must both
 *  - pass `onRequestClose`, so Android's back button and the Escape key dismiss
 *    the dialog instead of trapping the user, and
 *  - mark its own surface with `accessibilityViewIsModal` (the web/RN flag
 *    VoiceOver and TalkBack use to stop reading the screen behind it).
 *
 * Twelve of the twenty-two dialogs were missing the second half. The check is a
 * cheap text scan rather than a JSX parse so it stays dependency-free in the
 * test suite — the source files use one attribute per line, which is what makes
 * this reliable.
 */

const ROOT = new URL("..", import.meta.url);

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".expo" || entry === ".git")
      continue;
    const full = join(dir, entry);
    const info = statSync(full);
    if (info.isDirectory()) walk(full, out);
    else if (entry.endsWith(".tsx")) out.push(full);
  }
  return out;
}

/** Splits the file into one string per `<Modal ...>` element. */
function modalBlocks(source) {
  const blocks = [];
  let index = source.indexOf("<Modal");
  while (index !== -1) {
    // A modal's JSX closes at the matching `</Modal>`; everything that belongs
    // to the dialog surface lives inside it.
    const close = source.indexOf("</Modal>", index);
    const next = source.indexOf("<Modal", index + 1);
    const end = close === -1 ? next : close;
    if (end === -1) break;
    blocks.push(source.slice(index, end));
    index = source.indexOf("<Modal", end);
  }
  return blocks;
}

test("every Modal can be dismissed and keeps focus inside itself", () => {
  const problems = [];
  for (const file of walk(ROOT.pathname)) {
    const source = readFileSync(file, "utf8");
    if (!source.includes("<Modal")) continue;
    for (const block of modalBlocks(source)) {
      const relative = file.slice(ROOT.pathname.length);
      if (!block.includes("onRequestClose"))
        problems.push(`${relative}: no onRequestClose`);
      if (!block.includes("accessibilityViewIsModal")) {
        problems.push(`${relative}: no accessibilityViewIsModal`);
      }
    }
  }
  assert.deepEqual(problems, []);
});
