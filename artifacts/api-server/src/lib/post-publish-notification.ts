/**
 * post-publish-notification.ts
 *
 * The one alert a failed post publish sends.
 *
 * Publishing a post is silent until it works — the app only finds out the next
 * time someone opens the list. Products already alert on failure
 * (`notifyPublishFailure` in `product-publishing.ts`); posts were the gap. This
 * module is the post half of that: it resolves a human name for the post and
 * hands it to the shared notification queue.
 *
 * It is separate from `markPostPublishFailed` in `lib/post-publish.ts` so a
 * caller that already wrote the failure itself (the manual publish route, the
 * scheduled worker) does not have to write it twice, and so the recovery worker
 * can alert without pulling in the publish engine.
 *
 * `notifyPublishFailure` never throws and writes through the shared pool, so this
 * is safe to call from any catch block (none of them run inside a transaction).
 *
 * The alert reaches every member of the workspace, not just the owner who
 * triggered the publish: `notifyPublishFailure` does not pass a
 * `recipientUserId`, matching how orders, messages and product failures already
 * resolve their audience.
 */

import { and, eq } from "drizzle-orm";
import { db, posts } from "@workspace/db";
import { notifyPublishFailure } from "./push-notifications.ts";

export async function notifyPostPublishFailure(input: {
  postId: string;
  workspaceId: string;
  message: string;
}): Promise<void> {
  let subjectName = "منشور";
  try {
    const [row] = await db
      .select({ title: posts.title, body: posts.body })
      .from(posts)
      .where(
        and(eq(posts.id, input.postId), eq(posts.workspaceId, input.workspaceId)),
      )
      .limit(1);
    const candidate = row?.title?.trim() || row?.body?.trim().split(/\r?\n/)[0];
    if (candidate) subjectName = candidate.slice(0, 60);
  } catch {
    // The alert is advisory; a missing title must not turn a publish failure
    // into a crash. "منشور" is a usable fallback.
  }

  await notifyPublishFailure({
    workspaceId: input.workspaceId,
    subjectKind: "post",
    subjectName,
    reason: input.message,
    jobId: input.postId,
  });
}
