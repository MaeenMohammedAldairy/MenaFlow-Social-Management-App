import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const screen = readFileSync(new URL("./PostDetailScreen.tsx", import.meta.url), "utf8");

test("post detail makes approval wording depend on automatic publishing", () => {
  assert.match(screen, /autoPublishSettings\.enabled\s*\? "اعتماد للنشر التلقائي"\s*: "اعتماد المنشور"/);
  assert.match(screen, /النشر التلقائي متوقف/);
});

test("post detail distinguishes pending publication and labels video thumbnails honestly", () => {
  assert.match(screen, /result\.status === "publishing"\s*\|\|\s*result\.status === "scheduled"/);
  assert.match(screen, /الصورة المصغرة للفيديو/);
  assert.match(screen, /لا تتوفر معاينة للفيديو/);
});

test("post details constrain wide layouts and keep the viewer close inside safe insets", () => {
  assert.match(screen, /contentMaxWidth=\{880\}/);
  assert.match(screen, /top: insets\.top \+ 16/);
  assert.match(screen, /right: insets\.right \+ 16/);
});
