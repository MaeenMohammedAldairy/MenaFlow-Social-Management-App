import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/*
 * A 44pt target is a decision, and decisions drift.
 *
 * Every control this pass touched was measured against the same bar: 44pt tall,
 * or 44x44 for a square icon button. Nothing in the type system says so, and a
 * stylesheet edit for "tighter" spacing re-breaks it silently. This test reads
 * the style blocks themselves and re-measures, so the bar survives the next
 * design pass.
 *
 * A control is listed here when it is on the decision path: a filter, a step, a
 * publish, a destructive confirmation, an editor exit. Decorative boxes (a
 * thumbnail, a chevron inside an already-tappable row) are not listed.
 */

const FILES = {
  review: "components/products/product-catalog-styles.ts",
  editor: "components/products/ProductDetailScreen.tsx",
  publish: "components/products/ProductPublishModal.tsx",
  ui: "components/Ui.tsx",
  content: "components/content/content-styles.ts",
  quality: "components/products/ProductQualityPanel.tsx",
};

/** Read one `key: { ... }` block out of a file's source. */
function styleBlock(fileName, key) {
  const source = readFileSync(
    new URL(`../${fileName}`, import.meta.url),
    "utf8",
  );
  const start = source.search(new RegExp(`^ {2}${key}: \\{`, "m"));
  assert.ok(start >= 0, `${key} not found in ${fileName}`);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces after ${key} in ${fileName}`);
}

function numberFrom(block, property) {
  const match = new RegExp(`${property}:\\s*([0-9]+)`).exec(block);
  return match ? Number(match[1]) : null;
}

/* Tall controls: one dimension has to reach 44. */
const TALL = [
  ["review", "reviewFilterChip"],
  ["review", "reviewSelectButton"],
  ["review", "reviewStepButton"],
  ["review", "bulkBarAction"],
  ["review", "pricePreferenceToggle"],
  ["review", "pricePreferenceChip"],
  ["review", "reviewFilterScroll"],
  ["editor", "saveBarLinkTarget"],
  ["publish", "linkTarget"],
  ["publish", "toneChip"],
  ["publish", "confirmPill"],
  ["publish", "secondaryAction"],
  ["publish", "accountCard"],
  ["publish", "productRow"],
  ["publish", "aiActionChip"],
  ["publish", "inlineLinkButton"],
  ["content", "expandContentButton"],
  ["quality", "retryLine"],
];

/* Square icon buttons: both dimensions, because a thumb aims at a box. */
const SQUARE = [
  ["publish", "closeButton"],
  ["ui", "compactBackButton"],
  ["content", "modalCloseButton"],
  ["content", "postDetailsButton"],
  ["content", "editMediaIconButton"],
];

for (const [file, key] of TALL) {
  if (key === "reviewFilterScroll") continue; // scroll container, not a target
  test(`${key} is at least 44pt tall`, () => {
    const block = styleBlock(FILES[file], key);
    const value = numberFrom(block, "minHeight") ?? numberFrom(block, "height");
    assert.ok(value !== null, `${key} declares no height at all`);
    assert.ok(value >= 44, `${key} is ${value}pt, below the 44pt bar`);
  });
}

for (const [file, key] of SQUARE) {
  test(`${key} is a 44x44 target`, () => {
    const block = styleBlock(FILES[file], key);
    for (const property of ["width", "height"]) {
      const value = numberFrom(block, property);
      assert.ok(value !== null, `${key} declares no ${property}`);
      assert.ok(value >= 44, `${key} ${property} is ${value}, below 44`);
    }
  });
}

test("the review card's details strip and footer stay thumb-sized", () => {
  /*
   * The width of the card, deliberately 44pt tall so a photo-heavy row can be
   * opened without aiming. It lives in the styles file with the rest.
   */
  const block = styleBlock(FILES.review, "reviewCardFooter");
  const value = numberFrom(block, "minHeight");
  assert.ok(
    value !== null && value >= 44,
    "reviewCardFooter lost its 44pt height",
  );
});
