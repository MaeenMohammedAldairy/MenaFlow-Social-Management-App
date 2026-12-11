import { and, asc, eq, lt, ne, sql } from "drizzle-orm";
import {
  db,
  menaContentSettings,
  menaInventoryMovements,
  menaMetaAutoReplyJobs,
  menaMetaAutoReplySettings,
  menaMetaConnections,
  menaMetaInboxItems,
  menaMetaOrderIntakes,
  menaMetaWebhookSubscriptions,
  menaOAuthStates,
  menaOrderDeliveryEvents,
  menaOperatorAuditEvents,
  menaOrderEvents,
  menaOrderItems,
  menaOrders,
  menaPostActivityEvents,
  menaPostMetricSnapshots,
  menaPostMetrics,
  menaPostPublications,
  menaWhatsAppAutoReplyEvents,
  menaWhatsAppBundleMemberOverrides,
  menaWhatsAppConnections,
  menaWhatsAppContentAssociations,
  menaWhatsAppDirectMessageMedia,
  menaWhatsAppDirectMessages,
  menaWhatsAppGroupJids,
  menaWhatsAppGroupSelections,
  menaWhatsAppGroups,
  menaWhatsAppImageFingerprints,
  menaWhatsAppLinkCandidates,
  menaWhatsAppMessageMedia,
  menaWhatsAppMessages,
  menaWhatsAppOptOuts,
  menaWhatsAppOrderIntakes,
  menaWhatsAppSenders,
  menaWhatsAppSyncStates,
  posts,
  productExtractionSources,
  productExtractionSuggestions,
  productPosts,
  productPublicationJobs,
  products,
  pushNotificationOutbox,
  whatsappProductExtractionJobs,
  workspaceDeletionRequests,
  workspaceMembers,
  workspaceOnboarding,
  workspaceSubscriptionUsage,
  workspaceSubscriptions,
  workspaces,
} from "@workspace/db";
import {
  EvolutionApiError,
  clearConnectionStateCache,
  evolutionRequest,
} from "./whatsapp-evolution";
import { deleteMediaObjectsByPrefixes } from "./whatsapp-media-storage";
import { decryptMetaToken } from "./meta-token-crypto";
import { getMetaGraphVersion } from "./meta-graph-config";
import {
  DELETION_GRACE_MS,
  DELETION_MAX_ATTEMPTS,
  deletionDueCutoff,
  workspaceStoragePrefixes,
} from "./workspace-deletion-policy";
import { logger } from "./logger";
import { clerkClient } from "@clerk/express";

/**
 * The workspace-deletion worker (§3.4 of the audit).
 *
 * Before this existed, `POST /workspaces/current/deletion-request` recorded a
 * row and nothing ever processed it — the merchant saw "request recorded"
 * while every byte of their data (including WhatsApp media in Supabase
 * Storage) stayed alive. That is a compliance failure, not a missing feature.
 *
 * Pipeline per due request (30-day grace, then):
 *   1. Meta: best-effort unsubscribe of the page's webhook (graph DELETE
 *      `{page-id}/subscribed_apps`), then the connection rows die with the
 *      teardown — the stored token goes with them.
 *   2. WhatsApp: delete the Evolution instance, but only when no other
 *      workspace still uses that instance name (shared instances stay).
 *   3. Storage: bulk-delete the workspace media prefix and its product-media
 *      prefix (thumbnails live under the same prefixes).
 *   4. Database: one transaction deletes every workspace-scoped table
 *      explicitly (restrict-FK children first), marks the request completed
 *      transiently, then deletes the workspace row itself.
 *
 * Failures are retried on the next poll (idempotent steps) until the attempt
 * budget is exhausted, then the request is marked `failed` with the reason so
 * it is visible instead of silently spinning. Storage deletion happens before
 * the DB transaction on purpose: rows deleted while media survives would
 * leave orphaned objects nobody can enumerate anymore.
 */

const BATCH_LIMIT = 3;

