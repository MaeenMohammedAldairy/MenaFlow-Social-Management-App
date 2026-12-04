import { and, eq, ne } from "drizzle-orm";
import { db, posts } from "@workspace/db";
import { DeletePostParams } from "@workspace/api-zod";

import { Router, type IRouter } from "express";
import { requireOwnerId } from "../lib/owner-access.ts";
import { requireWorkspace, requestWorkspaceId } from "../lib/workspace-context.ts";

import { notifyPostsChanged } from "../lib/post-events.ts";

const router: IRouter = Router();
import { logger } from "../lib/logger.ts";

router.delete("/posts/:id", requireWorkspace, async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  const workspaceId = requestWorkspaceId(req);
  if (!ownerId) return;

  const paramResult = DeletePostParams.safeParse(req.params);
  if (!paramResult.success) {
    res.status(400).json({ error: "معرّف المنشور غير صالح." });
    return;
  }

  const postId = paramResult.data.id;

  try {
    // A post being published is not deletable. The engine writes each channel
    // result onto the row as it goes and logs an activity event per attempt
    // (BR-10); deleting the row mid-publish takes that record with it
    // (`mena_post_activity_events.post_id` cascades) and leaves a post that may
    // be live on Meta with nothing in the workspace to show for it. The delete
    // is conditional rather than a read-then-delete so two requests cannot race
    // one of them past the check.
    const deleted = await db
      .delete(posts)
      .where(
        and(
          eq(posts.id, postId),
          eq(posts.workspaceId, workspaceId),
          ne(posts.status, "publishing"),
        ),
      )
      .returning();

    if (!deleted || deleted.length === 0) {
      const [existing] = await db
        .select({ status: posts.status })
        .from(posts)
        .where(and(eq(posts.id, postId), eq(posts.workspaceId, workspaceId)))
        .limit(1);
      if (existing?.status === "publishing") {
        res.status(409).json({
          error:
            "لا يمكن حذف المنشور أثناء إرساله؛ انتظر اكتمال النشر ثم أعد المحاولة.",
        });
        return;
      }
      res.status(404).json({ error: "المنشور غير موجود." });
      return;
    }

    notifyPostsChanged(ownerId);
    notifyPostsChanged(workspaceId);
    res.json({ success: true });
  } catch (error) {
    logger.error({ error }, "Error deleting post");
    res.status(500).json({ error: "تعذر حذف المنشور." });
  }
});

export default router;
