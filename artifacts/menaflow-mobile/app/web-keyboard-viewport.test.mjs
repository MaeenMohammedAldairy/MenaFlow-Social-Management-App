import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("web viewport resizes layout for the Android Chrome software keyboard", () => {
  // Without `interactive-widget=resizes-content`, Chrome 108+ shrinks only the
  // visual viewport, so the product workspace's bottom save bar sits under the
  // keyboard while editing price, description, or stock.
  const html = readFileSync(new URL("./+html.tsx", import.meta.url), "utf8");
  assert.match(
    html,
    /name="viewport"[\s\S]*?interactive-widget=resizes-content/,
  );
});
