import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const mobileRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

function walkTsxFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walkTsxFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const CLERK_ONLY_ROUTES = new Set([
  "app/(auth)/sign-in.tsx",
  "app/(auth)/sign-up.tsx",
  "app/sso-callback.tsx",
  "hooks/use-sign-in-flow.ts",
]);

test("every non-auth mobile screen/component importing Clerk hooks gates on isLocalAuthDisabled", () => {
  const files = [
    ...walkTsxFiles(path.join(mobileRoot, "app")),
    ...walkTsxFiles(path.join(mobileRoot, "components")),
    ...walkTsxFiles(path.join(mobileRoot, "hooks")),
  ];

  for (const file of files) {
    const rel = path.relative(mobileRoot, file).replaceAll(path.sep, "/");
    if (CLERK_ONLY_ROUTES.has(rel)) continue;
    const source = readFileSync(file, "utf8");
    if (!/@clerk\/expo/.test(source)) continue;
    if (!/\b(useAuth|useClerk|useUser)\s*\(/.test(source)) continue;

    assert.match(
      source,
      /\bisLocalAuthDisabled\b/,
      `${rel} calls Clerk hooks without referencing isLocalAuthDisabled`,
    );
  }
});

test("_layout.tsx, SideNavigationMenu.tsx, and compose.tsx split Clerk hooks into authenticated-only components", () => {
  const layout = readFileSync(path.join(mobileRoot, "app/_layout.tsx"), "utf8");
  assert.match(layout, /function LocalAppNavigator\(/);
  assert.match(layout, /function AuthenticatedAppNavigator\(/);
  assert.match(layout, /function SessionAppNavigator\(/);
  assert.match(layout, /<LocalAppNavigator \/>/);

  const sideMenu = readFileSync(
    path.join(mobileRoot, "components/SideNavigationMenu.tsx"),
    "utf8",
  );
  assert.match(sideMenu, /function AuthenticatedSideNavigationBody\(/);
  assert.match(
    sideMenu,
    /if \(isLocalAuthDisabled\)\s*\{\s*return <SideNavigationBodyContent/,
  );

  const compose = readFileSync(
    path.join(mobileRoot, "app/compose.tsx"),
    "utf8",
  );
  assert.match(compose, /function AuthenticatedComposeScreen\(/);
  assert.match(
    compose,
    /if \(isLocalAuthDisabled\)\s*\{\s*return <ComposeContent userId=\{null\} \/>/,
  );
});
