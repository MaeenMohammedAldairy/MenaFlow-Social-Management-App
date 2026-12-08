import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  GetOnboardingStatusResponse,
  hasEligibleSocialConnection,
} from "@workspace/api-zod";
import {
  db,
  menaMetaConnections,
  menaWhatsAppConnections,
  workspaceOnboarding,
} from "@workspace/db";
// Explicit `.ts`: Node's type-stripping loader does not resolve
// extensionless ESM imports, and this module is imported by
// `onboarding-status.test.mjs`. `allowImportingTsExtensions` permits it.
import { metaAuthorizationStatus } from "./meta-oauth.ts";
import {
  type OnboardingAction,
  transitionOnboardingProgress,
} from "./onboarding-progress.ts";

/**
 * Whether the workspace currently holds an account that can publish or reply.
 *
 * Derived from the live connection rows. It used to be read from a stored
 * `mena_workspace_onboarding.social_accounts_completed` column that was only
 * ever written as `true` and never reset, so it kept answering "done" after a
 * merchant disconnected their last account — the dashboard told them to link
 * one while the setup screen reported the accounts step complete. The column
 * was dropped (migration `20261125002000`); the API field stays, computed.
 *
 * Deliberately database-only: no provider call. WhatsApp counts when its stored
 * status is `connected`, which is the same signal the rest of the app reads.
 */
export async function socialAccountsCompletedForWorkspace(
  workspaceId: string,
): Promise<boolean> {
  const [meta] = await db
    .select({
      authorizationVerifiedAt: menaMetaConnections.authorizationVerifiedAt,
      accessTokenExpiresAt: menaMetaConnections.accessTokenExpiresAt,
      grantedPermissions: menaMetaConnections.grantedPermissions,
      instagramUserId: menaMetaConnections.instagramUserId,
      instagramUsername: menaMetaConnections.instagramUsername,
    })
    .from(menaMetaConnections)
    .where(eq(menaMetaConnections.workspaceId, workspaceId))
    .limit(1);

  const [whatsapp] = await db
    .select({ status: menaWhatsAppConnections.status })
    .from(menaWhatsAppConnections)
    .where(eq(menaWhatsAppConnections.workspaceId, workspaceId))
    .limit(1);

  const now = new Date();
  return hasEligibleSocialConnection({
    facebook: meta
      ? {
          authorizationStatus: metaAuthorizationStatus(meta, "facebook", now)
            .authorizationStatus,
        }
      : null,
    instagram:
      meta?.instagramUserId && meta.instagramUsername
        ? {
            authorizationStatus: metaAuthorizationStatus(meta, "instagram", now)
              .authorizationStatus,
          }
        : null,
    whatsapp:
      whatsapp?.status === "connected"
        ? { connectionState: "connected" }
        : null,
  });
}

/**
 * What a workspace that has never recorded progress must be told.
 *
 * `mena_workspace_onboarding` defaults `current_step` to 3 and `completed` to
 * `true`, which is right for workspaces that existed before the funnel and
 * wrong for the answer to "has this one started": a missing row means the
 * funnel never ran. Defaulting to completed made a brand-new workspace skip
 * setup entirely — the root layout read `completed: true` and let it straight
 * into the dashboard, so the merchant never saw the business-name step.
 *
 * The route and the status report both answer "no row" with this, so they can
 * never disagree about whether a row exists.
 */
export const MISSING_ONBOARDING_STATUS = {
  started: false,
  currentStep: 0,
  completed: false,
} as const;

/**
 * The one write path for onboarding progress, moved out of `routes/onboarding.ts`
 * so the concurrency contract is testable without a running server.
 *
 * Two calls race whenever the merchant double-taps "حفظ ومتابعة". The row is
 * read with `FOR UPDATE`, so the second call blocks until the first commits and
 * then reads the *new* step; `expectedStep` is the caller's guard against
 * acting on a step it no longer sees, and is what keeps the pair from advancing
 * two steps. Returning `null` means "the row vanished between the read and the
 * write" and is answered with a 409 upstream.
 */
