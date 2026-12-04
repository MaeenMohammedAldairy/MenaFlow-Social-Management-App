/**
 * post-publish.ts
 *
 * The one place a claimed post is sent to Meta and its outcome is recorded.
 *
 * Three paths used to do this for themselves — the manual publish route, the
 * approved-posts queue and the scheduled-posts worker — and each had its own
 * copy of the same five steps: keep the row's results in hand, call the engine,
 * write each channel's result as it lands, decide whether the post is
 * "published" or "failed", and alert the workspace when it is not published.
 * The copies had already drifted: one alerted on a channel that failed without
 * throwing and the others did not, one wrote the outcome through a different
 * helper than the rest, and `fullyPublished` / `error` were spelled out five
 * times, so a sixth spelling was a matter of time.
 *
 * What is shared is the part after the claim. What stays with the caller is
 * everything that is policy: which posts may be claimed and how, which channels
 * a post goes to, and what a readiness failure means (the manual route answers
 * 422 before claiming; the workers claim first and send the post back to
 * review).
 *
 * Two details the callers must not lose:
 *
 * - `resultChannels` is not always `channels`. A manual publish to Facebook of
 *   a post that is already on Instagram counts Instagram too, so the post is
 *   only `published` when every channel it carries has succeeded.
 * - A channel that fails without throwing is a failure like any other. An
 *   expired token or a revoked scope ends there, and a silent "failed" is what
 *   made those invisible.
 */

import { and, eq } from "drizzle-orm";
import { db, posts } from "@workspace/db";
import { logger } from "./logger.ts";
import { publishPostToMeta } from "./meta-publishing.ts";
import { notifyPostPublishFailure } from "./post-publish-notification.ts";
import { recordOrEmpty as safeRecord } from "./value-utils.ts";
import type { PublishableChannel } from "./post-channels.ts";

type PostRow = typeof posts.$inferSelect;

export type PublishResultsSummary = {
  fullyPublished: boolean;
  /** `channel: reason` joined the way every publish path writes `posts.error`. */
  error: string | null;
};

/**
 * Whether every one of `channels` has a `published` result, and the text
 * `posts.error` carries when it does not.
 *
 * An empty channel list is vacuously published; callers that need a post to
 * have at least one channel check that themselves.
 */
export function summarizePublishResults(
  channels: readonly string[],
  publishResults: unknown,
): PublishResultsSummary {
  const results = safeRecord(publishResults);
  const fullyPublished = channels.every(
    (channel) => safeRecord(results[channel]).status === "published",
  );
  const error = fullyPublished
    ? null
    : channels
        .map((channel) => {
          const result = safeRecord(results[channel]);
          return result.status === "published"
            ? null
            : `${channel}: ${String(result.reason ?? result.status ?? "PUBLISH_FAILED")}`;
        })
        .filter(Boolean)
        .join("; ");
  return { fullyPublished, error };
}

export type ClaimedPublishOutcome = {
  status: "published" | "failed";
  /** The row's `publishResults` after the attempt. */
  publishResults: Record<string, unknown>;
  /** What `posts.error` now says; `null` when the post is published. */
  error: string | null;
  /** The row after the final write, or `null` if the write matched nothing. */
  row: PostRow | null;
  /** What the engine threw, when it threw. The post is already marked failed. */
  thrown: unknown;
};

/**
 * Send a claimed post to Meta and record what happened.
 *
 * `post` must be the row as the claim returned it: the engine re-reads the row
 * for its own checks and the per-channel writes below are keyed by its id and
 * workspace.
 *
 * Never throws for a publish failure — the engine's own errors are caught,
 * written to the row and returned as `thrown`, so the caller decides how to
 * report them (a route answers 400, a worker counts a failure). A database
 * error while recording the outcome still propagates: there is nothing to tell
 * the merchant, and the recovery worker is what looks for a post left in
 * `publishing`.
 */
