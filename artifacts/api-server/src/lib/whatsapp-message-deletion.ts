import { createHash } from "node:crypto";

import {
  and,
  eq,
  inArray,
  isNotNull,
  ne,
  or,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import {
  db,
  menaWhatsAppMessageMedia,
  menaWhatsAppMessages,
} from "@workspace/db";
import { logger } from "./logger.ts";
import { asRecord } from "./value-utils.ts";
import {
  extractWhatsAppWebhookMessageId,
  isWhatsAppRevokeProtocolMessage,
} from "./whatsapp-message-scope.ts";
import { requeueWhatsAppProductBundle } from "./whatsapp-product-extraction.ts";

export type WhatsAppDeleteRequeueBatch = Map<
  string,
  { workspaceId: string; messageId: string }
>;

export interface MarkWhatsAppGroupMessagesDeletedInput {
  workspaceId: string;
  /**
   * Connection owner, required to write a tombstone for a delete that arrives
   * before its message. Without it the delete only marks rows that already
   * exist and reports the rest as unmatched, as before tombstones existed.
   */
  ownerId?: string;
  instanceName: string;
  groupId: string;
  groupJid: string;
  remoteMessageIds: readonly string[];
  source: "webhook" | "history_sync";
  now?: Date;
  pendingRequeue?: WhatsAppDeleteRequeueBatch;
  requeueBundle?: (
    workspaceId: string,
    messageId: string,
  ) => Promise<number | void>;
  log?: Pick<typeof logger, "warn" | "info">;
  dbClient?: Pick<typeof db, "select" | "update" | "insert">;
}

/** Deterministic row id for a deleted-message tombstone, stable across replays. */
export function whatsAppDeletedTombstoneId(input: {
  workspaceId: string;
  instanceName: string;
  groupId: string;
  remoteMessageId: string;
}): string {
  const hash = createHash("sha256")
    .update(
      JSON.stringify([
        input.workspaceId,
        input.instanceName,
        input.groupId,
        input.remoteMessageId,
      ]),
    )
    .digest("hex");
  return `deleted-tombstone-${hash}`;
}

export interface MarkWhatsAppGroupMessagesDeletedResult {
  requested: number;
  markedDeletedIds: string[];
  alreadyDeletedIds: string[];
  cleanedMediaMessageIds: string[];
  unmatchedRemoteMessageIds: string[];
  requeuedCount: number;
}

export function createWhatsAppDeleteRequeueBatch(): WhatsAppDeleteRequeueBatch {
  return new Map();
}

export async function applyWhatsAppHistoryRevokes(input: {
  workspaceId: string;
  ownerId?: string;
  instanceName: string;
  groupId: string;
  groupJid: string;
  revokedIds: ReadonlySet<string>;
}): Promise<void> {
  if (input.revokedIds.size === 0) return;
  await markWhatsAppGroupMessagesDeleted({
    workspaceId: input.workspaceId,
    ownerId: input.ownerId,
    instanceName: input.instanceName,
    groupId: input.groupId,
    groupJid: input.groupJid,
    remoteMessageIds: [...input.revokedIds],
    source: "history_sync",
  });
}

export async function runWithWhatsAppDeleteRequeueBatch(
  existingBatch: WhatsAppDeleteRequeueBatch | undefined,
  work: (batch: WhatsAppDeleteRequeueBatch) => Promise<void>,
): Promise<void> {
  const batch = existingBatch ?? createWhatsAppDeleteRequeueBatch();
  try {
    await work(batch);
  } finally {
    if (!existingBatch) await flushWhatsAppDeleteRequeueBatch(batch);
  }
}

export async function handleWhatsAppWebhookGroupDelete(input: {
  workspaceId: string;
  ownerId?: string;
  instanceName: string;
  groupId: string;
  groupJid: string;
  eventName: string | null;
  eventKey: Record<string, unknown> | null;
  eventPayload: Record<string, unknown> | null;
  messageCandidate: Record<string, unknown> | null;
  pendingRequeue?: WhatsAppDeleteRequeueBatch;
}): Promise<void> {
  const deleteMessageId = extractWhatsAppDeleteTargetId(
    input.eventName,
    input.eventKey,
    input.eventPayload,
    input.messageCandidate,
  );
  if (!deleteMessageId) return;
  await markWhatsAppGroupMessagesDeleted({
    workspaceId: input.workspaceId,
    ownerId: input.ownerId,
    instanceName: input.instanceName,
    groupId: input.groupId,
    groupJid: input.groupJid,
    remoteMessageIds: [deleteMessageId],
    source: "webhook",
    pendingRequeue: input.pendingRequeue,
  });
}

export function prepareWhatsAppHistoryImportPayload(
  candidate: Record<string, unknown>,
  candidateId: string | null,
  revokedIds: ReadonlySet<string>,
  archive?: { automation: boolean },
): Record<string, unknown> {
  if (archive) {
    return { ...candidate, source: archive.automation ? "history" : "archive" };
  }
  if (candidateId && revokedIds.has(candidateId)) {
    return { ...candidate, messageStatus: "deleted" };
  }
  return candidate;
}

// An in-flight history page can arrive after the live webhook. Resolve the
// conflict against the locked row, not a snapshot taken before fetching it.
// History can still fill missing fields, and later live edits can replace them.
export function whatsappUpsertText(
  column: typeof menaWhatsAppMessages.textBody | typeof menaWhatsAppMessages.caption,
  value: string | null,
  source: string,
): SQL {
  if (value === null) return sql`${column}`;
  if (source === "webhook") return sql`${value}`;
  return sql`CASE WHEN ${menaWhatsAppMessages.source} = 'webhook'
    THEN coalesce(${column}, ${value}) ELSE ${value} END`;
}

export interface WhatsAppMessageUpsertMediaInput {
  messageStatus: string;
  mediaAvailable: boolean;
  mediaDownloadStatus: string;
  mediaDownloadError: string | null;
  sourceMediaPayload: Array<Record<string, unknown>> | null;
}

/**
 * Builds the `onConflictDoUpdate` media/status column updates for
 * `mena_whatsapp_messages` so replaying an older `UPSERT` can never revive a
 * deleted message's status, flip its media back to `pending` / `available`,
 * or restore a cleared `source_media_payload`, while preserving normal
 * non-deleted `UPSERT` semantics (including `stored` and preserved errors).
 */
export function buildWhatsAppMessageUpsertMediaSet(
  incoming: WhatsAppMessageUpsertMediaInput,
  preservedErrors: readonly string[],
) {
  if (incoming.messageStatus === "deleted") {
    return {
      mediaAvailable: sql<boolean>`CASE
        WHEN ${menaWhatsAppMessages.mediaDownloadStatus} = 'pending' THEN false
        ELSE ${menaWhatsAppMessages.mediaAvailable}
      END`,
      mediaDownloadStatus: sql<string>`CASE
        WHEN ${menaWhatsAppMessages.mediaDownloadStatus} = 'pending' THEN 'not_required'
        ELSE ${menaWhatsAppMessages.mediaDownloadStatus}
      END`,
      mediaDownloadError: sql<string | null>`CASE
        WHEN ${menaWhatsAppMessages.mediaDownloadStatus} = 'pending' THEN NULL
        ELSE ${menaWhatsAppMessages.mediaDownloadError}
      END`,
      sourceMediaPayload: null,
      messageStatus: "deleted",
    };
  }

  return {
    mediaAvailable: sql<boolean>`CASE
      WHEN ${menaWhatsAppMessages.messageStatus} = 'deleted' THEN CASE
        WHEN ${menaWhatsAppMessages.mediaDownloadStatus} = 'pending' THEN false
        ELSE ${menaWhatsAppMessages.mediaAvailable}
      END
      ELSE ${menaWhatsAppMessages.mediaAvailable} OR ${incoming.mediaAvailable}
    END`,
    mediaDownloadStatus: incoming.mediaAvailable
      ? sql<string>`CASE
          WHEN ${menaWhatsAppMessages.messageStatus} = 'deleted' THEN CASE
            WHEN ${menaWhatsAppMessages.mediaDownloadStatus} = 'pending' THEN 'not_required'
            ELSE ${menaWhatsAppMessages.mediaDownloadStatus}
          END
          WHEN ${menaWhatsAppMessages.mediaDownloadStatus} = 'stored' THEN 'stored'
          WHEN ${menaWhatsAppMessages.mediaDownloadStatus} IN ('failed', 'not_required')
            AND ${inArray(menaWhatsAppMessages.mediaDownloadError, [...preservedErrors])}
            THEN ${menaWhatsAppMessages.mediaDownloadStatus}
          ELSE ${incoming.mediaDownloadStatus}
        END`
      : incoming.sourceMediaPayload !== null
        ? sql<string>`CASE
            WHEN ${menaWhatsAppMessages.messageStatus} = 'deleted' THEN CASE
              WHEN ${menaWhatsAppMessages.mediaDownloadStatus} = 'pending' THEN 'not_required'
              ELSE ${menaWhatsAppMessages.mediaDownloadStatus}
            END
            ELSE ${incoming.mediaDownloadStatus}
          END`
        : sql<string>`CASE
            WHEN ${menaWhatsAppMessages.messageStatus} = 'deleted'
              AND ${menaWhatsAppMessages.mediaDownloadStatus} = 'pending'
              THEN 'not_required'
            ELSE ${menaWhatsAppMessages.mediaDownloadStatus}
          END`,
    mediaDownloadError: incoming.mediaAvailable
      ? sql<string | null>`CASE
          WHEN ${menaWhatsAppMessages.messageStatus} = 'deleted' THEN CASE
            WHEN ${menaWhatsAppMessages.mediaDownloadStatus} = 'pending' THEN NULL
            ELSE ${menaWhatsAppMessages.mediaDownloadError}
          END
          WHEN ${menaWhatsAppMessages.mediaDownloadStatus} IN ('failed', 'not_required')
            AND ${inArray(menaWhatsAppMessages.mediaDownloadError, [...preservedErrors])}
            THEN ${menaWhatsAppMessages.mediaDownloadError}
          ELSE ${incoming.mediaDownloadError}
        END`
      : incoming.sourceMediaPayload !== null
        ? sql<string | null>`CASE
            WHEN ${menaWhatsAppMessages.messageStatus} = 'deleted' THEN CASE
              WHEN ${menaWhatsAppMessages.mediaDownloadStatus} = 'pending' THEN NULL
              ELSE ${menaWhatsAppMessages.mediaDownloadError}
            END
            ELSE ${incoming.mediaDownloadError}
          END`
        : sql<string | null>`CASE
            WHEN ${menaWhatsAppMessages.messageStatus} = 'deleted'
              AND ${menaWhatsAppMessages.mediaDownloadStatus} = 'pending'
              THEN NULL
            ELSE ${menaWhatsAppMessages.mediaDownloadError}
          END`,
    sourceMediaPayload:
      incoming.sourceMediaPayload !== null
        ? sql`CASE
            WHEN ${menaWhatsAppMessages.messageStatus} = 'deleted'
              OR ${menaWhatsAppMessages.mediaDownloadStatus} = 'stored'
              THEN ${menaWhatsAppMessages.sourceMediaPayload}
            ELSE ${JSON.stringify(incoming.sourceMediaPayload)}::jsonb
          END`
        : sql`${menaWhatsAppMessages.sourceMediaPayload}`,
    messageStatus: sql<string>`${menaWhatsAppMessages.messageStatus}`,
  };
}

type WhatsAppMessageColumnKey = keyof typeof menaWhatsAppMessages.$inferInsert;

function isDrizzleSqlWrapper(value: unknown): value is SQL {
  return (
    typeof value === "object" &&
    value !== null &&
    "getSQL" in value &&
    typeof (value as { getSQL?: unknown }).getSQL === "function"
  );
}

/**
 * Guards `onConflictDoUpdate` column assignments so rows already marked
 * `deleted` retain their persisted text, album, sender, and metadata columns
 * when a stale or replayed delivery arrives (without adding `setWhere`, which
 * would suppress PostgreSQL `RETURNING`).
 */
export function preserveColumnsOnDeletedWhatsAppMessage<
  T extends Partial<Record<WhatsAppMessageColumnKey, unknown>>,
>(fields: T): { [K in keyof T]: SQL } {
  const tableColumns = menaWhatsAppMessages as unknown as Record<
    string,
    AnyColumn | undefined
  >;
  const guarded: Record<string, SQL> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    const column = tableColumns[key];
    if (!column) {
      throw new Error(
        `Unknown menaWhatsAppMessages column in upsert guard: ${key}`,
      );
    }
    const nextValue =
      isDrizzleSqlWrapper(value) || typeof sql.param !== "function"
        ? value
        : sql.param(value, column);
    guarded[key] = sql`CASE
      WHEN ${menaWhatsAppMessages.messageStatus} = 'deleted' THEN ${column}
      ELSE ${nextValue}
    END`;
  }
  return guarded as { [K in keyof T]: SQL };
}

