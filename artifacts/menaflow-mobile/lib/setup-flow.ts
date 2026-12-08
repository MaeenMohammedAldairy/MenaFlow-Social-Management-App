/**
 * Pure decisions behind the post-signup setup flow.
 *
 * Kept free of React/Expo imports so plain-Node tests can cover them (the
 * screens themselves cannot be imported in that environment).
 *
 * (The offline→online replay of a failed `skip` that used to live here was
 * dropped: `app/setup.tsx` now shows an OfflineBanner and its error copy asks
 * for a manual retry instead of promising an automatic one, so there is no
 * promise left to keep and no helper left to share.)
 */

export type WorkspaceRole = { role: string } | null;

/**
 * Whether the business-info form (`/setup` edit mode, and its checklist step)
 * is actionable for this member.
 *
 * `PATCH /workspaces/current` is owner-only on the server, so showing the form
 * to anyone else means a guaranteed 403 and a checklist step that can never be
 * completed. Two deliberate exceptions:
 * - local-auth mode has no workspace row at all, so there is nothing to gate;
 * - while the workspace list is still loading the role is *unknown* — returning
 *   false there would make the step blink out and back in on every cold start.
 */
export function canEditBusinessInfo(
  activeWorkspace: WorkspaceRole,
  options: { isLocalAuthDisabled?: boolean } = {},
): boolean {
  if (options.isLocalAuthDisabled) return true;
  if (!activeWorkspace) return true; // role not loaded yet
  return activeWorkspace.role === "owner";
}

/** Every step the dashboard's "خطوات البدء" checklist can render. */
export type SetupStepKey =
  "business-info" | "accounts" | "first-post" | "auto-publish";

/** The step as the checklist reasons about it — identity and completion only. */
export type SetupStepStatus = {
  key: SetupStepKey;
  done: boolean;
};

/**
 * The name every workspace is bootstrapped with (`resolveWorkspaceContext`).
 *
 * It is stored as a real value, so it arrives at the setup form looking like
 * something the merchant typed. Saving it unchanged publishes a placeholder as
 * their business name, and — because the dashboard checklist keys the business
 * step on `businessType` — it also hides the fact that nothing was answered.
 * The form treats it as empty; the server still sees a valid name if the
 * merchant never edits it.
 */
export const BOOTSTRAP_WORKSPACE_NAME = "مساحة العمل";

/** Whether a stored workspace name is still the untouched bootstrap default. */
export function isBootstrapWorkspaceName(
  name: string | null | undefined,
): boolean {
  return (name ?? "").trim() === BOOTSTRAP_WORKSPACE_NAME;
}

/**
 * The value the business-name field should start with: the real name, or ""
 * when the workspace still carries the bootstrap placeholder, so the
 * placeholder shows as a hint instead of as text the merchant has to notice
 * and delete.
 */
export function initialBusinessNameDraft(
  name: string | null | undefined,
): string {
  return isBootstrapWorkspaceName(name) ? "" : (name ?? "").trim();
}

/**
 * Whether the dashboard's "أكمل بيانات النشاط" step is done.
 *
 * It keyed on `businessType`, which the form labels "(اختياري)" and the API
 * accepts as absent — so a merchant who filled in the name and country and
 * skipped the type was left with a required checklist item that could never
 * close, and the setup card stayed on their dashboard forever. The honest
 * signals are: setup completed on the server, and a name that is not still the
 * bootstrap placeholder.
 */
export function isBusinessInfoStepDone(input: {
  onboardingCompleted: boolean;
  workspaceName: string | null | undefined;
  /** Local-auth development has no workspace row to complete. */
  isLocalAuthDisabled?: boolean;
}): boolean {
  if (input.isLocalAuthDisabled) return true;
  return (
    input.onboardingCompleted && !isBootstrapWorkspaceName(input.workspaceName)
  );
}

/**
 * Whether the business step may be submitted.
 *
 * Pure so the rule is testable in plain Node, and shared by the form and its
 * disabled state: the name is trimmed, bounded by the API's 80-character limit,
 * non-empty, and — the part that was missing — not still the bootstrap
 * placeholder.
 */
export function canSaveBusinessInfo(input: {
  name: string;
  /** False for members: `PATCH /workspaces/current` is owner-only. */
  editable: boolean;
  busy: boolean;
}): boolean {
  const trimmed = input.name.trim();
  return (
    !input.busy &&
    input.editable &&
    trimmed.length > 0 &&
    trimmed.length <= 80 &&
    !isBootstrapWorkspaceName(trimmed)
  );
}

export type SetupChecklistContext = {
  /** From `canEditBusinessInfo` above. */
  canEditBusinessInfo: boolean;
  /**
   * Whether the connections state has been resolved. `false` while the query is
   * pending or has errored, which makes the `accounts` step unknown rather than
   * outstanding.
   */
  connectionsStateKnown: boolean;
};

