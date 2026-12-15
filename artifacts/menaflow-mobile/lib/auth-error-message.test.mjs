import assert from "node:assert/strict";
import test from "node:test";
import { getAuthErrorMessage } from "./auth-error-message.ts";

test("translates common Clerk sign-in and verification errors", () => {
  assert.match(
    getAuthErrorMessage(
      { errors: [{ code: "form_identifier_not_found" }] },
      "fallback",
    ),
    /«نسيت كلمة المرور»/,
  );
  assert.match(
    getAuthErrorMessage(
      { errors: [{ code: "verification_attempt_exceeded" }] },
      "fallback",
    ),
    /تجاوزت عدد محاولات التحقق/,
  );
});

test("uses the provided fallback for unrecognized Clerk errors", () => {
  assert.equal(
    getAuthErrorMessage({ errors: [{ code: "unknown_code" }] }, "حدث خطأ"),
    "حدث خطأ",
  );
});
test("distinguishes duplicate usernames from duplicate emails", () => {
  assert.match(
    getAuthErrorMessage(
      {
        errors: [
          { code: "form_identifier_exists", meta: { paramName: "username" } },
        ],
      },
      "fallback",
    ),
    /اسم المستخدم مستخدم بالفعل/,
  );
  assert.match(
    getAuthErrorMessage(
      {
        errors: [
          {
            code: "form_identifier_exists",
            meta: { param_name: "email_address" },
          },
        ],
      },
      "fallback",
    ),
    /البريد الإلكتروني مرتبط بحساب/,
  );
  assert.match(
    getAuthErrorMessage(
      { code: "form_identifier_exists", meta: { paramName: "phone_number" } },
      "fallback",
    ),
    /رقم الهاتف مرتبط بحساب/,
  );
});

test("treats an unlabelled duplicate identifier as the email", () => {
  // Sign-up sends no username unless the Clerk instance requires one, so the
  // only identifier that can collide in the default setup is the email.
  const message = getAuthErrorMessage(
    { errors: [{ code: "form_identifier_exists" }] },
    "fallback",
  );
  assert.match(message, /البريد الإلكتروني/);
  assert.doesNotMatch(message, /اسم المستخدم/);
});

test("keeps format errors field-neutral instead of blaming the email", () => {
  // Clerk returns this code for a malformed *username* too; the old copy told
  // the user to fix their email address and left them stuck.
  const message = getAuthErrorMessage(
    { errors: [{ code: "form_param_format_invalid" }] },
    "fallback",
  );
  assert.doesNotMatch(message, /البريد الإلكتروني/);
  assert.match(message, /الحقول/);
});

test("translates Expo web browser popup blocker and OAuth errors", () => {
  assert.match(
    getAuthErrorMessage({ code: "ERR_WEB_BROWSER_BLOCKED" }, "fallback"),
    /حظر المتصفح نافذة تسجيل الدخول/,
  );
  assert.match(
    getAuthErrorMessage({ code: "ERR_WEB_BROWSER_REDIRECT" }, "fallback"),
    /تعذر إكمال العودة/,
  );
  assert.match(
    getAuthErrorMessage({ code: "oauth_access_denied" }, "fallback"),
    /تم إلغاء الموافقة/,
  );
});

test("unwraps Clerk Core 3 error causes containing API response errors", () => {
  const wrapped = Object.assign(new Error("Clerk wrapper error"), {
    code: "clerk_runtime_error",
    cause: {
      errors: [
        { code: "form_identifier_exists", meta: { paramName: "username" } },
      ],
    },
  });
  assert.match(
    getAuthErrorMessage(wrapped, "fallback"),
    /اسم المستخدم مستخدم بالفعل/,
  );
});

test("does not reveal whether an email has an account (sign-in enumeration)", () => {
  // "No account with this email" turns the sign-in form into an account
  // oracle. The replacement must read like any other bad-credential error and
  // must still give the user a route forward.
  const message = getAuthErrorMessage(
    { errors: [{ code: "form_identifier_not_found" }] },
    "fallback",
  );
  assert.doesNotMatch(message, /لم نعثر على حساب/);
  assert.doesNotMatch(message, /أنشئ حساب/);
  assert.match(message, /كلمة المرور/);
  assert.match(message, /نسيت كلمة المرور/);
});

test("maps every captcha_* code to an actionable message", () => {
  for (const code of [
    "captcha_invalid",
    "captcha_invalid_token",
    "captcha_missing",
    "captcha_unavailable",
    "captcha_failed",
  ]) {
    const message = getAuthErrorMessage({ code }, "fallback");
    assert.notEqual(message, "fallback", `${code} must not fall through`);
    assert.match(message, /التحقق الأمني/);
  }
  // A code Clerk adds later must not regress to the opaque fallback.
  const future = getAuthErrorMessage(
    { code: "captcha_some_new_reason" },
    "fallback",
  );
  assert.notEqual(future, "fallback");
  assert.match(future, /التحقق الأمني/);
});
