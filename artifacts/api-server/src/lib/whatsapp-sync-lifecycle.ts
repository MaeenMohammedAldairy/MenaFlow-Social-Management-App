import { and, eq, inArray } from "drizzle-orm";
import {
  db,
  menaWhatsAppConnections,
  menaWhatsAppSyncStates,
} from "@workspace/db";
import { logger } from "./logger.ts";

export const WHATSAPP_SYNC_STALE_THRESHOLD_MS = 10 * 60 * 1000;

const activeWhatsAppSyncCounts = new Map<string, number>();
let whatsAppSyncShutdownRequested = false;

export function isWhatsAppSyncShutdownRequested(): boolean {
  return whatsAppSyncShutdownRequested;
}

/**
 * Registers a set of sync state IDs as active in this process so
 * `cancelStaleWhatsAppSyncs` will not cancel queued or in-flight groups from
 * the same batch, and returns an idempotent release function.
 */
export function trackActiveWhatsAppSyncStates(
  syncStateIds: readonly string[],
): () => void {
  const uniqueIds = [...new Set(syncStateIds.filter(Boolean))];
  for (const id of uniqueIds) {
    activeWhatsAppSyncCounts.set(
      id,
      (activeWhatsAppSyncCounts.get(id) ?? 0) + 1,
    );
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const id of uniqueIds) {
      const remaining = (activeWhatsAppSyncCounts.get(id) ?? 1) - 1;
      if (remaining <= 0) {
        activeWhatsAppSyncCounts.delete(id);
      } else {
        activeWhatsAppSyncCounts.set(id, remaining);
      }
    }
  };
}

/**
 * Cooperatively stops in-process group history syncs on SIGTERM/SIGINT and
 * marks any still-running rows owned by this process as `cancelled` so the
 * merchant does not wait 10 minutes for stale-run cleanup after a restart.
 */
export async function cancelActiveWhatsAppSyncsOnShutdown(): Promise<void> {
  whatsAppSyncShutdownRequested = true;
  const activeIds = [...activeWhatsAppSyncCounts.keys()];
  if (activeIds.length === 0) return;
  const now = new Date();
  try {
    await db
      .update(menaWhatsAppSyncStates)
      .set({
        status: "cancelled",
        completedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          inArray(menaWhatsAppSyncStates.id, activeIds),
          eq(menaWhatsAppSyncStates.status, "running"),
        ),
      );
  } catch (error) {
    logger.warn(
      { err: error, activeCount: activeIds.length },
      "Failed to cancel active WhatsApp sync states during shutdown",
    );
  }
}

export async function touchWhatsAppSyncStatesHeartbeat(
  syncStateIds: readonly string[],
): Promise<void> {
  const uniqueIds = [...new Set(syncStateIds.filter(Boolean))];
  if (uniqueIds.length === 0) return;
  await db
    .update(menaWhatsAppSyncStates)
    .set({ updatedAt: new Date() })
    .where(
      and(
        inArray(menaWhatsAppSyncStates.id, uniqueIds),
        eq(menaWhatsAppSyncStates.status, "running"),
      ),
    );
}

export function historyImportFailureCode(error: unknown): string {
  let current: unknown = error;
  for (
    let depth = 0;
    depth < 3 && current && typeof current === "object";
    depth += 1
  ) {
    const candidate = current as { cause?: unknown; code?: unknown };
    if (typeof candidate.code === "string") {
      if (
        candidate.code.startsWith("08") ||
        candidate.code.startsWith("57P") ||
        ["EAUTHTIMEOUT", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT"].includes(
          candidate.code,
        )
      ) {
        return "WHATSAPP_DATABASE_UNAVAILABLE";
      }
      return "WHATSAPP_MESSAGE_IMPORT_FAILED";
    }
    current = candidate.cause;
  }
  return "WHATSAPP_MESSAGE_IMPORT_FAILED";
}

export async function isWhatsAppAutoSyncEnabled(
  workspaceId: string,
  instanceName: string,
): Promise<boolean> {
  const [connection] = await db
    .select({ autoSyncEnabled: menaWhatsAppConnections.autoSyncEnabled })
    .from(menaWhatsAppConnections)
    .where(
      and(
        eq(menaWhatsAppConnections.workspaceId, workspaceId),
        eq(menaWhatsAppConnections.instanceName, instanceName),
      ),
    )
    .limit(1);
  return connection?.autoSyncEnabled ?? false;
}

export async function updateSyncState(
  workspaceId: string,
  instanceName: string,
  groupJid: string,
  groupId: string,
  updates: Partial<{
    status: string;
    lastCursor: string | null;
    lastMessageId: string | null;
    lastSyncedAt: Date | null;
    importedCount: number;
    skippedCount: number;
    failedCount: number;
    lastError: string | null;
    startedAt: Date | null;
    completedAt: Date | null;
  }>,
) {
  void groupJid;
  await db
    .update(menaWhatsAppSyncStates)
    .set({
      ...updates,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(menaWhatsAppSyncStates.workspaceId, workspaceId),
        eq(menaWhatsAppSyncStates.instanceName, instanceName),
        eq(menaWhatsAppSyncStates.groupId, groupId),
      ),
    );
}

export async function cancelStaleWhatsAppSyncs(
  workspaceId: string,
  instanceName: string,
): Promise<void> {
  const now = new Date();
  const runningStates = await db
    .select({
      id: menaWhatsAppSyncStates.id,
      updatedAt: menaWhatsAppSyncStates.updatedAt,
    })
    .from(menaWhatsAppSyncStates)
    .where(
      and(
        eq(menaWhatsAppSyncStates.workspaceId, workspaceId),
        eq(menaWhatsAppSyncStates.instanceName, instanceName),
        eq(menaWhatsAppSyncStates.status, "running"),
      ),
    );
  const staleStates = runningStates.filter(
    (state) =>
      now.getTime() - state.updatedAt.getTime() >=
        WHATSAPP_SYNC_STALE_THRESHOLD_MS &&
      !activeWhatsAppSyncCounts.has(state.id),
  );

  for (const state of staleStates) {
    await db
      .update(menaWhatsAppSyncStates)
      .set({
        status: "cancelled",
        completedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(menaWhatsAppSyncStates.id, state.id),
          eq(menaWhatsAppSyncStates.status, "running"),
          eq(menaWhatsAppSyncStates.updatedAt, state.updatedAt),
        ),
      );
  }
}
