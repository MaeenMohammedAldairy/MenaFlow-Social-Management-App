/**
 * Client-side cooldown for "send me another code" buttons (sign-up e-mail
 * verification, password reset, MFA resend).
 *
 * Without one, the button re-enabled the moment the request settled and a
 * merchant whose code had not arrived yet pressed it five times in ten
 * seconds: Clerk rate-limits the sixth, the app shows an opaque "Couldn't send"
 * error, and the merchant reads that as "this is broken" rather than "wait".
 * The cooldown is a courtesy on top of the provider's limit, not a replacement
 * for it — the server still enforces its own.
 *
 * Pure and React-free so the rule is testable in plain Node, in the style of
 * `lib/onboarding-guard.ts`.
 */

/** How long a resend stays disabled after a successful send. */
export const RESEND_COOLDOWN_MS = 30_000;

/**
 * Whether a resend may be attempted now.
 *
 * `lastSentAt` of `null` means "never sent in this attempt", which is the
 * state right after a failed send: retrying immediately is correct there,
 * because nothing was delivered and the provider did not count it.
 */
export function canResendAt(
  lastSentAt: number | null,
  now: number,
  cooldownMs: number = RESEND_COOLDOWN_MS,
): boolean {
  if (lastSentAt === null) return true;
  if (!Number.isFinite(lastSentAt)) return true;
  return now - lastSentAt >= cooldownMs;
}

/** Whole seconds left before a resend is allowed; `0` when it is allowed now. */
export function resendSecondsRemaining(
  lastSentAt: number | null,
  now: number,
  cooldownMs: number = RESEND_COOLDOWN_MS,
): number {
  if (canResendAt(lastSentAt, now, cooldownMs)) return 0;
  return Math.ceil(((lastSentAt as number) + cooldownMs - now) / 1000);
}

/** Arabic label for the resend button, shared so the wording stays identical. */
export function resendButtonLabel(
  remainingSeconds: number,
  base: string = "إرسال رمز جديد",
): string {
  return remainingSeconds > 0
    ? `إعادة الإرسال بعد ${remainingSeconds} ثانية`
    : base;
}