export {
  DELETION_GRACE_MS,
  DELETION_MAX_ATTEMPTS,
  deletionDueCutoff,
  isDeletionRequestDue,
  workspaceStoragePrefixes,
} from "./workspace-deletion-policy";

async function unsubscribeMetaWebhooks(workspaceId: string): Promise<void> {
  const connections = await db
    .select({
      pageId: menaMetaConnections.pageId,
      encryptedPageAccessToken: menaMetaConnections.encryptedPageAccessToken,
    })
    .from(menaMetaConnections)
    .where(eq(menaMetaConnections.workspaceId, workspaceId));

  for (const connection of connections) {
    try {
      const accessToken = decryptMetaToken(connection.encryptedPageAccessToken);
      const url = new URL(
        `https://graph.facebook.com/${getMetaGraphVersion()}/${encodeURIComponent(connection.pageId)}/subscribed_apps`,
      );
      const response = await fetch(url, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        logger.warn(
          { workspaceId, pageId: connection.pageId, status: response.status },
          "Meta webhook unsubscribe failed during workspace deletion",
        );
      }
    } catch (error) {
      // Best effort: an expired token or unreachable graph must not block
      // erasure — the stored credentials are deleted either way, and Meta
      // auto-unsubscribes pages whose webhook keeps failing.
      logger.warn(
        { err: error, workspaceId, pageId: connection.pageId },
        "Meta webhook unsubscribe errored during workspace deletion",
      );
    }
  }
}

async function deleteEvolutionInstances(workspaceId: string): Promise<void> {
  const connections = await db
    .select({ instanceName: menaWhatsAppConnections.instanceName })
    .from(menaWhatsAppConnections)
    .where(eq(menaWhatsAppConnections.workspaceId, workspaceId));
  const instanceNames = [
    ...new Set(connections.map((row) => row.instanceName)),
  ];

  for (const instanceName of instanceNames) {
    const [sharedElsewhere] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(menaWhatsAppConnections)
      .where(
        and(
          eq(menaWhatsAppConnections.instanceName, instanceName),
          ne(menaWhatsAppConnections.workspaceId, workspaceId),
        ),
      );
    if ((sharedElsewhere?.total ?? 0) > 0) {
      logger.info(
        { workspaceId, instanceName },
        "Evolution instance shared with another workspace; not deleting it",
      );
      continue;
    }
    try {
      await evolutionRequest(
        `instance/delete/${encodeURIComponent(instanceName)}`,
        { method: "DELETE" },
      );
    } catch (error) {
      if (error instanceof EvolutionApiError && error.statusCode === 404) {
        continue; // already gone — idempotent
      }
      if (
        error instanceof EvolutionApiError &&
        error.statusCode === 503 &&
        error.message === "EVOLUTION_API_NOT_CONFIGURED"
      ) {
        logger.info(
          { workspaceId },
          "Evolution API not configured; skipping instance deletion",
        );
        return;
      }
      throw error;
    }
  }
  clearConnectionStateCache();
}

