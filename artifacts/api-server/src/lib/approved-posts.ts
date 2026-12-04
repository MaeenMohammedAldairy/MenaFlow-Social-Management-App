/**
 * approved-posts.ts
 *
 * The worker half of auto-publish on approval.
 *
 * Approving a post used to publish inside the PATCH request: the handler called
 * `publishApprovedPosts` and waited for every approved post in the workspace to
 * finish its Meta round-trip before answering. A merchant with a dozen approved
 * posts held an HTTP request open for minutes, and if the request was cut short —
 * a serverless timeout, a deploy, a closed app — the posts were left claimed in
 * `publishing` with nobody to reconcile them.
 *
 * The trigger is the same policy, expressed as a queue instead of a side effect
 * of a request (BR-11): a workspace whose auto-publish setting is on publishes
 * the posts its merchant has approved, to the channels that setting names. The
 * worker is the only thing that starts that work, and the request returns as
 * soon as the approval is recorded.
 *
 * No new table is needed for this. "Approved and not yet published" is already a
 * state a post can be in, and the claim inside `publishApprovedPosts` is a
 * conditional UPDATE, so two instances polling the same workspace cannot take
 * the same post.
 */

import { eq } from "drizzle-orm";
import { db, menaContentSettings } from "@workspace/db";
import { logger } from "./logger.ts";
import { publishableChannels } from "./post-channels.ts";
import { publishApprovedPosts } from "../routes/posts-domain.ts";

export async function processApprovedPostsQueue(): Promise<{
  processed: number;
}> {
  const enabled = await db
    .select()
    .from(menaContentSettings)
    .where(eq(menaContentSettings.autoPublishEnabled, true));

  let processed = 0;
  for (const settings of enabled) {
    const channels = publishableChannels(settings.autoPublishChannels);
    // A setting that is on with nothing publishable in it cannot be acted on.
    // The route refuses to save that combination; this guards the rows that
    // predate the check.
    if (channels.length === 0) continue;
    try {
      const summary = await publishApprovedPosts(
        settings.ownerId,
        settings.workspaceId,
        channels,
      );
      processed += summary.processed;
    } catch (error) {
      // One workspace must not stop the others.
      logger.error(
        { err: error, workspaceId: settings.workspaceId },
        "Approved post auto-publish failed",
      );
    }
  }
  return { processed };
}
