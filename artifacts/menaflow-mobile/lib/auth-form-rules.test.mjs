import assert from "node:assert/strict";
import test from "node:test";
import {
  canCompleteSocialSignUp,
  canCreateAccount,
  canSaveNewPassword,
  canSendResetCode,
  canSignIn,
  canVerifyCode,
  isPasswordAcceptable,
  isPasswordTooShort,
} from "./auth-form-rules.ts";

const base = {
  username: "merchant",
  nameError: null,
  email: "m@example.com",
  phoneRequired: false,
  phone: "",
  password: "password123",
  confirmPassword: "password123",
  minPasswordLength: 8,
  acceptedTerms: true,
  busy: false,
};

test("password hint appears only while a short password is typed", () => {
  assert.equal(isPasswordTooShort("", 8), false);
  assert.equal(isPasswordTooShort("abc", 8), true);
  assert.equal(isPasswordTooShort("abcdefgh", 8), false);
});

test("password must meet the minimum and match the confirmation", () => {
  assert.equal(isPasswordAcceptable("abcdefgh", "abcdefgh", 8), true);
  assert.equal(isPasswordAcceptable("abcdefgh", "abcdefgX", 8), false);
  assert.equal(isPasswordAcceptable("abc", "abc", 8), false);
});

test("sign-in needs an e-mail, a password and no request in flight", () => {
  assert.equal(
    canSignIn({ email: "m@x.com", password: "p", busy: false }),
    true,
  );
  assert.equal(canSignIn({ email: "   ", password: "p", busy: false }), false);
  assert.equal(
    canSignIn({ email: "m@x.com", password: "", busy: false }),
    false,
  );
  assert.equal(
    canSignIn({ email: "m@x.com", password: "p", busy: true }),
    false,
  );
});

test("reset and verification guards refuse blank input and busy state", () => {
  assert.equal(canSendResetCode({ email: "m@x.com", loading: false }), true);
  assert.equal(canSendResetCode({ email: "m@x.com", loading: true }), false);
  assert.equal(canVerifyCode({ code: " 123456 ", loading: false }), true);
  assert.equal(canVerifyCode({ code: "  ", loading: false }), false);
  assert.equal(canVerifyCode({ code: "123456", loading: true }), false);
});

test("new password is saved only at the minimum length and not while loading", () => {
  assert.equal(
    canSaveNewPassword({
      newPassword: "abcdefgh",
      minLength: 8,
      loading: false,
    }),
    true,
  );
  assert.equal(
    canSaveNewPassword({ newPassword: "abc", minLength: 8, loading: false }),
    false,
  );
  assert.equal(
    canSaveNewPassword({
      newPassword: "abcdefgh",
      minLength: 8,
      loading: true,
    }),
    false,
  );
});

test("sign-up is enabled only with every required field, matching passwords and terms", () => {
  assert.equal(canCreateAccount(base), true);
  assert.equal(canCreateAccount({ ...base, acceptedTerms: false }), false);
  assert.equal(
    canCreateAccount({ ...base, confirmPassword: "different1" }),
    false,
  );
  assert.equal(canCreateAccount({ ...base, nameError: "bad" }), false);
  assert.equal(canCreateAccount({ ...base, busy: true }), false);
  assert.equal(
    canCreateAccount({ ...base, phoneRequired: true, phone: "" }),
    false,
  );
  assert.equal(
    canCreateAccount({ ...base, phoneRequired: true, phone: "5" }),
    true,
  );
});

test("social completion checks only the fields Clerk still asks for", () => {
  const none = {
    username: false,
    firstName: false,
    lastName: false,
    phone: false,
    password: false,
    legal: false,
  };
  const input = {
    needs: none,
    username: "",
    firstName: "",
    lastName: "",
    phone: "",
    password: "",
    confirmPassword: "",
    minPasswordLength: 8,
    acceptedTerms: false,
    busy: false,
  };
  assert.equal(canCompleteSocialSignUp(input), true);
  assert.equal(
    canCompleteSocialSignUp({ ...input, needs: { ...none, username: true } }),
    false,
  );
  assert.equal(
    canCompleteSocialSignUp({ ...input, needs: { ...none, legal: true } }),
    false,
  );
  assert.equal(
    canCompleteSocialSignUp({
      ...input,
      needs: { ...none, legal: true },
      acceptedTerms: true,
    }),
    true,
  );
  assert.equal(
    canCompleteSocialSignUp({
      ...input,
      needs: { ...none, password: true },
      password: "abcdefgh",
      confirmPassword: "abcdefgh",
    }),
    true,
  );
  assert.equal(
    canCompleteSocialSignUp({
      ...input,
      needs: { ...none, firstName: true },
      busy: true,
    }),
    false,
  );
});