/** @returns the user ids whose membership died with the workspace. */
async function deleteWorkspaceRows(
  requestId: string,
  workspaceId: string,
  now: Date,
): Promise<string[]> {
  return db.transaction(async (transaction) => {
    // Read first: `workspaceMembers` is one of the tables deleted below, and
    // these ids are the input to the Clerk cleanup that runs after commit.
    const members = await transaction
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.workspaceId, workspaceId));

    // Transient 'completed' mark inside the same transaction that erases the
    // workspace: the row cannot outlive its workspace (restrict FK), so the
    // state exists for correctness of the lifecycle, not as a persisted audit
    // record — the erasure itself is the record.
    await transaction
      .update(workspaceDeletionRequests)
      .set({ status: "completed", completedAt: now })
      .where(eq(workspaceDeletionRequests.id, requestId));

    // Restrict-FK children first: content associations pin WhatsApp messages.
    for (const table of [
      menaWhatsAppContentAssociations,
      menaPostActivityEvents,
      // Remove metric points and platform publications before their post rows.
      menaPostMetricSnapshots,
      menaPostPublications,
      menaPostMetrics,
      posts,
      menaContentSettings,
      // What a model read off a photo: erased with the photo it describes.
      menaWhatsAppImageFingerprints,
      menaWhatsAppLinkCandidates,
      menaWhatsAppMessageMedia,
      productExtractionSources,
      productExtractionSuggestions,
      whatsappProductExtractionJobs,
      menaWhatsAppMessages,
      menaInventoryMovements,
      productPublicationJobs,
      productPosts,
      products,
      menaOrderDeliveryEvents,
      menaOrderEvents,
      menaOrderItems,
      menaOrders,
      menaMetaOrderIntakes,
      menaWhatsAppOrderIntakes,
      menaMetaInboxItems,
      menaMetaAutoReplyJobs,
      menaMetaAutoReplySettings,
      menaMetaWebhookSubscriptions,
      pushNotificationOutbox,
      workspaceSubscriptionUsage,
      // The operator's record of what was done to this workspace. Erased
      // explicitly rather than relying on the cascade, because the same code
      // path is what a GDPR deletion promise rests on.
      menaOperatorAuditEvents,
      workspaceSubscriptions,
      // Restrict-FK child of the direct message: erase the attachments before
      // the message rows they belong to (and before the workspace itself).
      menaWhatsAppDirectMessageMedia,
      menaWhatsAppDirectMessages,
      menaWhatsAppAutoReplyEvents,
      menaWhatsAppBundleMemberOverrides,
      menaWhatsAppOptOuts,
      menaWhatsAppSyncStates,
      menaWhatsAppSenders,
      menaWhatsAppGroupSelections,
      menaWhatsAppGroupJids,
      menaWhatsAppGroups,
      menaWhatsAppConnections,
      menaOAuthStates,
      menaMetaConnections,
      workspaceOnboarding,
      workspaceMembers,
      workspaceDeletionRequests,
    ] as const) {
      await transaction.delete(table).where(eq(table.workspaceId, workspaceId));
    }

    // `mena_whatsapp_group_identity_migration_issues` is an operational table
    // that records unresolved matches from the 2026-10-24 group-identity
    // backfill. It is deliberately outside the Drizzle schema (only
    // `scripts/migrate-whatsapp-group-identities.mjs` writes it, with raw SQL),
    // so it cannot join the typed loop above — but it still carries a
    // workspace_id, an owner_id and group JIDs, which means it must not outlive
    // the erasure the merchant was promised.
    await transaction.execute(
      sql`DELETE FROM public.mena_whatsapp_group_identity_migration_issues
          WHERE workspace_id = ${workspaceId}`,
    );

    await transaction.delete(workspaces).where(eq(workspaces.id, workspaceId));

    return members.map((member) => member.userId);
  });
}

/**
 * Deletes the Clerk accounts that belonged to the erased workspace.
 *
 * `lib/legal/src/documents.ts` promises exactly this — "يُحذف حساب Clerk نفسه
 * في الخطوة الأخيرة" — and nothing ever did it: the worker erased every row and
 * left the merchant able to sign in again, into an empty workspace that the
 * first request would recreate. That is a compliance gap, not a cosmetic one.
 *
 * Rules, and why:
 * - **After** the database erasure, never before. A Clerk deletion that
 *   succeeded while a row deletion then failed would leave a merchant whose
 *   account is gone but whose data is not, and no client to retry from.
 * - **Best effort.** A Clerk outage must not resurrect the workspace or mark
 *   the request failed and re-run the erasure; the promise is that the account
 *   goes, and an outage is retried by the merchant's next deletion request, not
 *   by replaying destructive steps.
 * - **Only members of this workspace.** The list is read inside the erasure
 *   transaction, so it is the same membership set that just lost its rows, and
 *   a user who also belongs elsewhere is skipped: deleting their Clerk account
 *   would erase their access to a workspace they did not ask to leave.
 * - **`not_found` is success.** The account may already be gone (deleted from
 *   Clerk's dashboard, or a previous attempt got this far), and a retry must be
 *   idempotent.
 */
