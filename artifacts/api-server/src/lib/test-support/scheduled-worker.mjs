import { mock } from "node:test";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "@workspace/db/schema";
import { pgConnectionOptions } from "./pg-test-harness.mjs";

const [, , namespace, phase] = process.argv;
if (!/^journey_[a-f0-9]{32}$/.test(namespace))
  throw Error("Invalid test schema");
const pool = new pg.Pool(
  pgConnectionOptions({ options: `-c search_path=${namespace}` }),
);
mock.module("@workspace/db", {
  namedExports: { ...schema, db: drizzle(pool), pool },
});
mock.module("../logger.ts", {
  namedExports: { logger: { info() {}, warn() {}, error() {} } },
});
mock.module("../post-events.ts", { namedExports: { notifyPostsChanged() {} } });
mock.module("../post-publish-notification.ts", {
  namedExports: { async notifyPostPublishFailure() {} },
});
mock.module("../../routes/posts-domain.ts", {
  namedExports: { postReadinessIssueForRow: () => null },
});
mock.module("../meta-publishing.ts", {
  namedExports: {
    async publishPostToMeta(post, channels, persist) {
      if (phase === "interrupt" && post.id === "interrupted") {
        await persist("facebook", { status: "published", id: "remote-1" });
        await persist("instagram", {
          status: "publishing",
          attemptedAt: "2026-01-01T00:00:00Z",
        });
        // Exit without unwinding publishClaimedPost or running the worker's finally.
        process.exit(73);
      }
      if (phase !== "resume" || post.id !== "waiting") process.exit(74);
      return { facebook: { status: "published", id: "remote-2" } };
    },
  },
});
const { processScheduledPostsQueue } = await import("../scheduled-posts.ts");
const { recoverStalePublishingPosts } =
  await import("../post-publish-recovery.ts");
try {
  if (phase === "resume") {
    await recoverStalePublishingPosts();
    if ((await processScheduledPostsQueue()).processed !== 1)
      throw Error("Missing waiting post");
    const now = new Date(Date.now() + 2 * 3600000);
    await recoverStalePublishingPosts({ now });
    await recoverStalePublishingPosts({ now });
  }
  if ((await processScheduledPostsQueue()).processed !== 0)
    throw Error("Unexpected scheduled post");
} finally {
  await pool.end();
}
