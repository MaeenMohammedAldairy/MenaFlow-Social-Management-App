import {
  notifyPostQuotaDenial,
  notifyQuotaApproaching,
} from "../lib/subscriptions.ts";
import { and, eq } from "drizzle-orm";
import {
  db,
  menaMetaConnections,
  menaPostActivityEvents,
  posts,
} from "@workspace/db";
import {
  CreatePostBody,
  UpdatePostBody,
  UpdatePostParams,
} from "@workspace/api-zod";
import { randomUUID } from "node:crypto";
import { Router, type IRouter } from "express";
import { requireOwnerId } from "../lib/owner-access.ts";
import {
  requireWorkspace,
  requestWorkspaceId,
} from "../lib/workspace-context.ts";
import { recordOrEmpty as safeRecord } from "../lib/value-utils.ts";

import {
  instagramCaptionForPost,
  postReadinessMessage,
} from "../lib/post-readiness.ts";
import {
  hasPublishedChannel,
  isPostContentEditRequested,
  mergePostMetadata,
  pickClientPostMetadata,
} from "../lib/post-write-policy.ts";
import { parseScheduledAt } from "../lib/scheduling.ts";
import { postHistoryChanges } from "../lib/post-history.ts";

import { notifyPostsChanged } from "../lib/post-events.ts";
import { normalizeChannels } from "../lib/post-channels.ts";

import { type PostActivityEventType } from "../lib/post-activity.ts";

const router: IRouter = Router();
import {
  sendPostQuotaError,
  normalizePostMediaUrls,
  normalizeClientSettableStatus,
  postActivityEvents,
  workspaceMediaIds,
  postReadinessIssueForRow,
  responseForRow,
} from "./posts-domain.ts";
import { logger } from "../lib/logger.ts";

router.post("/posts", requireWorkspace, async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  const workspaceId = requestWorkspaceId(req);
  if (!ownerId) return;

  const payload = req.body ?? {};
  const parseResult = CreatePostBody.safeParse(payload);
  if (!parseResult.success) {
    res.status(400).json({ error: "البيانات المدخلة غير صالحة." });
    return;
  }

  const data = parseResult.data;
  if (data.channels.includes("whatsapp")) {
    res
      .status(400)
      .json({ error: "النشر المباشر متاح لفيسبوك وإنستغرام فقط." });
    return;
  }
  // Scheduling is live (§4.7): status "scheduled" requires a valid future
  // instant; anything else is a 422 with an actionable message, not a silent
  // downgrade to draft.
  let scheduledAt: Date | null = null;
  if (data.status === "scheduled") {
    scheduledAt = parseScheduledAt(data.scheduledAt);
    if (!scheduledAt) {
      res.status(422).json({
        error: "حدد موعدًا مستقبليًا صالحًا للمنشور المجدول.",
      });
      return;
    }
  }
  const postId =
    String(
      (payload as Record<string, unknown>).id ?? data.id ?? randomUUID(),
    ).trim() || randomUUID();

  try {
    const [existing] = await db
      .select({ ownerId: posts.ownerId })
      .from(posts)
      .where(and(eq(posts.id, postId), eq(posts.workspaceId, workspaceId)))
      .limit(1);
    if (existing && existing.ownerId !== ownerId) {
      res.status(409).json({ error: "معرّف المنشور مستخدم بالفعل." });
      return;
    }
    if (existing) {
      res.status(409).json({
        error: "معرّف المنشور محفوظ مسبقًا؛ استخدم مسار التعديل لتحديثه.",
      });
      return;
    }
    const mediaUrls = normalizePostMediaUrls(
      (payload as Record<string, unknown>).mediaUrls,
    );
    if (
      (await workspaceMediaIds(workspaceId, mediaUrls)).size !==
      mediaUrls.filter((id) => !/^https?:\/\//i.test(id)).length
    ) {
      res
        .status(422)
        .json({ error: "تحتوي الوسائط على ملفات غير متاحة في مساحة العمل." });
      return;
    }
    const postValues = {
      title: data.title ?? "",
      body: data.body ?? "",
      channels: normalizeChannels(data.channels),
      status: normalizeClientSettableStatus(data.status, "draft"),
      sourceType: "manual",
      sourceMessageId: null,
      sourceGroupJid: null,
      sourceMessageDate: null,
      sourceText: null,
      mediaUrls,
      metadata: pickClientPostMetadata(
        (payload as Record<string, unknown>).metadata,
      ),
      autoPublish: Boolean((payload as Record<string, unknown>).autoPublish),
      autoPublishChannels: normalizeChannels(
        (payload as Record<string, unknown>).autoPublishChannels,
      ),
      publishResults: {},
      scheduledAt,
      error: null,
      updatedAt: new Date(),
    };
    const [saved] = await db
      .insert(posts)
      .values({
        id: postId,
        ownerId,
        workspaceId,
        ...postValues,
        createdAt: new Date(),
      })
      .onConflictDoNothing()
      .returning();
    if (!saved) {
      res.status(409).json({ error: "تعذّر حفظ المنشور بسبب تعارض في المعرّف." });
      return;
    }
    const [metaConnection] = await db
      .select()
      .from(menaMetaConnections)
      .where(eq(menaMetaConnections.workspaceId, workspaceId))
      .limit(1);
    const eventTypes: PostActivityEventType[] = ["post_created"];
    if (saved.status === "review") eventTypes.push("post_submitted_for_review");
    if (saved.status === "scheduled") eventTypes.push("post_scheduled");
    const events = postActivityEvents(
      ownerId,
      workspaceId,
      {
        id: saved.id,
        title: saved.title,
        channels: normalizeChannels(saved.channels),
      },
      eventTypes,
      metaConnection,
    );
    if (events.length > 0)
      await db.insert(menaPostActivityEvents).values(events);
    notifyPostsChanged(ownerId);
    notifyPostsChanged(workspaceId);
    await notifyQuotaApproaching(workspaceId, "postsCreated");
    res
      .status(201)
      .json(
        await responseForRow(
          saved,
          workspaceId,
          undefined,
          undefined,
          req.get("host") ? `${req.protocol}://${req.get("host")}` : undefined,
        ),
      );
  } catch (error) {
    if (sendPostQuotaError(res, error)) {
      await notifyPostQuotaDenial(workspaceId);
      return;
    }
    logger.error({ error }, "Error creating post");
    res.status(500).json({ error: "تعذر حفظ المنشور في الخادم." });
  }
});

