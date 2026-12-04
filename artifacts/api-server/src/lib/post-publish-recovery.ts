/**
 * post-publish-recovery.ts
 *
 * What happens to a post that was claimed for publishing and never finished.
 *
 * Every publish path claims a post the same way: one conditional UPDATE flips it
 * to `publishing`, and the Meta round-trip runs afterwards. If the process dies
 * between the two — a deploy, an out-of-memory kill, a serverless timeout, a
 * dropped connection — nothing ever flips it back. Before this module the post
 * stayed `publishing` forever: the manual publish route answered 409, the edit
 * route answered 409, and no worker looked at it.
 *
 * Recovery is deliberately conservative, because the one thing it must never do
 * is publish twice (BR-08):
 *
 * - **Only rows that are certainly abandoned are touched.** `posts.updated_at` is
 *   the only clock available without a schema change, and it is refreshed at
 *   every channel result while a publish runs, so a publish that is still
 *   working keeps moving it. The threshold below is set above the longest
 *   publish the engine can physically make, so a live attempt is never
 *   reconciled out from under itself.
 * - **A channel Meta may have received stays uncertain.** The engine writes a
 *   `publishing` marker with `attemptedAt` before it calls Meta. If that marker
 *   is the last thing on the row, the request may or may not have reached Meta,
 *   so the channel becomes `unknown` — the same state the engine uses for a
 *   network failure — and the existing verification flow decides what to do
 *   (Facebook can be checked against the page feed; Instagram needs the
 *   merchant's confirmation). It is never silently retried.
 * - **A channel that was never reached is a plain failure.** No marker means the
 *   engine never called Meta for it, so a later retry cannot duplicate anything.
 * - **A channel that already succeeded stays published** (BR-06): one channel's
 *   interruption must not undo another's success.
 */

import { and, asc, eq, lt } from "drizzle-orm";
import {
  db,
  menaMetaConnections,
  menaPostActivityEvents,
  posts,
} from "@workspace/db";
import { logger } from "./logger.ts";
import { notifyPostsChanged } from "./post-events.ts";
import { makePostActivityEvent } from "./post-activity.ts";
import { notifyPostPublishFailure } from "./post-publish-notification.ts";
import { publishableChannels } from "./post-channels.ts";
import { recordOrEmpty as safeRecord } from "./value-utils.ts";

/**
 * How long a post may sit in `publishing` before it is treated as abandoned.
 *
 * The bound comes from the engine's own timeouts (`meta-publishing.ts`): an
 * Instagram carousel creates up to ten child containers, each with a 120 s
 * request timeout followed by up to 120 s of processing, then the carousel
 * container itself (another 240 s) and the publish call (120 s) — about 46
 * minutes in the worst case, during which no channel result is written. Sixty
 * minutes leaves a margin over that. A shorter threshold would risk reconciling a
 * publish that is still running on another instance, which is exactly the
 * duplicate this module exists to avoid.
 */
export const STALE_PUBLISHING_AFTER_MS = 60 * 60_000;

const RECOVERY_BATCH_LIMIT = 25;

/** Actor recorded on the activity events recovery writes (BR-10). */
export const PUBLISH_RECOVERY_ACTOR = "system:publish-recovery";

export type InterruptedChannel = {
  channel: string;
  status: "unknown" | "failed";
  reason: string;
  attemptedAt?: string;
};

export type InterruptedPublishOutcome = {
  publishResults: Record<string, unknown>;
  /** Only the channels whose recorded state changed. */
  changedChannels: InterruptedChannel[];
  fullyPublished: boolean;
  /** `channel: reason` joined the way every publish path writes `posts.error`. */
  error: string | null;
};

/**
 * The per-channel outcome of an interrupted publish. Pure: it reads the row's
 * recorded results and returns what the row should say instead.
 *
 * Channels that already carry a final state (`published`, `failed`, `unknown`,
 * `skipped`) are left exactly as they are — they describe an attempt that ran to
 * a conclusion, and this pass is about the one that did not.
 */
export function reconcileInterruptedPublish(
  channels: unknown,
  publishResults: unknown,
): InterruptedPublishOutcome {
  const targets = publishableChannels(channels);
  const current = safeRecord(publishResults);
  const next: Record<string, unknown> = { ...current };
  const changedChannels: InterruptedChannel[] = [];

  for (const channel of targets) {
    const existing = safeRecord(current[channel]);
    const status = typeof existing.status === "string" ? existing.status : null;
    if (
      status === "published" ||
      status === "failed" ||
      status === "unknown" ||
      status === "skipped"
    ) {
      continue;
    }
    if (status === "publishing") {
      // Meta was called (or was about to be) for this channel and the answer
      // never arrived. Keep `attemptedAt`: Facebook verification searches the
      // page feed from that instant.
      const reason = "PUBLISH_INTERRUPTED";
      next[channel] = { ...existing, status: "unknown", reason };
      changedChannels.push({
        channel,
        status: "unknown",
        reason,
        ...(typeof existing.attemptedAt === "string"
          ? { attemptedAt: existing.attemptedAt }
          : {}),
      });
      continue;
    }
    const reason = "PUBLISH_INTERRUPTED_BEFORE_SEND";
    next[channel] = { status: "failed", reason };
    changedChannels.push({ channel, status: "failed", reason });
  }

  const fullyPublished =
    targets.length > 0 &&
    targets.every(
      (channel) => safeRecord(next[channel]).status === "published",
    );
  const error = fullyPublished
    ? null
    : targets
        .map((channel) => {
          const result = safeRecord(next[channel]);
          return result.status === "published"
            ? null
            : `${channel}: ${String(result.reason ?? result.status ?? "PUBLISH_FAILED")}`;
        })
        .filter(Boolean)
        .join("; ") || "PUBLISH_INTERRUPTED";

  return { publishResults: next, changedChannels, fullyPublished, error };
}

