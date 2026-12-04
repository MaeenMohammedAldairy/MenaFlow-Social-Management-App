import { and, asc, eq, inArray, lte } from "drizzle-orm";
import { db, posts } from "@workspace/db";
import { logger } from "./logger.ts";
import { notifyPostsChanged } from "./post-events.ts";
import { publishableChannels } from "./post-channels.ts";
import { publishClaimedPost } from "./post-publish.ts";
import { postReadinessIssueForRow } from "../routes/posts-domain.ts";
import { postReadinessMessage } from "./post-readiness.ts";

/**
 * The scheduled-posts worker (§4.7 of the audit): publishes posts whose
 * `scheduled_at` instant has passed.
 *
 * Claiming follows the established queue pattern (`FOR UPDATE SKIP LOCKED` +
 * an immediate status flip inside one transaction, as in
 * `meta-order-confirmation-queue.ts`), so two API instances can poll the same
 * table without double-publishing. The flip to `publishing` also mirrors what
 * the approval auto-publish path does, which keeps the mobile UI honest while
 * the Meta round-trip runs.
 *
 * Sending the post and recording the outcome is `publishClaimedPost` — the same
 * routine the manual route and the approval queue use — with the post's own
 * channels; scheduling never invents destinations.
 */

const BATCH_LIMIT = 10;

type ScheduledPost = typeof posts.$inferSelect;

async function claimDuePosts(now: Date): Promise<ScheduledPost[]> {
  return db.transaction(async (transaction) => {
    const due = await transaction
      .select({ id: posts.id, workspaceId: posts.workspaceId })
      .from(posts)
      .where(and(eq(posts.status, "scheduled"), lte(posts.scheduledAt, now)))
      .orderBy(asc(posts.scheduledAt), asc(posts.id))
      .limit(BATCH_LIMIT)
      .for("update", { skipLocked: true });
    if (due.length === 0) return [];
    const claimed = await transaction
      .update(posts)
      .set({
        status: "publishing",
        autoPublish: true,
        error: null,
        updatedAt: now,
      })
      .where(
        and(
          inArray(
            posts.id,
            due.map((row) => row.id),
          ),
          eq(posts.status, "scheduled"),
        ),
      )
      .returning();
    return claimed;
  });
}

async function publishDuePost(post: ScheduledPost): Promise<void> {
  const channels = publishableChannels(post.channels);

  // A post that lost its publishable channels or media between scheduling and
  // its due time goes back to review with the reason, exactly like the
  // approval auto-publish path — it must not silently fail or spin.
  const readiness = await postReadinessIssueForRow(post.workspaceId, post);
  const readinessIssue =
    channels.length === 0
      ? "لا توجد قناة قابلة للنشر (فيسبوك أو إنستغرام) في المنشور المجدول."
      : readiness
        ? postReadinessMessage(readiness)
        : null;
  if (readinessIssue) {
    await db
      .update(posts)
      .set({
        status: "review",
        error: readinessIssue,
        scheduledAt: null,
        updatedAt: new Date(),
      })
      .where(and(eq(posts.id, post.id), eq(posts.status, "publishing")));
    return;
  }

  // Sending it and recording the outcome is the same for every publish path.
  const outcome = await publishClaimedPost({
    post,
    channels,
    workspaceId: post.workspaceId,
    autoPublish: true,
  });
  if (outcome.thrown) {
    logger.error(
      { err: outcome.thrown, postId: post.id },
      "Scheduled post publish failed",
    );
  }
}

export async function processScheduledPostsQueue(): Promise<{
  processed: number;
}> {
  const now = new Date();
  const claimed = await claimDuePosts(now);
  if (claimed.length === 0) return { processed: 0 };

  // Serial on purpose: Meta rate limits are per-page and a burst of parallel
  // graph calls buys nothing at this scale.
  for (const post of claimed) {
    await publishDuePost(post);
  }

  const notified = new Set<string>();
  for (const post of claimed) {
    for (const key of [post.ownerId, post.workspaceId]) {
      if (!notified.has(key)) {
        notified.add(key);
        notifyPostsChanged(key);
      }
    }
  }
  return { processed: claimed.length };
}