function enqueueDeleteRequeue(
  batch: WhatsAppDeleteRequeueBatch,
  workspaceId: string,
  messageId: string,
  mediaGroupId: string | null,
): void {
  const dedupeKey = mediaGroupId
    ? `${workspaceId}\0g:${mediaGroupId}`
    : `${workspaceId}\0m:${messageId}`;
  if (!batch.has(dedupeKey)) {
    batch.set(dedupeKey, { workspaceId, messageId });
  }
}

export async function flushWhatsAppDeleteRequeueBatch(
  batch: WhatsAppDeleteRequeueBatch,
  options: {
    requeueBundle?: (
      workspaceId: string,
      messageId: string,
    ) => Promise<number | void>;
    log?: Pick<typeof logger, "warn">;
  } = {},
): Promise<number> {
  if (batch.size === 0) return 0;
  const requeue = options.requeueBundle ?? requeueWhatsAppProductBundle;
  const log = options.log ?? logger;
  const entries = [...batch.values()];
  batch.clear();
  let requeued = 0;
  for (const entry of entries) {
    try {
      await requeue(entry.workspaceId, entry.messageId);
      requeued += 1;
    } catch (error) {
      log.warn(
        {
          workspaceId: entry.workspaceId,
          messageId: entry.messageId,
          error: error instanceof Error ? error.message : String(error),
        },
        "WHATSAPP_DELETE_BUNDLE_REQUEUE_FAILED",
      );
    }
  }
  return requeued;
}

