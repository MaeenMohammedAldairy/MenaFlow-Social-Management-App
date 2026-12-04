import { eq } from "drizzle-orm";
import { db, menaContentSettings, menaMetaConnections } from "@workspace/db";

import { Router, type IRouter } from "express";
import { requireOwnerId } from "../lib/owner-access";
import { requireWorkspace, requestWorkspaceId } from "../lib/workspace-context";

import { unconnectedMetaChannels } from "../lib/meta-channel-routing";
import { normalizeChannels } from "../lib/post-channels";

const router: IRouter = Router();
import { logger } from "../lib/logger.ts";

router.get(
  "/posts/auto-publish-settings",
  requireWorkspace,
  async (req, res) => {
    const ownerId = requireOwnerId(req, res);
    const workspaceId = requestWorkspaceId(req);
    if (!ownerId) return;
    try {
      const [settings] = await db
        .select()
        .from(menaContentSettings)
        .where(eq(menaContentSettings.workspaceId, workspaceId))
        .limit(1);
      res.json({
        enabled: Boolean(settings?.autoPublishEnabled),
        channels: settings
          ? normalizeChannels(settings.autoPublishChannels)
          : [],
        enabledAt: settings?.enabledAt
          ? settings.enabledAt.toISOString()
          : null,
      });
    } catch (error) {
      logger.error({ error }, "Error loading auto-publish settings");
      res.status(500).json({ error: "تعذر تحميل إعدادات النشر التلقائي." });
    }
  },
);

router.put(
  "/posts/auto-publish-settings",
  requireWorkspace,
  async (req, res) => {
    const ownerId = requireOwnerId(req, res);
    const workspaceId = requestWorkspaceId(req);
    if (!ownerId) return;
    const enabled = req.body?.enabled;
    const requestedChannels = normalizeChannels(req.body?.channels);
    const channels = requestedChannels.filter(
      (channel): channel is "facebook" | "instagram" =>
        channel === "facebook" || channel === "instagram",
    );
    if (
      typeof enabled !== "boolean" ||
      channels.length !== requestedChannels.length ||
      (enabled && channels.length === 0)
    ) {
      res
        .status(400)
        .json({ error: "اختر منصة واحدة على الأقل لتفعيل النشر التلقائي." });
      return;
    }
    try {
      const [metaConnection] = await db
        .select({
          pageId: menaMetaConnections.pageId,
          instagramUserId: menaMetaConnections.instagramUserId,
        })
        .from(menaMetaConnections)
        .where(eq(menaMetaConnections.workspaceId, workspaceId))
        .limit(1);
      const unconnectedChannels = enabled
        ? unconnectedMetaChannels(channels, metaConnection)
        : [];
      if (unconnectedChannels.length > 0) {
        res.status(400).json({
          error: `اربط ${unconnectedChannels.map((channel) => (channel === "facebook" ? "فيسبوك" : "إنستغرام")).join(" و")} قبل تفعيل النشر التلقائي عليها.`,
        });
        return;
      }
      const [current] = await db
        .select()
        .from(menaContentSettings)
        .where(eq(menaContentSettings.workspaceId, workspaceId))
        .limit(1);
      const enabledAt = enabled
        ? current?.autoPublishEnabled
          ? current.enabledAt
          : new Date()
        : null;
      const [saved] = await db
        .insert(menaContentSettings)
        .values({
          ownerId,
          workspaceId,
          autoPublishEnabled: enabled,
          autoPublishChannels: channels,
          enabledAt,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: menaContentSettings.workspaceId,
          setWhere: eq(menaContentSettings.workspaceId, workspaceId),
          set: {
            autoPublishEnabled: enabled,
            autoPublishChannels: channels,
            enabledAt,
            updatedAt: new Date(),
          },
        })
        .returning();
      // Turning the setting on does not publish anything here. The
      // approved-posts worker picks up whatever is waiting in `approved`, so
      // the save returns as soon as the setting is stored instead of holding
      // the request open for one Meta round-trip per approved post.
      res.json({
        enabled: saved.autoPublishEnabled,
        channels: normalizeChannels(saved.autoPublishChannels),
        enabledAt: saved.enabledAt?.toISOString() ?? null,
      });
    } catch (error) {
      logger.error({ error }, "Error saving auto-publish settings");
      res.status(500).json({ error: "تعذر حفظ إعدادات النشر التلقائي." });
    }
  },
);

export default router;
