/**
 * How the name field on the sign-up screen behaves.
 *
 * `display-name` — the default. Clerk's instance does not *require* a username,
 * so the value is stored only as `unsafeMetadata.displayName`. Display names are
 * not unique, and this app never uses them to identify anyone: sign-in is by
 * email (`use-sign-in-flow.ts`), and no route, URL or mention carries a handle.
 * Two merchants called «محمد الشامي» are therefore perfectly legal, and a
 * duplicate must never block or fail a sign-up.
 *
 * `username` — the Clerk instance *requires* a username. Only then does the
 * field become a real identifier: Clerk enforces uniqueness and format, so the
 * screen has to say so up front and check the format before submitting. The app
 * does not opt into this by itself; it only follows the instance.
 */
export type SignUpIdentityMode = "display-name" | "username";

/**
 * Resolves the mode from Clerk's `signUp.requiredFields`.
 *
 * `optionalFields` is deliberately ignored. Sending a username because the
 * instance merely *allows* one is what turned a free-text display name into a
 * unique handle — with no availability check, a misleading "check your email"
 * error on Arabic names, and no use anywhere in the product.
 */
export function resolveSignUpIdentityMode(
  requiredFields: readonly string[],
): SignUpIdentityMode {
  return requiredFields.includes("username") ? "username" : "display-name";
}

/** Clerk's default username rules: 4–64 chars from `a-z 0-9 . _ -`. */
const USERNAME_PATTERN = /^[a-zA-Z0-9._-]+$/;
const USERNAME_MIN_LENGTH = 4;
const USERNAME_MAX_LENGTH = 64;

/**
 * Returns an Arabic reason the value cannot be a username, or `null` when it can.
 *
 * Only relevant in `username` mode. Without this, an Arabic name reaches Clerk,
 * comes back as `form_param_format_invalid`, and the user is told to fix their
 * email address — a dead end that no amount of retyping resolves.
 */
export function usernameFormatError(value: string): string | null {
  const username = value.trim();
  if (!username) return null;
  if (username.length < USERNAME_MIN_LENGTH) {
    return `اسم المستخدم يجب أن يكون ${USERNAME_MIN_LENGTH} أحرف على الأقل.`;
  }
  if (username.length > USERNAME_MAX_LENGTH) {
    return `اسم المستخدم يجب ألا يتجاوز ${USERNAME_MAX_LENGTH} حرفاً.`;
  }
  if (!USERNAME_PATTERN.test(username)) {
    return "اسم المستخدم يقبل الحروف الإنجليزية والأرقام والرموز . _ - فقط.";
  }
  return null;
}

/**
 * The error to show under the name field, if any.
 *
 * Format rules belong to usernames only. In `display-name` mode this always
 * returns `null`, so «محمد الشامي» can never be told to use Latin letters.
 */
export function nameFieldError(
  mode: SignUpIdentityMode,
  value: string,
): string | null {
  return mode === "username" ? usernameFormatError(value) : null;
}

export type SignUpNameCopy = {
  label: string;
  placeholder: string;
  hint: string;
  accessibilityLabel: string;
  autoComplete: "name" | "username";
};

/** Field copy per mode, so the label never promises uniqueness the app does not enforce. */
export function signUpNameCopy(mode: SignUpIdentityMode): SignUpNameCopy {
  if (mode === "username") {
    return {
      label: "اسم المستخدم",
      placeholder: "أدخل اسم المستخدم",
      hint: "حروف إنجليزية وأرقام ورموز . _ - (4–64 حرفاً). لا يمكن تكراره، ويُستخدم لتسجيل الدخول.",
      accessibilityLabel: "اسم المستخدم",
      autoComplete: "username",
    };
  }
  return {
    label: "اسمك المعروض",
    placeholder: "أدخل اسمك أو اسم متجرك",
    hint: "هذا ما سيظهر داخل التطبيق. لا يلزم أن يكون فريداً، ويمكنك تغييره لاحقاً من ملفك الشخصي.",
    accessibilityLabel: "الاسم المعروض",
    autoComplete: "name",
  };
}
