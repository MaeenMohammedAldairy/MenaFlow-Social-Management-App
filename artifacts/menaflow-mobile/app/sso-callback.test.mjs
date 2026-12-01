import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const routeSource = readFileSync(new URL("./sso-callback.tsx", import.meta.url), "utf8");
const rootVercelPath = new URL("../../../vercel.json", import.meta.url);
const nestedVercelPath = new URL("../vercel.json", import.meta.url);
const vercelConfig = JSON.parse(readFileSync(rootVercelPath, "utf8"));

test("web SSO callback guards popup completion and handles full-page OAuth redirects", () => {
  assert.match(routeSource, /Platform\.OS !== "web"/);
  assert.match(routeSource, /WebBrowser\.maybeCompleteAuthSession/);
  assert.match(routeSource, /completeWebSsoCallback/);
  assert.match(routeSource, /nativeID="clerk-captcha"/);
});

test("root vercel.json rewrites /sso-callback and SPA routes while nested vercel.json is absent", () => {
  assert.equal(
    existsSync(nestedVercelPath),
    false,
    "vercel.json must live at the repository root because Vercel rootDirectory is null",
  );
  assert.equal(
    "crons" in vercelConfig,
    false,
    "vercel.json must not define crons (in-process worker owns scheduling)",
  );
  assert.ok(
    vercelConfig.rewrites.some(
      ({ source, destination }) =>
        source === "/sso-callback" && destination === "/",
    ),
  );
  assert.ok(
    vercelConfig.rewrites.some(
      ({ source, destination }) =>
        source === "/sso-callback/:path*" && destination === "/",
    ),
  );
  const spaCatchAll = vercelConfig.rewrites.find(({ source }) =>
    source.includes("_expo/"),
  );
  assert.ok(spaCatchAll, "expected SPA fallback rewrite excluding _expo/ static assets");
  assert.equal(spaCatchAll.destination, "/");
});
