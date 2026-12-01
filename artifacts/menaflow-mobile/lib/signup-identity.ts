/**
 * How the name field on the sign-up screen behaves.
 *
 * `display-name` — the default. Clerk's instance *allows* a username but does not
 * require one, so the value is stored only as `unsafeMetadata.displayName`.
 * Display names are not unique, and this app never uses them to identify anyone:
 * sign-in is by email (`use-sign-in-flow.ts`), and no route, URL or mention
 * carries a handle. Two merchants called «محمد الشامي» are therefore perfectly
 * legal, and a duplicate must never block or fail a sign-up.
 *
 * `username` — the Clerk instance *requires* a username. Only then does the
 * field become a real identifier: Clerk enforces uniqueness and format, so the
 * screen has to say so up front and check the format before submitting. The app
 * does not opt into this by itself; it only follows the instance.
 *
 * The enabled/required flags and the length limits come from
 * `resolveSignUpRequirements` (lib/sign-up-requirements.ts), which reads the live
 * Clerk environment instead of hard-coding them here.
 */
export type SignUpIdentityMode = "display-name" | "username";

/**
 * Resolves the mode from the instance's requirement.
 *
 * Deliberately keyed on `usernameRequired`, not `usernameEnabled`: sending a
 * username because the instance merely *allows* one is what turned a free-text
 * display name into a unique handle — with no availability check, a misleading
 * "check your email" error on Arabic names, and no use anywhere in the product.
 */
export function resolveSignUpIdentityMode(
  usernameRequired: boolean,
): SignUpIdentityMode {
  return usernameRequired ? "username" : "display-name";
}

export type UsernameLimits = {
  minLength?: number;
  maxLength?: number;
};

const DEFAULT_MIN_LENGTH = 4;
const DEFAULT_MAX_LENGTH = 64;

/** Clerk's default username rules: letters, digits and `.` `_` `-`. */
const USERNAME_PATTERN = /^[a-zA-Z0-9._-]+$/;

/**
 * Returns an Arabic reason the value cannot be a username, or `null` when it can.
 *
 * Only relevant in `username` mode. Without this, a value Clerk's own pattern
 * rejects reaches the service, comes back as `form_param_format_invalid`, and the
 * user is told to fix a field the message does not name — a dead end that no
 * amount of retyping resolves.
 */
export function usernameFormatError(
  value: string,
  limits: UsernameLimits = {},
): string | null {
  const username = value.trim();
  if (!username) return null;
  const minLength = limits.minLength ?? DEFAULT_MIN_LENGTH;
  const maxLength = limits.maxLength ?? DEFAULT_MAX_LENGTH;

  if (!USERNAME_PATTERN.test(username)) {
    return "اسم المستخدم يقبل الحروف الإنجليزية والأرقام والرموز . _ - فقط.";
  }
  if (username.length < minLength) {
    return `اسم المستخدم يجب أن يكون ${minLength} أحرف على الأقل.`;
  }
  if (username.length > maxLength) {
    return `اسم المستخدم يجب ألا يتجاوز ${maxLength} حرفاً.`;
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
  limits: UsernameLimits = {},
): string | null {
  return mode === "username" ? usernameFormatError(value, limits) : null;
}

export type SignUpNameCopy = {
  label: string;
  placeholder: string;
  hint: string;
  accessibilityLabel: string;
  autoComplete: "name" | "username";
};

/** Field copy per mode, so the label never promises uniqueness the app does not enforce. */
export function signUpNameCopy(
  mode: SignUpIdentityMode,
  limits: UsernameLimits = {},
): SignUpNameCopy {
  if (mode === "username") {
    const minLength = limits.minLength ?? DEFAULT_MIN_LENGTH;
    const maxLength = limits.maxLength ?? DEFAULT_MAX_LENGTH;
    return {
      label: "اسم المستخدم",
      placeholder: "مثال: menaflow_store",
      hint: `حروف إنجليزية وأرقام ورموز . _ - بدون مسافات (${minLength}–${maxLength} حرفاً). لا يمكن تكراره.`,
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