type StalePost = typeof posts.$inferSelect;

async function recordRecoveryActivity(
  post: StalePost,
  changedChannels: InterruptedChannel[],
): Promise<void> {
  if (changedChannels.length === 0) return;
  const [connection] = await db
    .select({
      pageId: menaMetaConnections.pageId,
      instagramUserId: menaMetaConnections.instagramUserId,
    })
    .from(menaMetaConnections)
    .where(eq(menaMetaConnections.workspaceId, post.workspaceId))
    .limit(1);
  await db.insert(menaPostActivityEvents).values(
    changedChannels.map((changed) =>
      makePostActivityEvent({
        ownerId: post.ownerId,
        workspaceId: post.workspaceId,
        postId: post.id,
        accountId:
          changed.channel === "facebook"
            ? (connection?.pageId ?? null)
            : (connection?.instagramUserId ?? null),
        channel: changed.channel,
        eventType:
          changed.status === "unknown" ? "publish_uncertain" : "publish_failed",
        actorId: PUBLISH_RECOVERY_ACTOR,
        details: {
          status: changed.status,
          reason: changed.reason,
          recovery: true,
          ...(changed.attemptedAt ? { attemptedAt: changed.attemptedAt } : {}),
        },
      }),
    ),
  );
}

async function recoverPost(post: StalePost): Promise<"published" | "failed" | null> {
  const outcome = reconcileInterruptedPublish(post.channels, post.publishResults);
  // Compare-and-set on the exact row that was read: a second recoverer, or a
  // publisher that came back to life, must win instead of being overwritten.
  const stillStale = and(
    eq(posts.id, post.id),
    eq(posts.workspaceId, post.workspaceId),
    eq(posts.status, "publishing"),
    eq(posts.updatedAt, post.updatedAt),
  );

  if (outcome.fullyPublished) {
    // Every channel reached Meta; only the final status write was lost.
    const settled = await db
      .update(posts)
      .set({
        status: "published",
        publishResults: outcome.publishResults,
        error: null,
        updatedAt: new Date(),
      })
      .where(stillStale)
      .returning({ id: posts.id });
    return settled.length > 0 ? "published" : null;
  }

  const marked = await db
    .update(posts)
    .set({
      status: "failed",
      error: outcome.error,
      publishResults: outcome.publishResults,
      updatedAt: new Date(),
    })
    .where(stillStale)
    .returning({ id: posts.id });
  if (marked.length === 0) return null;

  // The post is reconciled from here on. The log entry and the alert are
  // best-effort: one of them failing must not make the pass report this post as
  // unrecovered, because nothing will look at it again — it is no longer
  // `publishing`.
  try {
    await recordRecoveryActivity(post, outcome.changedChannels);
  } catch (error) {
    logger.error(
      { err: error, postId: post.id },
      "Stale post publish recovery could not record activity",
    );
  }
  try {
    await notifyPostPublishFailure({
      postId: post.id,
      workspaceId: post.workspaceId,
      message: outcome.error ?? "PUBLISH_INTERRUPTED",
    });
  } catch (error) {
    logger.error(
      { err: error, postId: post.id },
      "Stale post publish recovery could not notify the workspace",
    );
  }
  return "failed";
}

export type PublishRecoverySummary = {
  scanned: number;
  recovered: number;
  published: number;
  failed: number;
};

/**
 * One pass over posts abandoned in `publishing`.
 *
 * Safe to run from several instances at once: rows are only read, and each write
 * is a compare-and-set against the row that was read.
 */
export async function recoverStalePublishingPosts(
  options: { now?: Date; staleAfterMs?: number; limit?: number } = {},
): Promise<PublishRecoverySummary> {
  const now = options.now ?? new Date();
  const cutoff = new Date(
    now.getTime() - (options.staleAfterMs ?? STALE_PUBLISHING_AFTER_MS),
  );
  const stale = await db
    .select()
    .from(posts)
    .where(and(eq(posts.status, "publishing"), lt(posts.updatedAt, cutoff)))
    .orderBy(asc(posts.updatedAt))
    .limit(options.limit ?? RECOVERY_BATCH_LIMIT);

  const summary: PublishRecoverySummary = {
    scanned: stale.length,
    recovered: 0,
    published: 0,
    failed: 0,
  };

  for (const post of stale) {
    try {
      const outcome = await recoverPost(post);
      if (!outcome) continue;
      summary.recovered += 1;
      summary[outcome] += 1;
      notifyPostsChanged(post.ownerId);
      notifyPostsChanged(post.workspaceId);
    } catch (error) {
      // One post must not stop the pass: the next tick sees it again, still
      // stale, and the merchant gets the alert then.
      logger.error(
        { err: error, postId: post.id },
        "Stale post publish recovery failed",
      );
    }
  }

  if (summary.recovered > 0) {
    logger.warn(
      {
        recovered: summary.recovered,
        published: summary.published,
        failed: summary.failed,
      },
      "Stale post publish attempts reconciled",
    );
  }
  return summary;
}
