/**
 * Creation and repair of one group's `mena_whatsapp_sync_states` row.
 *
 * Extracted from `whatsapp-sync.ts` because this is the per-group gate the sync
 * trigger runs in front of its 202 response: every round trip here is latency
 * the merchant waits for, and the trigger used to pay a connection lookup per
 * group, serialised in a loop, until the request outlived the client deadline.
 * Callers that already loaded the connection row pass it in and the gate costs
 * a single insert.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";

import {
  db,
  menaWhatsAppConnections,
  menaWhatsAppSyncStates,
  menaWhatsAppMessages,
  whatsappProductExtractionJobs,
} from "@workspace/db";

export async function ensureSyncState(
  workspaceId: string,
  instanceName: string,
  groupJid: string,
  groupId: string,
  // Callers that already loaded the connection row (the sync trigger loads it
  // before this runs) pass it in; the lookup below is then skipped entirely.
  prefetchedConnection?: Pick<
    typeof menaWhatsAppConnections.$inferSelect,
    "ownerId" | "workspaceId"
  >,
) {
  const connection =
    prefetchedConnection ??
    (
      await db
        .select({
          ownerId: menaWhatsAppConnections.ownerId,
          workspaceId: menaWhatsAppConnections.workspaceId,
        })
        .from(menaWhatsAppConnections)
        .where(
          and(
            eq(menaWhatsAppConnections.workspaceId, workspaceId),
            eq(menaWhatsAppConnections.instanceName, instanceName),
          ),
        )
        .limit(1)
    )[0];
  if (!connection) throw new Error("WHATSAPP_CONNECTION_NOT_FOUND");
  const syncId = randomUUID();
  const [created] = await db
    .insert(menaWhatsAppSyncStates)
    .values({
      id: syncId,
      ownerId: connection.ownerId,
      workspaceId: connection.workspaceId,
      instanceName,
      groupJid,
      groupId,
      status: "idle",
      importedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      startedAt: new Date(),
    })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  const [existingByGroupId] = await db
    .select()
    .from(menaWhatsAppSyncStates)
    .where(
      and(
        eq(menaWhatsAppSyncStates.workspaceId, connection.workspaceId),
        eq(menaWhatsAppSyncStates.instanceName, instanceName),
        eq(menaWhatsAppSyncStates.groupId, groupId),
      ),
    )
    .limit(1);
  if (existingByGroupId) return existingByGroupId;
  const [existingByJid] = await db
    .select()
    .from(menaWhatsAppSyncStates)
    .where(
      and(
        eq(menaWhatsAppSyncStates.workspaceId, connection.workspaceId),
        eq(menaWhatsAppSyncStates.instanceName, instanceName),
        eq(menaWhatsAppSyncStates.groupJid, groupJid),
      ),
    )
    .limit(1);
  if (existingByJid) {
    if (existingByJid.groupId !== groupId) {
      const [updated] = await db
        .update(menaWhatsAppSyncStates)
        .set({ groupId, updatedAt: new Date() })
        .where(eq(menaWhatsAppSyncStates.id, existingByJid.id))
        .returning();
      if (updated) return updated;
    }
    return existingByJid;
  }
  throw new Error("WHATSAPP_SYNC_STATE_CREATE_FAILED");
}

/** Compare under the message lock so concurrent deliveries of the same edit
 * advance the generation once. The caller persists the edit in this transaction. */
export async function refreshEditedMessageJob(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  incoming: Pick<
    typeof menaWhatsAppMessages.$inferSelect,
    | "workspaceId"
    | "groupId"
    | "instanceName"
    | "remoteMessageId"
    | "providerEditedAt"
    | "textBody"
    | "caption"
  >,
) {
  if (!incoming.groupId || (!incoming.textBody && !incoming.caption)) return;
  const m = menaWhatsAppMessages;
  const [prior] = await tx
    .select({
      id: m.id,
      providerEditedAt: m.providerEditedAt,
      textBody: m.textBody,
      caption: m.caption,
    })
    .from(m)
    .where(
      and(
        eq(m.workspaceId, incoming.workspaceId),
        eq(m.instanceName, incoming.instanceName),
        eq(m.groupId, incoming.groupId),
        eq(m.remoteMessageId, incoming.remoteMessageId),
        eq(m.messageStatus, "received"),
      ),
    )
    .for("update");
  if (
    !prior ||
    (incoming.providerEditedAt &&
      prior.providerEditedAt &&
      incoming.providerEditedAt <= prior.providerEditedAt) ||
    ((incoming.textBody ?? prior.textBody) === prior.textBody &&
      (incoming.caption ?? prior.caption) === prior.caption)
  )
    return;
  // Pending jobs already read current content. Leave association, media and
  // failure gates alone. A running worker must retain its claim and timeout
  // so it can hand off the newer generation without committing stale results.
  const j = whatsappProductExtractionJobs;
  const [job] = await tx
    .select({ id: j.id, status: j.status })
    .from(j)
    .where(
      and(
        eq(j.workspaceId, incoming.workspaceId),
        eq(j.messageId, prior.id),
        inArray(j.status, ["complete", "processing"]),
      ),
    )
    .for("update");
  if (!job) return;
  const now = new Date();
  await tx
    .update(j)
    .set({
      requestGeneration: sql`${j.requestGeneration} + 1`,
      ...(job.status === "complete"
        ? {
            status: "pending" as const,
            stage: "received" as const,
            attempts: 0,
            claimToken: null,
            reasonCode: null,
            lastError: null,
            deadLetterAt: null,
            nextRunAt: now,
            updatedAt: now,
          }
        : {}),
    })
    .where(and(eq(j.workspaceId, incoming.workspaceId), eq(j.id, job.id)));
}