router.patch("/posts/:id", requireWorkspace, async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  const workspaceId = requestWorkspaceId(req);
  if (!ownerId) return;

  const paramResult = UpdatePostParams.safeParse(req.params);
  if (!paramResult.success) {
    res.status(400).json({ error: "معرّف المنشور غير صالح." });
    return;
  }

  const bodyResult = UpdatePostBody.safeParse(req.body);
  if (!bodyResult.success) {
    res.status(400).json({ error: "البيانات المدخلة غير صالحة." });
    return;
  }

  const postId = paramResult.data.id;
  const updates = bodyResult.data;
  const rawBody = req.body ?? {};
  if (updates.channels?.includes("whatsapp")) {
    res
      .status(400)
      .json({ error: "النشر المباشر متاح لفيسبوك وإنستغرام فقط." });
    return;
  }
  try {
    const [current] = await db
      .select()
      .from(posts)
      .where(and(eq(posts.id, postId), eq(posts.workspaceId, workspaceId)))
      .limit(1);
    if (!current) {
      res.status(404).json({ error: "المنشور غير موجود." });
      return;
    }
    const contentEditRequested = isPostContentEditRequested(rawBody);
    // While a post is being sent, nothing that can change what Meta receives
    // may be written. `metadata` is in that list because the engine reads
    // `metadata.instagramBody` as the Instagram caption at the moment it
    // processes that channel, so a metadata write mid-publish can change the
    // post that goes out.
    if (current.status === "publishing" && contentEditRequested) {
      res.status(409).json({
        error: "لا يمكن تعديل محتوى المنشور أثناء إرساله.",
        code: "POST_CONTENT_LOCKED",
      });
      return;
    }
    // Once any channel is live on Meta, editing the stored content would make
    // MenaFlow's record disagree with what followers see — and on a partial
    // publish (FB live, IG failed) a retry would send different text to IG.
    if (
      contentEditRequested &&
      hasPublishedChannel(current.status, current.publishResults)
    ) {
      res.status(409).json({
        error:
          "سبق نشر هذا المنشور على قناة واحدة على الأقل؛ لا يمكن تعديل نصه أو قنواته أو وسائطه. أنشئ منشوراً جديداً إذا أردت نشر نسخة معدّلة.",
        code: "PUBLISHED_CONTENT_IMMUTABLE",
      });
      return;
    }
    const updateValues: Record<string, unknown> = {
      updatedAt: new Date(),
    };
    if (updates.title !== undefined) updateValues.title = updates.title;
    if (updates.body !== undefined) updateValues.body = updates.body;
    if (updates.channels !== undefined)
      updateValues.channels = normalizeChannels(updates.channels);
    if (updates.status !== undefined) {
      const nextStatus = normalizeClientSettableStatus(
        updates.status,
        current.status,
        true,
      );
      if (nextStatus === "approved") {
        const readinessIssue = await postReadinessIssueForRow(workspaceId, {
          ...current,
          ...updates,
          // Readiness reads the post's content, not its due time. Keeping the
          // row's value here is what the row type asks for: `updates` carries
          // the wire's string, which is validated further down.
          scheduledAt: current.scheduledAt,
          mediaUrls: Array.isArray(rawBody.mediaUrls)
            ? normalizePostMediaUrls(rawBody.mediaUrls)
            : current.mediaUrls,
          metadata: mergePostMetadata({
            currentMetadata: safeRecord(current.metadata),
            rawClientMetadata: rawBody.metadata,
            bodyChanged: updates.body !== undefined,
          }),
        });
        if (readinessIssue) {
          res.status(422).json({
            error: postReadinessMessage(readinessIssue, {
              instagramCaptionLength: instagramCaptionForPost({
                title: updates.title ?? current.title,
                body: updates.body ?? current.body,
                sourceType: current.sourceType,
                instagramBody: safeRecord(
                  mergePostMetadata({
                    currentMetadata: safeRecord(current.metadata),
                    rawClientMetadata: rawBody.metadata,
                    bodyChanged: updates.body !== undefined,
                  }),
                ).instagramBody as string | undefined,
              }).length,
            }),
          });
          return;
        }
      }
      updateValues.status = nextStatus;
      if (
        nextStatus === "draft" ||
        nextStatus === "review" ||
        nextStatus === "approved"
      ) {
        updateValues.error = null;
      }
    }
    // An explicit scheduledAt wins over whatever the row carried; null clears
    // it. Validation is a future instant, same rule as the create path.
    if (updates.scheduledAt !== undefined) {
      if (updates.scheduledAt === null) {
        updateValues.scheduledAt = null;
      } else {
        const parsed = parseScheduledAt(updates.scheduledAt);
        if (!parsed) {
          res.status(422).json({
            error: "موعد الجدولة غير صالح؛ حدد وقتًا مستقبليًا.",
          });
          return;
        }
        updateValues.scheduledAt = parsed;
      }
    }
    const resultingStatus = String(updateValues.status ?? current.status);
    if (resultingStatus === "scheduled") {
      // updateValues is a loose record; both sources are Date | null.
      const due = (
        updateValues.scheduledAt !== undefined
          ? updateValues.scheduledAt
          : current.scheduledAt
      ) as Date | null;
      if (!due || due.getTime() <= Date.now()) {
        res.status(422).json({
          error: "حدد موعدًا مستقبليًا صالحًا للمنشور المجدول.",
        });
        return;
      }
      updateValues.scheduledAt = due;
    } else if (
      current.status === "scheduled" &&
      updateValues.scheduledAt === undefined
    ) {
      // Leaving "scheduled" clears the due time so a stale instant can never
      // re-trigger the worker if the post is scheduled again later.
      updateValues.scheduledAt = null;
    }
    const currentMetadata = safeRecord(current.metadata);
    if (Array.isArray(rawBody.mediaUrls)) {
      const mediaUrls = normalizePostMediaUrls(rawBody.mediaUrls);
      if (
        (await workspaceMediaIds(workspaceId, mediaUrls)).size !==
        mediaUrls.filter((id) => !/^https?:\/\//i.test(id)).length
      ) {
        res
          .status(422)
          .json({ error: "تحتوي الوسائط على ملفات غير متاحة في مساحة العمل." });
        return;
      }
      updateValues.mediaUrls = mediaUrls;
      if (
        current.sourceType === "whatsapp" &&
        Array.isArray(currentMetadata.sourceMedia)
      ) {
        const sourceMediaIds = currentMetadata.sourceMedia
          .filter((item): item is Record<string, unknown> =>
            Boolean(item && typeof item === "object"),
          )
          .map((item) => item.id)
          .filter((id): id is string => typeof id === "string");
        const selectedMediaIds = new Set(mediaUrls);
        updateValues.metadata = {
          ...currentMetadata,
          removedSourceMediaIds: sourceMediaIds.filter(
            (id) => !selectedMediaIds.has(id),
          ),
        };
      }
    }
    if (rawBody.metadata !== undefined || updates.body !== undefined) {
      updateValues.metadata = mergePostMetadata({
        currentMetadata: safeRecord(updateValues.metadata ?? currentMetadata),
        rawClientMetadata: rawBody.metadata,
        bodyChanged: updates.body !== undefined,
      });
    }
    if (rawBody.autoPublish !== undefined)
      updateValues.autoPublish = Boolean(rawBody.autoPublish);
    if (Array.isArray(rawBody.autoPublishChannels))
      updateValues.autoPublishChannels = normalizeChannels(
        rawBody.autoPublishChannels,
      );

    const [updated] = await db
      .update(posts)
      .set(updateValues)
      .where(and(eq(posts.id, postId), eq(posts.workspaceId, workspaceId)))
      .returning();

    if (!updated) {
      res.status(404).json({ error: "المنشور غير موجود." });
      return;
    }

    const eventTypes: PostActivityEventType[] = [];
    const historyChanges = postHistoryChanges(current, updated);
    const contentChanged =
      historyChanges.some(
        (change) =>
          change.field === "title" ||
          change.field === "body" ||
          change.field === "channels" ||
          change.field === "media" ||
          change.field === "scheduledAt",
      ) || rawBody.metadata !== undefined;
    if (contentChanged) eventTypes.push("post_edited");
    let nextStatus: string | null = null;
    if (updates.status !== undefined && updates.status !== current.status) {
      nextStatus = normalizeClientSettableStatus(
        updates.status,
        current.status,
        true,
      );
      if (nextStatus === "review") eventTypes.push("post_submitted_for_review");
      if (nextStatus === "approved") eventTypes.push("post_approved");
      if (nextStatus === "scheduled") eventTypes.push("post_scheduled");
      if (current.status === "review" && nextStatus === "published") {
        eventTypes.push("post_approved");
      }
    }
    const scheduleChanged = historyChanges.some(
      (change) => change.field === "scheduledAt",
    );
    if (
      updated.status === "scheduled" &&
      scheduleChanged &&
      !eventTypes.includes("post_scheduled")
    ) {
      eventTypes.push("post_scheduled");
    }
    if (eventTypes.length > 0) {
      const [metaConnection] = await db
        .select()
        .from(menaMetaConnections)
        .where(eq(menaMetaConnections.workspaceId, workspaceId))
        .limit(1);
      const events = postActivityEvents(
        ownerId,
        workspaceId,
        {
          id: updated.id,
          title: updated.title,
          channels: normalizeChannels(updated.channels),
        },
        eventTypes,
        metaConnection,
        { changes: historyChanges },
        updated.updatedAt instanceof Date ? updated.updatedAt : new Date(),
      );
      if (events.length > 0)
        await db.insert(menaPostActivityEvents).values(events);
    }

    // Approving a post no longer publishes it here. When the workspace's
    // auto-publish setting is on, the approved-posts worker claims it within a
    // few seconds and the app hears about the result on the post-change stream;
    // the approval itself answers immediately. Publishing inside this request
    // meant one Meta round-trip per approved post in the workspace before the
    // merchant got a response, and a request that died mid-way left posts
    // claimed in `publishing` with nobody to reconcile them.
    notifyPostsChanged(ownerId);
    notifyPostsChanged(workspaceId);
    res.json(
      await responseForRow(
        updated,
        workspaceId,
        undefined,
        undefined,
        req.get("host") ? `${req.protocol}://${req.get("host")}` : undefined,
      ),
    );
  } catch (error) {
    logger.error({ error }, "Error updating post");
    res.status(500).json({ error: "تعذر تحديث المنشور." });
  }
});

export default router;