async function deleteClerkAccounts(
  members: string[],
  workspaceId: string,
): Promise<void> {
  const unique = [...new Set(members.filter((id) => id.trim()))];
  if (unique.length === 0) return;
  // `clerkClient` is imported at module scope so that a missing key cannot stop
  // the server from booting; without `CLERK_SECRET_KEY` (the local
  // `MENA_AUTH_DISABLED` setup) there is no account to delete, and the call
  // would only produce a rate-limited retry loop against an unauthenticated
  // endpoint. Say so once per batch instead.
  if (!process.env.CLERK_SECRET_KEY?.trim()) {
    logger.warn(
      { workspaceId, accounts: unique.length },
      "CLERK_SECRET_KEY is unset; workspace data was erased but Clerk accounts were not",
    );
    return;
  }
  for (const userId of unique) {
    try {
      const [memberships] = await db
        .select({ total: sql<number>`count(*)::int` })
        .from(workspaceMembers)
        .where(eq(workspaceMembers.userId, userId));
      // `workspaceMembers` rows for this workspace are already gone, so any
      // remaining row belongs to another workspace this user must keep.
      if ((memberships?.total ?? 0) > 0) {
        logger.info(
          { workspaceId, userId },
          "Clerk account belongs to another workspace; not deleting it",
        );
        continue;
      }
      await clerkClient.users.deleteUser(userId);
      logger.info({ workspaceId }, "Clerk account deleted with its workspace");
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 404) {
        continue; // already gone — idempotent
      }
      logger.warn(
        { err: error, workspaceId },
        "Clerk account deletion failed; workspace data is already erased",
      );
    }
  }
}

async function teardownWorkspace(
  requestId: string,
  workspaceId: string,
  now: Date,
): Promise<void> {
  await unsubscribeMetaWebhooks(workspaceId);
  await deleteEvolutionInstances(workspaceId);
  await deleteMediaObjectsByPrefixes(workspaceStoragePrefixes(workspaceId));
  const members = await deleteWorkspaceRows(requestId, workspaceId, now);
  // See `deleteClerkAccounts`: after the rows, and never fatal.
  await deleteClerkAccounts(members, workspaceId);
}

export async function processWorkspaceDeletionQueue(): Promise<{
  processed: number;
}> {
  const now = new Date();
  const due = await db
    .select({
      id: workspaceDeletionRequests.id,
      workspaceId: workspaceDeletionRequests.workspaceId,
      attempts: workspaceDeletionRequests.attempts,
    })
    .from(workspaceDeletionRequests)
    .where(
      and(
        eq(workspaceDeletionRequests.status, "pending"),
        lt(workspaceDeletionRequests.requestedAt, deletionDueCutoff(now)),
        lt(workspaceDeletionRequests.attempts, DELETION_MAX_ATTEMPTS),
      ),
    )
    .orderBy(asc(workspaceDeletionRequests.requestedAt))
    .limit(BATCH_LIMIT);

  let processed = 0;
  for (const request of due) {
    try {
      await teardownWorkspace(request.id, request.workspaceId, now);
      processed += 1;
      logger.info(
        { workspaceId: request.workspaceId },
        "Workspace deletion completed after grace period",
      );
    } catch (error) {
      const attempts = request.attempts + 1;
      const message =
        error instanceof Error ? error.message : "WORKSPACE_DELETION_FAILED";
      const exhausted = attempts >= DELETION_MAX_ATTEMPTS;
      await db
        .update(workspaceDeletionRequests)
        .set({
          attempts,
          lastError: message.slice(0, 500),
          ...(exhausted ? { status: "failed" as const } : {}),
        })
        .where(eq(workspaceDeletionRequests.id, request.id));
      logger.error(
        { err: error, workspaceId: request.workspaceId, attempts, exhausted },
        "Workspace deletion attempt failed",
      );
    }
  }
  return { processed };
}
