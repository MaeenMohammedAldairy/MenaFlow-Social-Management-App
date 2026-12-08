import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db, menaMetaAutoReplyJobs, menaMetaAutoReplySettings, menaMetaInboxItems } from "@workspace/db";
import { autoReplyNextRunAt } from "./auto-reply-policy.ts";
import { scheduleMetaAutoReplies } from "./meta-inbound-ingestion.ts";
import { logger } from "./logger.ts";

/** Retry the durable inbox-to-reply outbox; job uniqueness fences replicas. */
export async function recoverMetaInboundScheduling(limit = 100): Promise<void> {
  const pending = await db.select().from(menaMetaInboxItems)
    .where(eq(menaMetaInboxItems.autoReplySchedulingPending, true))
    .orderBy(asc(menaMetaInboxItems.createdAt)).limit(limit);
  for (const item of pending) {
    if (item.replyText || item.replyStatus) {
      await db.update(menaMetaInboxItems).set({ autoReplySchedulingPending: false })
        .where(eq(menaMetaInboxItems.id, item.id));
      continue;
    }
    const outcome = await scheduleMetaAutoReplies({
      items: [item], ownerId: item.ownerId, workspaceId: item.workspaceId,
      nextRunAt: () => autoReplyNextRunAt(), newJobId: randomUUID,
      getSettings: async () => {
        const [settings] = await db.select().from(menaMetaAutoReplySettings)
          .where(eq(menaMetaAutoReplySettings.workspaceId, item.workspaceId)).limit(1);
        return settings;
      },
      insertJobs: async (jobs) => {
        const rows = await db.insert(menaMetaAutoReplyJobs).values(jobs)
          .onConflictDoNothing().returning({ inboxItemId: menaMetaAutoReplyJobs.inboxItemId });
        return rows.map((row) => row.inboxItemId);
      },
      onError: (err) => logger.error({ err, workspaceId: item.workspaceId }, "META_AUTO_REPLY_OUTBOX_FAILED"),
    });
    if (outcome.reason !== "queue_failed") {
      await db.update(menaMetaInboxItems).set({ autoReplySchedulingPending: false })
        .where(and(eq(menaMetaInboxItems.id, item.id), eq(menaMetaInboxItems.workspaceId, item.workspaceId),
          eq(menaMetaInboxItems.autoReplySchedulingPending, true), isNull(menaMetaInboxItems.replyStatus)));
    }
  }
}
