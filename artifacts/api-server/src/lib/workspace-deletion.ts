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
  menaWhatsAppGroupStatusEvents,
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
  pool,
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
): Promise<void> {
  await db.transaction(async (transaction) => {
    // Persist Clerk cleanup before erasing memberships. The job has no workspace
    // foreign key, so an outage at Clerk cannot erase the only retry record.
    // Users who still belong to another workspace are deliberately excluded.
    await transaction.execute(sql`
      INSERT INTO public.mena_clerk_account_deletion_jobs (user_id)
      SELECT member.user_id
      FROM public.mena_workspace_members member
      WHERE member.workspace_id = ${workspaceId}
        AND btrim(member.user_id) <> ''
        AND NOT EXISTS (
          SELECT 1
          FROM public.mena_workspace_members other_member
          WHERE other_member.user_id = member.user_id
            AND other_member.workspace_id <> ${workspaceId}
        )
      ON CONFLICT (user_id) DO UPDATE SET
        status = 'pending', attempts = 0, next_run_at = now(),
        lease_expires_at = NULL, last_error = NULL, updated_at = now()
    `);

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
      // M1 trust-state audit rows are workspace-scoped and erased with their
      // workspace like every other workspace-owned table.
      menaWhatsAppGroupStatusEvents,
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
  });
}

/**
 * Clerk deletions live in a durable outbox because the workspace request row
 * and workspace itself are erased before the external identity provider can be
 * relied on. Failed or interrupted Clerk calls therefore remain retryable.
 */
const CLERK_DELETE_BATCH_LIMIT = 5;
const CLERK_DELETE_LEASE_MS = 5 * 60_000;
const CLERK_DELETE_MAX_ATTEMPTS = 5;
const CLERK_DELETE_BASE_RETRY_MS = 15 * 60_000;

/**
 * Recheck membership while holding the same per-user transaction lock used by
 * first-workspace creation. Without that lock, a user could create a workspace
 * between the membership check and Clerk deletion, losing access to the new one.
 */
async function deleteClerkAccountForJob(job: {
  user_id: string;
  attempts: number;
}): Promise<"deleted" | "retained"> {
  const client = await pool.connect();
  let transactionOpen = false;
  let releaseError: Error | undefined;
  try {
    await client.query("BEGIN");
    transactionOpen = true;
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [job.user_id],
    );
    const membership = await client.query(
      "SELECT 1 FROM public.mena_workspace_members WHERE user_id = $1 LIMIT 1",
      [job.user_id],
    );
    if (membership.rowCount) {
      await client.query(
        `DELETE FROM public.mena_clerk_account_deletion_jobs
         WHERE user_id = $1 AND status = 'processing' AND attempts = $2`,
        [job.user_id, job.attempts],
      );
      await client.query("COMMIT");
      transactionOpen = false;
      return "retained";
    }

    try {
      await clerkClient.users.deleteUser(job.user_id);
    } catch (error) {
      if ((error as { status?: number }).status !== 404) throw error;
    }
    await client.query(
      `DELETE FROM public.mena_clerk_account_deletion_jobs
       WHERE user_id = $1 AND status = 'processing' AND attempts = $2`,
      [job.user_id, job.attempts],
    );
    await client.query("COMMIT");
    transactionOpen = false;
    return "deleted";
  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        releaseError =
          rollbackError instanceof Error
            ? rollbackError
            : new Error(String(rollbackError));
      }
      transactionOpen = false;
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

export async function processClerkAccountDeletionQueue(): Promise<number> {
  if (!process.env.CLERK_SECRET_KEY?.trim()) return 0;

  // A process can die on its final allowed attempt before it records failure.
  // Expire those leases into a visible terminal state instead of leaving a
  // processing row that no future pass is allowed to claim.
  await pool.query(
    `UPDATE public.mena_clerk_account_deletion_jobs
     SET status = 'failed', lease_expires_at = NULL,
         last_error = COALESCE(last_error, 'CLERK_DELETE_ATTEMPTS_EXHAUSTED'),
         updated_at = now()
     WHERE status = 'processing' AND attempts >= $1
       AND lease_expires_at < now()`,
    [CLERK_DELETE_MAX_ATTEMPTS],
  );

  const claimed = await pool.query<{
    user_id: string;
    attempts: number;
  }>(
    `WITH due AS (
       SELECT user_id
       FROM public.mena_clerk_account_deletion_jobs
       WHERE attempts < $1
         AND ((status = 'pending' AND next_run_at <= now())
           OR (status = 'processing' AND lease_expires_at < now()))
       ORDER BY next_run_at
       LIMIT $2
       FOR UPDATE SKIP LOCKED
     )
     UPDATE public.mena_clerk_account_deletion_jobs j
     SET status = 'processing', attempts = j.attempts + 1,
         lease_expires_at = now() + ($3 * interval '1 millisecond'),
         updated_at = now()
     FROM due
     WHERE j.user_id = due.user_id
     RETURNING j.user_id, j.attempts`,
    [
      CLERK_DELETE_MAX_ATTEMPTS,
      CLERK_DELETE_BATCH_LIMIT,
      CLERK_DELETE_LEASE_MS,
    ],
  );

  let processed = 0;
  for (const job of claimed.rows) {
    // `attempts` is the fencing token for this claim. Unlike a timestamptz
    // lease, it round-trips losslessly through the JS driver and prevents a
    // slow, expired worker from settling a newer claim.
    try {
      const outcome = await deleteClerkAccountForJob(job);
      processed += 1;
      if (outcome === "retained") {
        logger.info(
          {},
          "Clerk account belongs to another workspace; not deleting it",
        );
        continue;
      }
      logger.info({}, "Clerk account deletion completed");
    } catch (error) {
      const delayMs = Math.min(
        24 * 60 * 60_000,
        CLERK_DELETE_BASE_RETRY_MS * 2 ** Math.max(0, job.attempts - 1),
      );
      const exhausted = job.attempts >= CLERK_DELETE_MAX_ATTEMPTS;
      await pool.query(
        `UPDATE public.mena_clerk_account_deletion_jobs
         SET status = CASE WHEN $3 THEN 'failed' ELSE 'pending' END,
             next_run_at = now() + ($4 * interval '1 millisecond'),
             lease_expires_at = NULL, last_error = $5, updated_at = now()
         WHERE user_id = $1 AND status = 'processing' AND attempts = $2`,
        [
          job.user_id,
          job.attempts,
          exhausted,
          delayMs,
          (error instanceof Error
            ? error.message
            : "CLERK_USER_DELETE_FAILED"
          ).slice(0, 500),
        ],
      );
      logger.warn(
        {
          attempts: job.attempts,
          exhausted,
          retryInMs: exhausted ? null : delayMs,
        },
        "Clerk account deletion failed; durable retry recorded",
      );
    }
  }
  return processed;
}

async function teardownWorkspace(
  requestId: string,
  workspaceId: string,
  now: Date,
): Promise<void> {
  await unsubscribeMetaWebhooks(workspaceId);
  await deleteEvolutionInstances(workspaceId);
  await deleteMediaObjectsByPrefixes(workspaceStoragePrefixes(workspaceId));
  await deleteWorkspaceRows(requestId, workspaceId, now);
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