export async function publishClaimedPost(input: {
  post: PostRow;
  /** The channels to publish to. */
  channels: readonly PublishableChannel[];
  /** The channels that decide success; defaults to `channels`. */
  resultChannels?: readonly string[];
  workspaceId: string;
  /** Publish an `unknown` Instagram result again; the merchant's explicit choice. */
  retryUncertain?: boolean;
  /** Recorded on the activity events the engine writes. */
  autoPublish?: boolean;
  /** `posts.channels` to write with the outcome; the claim usually already set it. */
  finalChannels?: readonly string[];
  /** What `posts.error` says when the engine throws. */
  thrownMessage?: (error: unknown) => string;
}): Promise<ClaimedPublishOutcome> {
  const { post, workspaceId } = input;
  const resultChannels = input.resultChannels ?? input.channels;
  let latestResults = safeRecord(post.publishResults);
  const persistResults = async () => {
    await db
      .update(posts)
      .set({ publishResults: latestResults, updatedAt: new Date() })
      .where(and(eq(posts.id, post.id), eq(posts.workspaceId, workspaceId)));
  };

  try {
    const results = await publishPostToMeta(
      post,
      [...input.channels],
      async (channel, result) => {
        latestResults = { ...latestResults, [channel]: result };
        await persistResults();
      },
      workspaceId,
      input.retryUncertain ?? false,
      input.autoPublish ?? false,
    );
    latestResults = { ...latestResults, ...results };
    const { fullyPublished, error } = summarizePublishResults(
      resultChannels,
      latestResults,
    );
    const [row] = await db
      .update(posts)
      .set({
        status: fullyPublished ? "published" : "failed",
        publishResults: latestResults,
        error,
        ...(input.finalChannels ? { channels: [...input.finalChannels] } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(posts.id, post.id), eq(posts.workspaceId, workspaceId)))
      .returning();
    if (!fullyPublished) {
      await alertPublishFailure(post.id, workspaceId, error || "PUBLISH_FAILED");
    }
    return {
      status: fullyPublished ? "published" : "failed",
      publishResults: latestResults,
      error,
      row: row ?? null,
      thrown: null,
    };
  } catch (thrown) {
    const message =
      input.thrownMessage?.(thrown) ??
      (thrown instanceof Error ? thrown.message : "PUBLISH_FAILED");
    const [row] = await db
      .update(posts)
      .set({
        status: "failed",
        error: message,
        publishResults: latestResults,
        updatedAt: new Date(),
      })
      .where(and(eq(posts.id, post.id), eq(posts.workspaceId, workspaceId)))
      .returning();
    await alertPublishFailure(post.id, workspaceId, message);
    return {
      status: "failed",
      publishResults: latestResults,
      error: message,
      row: row ?? null,
      thrown,
    };
  }
}

/**
 * Marks a post as failed and tells the merchant, for a failure that happened
 * before a post was claimed (the manual publish route's own errors).
 *
 * Publishing a post is silent until it works — the app only finds out the
 * next time someone opens the list. Products already alert on failure
 * (`notifyPublishFailure` in `product-publishing.ts`); posts were the gap.
 */
export async function markPostPublishFailed(input: {
  postId: string;
  workspaceId: string;
  message: string;
  publishResults?: Record<string, unknown>;
}): Promise<void> {
  await db
    .update(posts)
    .set({
      status: "failed",
      error: input.message,
      updatedAt: new Date(),
      ...(input.publishResults ? { publishResults: input.publishResults } : {}),
    })
    .where(
      and(eq(posts.id, input.postId), eq(posts.workspaceId, input.workspaceId)),
    );

  await alertPublishFailure(input.postId, input.workspaceId, input.message);
}

/**
 * The alert is advisory: the row already says the publish failed, so a failure
 * to enqueue it must not turn into a failed request or an aborted worker pass.
 */
async function alertPublishFailure(
  postId: string,
  workspaceId: string,
  message: string,
): Promise<void> {
  try {
    await notifyPostPublishFailure({ postId, workspaceId, message });
  } catch (error) {
    logger.error(
      { err: error, postId },
      "Failed to notify post publish failure",
    );
  }
}
