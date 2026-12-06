/**
 * What the sign-in screen should do next, given a Clerk status.
 *
 * The hook (`hooks/use-sign-in-flow.ts`) reads Clerk state and holds React
 * state; this module holds the decisions. Extracted because the branch that
 * mattered most — `needs_new_password` — was missing entirely, and the effect
 * of that bug was invisible in a unit test that could not import the hook:
 * Clerk answers "needs new password" for a breached or externally-reset
 * password, and the screen showed the generic "try again" failure, so the
 * merchant retyped the same rejected password forever.
 *
 * Pure and Expo-free, like `lib/oauth-flow.ts` and `lib/onboarding-guard.ts`,
 * so `node --test` can cover every branch without a renderer.
 */

/** The Clerk statuses the password path can end on. */
export type SignInStatus =
  | "complete"
  | "needs_new_password"
  | "needs_second_factor"
  | "needs_client_trust"
  | string;

export type SignInOutcome =
  | { kind: "finalize" }
  /** Clerk wants a fresh password: go to the reset flow's new-password step. */
  | { kind: "set-new-password" }
  /** Show the second-factor form with nothing preselected. */
  | { kind: "second-factor" }
  | { kind: "error"; message: string }
  | { kind: "ignore" };

/** The one message used when the status is one the form cannot act on. */
export const UNEXPECTED_SIGN_IN_STATUS_MESSAGE =
  "تعذر إكمال تسجيل الدخول. حاول مرة أخرى.";

/**
 * Classify a status after `signIn.password()` resolved without an error.
 *
 * `""` and `"abandoned"` are `ignore`, not errors: Clerk briefly reports empty
 * statuses while a request settles, and shows "abandoned" when an attempt was
 * superseded. The previous code showed "try again" for both.
 *
 * `needs_second_factor` and `needs_client_trust` both mean "the form is now
 * showing a code field" — an unknown or empty second factor list is a separate
 * problem (the screen says so), not a sign-in failure.
 */
export function signInOutcome(
  status: SignInStatus | null | undefined,
): SignInOutcome {
  if (!status) return { kind: "ignore" };
  // `abandoned` is a real Clerk status: the attempt was torn down (the user
  // navigated away, or a provider redirect superseded it). Nothing failed, so
  // there is nothing to report.
  if (status === "abandoned") return { kind: "ignore" };
  switch (status) {
    case "complete":
      return { kind: "finalize" };
    case "needs_new_password":
      return { kind: "set-new-password" };
    case "needs_second_factor":
    case "needs_client_trust":
    case "needs_first_factor":
      // `needs_first_factor` means Clerk restarted the attempt; the form is
      // already showing the password field, so there is nothing to change.
      return status === "needs_first_factor"
        ? { kind: "ignore" }
        : { kind: "second-factor" };
    default:
      return { kind: "error", message: UNEXPECTED_SIGN_IN_STATUS_MESSAGE };
  }
}

/**
 * Whether the code field, and therefore the second-factor list, is on screen.
 * Committed sign-in flows (`complete`) also have no factor to choose.
 */
export function requiresSecondFactor(
  status: SignInStatus | null | undefined,
): boolean {
  return status === "needs_second_factor" || status === "needs_client_trust";
}