export async function applyOnboardingAction(input: {
  workspaceId: string;
  userId: string;
  action: OnboardingAction;
  expectedStep?: number;
}): Promise<{ step: number; completed: boolean; changed: boolean } | null> {
  const { workspaceId, userId, action, expectedStep } = input;
  return db.transaction(async (transaction) => {
    let [current] = await transaction
      .select({
        step: workspaceOnboarding.currentStep,
        completed: workspaceOnboarding.completed,
      })
      .from(workspaceOnboarding)
      .where(
        and(
          eq(workspaceOnboarding.workspaceId, workspaceId),
          eq(workspaceOnboarding.userId, userId),
        ),
      )
      .for("update")
      .limit(1);

    if (!current) {
      // No row is "not started", not "done": reporting it as complete let a
      // `skip` from this state return a 200 that the screens read as "setup
      // finished" while the dashboard checklist still said otherwise.
      //
      // It also used to be a *trap*. `resolveWorkspaceContext` creates the row
      // only for a user with zero memberships, so a merchant attached to a
      // workspace it did not provision (an invite, a restored workspace, any
      // row created before the funnel existed) had no row — and with no row,
      // this function wrote nothing, so "حفظ ومتابعة" advanced to step 1
      // without persisting, `/setup` came back at step 0 on the next load, and
      // `skip` never completed either. The guard (`completed === false` →
      // `/setup`) then pinned them to the funnel permanently. Creating the row
      // here is the write that makes the funnel escapable, and it uses the same
      // bootstrap values as provisioning (step 0, unfinished) so a legacy
      // workspace is treated exactly like a fresh one.
      //
      // `onConflictDoNothing` covers two devices racing this first write: both
      // see no row, both insert, and the unique `(workspace_id, user_id)` index
      // lets exactly one through. The re-read below is the authoritative state
      // either way, so the second caller simply acts on the row the first one
      // created instead of failing with a unique violation.
      await transaction
        .insert(workspaceOnboarding)
        .values({
          // The table's primary key is a plain text column with no default, so
          // provisioning (`workspace-context.ts`) generates one too.
          id: randomUUID(),
          workspaceId,
          userId,
          currentStep: MISSING_ONBOARDING_STATUS.currentStep,
          completed: MISSING_ONBOARDING_STATUS.completed,
        })
        .onConflictDoNothing();
      const [healed] = await transaction
        .select({
          step: workspaceOnboarding.currentStep,
          completed: workspaceOnboarding.completed,
        })
        .from(workspaceOnboarding)
        .where(
          and(
            eq(workspaceOnboarding.workspaceId, workspaceId),
            eq(workspaceOnboarding.userId, userId),
          ),
        )
        .limit(1);
      // Still nothing: answered with a 409 upstream. `null` keeps its meaning of
      // "this row could not be read or written", never "setup is done".
      if (!healed) return null;
      current = healed;
    }

    const next = transitionOnboardingProgress(current, action, expectedStep);
    if (next.step === current.step && next.completed === current.completed) {
      return { ...current, ...next, changed: false };
    }

    const [updated] = await transaction
      .update(workspaceOnboarding)
      .set({
        currentStep: next.step,
        completed: next.completed,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(workspaceOnboarding.workspaceId, workspaceId),
          eq(workspaceOnboarding.userId, userId),
        ),
      )
      .returning({
        step: workspaceOnboarding.currentStep,
        completed: workspaceOnboarding.completed,
      });

    return updated ? { ...updated, changed: true } : null;
  });
}

export async function getWorkspaceOnboardingStatus(
  workspaceId: string,
  userId: string,
) {
  const [progress] = await db
    .select({
      step: workspaceOnboarding.currentStep,
      completed: workspaceOnboarding.completed,
    })
    .from(workspaceOnboarding)
    .where(
      and(
        eq(workspaceOnboarding.workspaceId, workspaceId),
        eq(workspaceOnboarding.userId, userId),
      ),
    )
    .limit(1);
  const socialAccountsCompleted =
    await socialAccountsCompletedForWorkspace(workspaceId);

  return GetOnboardingStatusResponse.parse({
    started: progress ? !progress.completed : MISSING_ONBOARDING_STATUS.started,
    currentStep: progress?.step ?? MISSING_ONBOARDING_STATUS.currentStep,
    completed: progress?.completed ?? MISSING_ONBOARDING_STATUS.completed,
    socialAccountsCompleted,
  });
}