export type SetupChecklistProgress = {
  /** Steps the merchant is shown, in display order. */
  visibleKeys: SetupStepKey[];
  /** Shown steps that count toward progress. */
  requiredKeys: SetupStepKey[];
  /** Completed steps among `requiredKeys`. */
  completed: number;
  /** `requiredKeys.length`. */
  total: number;
  /**
   * Whether every required step is done — the signal the dashboard uses to stop
   * showing the card. A checklist with no required steps left reads as complete:
   * there is nothing to guide the merchant to, so the card stays out of the way.
   */
  isComplete: boolean;
};

/** A recommendation rather than a requirement: shown, never counted. */
const OPTIONAL_STEPS: ReadonlySet<SetupStepKey> = new Set<SetupStepKey>([
  "auto-publish",
]);

/**
 * Which setup steps to show, and what progress to claim.
 *
 * Two of the four steps can be *unknown*, and the screen used to treat unknown as
 * outstanding:
 *
 * - `accounts` reads the connections query. While it is loading or has errored, the
 *   screen cannot say whether a publishing account is linked. Counting the step as
 *   outstanding told a merchant who had already linked a page that they had not,
 *   for as long as the network was bad.
 * - `business-info` is hidden, not discounted, because it is the one step that is
 *   *impossible* for a member rather than merely unknown — see `canEditBusinessInfo`.
 *
 * An unknown step stays visible and tappable so the merchant can go and check it;
 * it just does not enter the progress count.
 */
export function setupChecklistProgress(
  steps: ReadonlyArray<SetupStepStatus>,
  context: SetupChecklistContext,
): SetupChecklistProgress {
  const visibleKeys: SetupStepKey[] = [];
  const requiredKeys: SetupStepKey[] = [];
  let completed = 0;

  for (const step of steps) {
    if (step.key === "business-info" && !context.canEditBusinessInfo) continue;
    visibleKeys.push(step.key);
    if (OPTIONAL_STEPS.has(step.key)) continue;
    if (step.key === "accounts" && !context.connectionsStateKnown) continue;
    requiredKeys.push(step.key);
    if (step.done) completed += 1;
  }

  return {
    visibleKeys,
    requiredKeys,
    completed,
    total: requiredKeys.length,
    isComplete: completed === requiredKeys.length,
  };
}

/**
 * The AsyncStorage key holding "this device hid the خطوات البدء card".
 *
 * Per workspace, like the studio cache (`lib/studio-storage-key.ts`). It was one
 * global key, so hiding the card on one workspace hid the onboarding guidance on
 * every workspace this device had signed into — including a different
 * merchant's, because AsyncStorage survives sign-out. Nothing cleared it either,
 * and the card is the only place the dashboard says what is still owed.
 *
 * Pure, like the rest of this module, so the scoping rule is asserted rather
 * than assumed: an empty or whitespace id falls back to the unscoped key, which
 * is what the dashboard used before a workspace resolved.
 */
export const SETUP_CHECKLIST_DISMISSED_KEY =
  "menaflow:setup-checklist-dismissed";

export function setupChecklistDismissedKey(
  workspaceId: string | null | undefined,
): string {
  const scope = workspaceId?.trim();
  return scope ? `${SETUP_CHECKLIST_DISMISSED_KEY}:${scope}` : SETUP_CHECKLIST_DISMISSED_KEY;
}

/**
 * Whether the compose screen may promise a publish rather than only a draft.
 *
 * A post can only reach a platform through a connection that is actually
 * authorised, so `إرسال للمراجعة` and `جدولة النشر` are disabled (and refused, in
 * the submit handler) until one exists. `مسودة` deliberately stays available: it
 * is stored on the device and needs no platform, which is the whole reason the
 * screen is not walled off during the funnel.
 *
 * Three states, and only the third blocks:
 * - `unknown` — the connections query has not answered. Claiming "not connected"
 *   here would disable the button for a merchant who *is* connected, on every
 *   cold start and on every flaky network.
 * - `unknown` — it failed. The screen keeps the buttons usable and lets the
 *   server answer; the alternative is a permanently disabled button with no way
 *   to tell a network problem from a missing account.
 * - `disconnected` / `connected` — the answer, once there is one.
 */
export type PublishingAvailability = "unknown" | "connected" | "disconnected";

export function publishingAvailability(input: {
  /** The connections query answered successfully. */
  known: boolean;
  /** An eligible account exists — `hasEligibleSocialConnection`'s answer. */
  hasEligibleConnection: boolean;
}): PublishingAvailability {
  if (!input.known) return "unknown";
  return input.hasEligibleConnection ? "connected" : "disconnected";
}

/** The one thing the compose screen acts on: only a known negative blocks. */
export function publishingBlocked(
  availability: PublishingAvailability,
): boolean {
  return availability === "disconnected";
}
