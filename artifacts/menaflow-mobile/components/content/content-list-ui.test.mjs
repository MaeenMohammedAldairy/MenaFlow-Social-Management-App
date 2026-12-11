import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const listScreen = readFileSync(
  new URL("./ContentScreen.tsx", import.meta.url),
  "utf8",
);

test("post list exposes grouped status tabs, workspace totals, and media-type filters", () => {
  for (const label of ["منشورة", "مجدولة", "مسودات", "فشلت"]) {
    assert.ok(
      listScreen.includes(`"${label}"`),
      `${label} tab should be visible`,
    );
  }
  assert.match(listScreen, /getPostReportSummary\(\{ range: "all" \}\)/);
  assert.match(listScreen, /title="نوع المحتوى"/);
});
