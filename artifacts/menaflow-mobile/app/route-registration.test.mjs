import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

/**
 * Which Stack.Screens are reachable, asserted from `_layout.tsx`.
 *
 * This is a structural test, and deliberately so: the layout is the one place
 * in the app where reachability is declared, and the bug it guards against is a
 * registration mistake, not a logic mistake. Reading the source is a worse tool
 * than rendering, but rendering a React Navigation stack needs the whole Expo
 * runtime; the invariant here — "these routes are outside both Stack.Protected
 * blocks" — is exactly what the file says.
 *
 * The bug: `/privacy`, `/terms` and `/data-deletion` lived under `(auth)`,
 * which is wrapped in `guard={!isSignedIn}`. Google Play and the App Store
 * review both open the privacy URL from inside the app while signed in, and
 * every Settings link to it was redirected to the dashboard. The documents are
 * public by definition, so their routes must be registered unguarded.
 */

const layoutSource = readFileSync(
  new URL("./_layout.tsx", import.meta.url),
  "utf8",
);

/** Paths inside `Stack.Protected guard={isSignedIn}` blocks. */
function guardedScreenNames(source, guardExpression) {
  const names = [];
  const blocks = source.split("<Stack.Protected");
  for (const block of blocks.slice(1)) {
    const guardMatch = block.match(/guard=\{([^}]*)\}/);
    if (!guardMatch) continue;
    if (
      guardMatch[1].replaceAll(" ", "") !== guardExpression.replaceAll(" ", "")
    )
      continue;
    const body = block.slice(0, block.indexOf("</Stack.Protected>"));
    // `\\s*` on both sides of `name=` on purpose: Prettier moves the attribute
    // to its own line once the props stop fitting, and a parser that assumed
    // one line reported "not registered" for a screen that was.
    for (const match of body.matchAll(
      /<Stack\.Screen\s+[^>]*?name="([^"]+)"/g,
    )) {
      names.push(match[1]);
    }
  }
  return names;
}

const signedInOnly = guardedScreenNames(layoutSource, "isSignedIn");
const signedOutOnly = guardedScreenNames(layoutSource, "!isSignedIn");

test("the layout declares both guards", () => {
  assert.ok(
    signedOutOnly.includes("(auth)"),
    "the auth screens are signed-out only",
  );
  assert.ok(signedInOnly.length > 0, "the app screens are signed-in only");
});

test("legal documents are reachable with and without a session", () => {
  for (const route of ["legal/privacy", "legal/terms", "legal/data-deletion"]) {
    assert.match(
      layoutSource,
      new RegExp(`<Stack\\.Screen[^>]*?name="${route}"`),
      `${route} must be registered`,
    );
    assert.equal(
      signedInOnly.includes(route),
      false,
      `${route} must not sit behind guard={isSignedIn}`,
    );
    assert.equal(
      signedOutOnly.includes(route),
      false,
      `${route} must not sit behind guard={!isSignedIn} — Settings links were ` +
        "redirected to the dashboard while signed in",
    );
  }
});

test("the legal routes' files still exist at the paths they are registered under", () => {
  for (const file of [
    "legal/privacy.tsx",
    "legal/terms.tsx",
    "legal/data-deletion.tsx",
  ]) {
    assert.ok(
      existsSync(new URL(file, import.meta.url)),
      `${file} is registered in _layout.tsx but missing`,
    );
  }
  // The old guarded copies must not linger: two files for one path is how the
  // guard came back the first time.
  for (const file of [
    "(auth)/privacy.tsx",
    "(auth)/terms.tsx",
    "(auth)/data-deletion.tsx",
  ]) {
    assert.equal(
      existsSync(new URL(file, import.meta.url)),
      false,
      `${file} must not exist; the public route is legal/${file.split("/").pop()}`,
    );
  }
});

test("sso-callback is reachable while signed out (Clerk redirects here mid-OAuth)", () => {
  assert.equal(signedInOnly.includes("sso-callback"), false);
  assert.equal(signedOutOnly.includes("sso-callback"), false);
  assert.match(layoutSource, /<Stack\.Screen[^>]*?name="sso-callback"/);
});

test("the single product workspace routes (detail and create) are signed-in only", () => {
  // Both view/edit (`product/[id]`) and create (`product/new`) operate on one
  // workspace's catalog; role gating inside the shared screen still expects an
  // authenticated session and a resolved workspace scope.
  for (const route of ["product/[id]", "product/new"]) {
    assert.ok(
      signedInOnly.includes(route),
      `${route} must be registered under guard={isSignedIn}`,
    );
    assert.equal(
      signedOutOnly.includes(route),
      false,
      `${route} must not be registered for signed-out visitors`,
    );
  }
});

test("the product workspace route files exist where they are registered", () => {
  for (const file of ["product/[id].tsx", "product/new.tsx"]) {
    assert.ok(
      existsSync(new URL(file, import.meta.url)),
      `${file} is registered in _layout.tsx but the file is missing`,
    );
  }
});

test("post details is signed-in only and its file exists", () => {
  // The screen reads the workspace post cache and can edit, publish and delete
  // a post, so it must never be reachable to a signed-out visitor.
  assert.ok(
    signedInOnly.includes("post/[id]"),
    "post/[id] must be registered under guard={isSignedIn}",
  );
  assert.equal(
    signedOutOnly.includes("post/[id]"),
    false,
    "post/[id] must not be registered for signed-out visitors",
  );
  assert.ok(
    existsSync(new URL("post/[id].tsx", import.meta.url)),
    "post/[id].tsx is registered in _layout.tsx but the file is missing",
  );
});
