import assert from "node:assert/strict";
import test from "node:test";
import {
  nameFieldError,
  resolveSignUpIdentityMode,
  signUpNameCopy,
  usernameFormatError,
} from "./signup-identity.ts";

test("a display name is the default, even when Clerk merely allows a username", () => {
  // `optionalFields` must not opt the app into uniqueness: that is what used to
  // reject a second «محمد الشامي» and demand he invent a handle.
  assert.equal(resolveSignUpIdentityMode([]), "display-name");
  assert.equal(resolveSignUpIdentityMode(["email_address", "password"]), "display-name");
});

test("follows the instance when a username is required", () => {
  assert.equal(resolveSignUpIdentityMode(["email_address", "username", "password"]), "username");
});

test("display-name copy never promises uniqueness", () => {
  const copy = signUpNameCopy("display-name");
  assert.equal(copy.label, "اسمك المعروض");
  assert.equal(copy.autoComplete, "name");
  assert.match(copy.hint, /لا يلزم أن يكون فريداً/);
});

test("required-username copy states the rules it will enforce", () => {
  const copy = signUpNameCopy("username");
  assert.equal(copy.label, "اسم المستخدم");
  assert.equal(copy.autoComplete, "username");
  assert.match(copy.hint, /لا يمكن تكراره/);
});

test("Arabic names are valid display names", () => {
  // The whole point: the field no longer feeds Clerk's ASCII username pattern,
  // so no format error can ever be attached to it in display-name mode.
  assert.equal(nameFieldError("display-name", "محمد الشامي"), null);
  assert.match(nameFieldError("username", "محمد الشامي"), /الحروف الإنجليزية/);
});

test("username format is checked before submitting to Clerk", () => {
  assert.equal(usernameFormatError("mohammed_1"), null);
  assert.match(usernameFormatError("مح"), /4 أحرف على الأقل/);
  assert.match(usernameFormatError("محمد الشامي"), /الحروف الإنجليزية/);
  assert.match(usernameFormatError("a".repeat(65)), /64 حرفاً/);
  assert.equal(usernameFormatError("   "), null, "empty is canCreate's concern");
});