function nonEmptyId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function hasDeletedStatus(record: Record<string, unknown> | null): boolean {
  if (!record) return false;
  for (const raw of [record.status, record.messageStatus]) {
    if (typeof raw === "string" && raw.trim().toLowerCase() === "deleted") {
      return true;
    }
  }
  return false;
}

function extractProtocolRevokeKeyId(
  value: Record<string, unknown> | null,
): string | null {
  if (!value) return null;
  const visited = new Set<object>();
  const queue: unknown[] = [value];
  while (queue.length > 0) {
    const current = asRecord(queue.shift());
    if (!current || visited.has(current)) continue;
    visited.add(current);
    const protocol = asRecord(current.protocolMessage);
    if (protocol) {
      const isRevoke =
        protocol.type === 0 ||
        (typeof protocol.type === "string" &&
          protocol.type.trim().toUpperCase() === "REVOKE");
      if (isRevoke) {
        const keyId = nonEmptyId(asRecord(protocol.key)?.id);
        if (keyId) return keyId;
      }
    }
    for (const wrapperKey of [
      "message",
      "ephemeralMessage",
      "viewOnceMessage",
      "viewOnceMessageV2",
      "viewOnceMessageV2Extension",
      "editedMessage",
      "documentWithCaptionMessage",
    ]) {
      const nested = current[wrapperKey];
      if (nested && typeof nested === "object") queue.push(nested);
    }
  }
  return null;
}

