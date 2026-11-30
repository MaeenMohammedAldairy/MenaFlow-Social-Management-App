import { and, eq } from "drizzle-orm";
import { db, posts } from "@workspace/db";
import { DeletePostParams } from "@workspace/api-zod";

import { Router, type IRouter } from "express";
import { requireOwnerId } from "../lib/owner-access";
import { requireWorkspace, requestWorkspaceId } from "../lib/workspace-context";

import { notifyPostsChanged } from "../lib/post-events";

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
    const deleted = await db
      .delete(posts)
      .where(and(eq(posts.id, postId), eq(posts.workspaceId, workspaceId)))
      .returning();

    if (!deleted || deleted.length === 0) {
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
