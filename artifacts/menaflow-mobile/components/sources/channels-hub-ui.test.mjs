import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const screen = readFileSync(
  new URL("./ChannelsHubScreen.tsx", import.meta.url),
  "utf8",
);

test("channels hub waits for workspace scope before querying or refreshing connection state", () => {
  assert.match(screen, /enabled:\s*scopeReady/);
  assert.match(screen, /if \(!scopeReady\) return/);
  assert.match(screen, /جارٍ التحقق من حالة القنوات/);
});

test("channels hub distinguishes unknown connection state from disconnected state", () => {
  assert.match(screen, /connectionsUnavailable = connectionsQuery\.isError/);
  assert.match(screen, /تعذّر التحقق/);
  assert.match(screen, /إعادة التحقق من القنوات والإعدادات/);
  assert.match(screen, /loading \|\| unavailable/);
  assert.match(screen, /غير مرتبط/);
  assert.match(screen, /facebookReady,\s*instagramReady/);
  assert.match(screen, /formatArabicNumber\(5\)/);
  assert.match(screen, /headerAction:\s*\{[^}]*minHeight:\s*44/);
});