export function isWhatsAppDeleteOrRevokeEvent(
  eventName: string | null,
  eventPayload: Record<string, unknown> | null,
  messageCandidate: Record<string, unknown> | null,
): boolean {
  if (eventName === "MESSAGES_DELETE") return true;
  if (hasDeletedStatus(eventPayload) || hasDeletedStatus(messageCandidate)) {
    return true;
  }
  return isWhatsAppRevokeProtocolMessage(messageCandidate ?? eventPayload);
}

export function extractWhatsAppDeleteTargetId(
  eventName: string | null,
  eventKey: Record<string, unknown> | null,
  eventPayload: Record<string, unknown> | null,
  messageCandidate: Record<string, unknown> | null,
): string | null {
  const candidate = messageCandidate ?? eventPayload;
  if (isWhatsAppRevokeProtocolMessage(candidate)) {
    // For REVOKE protocol messages, eventKey.id identifies the revoke envelope
    // itself rather than the target message; only protocolMessage.key.id is valid.
    return extractProtocolRevokeKeyId(candidate);
  }
  if (
    eventName === "MESSAGES_DELETE" ||
    hasDeletedStatus(eventPayload) ||
    hasDeletedStatus(messageCandidate)
  ) {
    return extractWhatsAppWebhookMessageId(
      eventKey,
      eventPayload,
      messageCandidate,
    );
  }
  return null;
}

