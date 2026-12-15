import assert from "node:assert/strict";
import test from "node:test";
import {
  nameFieldError,
  resolveSignUpIdentityMode,
  signUpNameCopy,
  usernameFormatError,
} from "./signup-identity.ts";

test("a display name is the default; only a required username changes the mode", () => {
  // `usernameEnabled` must not opt the app into uniqueness: that is what used to
  // reject a second «محمد الشامي» and demand he invent a handle.
  assert.equal(resolveSignUpIdentityMode(false), "display-name");
  assert.equal(resolveSignUpIdentityMode(true), "username");
});

test("display-name copy never promises uniqueness", () => {
  const copy = signUpNameCopy("display-name");
  assert.equal(copy.label, "اسمك المعروض");
  assert.equal(copy.autoComplete, "name");
  assert.match(copy.hint, /لا يلزم أن يكون فريداً/);
});

test("required-username copy states the limits it will enforce", () => {
  const copy = signUpNameCopy("username", { minLength: 5, maxLength: 24 });
  assert.equal(copy.label, "اسم المستخدم");
  assert.equal(copy.autoComplete, "username");
  assert.match(copy.hint, /لا يمكن تكراره/);
  assert.match(copy.hint, /5–24/);
});

test("Arabic names are valid display names", () => {
  // The whole point: the field no longer feeds Clerk's ASCII username pattern,
  // so no format error can ever be attached to it in display-name mode.
  assert.equal(nameFieldError("display-name", "محمد الشامي"), null);
  assert.match(nameFieldError("username", "محمد الشامي"), /الحروف الإنجليزية/);
});

test("username format is checked against the instance's own limits", () => {
  assert.equal(usernameFormatError("mohammed_1"), null);
  assert.match(usernameFormatError("mohammed_1", { maxLength: 5 }), /5 حرفاً/);
  assert.match(
    usernameFormatError("abc", { minLength: 6 }),
    /6 أحرف على الأقل/,
  );
  assert.equal(
    usernameFormatError("   "),
    null,
    "empty is canCreate's concern",
  );
});
