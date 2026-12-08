import assert from "node:assert/strict";
import test from "node:test";
import { metaOAuthErrorMessage, metaOAuthReturnHref } from "./meta-oauth.ts";

test("OAuth return target honours publishing and sources contexts and defaults to onboarding", () => {
  assert.equal(metaOAuthReturnHref("publishing"), "/(tabs)/more/accounts");
  assert.equal(metaOAuthReturnHref("sources"), "/(tabs)/more/sources");
  // Missing or blocked sessionStorage (private webviews) must land in the
  // connect flow rather than a raw or untrusted path.
  assert.equal(metaOAuthReturnHref("onboarding"), "/connect-accounts");
  assert.equal(metaOAuthReturnHref(null), "/connect-accounts");
  assert.equal(metaOAuthReturnHref(undefined), "/connect-accounts");
  assert.equal(
    metaOAuthReturnHref("https://evil.example"),
    "/connect-accounts",
  );
});

test("OAuth errors keep actionable Arabic guidance and never fall back to raw codes", () => {
  assert.match(
    metaOAuthErrorMessage("instagram_account_required"),
    /حساب إنستغرام احترافي مرتبط بصفحة فيسبوك/,
  );
  assert.match(metaOAuthErrorMessage("subscription_limit"), /خطتك الحالية/);
  assert.equal(
    metaOAuthErrorMessage("expired_state"),
    "انتهت صلاحية جلسة الربط. ابدأ الربط من جديد.",
  );
  assert.match(
    metaOAuthErrorMessage("unexpected_code"),
    /تعذّر إكمال ربط حساب ميتا/,
  );
});