export function isWhatsAppHistoryRevokeRecord(record: unknown): boolean {
  const envelope = asRecord(record);
  if (!envelope) return false;
  const message = asRecord(envelope.message) ?? envelope;
  return isWhatsAppRevokeProtocolMessage(message);
}

export function collectWhatsAppHistoryRevokeTargetIds(
  records: readonly unknown[],
): Set<string> {
  const ids = new Set<string>();
  for (const record of records) {
    const envelope = asRecord(record);
    if (!envelope) continue;
    const message = asRecord(envelope.message) ?? envelope;
    if (isWhatsAppRevokeProtocolMessage(message)) {
      const targetId = extractProtocolRevokeKeyId(message);
      if (targetId) ids.add(targetId);
      continue;
    }
    if (hasDeletedStatus(envelope) || hasDeletedStatus(message)) {
      const targetId = extractWhatsAppWebhookMessageId(
        asRecord(envelope.key),
        envelope,
        message,
      );
      if (targetId) ids.add(targetId);
    }
  }
  return ids;
}

/**
 * Marks known group messages deleted, and remembers deletes that arrive
 * before their message as synthetic tombstone rows.
 *
 * A tombstone (`message_type = 'deletedTombstone'`, status `deleted`, no
 * media) occupies the remote id's unique key, so the late upsert that follows
 * conflicts into the deleted-preserving upsert instead of resurrecting the
 * message. Default message lists exclude the type, and a tombstone never
 * requeues a bundle: nothing was ever read from it. Without an `ownerId` no
 * row can be written (the table's owner column is NOT NULL), so the delete
 * keeps the older behaviour of warning about the unmatched id.
 */
