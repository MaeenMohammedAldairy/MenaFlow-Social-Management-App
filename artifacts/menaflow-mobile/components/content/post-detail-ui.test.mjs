import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const screen = readFileSync(
  new URL("./PostDetailScreen.tsx", import.meta.url),
  "utf8",
);
const listScreen = readFileSync(
  new URL("./ContentScreen.tsx", import.meta.url),
  "utf8",
);

test("post detail makes approval wording depend on automatic publishing", () => {
  assert.match(
    screen,
    /autoPublishSettings\.enabled\s*\? "اعتماد للنشر التلقائي"\s*: "اعتماد المنشور"/,
  );
  assert.match(screen, /النشر التلقائي متوقف/);
});

test("post detail labels partial publication and treats pending channels explicitly", () => {
  assert.match(screen, /label: "نشر جزئي"/);
  assert.match(
    screen,
    /result\.status === "publishing"\s*\|\|\s*result\.status === "scheduled"/,
  );
  assert.match(screen, /الصورة المصغرة للفيديو/);
  assert.match(screen, /لا تتوفر معاينة للفيديو/);
});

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

test("post details constrain wide layouts and keep the viewer close inside safe insets", () => {
  assert.match(screen, /contentMaxWidth=\{880\}/);
  assert.match(screen, /top: insets\.top \+ 16/);
  assert.match(screen, /right: insets\.right \+ 16/);
});
