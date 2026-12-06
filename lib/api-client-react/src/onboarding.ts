import {
  completeSocialAccountsSetup,
  getGetOnboardingStatusQueryKey,
  updateOnboardingProgress as sendOnboardingProgress,
} from "./generated/api";
import type {
  OnboardingProgressInputAction,
  OnboardingStatus,
} from "./generated/api.schemas";

export type OnboardingAction = OnboardingProgressInputAction;

export function getOnboardingStatusQueryKey(userId: string | null) {
  return [...getGetOnboardingStatusQueryKey(), userId] as const;
}

export function saveOnboardingProgress(
  action: OnboardingAction,
  options?: Parameters<typeof sendOnboardingProgress>[1],
  expectedStep?: number,
): Promise<OnboardingStatus> {
  return sendOnboardingProgress(
    { action, ...(expectedStep === undefined ? {} : { expectedStep }) },
    options,
  );
}

/**
 * Confirms a social account is connected, and returns the onboarding status.
 *
 * Named for what it does. `mark…SetupComplete` promised a write and there is
 * none: the endpoint checks the live connections and answers 409 when none is
 * eligible, and the status is computed from those connections rather than
 * stored (the `social_accounts_completed` column was dropped in migration
 * `20261125002000`). The old name made both call sites read as if they had set
 * a flag — and one of them, on the sources screen, only ever wanted the check.
 */
export function confirmSocialAccountsSetup(
  options?: Parameters<typeof completeSocialAccountsSetup>[0],
): Promise<OnboardingStatus> {
  return completeSocialAccountsSetup(options);
}