export async function markWhatsAppGroupMessagesDeleted(
  input: MarkWhatsAppGroupMessagesDeletedInput,
): Promise<MarkWhatsAppGroupMessagesDeletedResult> {
  const uniqueRemoteIds = [
    ...new Set(
      input.remoteMessageIds
        .map((id) => nonEmptyId(id))
        .filter((id): id is string => id !== null),
    ),
  ].sort();
  if (uniqueRemoteIds.length === 0) {
    return {
      requested: 0,
      markedDeletedIds: [],
      alreadyDeletedIds: [],
      cleanedMediaMessageIds: [],
      unmatchedRemoteMessageIds: [],
      requeuedCount: 0,
    };
  }

  const log = input.log ?? logger;
  const now = input.now ?? new Date();

  // Atomic transition via UPDATE ... RETURNING prevents TOCTOU races between
  // concurrent workers: only the worker that actually flips a row into
  // `deleted` receives it back and is allowed to enqueue a bundle requeue.
  const clearPendingMediaFields = {
    mediaAvailable: sql<boolean>`CASE
      WHEN ${menaWhatsAppMessages.mediaDownloadStatus} = 'pending' THEN false
      ELSE ${menaWhatsAppMessages.mediaAvailable}
    END`,
    sourceMediaPayload: null,
    mediaDownloadStatus: sql<string>`CASE
      WHEN ${menaWhatsAppMessages.mediaDownloadStatus} = 'pending' THEN 'not_required'
      ELSE ${menaWhatsAppMessages.mediaDownloadStatus}
    END`,
    mediaDownloadError: sql<string | null>`CASE
      WHEN ${menaWhatsAppMessages.mediaDownloadStatus} = 'pending' THEN NULL
      ELSE ${menaWhatsAppMessages.mediaDownloadError}
    END`,
    updatedAt: now,
  };

  type DeleteDbClient = Pick<typeof db, "select" | "update" | "insert">;
  const applyDeletion = async (client: DeleteDbClient) => {
    const newlyDeletedRows = await client
      .update(menaWhatsAppMessages)
      .set({
        messageStatus: "deleted",
        ...clearPendingMediaFields,
      })
      .where(
        and(
          eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
          eq(menaWhatsAppMessages.instanceName, input.instanceName),
          eq(menaWhatsAppMessages.groupId, input.groupId),
          inArray(menaWhatsAppMessages.remoteMessageId, uniqueRemoteIds),
          ne(menaWhatsAppMessages.messageStatus, "deleted"),
        ),
      )
      .returning({
        id: menaWhatsAppMessages.id,
        remoteMessageId: menaWhatsAppMessages.remoteMessageId,
        mediaGroupId: menaWhatsAppMessages.mediaGroupId,
      });

    let markedDeletedIds = newlyDeletedRows.map((row) => row.id);
    const newlyDeletedRemoteIds = new Set(
      newlyDeletedRows.map((row) => row.remoteMessageId),
    );
    const remainingRemoteIds = uniqueRemoteIds.filter(
      (remoteId) => !newlyDeletedRemoteIds.has(remoteId),
    );

    let alreadyDeletedIds: string[] = [];
    let unmatchedRemoteMessageIds: string[] = [];
    if (remainingRemoteIds.length > 0) {
      const alreadyDeletedRows = await client
        .select({
          id: menaWhatsAppMessages.id,
          remoteMessageId: menaWhatsAppMessages.remoteMessageId,
        })
        .from(menaWhatsAppMessages)
        .where(
          and(
            eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
            eq(menaWhatsAppMessages.instanceName, input.instanceName),
            eq(menaWhatsAppMessages.groupId, input.groupId),
            inArray(menaWhatsAppMessages.remoteMessageId, remainingRemoteIds),
            eq(menaWhatsAppMessages.messageStatus, "deleted"),
          ),
        );
      alreadyDeletedIds = alreadyDeletedRows.map((row) => row.id);
      const alreadyDeletedRemoteIds = new Set(
        alreadyDeletedRows.map((row) => row.remoteMessageId),
      );
      unmatchedRemoteMessageIds = remainingRemoteIds.filter(
        (remoteId) => !alreadyDeletedRemoteIds.has(remoteId),
      );
      if (input.ownerId && unmatchedRemoteMessageIds.length > 0) {
        // The delete beat the message here. Remember it as a tombstone so
        // the late upsert conflicts into the deleted-preserving update
        // instead of resurrecting a withdrawn message. Tombstones join
        // `markedDeletedIds` (the delete is now matched) but not
        // `newlyDeletedRows`, so they never requeue an extraction bundle.
        const insertedTombstones = await client
          .insert(menaWhatsAppMessages)
          .values(
            unmatchedRemoteMessageIds.map((remoteMessageId) => ({
              id: whatsAppDeletedTombstoneId({
                workspaceId: input.workspaceId,
                instanceName: input.instanceName,
                groupId: input.groupId,
                remoteMessageId,
              }),
              ownerId: input.ownerId!,
              workspaceId: input.workspaceId,
              instanceName: input.instanceName,
              groupJid: input.groupJid,
              groupId: input.groupId,
              remoteMessageId,
              messageType: "deletedTombstone",
              messageStatus: "deleted" as const,
              mediaAvailable: false,
              mediaDownloadStatus: "not_required",
              mediaDownloadError: null,
              sourceMediaPayload: null,
              source: input.source === "webhook" ? "webhook" : "history",
              createdAt: now,
              updatedAt: now,
            })),
          )
          .onConflictDoNothing()
          .returning({
            id: menaWhatsAppMessages.id,
            remoteMessageId: menaWhatsAppMessages.remoteMessageId,
          });
        if (insertedTombstones.length > 0) {
          const insertedRemoteIds = new Set(
            insertedTombstones.map((row) => row.remoteMessageId),
          );
          unmatchedRemoteMessageIds = unmatchedRemoteMessageIds.filter(
            (remoteId) => !insertedRemoteIds.has(remoteId),
          );
          markedDeletedIds = [
            ...markedDeletedIds,
            ...insertedTombstones.map((row) => row.id),
          ];
        }
      }
      if (unmatchedRemoteMessageIds.length > 0) {
        log.warn(
          {
            workspaceId: input.workspaceId,
            instanceName: input.instanceName,
            groupId: input.groupId,
            groupJid: input.groupJid,
            source: input.source,
            unmatchedCount: unmatchedRemoteMessageIds.length,
            unmatchedRemoteMessageIds,
          },
          "WHATSAPP_DELETE_TARGET_NOT_FOUND",
        );
      }
      if (alreadyDeletedIds.length > 0) {
        // Sweep any leftover pending media/payload without requeuing bundles,
        // since these rows were already in `deleted` prior to this call.
        await client
          .update(menaWhatsAppMessages)
          .set(clearPendingMediaFields)
          .where(
            and(
              eq(menaWhatsAppMessages.workspaceId, input.workspaceId),
              eq(menaWhatsAppMessages.instanceName, input.instanceName),
              eq(menaWhatsAppMessages.groupId, input.groupId),
              inArray(menaWhatsAppMessages.id, alreadyDeletedIds),
              eq(menaWhatsAppMessages.messageStatus, "deleted"),
              or(
                eq(menaWhatsAppMessages.mediaDownloadStatus, "pending"),
                isNotNull(menaWhatsAppMessages.sourceMediaPayload),
              ),
            ),
          );
      }
    }

    const matchedIds = [...markedDeletedIds, ...alreadyDeletedIds];
    if (matchedIds.length === 0) {
      return {
        newlyDeletedRows,
        markedDeletedIds: [] as string[],
        alreadyDeletedIds: [] as string[],
        cleanedMediaMessageIds: [] as string[],
        unmatchedRemoteMessageIds,
      };
    }

    const cleanedMediaRows = await client
      .update(menaWhatsAppMessageMedia)
      .set({
        downloadStatus: "not_required",
        nextAttemptAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(menaWhatsAppMessageMedia.workspaceId, input.workspaceId),
          eq(menaWhatsAppMessageMedia.instanceName, input.instanceName),
          inArray(menaWhatsAppMessageMedia.messageId, matchedIds),
          eq(menaWhatsAppMessageMedia.downloadStatus, "pending"),
        ),
      )
      .returning({ messageId: menaWhatsAppMessageMedia.messageId });

    return {
      newlyDeletedRows,
      markedDeletedIds,
      alreadyDeletedIds,
      cleanedMediaMessageIds: [
        ...new Set(cleanedMediaRows.map((row) => row.messageId)),
      ],
      unmatchedRemoteMessageIds,
    };
  };

  // Run message-delete and pending-media cleanup inside a single transaction
  // when using the live `db` handle so no reader or media worker can observe a
  // deleted message whose pending child media row has not been neutralized yet.
  // Requeue stays outside the transaction so consumers read committed state.
  const {
    newlyDeletedRows,
    markedDeletedIds,
    alreadyDeletedIds,
    cleanedMediaMessageIds,
    unmatchedRemoteMessageIds,
  } =
    !input.dbClient && typeof db.transaction === "function"
      ? await db.transaction((tx) => applyDeletion(tx as DeleteDbClient))
      : await applyDeletion((input.dbClient ?? db) as DeleteDbClient);

  if (markedDeletedIds.length === 0 && alreadyDeletedIds.length === 0) {
    return {
      requested: uniqueRemoteIds.length,
      markedDeletedIds: [],
      alreadyDeletedIds: [],
      cleanedMediaMessageIds: [],
      unmatchedRemoteMessageIds,
      requeuedCount: 0,
    };
  }

  // Only rows returned as actually transitioned to `deleted` trigger requeue.
  const localBatch = input.pendingRequeue ?? createWhatsAppDeleteRequeueBatch();
  for (const row of newlyDeletedRows) {
    enqueueDeleteRequeue(
      localBatch,
      input.workspaceId,
      row.id,
      row.mediaGroupId,
    );
  }

  const requeuedCount = input.pendingRequeue
    ? 0
    : await flushWhatsAppDeleteRequeueBatch(localBatch, {
        requeueBundle: input.requeueBundle,
        log,
      });

  return {
    requested: uniqueRemoteIds.length,
    markedDeletedIds,
    alreadyDeletedIds,
    cleanedMediaMessageIds,
    unmatchedRemoteMessageIds,
    requeuedCount,
  };
}
