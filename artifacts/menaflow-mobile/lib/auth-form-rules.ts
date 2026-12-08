/**
 * Enable/disable and submit rules for the auth forms.
 *
 * The screens used to inline these expressions, and the same rule was
 * repeated for the button, the return key, and the hook guard, so they could
 * drift apart. They live here as pure functions so `node --test` can cover
 * them without rendering. Each function answers one question the UI asks.
 */

/** True while a password is typed but shorter than the instance minimum. */
export function isPasswordTooShort(
  password: string,
  minLength: number,
): boolean {
  return password.length > 0 && password.length < minLength;
}

/** The password meets the minimum and matches its confirmation. */
export function isPasswordAcceptable(
  password: string,
  confirmPassword: string,
  minLength: number,
): boolean {
  return password.length >= minLength && password === confirmPassword;
}

export function canSignIn(input: {
  email: string;
  password: string;
  busy: boolean;
}): boolean {
  return (
    input.email.trim().length > 0 && input.password.length > 0 && !input.busy
  );
}

export function canSendResetCode(input: {
  email: string;
  loading: boolean;
}): boolean {
  return input.email.trim().length > 0 && !input.loading;
}

export function canVerifyCode(input: {
  code: string;
  loading: boolean;
}): boolean {
  return input.code.trim().length > 0 && !input.loading;
}

export function canSaveNewPassword(input: {
  newPassword: string;
  minLength: number;
  loading: boolean;
}): boolean {
  return input.newPassword.length >= input.minLength && !input.loading;
}

export function canCreateAccount(input: {
  username: string;
  nameError: string | null;
  email: string;
  phoneRequired: boolean;
  phone: string;
  password: string;
  confirmPassword: string;
  minPasswordLength: number;
  acceptedTerms: boolean;
  busy: boolean;
}): boolean {
  return (
    input.username.trim().length > 0 &&
    input.nameError === null &&
    input.email.trim().length > 0 &&
    (!input.phoneRequired || input.phone.trim().length > 0) &&
    isPasswordAcceptable(
      input.password,
      input.confirmPassword,
      input.minPasswordLength,
    ) &&
    input.acceptedTerms &&
    !input.busy
  );
}

/** Completes a social sign-up: only the fields Clerk still reports missing. */
export function canCompleteSocialSignUp(input: {
  needs: {
    username: boolean;
    firstName: boolean;
    lastName: boolean;
    phone: boolean;
    password: boolean;
    legal: boolean;
  };
  username: string;
  firstName: string;
  lastName: string;
  phone: string;
  password: string;
  confirmPassword: string;
  minPasswordLength: number;
  acceptedTerms: boolean;
  busy: boolean;
}): boolean {
  const n = input.needs;
  return (
    (!n.username || input.username.trim().length > 0) &&
    (!n.firstName || input.firstName.trim().length > 0) &&
    (!n.lastName || input.lastName.trim().length > 0) &&
    (!n.phone || input.phone.trim().length > 0) &&
    (!n.password ||
      isPasswordAcceptable(
        input.password,
        input.confirmPassword,
        input.minPasswordLength,
      )) &&
    (!n.legal || input.acceptedTerms) &&
    !input.busy
  );
}
