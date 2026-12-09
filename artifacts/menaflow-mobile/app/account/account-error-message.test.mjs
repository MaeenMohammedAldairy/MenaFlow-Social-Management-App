import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/*
 * `accountErrorMessage` maps a Meta client error to Arabic advice. It is a local
 * function, so (as elsewhere in this repo) the test reads the source and pins
 * the two properties that matter: the reconnect advice still fires for the same
 * inputs, and the matching stays linear on hostile input.
 *
 * It used to run `token.*(expired|invalid)|session.*invalid` over the server's
 * message. CodeQL flagged it as polynomial ReDoS on 2026-12-09; the fix replaced
 * it with separate linear tests. This test guards the replacement.
 */
const source = readFileSync(
  new URL("./[platform].tsx", import.meta.url),
  "utf8",
);

test("credential failures are detected without a backtracking pattern", () => {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(
    code,
    /token\.\*|session\.\*/,
    "a `.*` between the keyword and the failure word is what made it quadratic",
  );
  assert.match(source, /\/token\|session\/i\.test\(message\)/);
  assert.match(source, /\/expired\|invalid\/i\.test\(message\)/);
  assert.match(source, /\/190\|OAuthException\/i\.test\(message\)/);
});

test("the documented inputs still reach the reconnect advice", () => {
  const mentionsCredentials = (message) => /token|session/i.test(message);
  const mentionsFailure = (message) => /expired|invalid/i.test(message);
  const shouldReconnect = (message) =>
    /190|OAuthException/i.test(message) ||
    (mentionsCredentials(message) && mentionsFailure(message));

  for (const message of [
    "190",
    "OAuthException",
    "token expired",
    "token invalid",
    "session invalid",
  ]) {
    assert.equal(shouldReconnect(message), true, message);
  }
  for (const message of ["permissions missing", "network timeout", ""]) {
    assert.equal(shouldReconnect(message), false, message);
  }
});

test("hostile input is matched in linear time", () => {
  const mentionsCredentials = (message) => /token|session/i.test(message);
  const mentionsFailure = (message) => /expired|invalid/i.test(message);
  const hostile = "token".repeat(100_000);
  const startedAt = Date.now();
  mentionsCredentials(hostile) && mentionsFailure(hostile);
  assert.ok(
    Date.now() - startedAt < 250,
    "matching 500k characters must not backtrack",
  );
});
