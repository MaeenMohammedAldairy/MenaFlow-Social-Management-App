import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const routeSource = readFileSync(new URL("./sso-callback.tsx", import.meta.url), "utf8");
const vercelConfig = JSON.parse(
  readFileSync(new URL("../vercel.json", import.meta.url), "utf8"),
);

test("web SSO callback completes the Expo popup handshake", () => {
  assert.match(routeSource, /Platform\.OS === "web"/);
  assert.match(routeSource, /WebBrowser\.maybeCompleteAuthSession\(\)/);
});

test("Vercel serves the Expo app shell at the Clerk callback route", () => {
  assert.ok(
    vercelConfig.rewrites.some(
      ({ source, destination }) =>
        source === "/sso-callback/:path*" && destination === "/",
    ),
  );
});
