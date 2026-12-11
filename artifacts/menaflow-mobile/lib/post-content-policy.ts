import type { Post } from "@/context/StudioContext";

/** A published channel makes the stored content immutable, even after a partial failure. */
export function hasPublishedPostContent(
  post: Pick<Post, "status" | "publishResults">,
): boolean {
  if (post.status === "published") return true;
  const results = post.publishResults;
  if (!results || typeof results !== "object") return false;
  return Object.values(results).some(
    (result) =>
      result !== null &&
      typeof result === "object" &&
      "status" in result &&
      result.status === "published",
  );
}

export function canEditPostContent(
  post: Pick<Post, "status" | "publishResults">,
): boolean {
  return post.status !== "publishing" && !hasPublishedPostContent(post);
}
