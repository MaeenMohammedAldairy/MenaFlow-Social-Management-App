import { and, eq, inArray } from "drizzle-orm";
import { db, posts, productPublicationJobs } from "@workspace/db";

/** Persist a verified Facebook result and its product-job history atomically. */
export async function saveFacebookVerification(input: {
  postId: string;
  workspaceId: string;
  previousUpdatedAt: Date;
  publishResults: Record<string, unknown>;
  postStatus: "published" | "failed";
  postError: string | null;
  verification: "found" | "not-found";
  permalink: string | null;
}) {
  const now = new Date();
  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(posts)
      .set({
        publishResults: input.publishResults,
        status: input.postStatus,
        error: input.postError,
        updatedAt: now,
      })
      .where(
        and(
          eq(posts.id, input.postId),
          eq(posts.workspaceId, input.workspaceId),
          eq(posts.status, "failed"),
          eq(posts.updatedAt, input.previousUpdatedAt),
        ),
      )
      .returning();
    if (!updated) return null;
    await tx
      .update(productPublicationJobs)
      .set({
        status: input.verification === "found" ? "published" : "failed",
        lastError:
          input.verification === "found"
            ? null
            : "FACEBOOK_POST_NOT_FOUND_AFTER_VERIFICATION",
        permalink: input.verification === "found" ? input.permalink : null,
        completedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(productPublicationJobs.workspaceId, input.workspaceId),
          eq(productPublicationJobs.postId, input.postId),
          eq(productPublicationJobs.channel, "facebook"),
          inArray(productPublicationJobs.status, ["failed", "action_required"]),
        ),
      );
    return updated;
  });
}
