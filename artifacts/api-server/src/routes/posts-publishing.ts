import { saveFacebookVerification } from "../lib/product-publication-verification.ts";
import { and, eq, inArray } from "drizzle-orm";
import {
  db,
  menaMetaConnections,
  menaPostActivityEvents,
  posts,
} from "@workspace/db";
import { UpdatePostParams } from "@workspace/api-zod";

import { Router, type IRouter } from "express";
import { requireOwnerId } from "../lib/owner-access.ts";
import { requireWorkspace, requestWorkspaceId } from "../lib/workspace-context.ts";
import { recordOrEmpty as safeRecord } from "../lib/value-utils.ts";
import { verifyFacebookPublishStatus } from "../lib/meta-publishing.ts";

import { canVerifyFacebookOutcome, parsePublishRequestBody } from "../lib/publish-retry.ts";
import { postReadinessMessage } from "../lib/post-readiness.ts";

import { notifyPostsChanged } from "../lib/post-events.ts";
import {
  markPostPublishFailed,
  publishClaimedPost,
  summarizePublishResults,
} from "../lib/post-publish.ts";
import {
  normalizeChannels,
  publishableChannels,
} from "../lib/post-channels.ts";
import { STALE_PUBLISHING_AFTER_MS } from "../lib/post-publish-recovery.ts";
import { logger } from "../lib/logger.ts";

import { makePostActivityEvent } from "../lib/post-activity.ts";
import { capturePostHogEvent, MenaFlowEvent } from "../lib/posthog.ts";

const router: IRouter = Router();
import { postReadinessIssueForRow, responseForRow } from "./posts-domain.ts";
import {
  canManuallyPublishStatus,
  MANUAL_PUBLISH_STATUSES,
} from "../lib/post-write-policy.ts";
import { instagramCaptionForPost } from "../lib/post-readiness.ts";

router.post(
  "/posts/:id/verify-facebook",
  requireWorkspace,
  async (req, res) => {
    const ownerId = requireOwnerId(req, res);
    const workspaceId = requestWorkspaceId(req);
    if (!ownerId) return;

    const paramResult = UpdatePostParams.safeParse(req.params);
    if (!paramResult.success) {
      res.status(400).json({ error: "معرّف المنشور غير صالح." });
      return;
    }

    try {
      const [row] = await db
        .select()
        .from(posts)
        .where(
          and(
            eq(posts.id, paramResult.data.id),
            eq(posts.workspaceId, workspaceId),
          ),
        )
        .limit(1);
      if (!row) {
        res.status(404).json({ error: "المنشور غير موجود." });
        return;
      }

      const currentResults = safeRecord(row.publishResults);
      const facebookResult = safeRecord(currentResults.facebook);
      if (!canVerifyFacebookOutcome(row.status, facebookResult.status)) {
        res
          .status(409)
          .json({ error: "لا توجد نتيجة نشر غير مؤكدة لفيسبوك للتحقق منها." });
        return;
      }

      const verification = await verifyFacebookPublishStatus(row, workspaceId);
      let updated = row;
      if (verification.status === "found") {
        const publishResults: Record<string, unknown> = {
          ...currentResults,
          facebook: verification.result,
        };
        const channels = normalizeChannels(row.channels);
        const summary = summarizePublishResults(channels, publishResults);
        // A post that carries no channel at all is not published by default.
        const fullyPublished = channels.length > 0 && summary.fullyPublished;
        const error = summary.error;
        const saved = await saveFacebookVerification({
          postId: row.id, workspaceId, previousUpdatedAt: row.updatedAt,
          publishResults, postStatus: fullyPublished ? "published" : "failed",
          postError: error, verification: "found", permalink: verification.result.url ?? null,
        });
        if (!saved) {
          res.status(409).json({ error: "تغيّرت حالة المنشور أثناء التحقق؛ حدّث الصفحة وحاول مجدداً." });
          return;
        }
        updated = saved;
        if (verification.result.status === "published") {
          try {
            const [metaConnection] = await db
              .select({ pageId: menaMetaConnections.pageId })
              .from(menaMetaConnections)
              .where(eq(menaMetaConnections.workspaceId, workspaceId))
              .limit(1);
            if (metaConnection) {
              await db.insert(menaPostActivityEvents).values(
                makePostActivityEvent({
                  ownerId,
                  workspaceId,
                  postId: row.id,
                  accountId: metaConnection.pageId,
                  channel: "facebook",
                  eventType: "publish_verified",
                  actorId: ownerId,
                  details: {
                    status: "published",
                    externalPostId: verification.result.postId,
                    url: verification.result.url,
                  },
                }),
              );
            }
          } catch (error) {
            logger.warn({ error, postId: row.id, workspaceId }, "Could not record Facebook verification activity");
          }
        }
      } else if (verification.status === "not-found") {
        const channels = normalizeChannels(row.channels);
        const publishResults: Record<string, unknown> = {
          ...currentResults,
          facebook: {
            ...facebookResult,
            status: "failed",
            reason: "FACEBOOK_POST_NOT_FOUND_AFTER_VERIFICATION",
          },
        };
        const error = summarizePublishResults(channels, publishResults).error;
        const saved = await saveFacebookVerification({
          postId: row.id, workspaceId, previousUpdatedAt: row.updatedAt,
          publishResults, postStatus: "failed", postError: error,
          verification: "not-found", permalink: null,
        });
        if (!saved) {
          res.status(409).json({ error: "تغيّرت حالة المنشور أثناء التحقق؛ حدّث الصفحة وحاول مجدداً." });
          return;
        }
        updated = saved;

      }

      if (verification.status !== "unavailable") notifyPostsChanged(ownerId);
      res.json({
        status: verification.status,
        reason:
          verification.status === "unavailable"
            ? (verification.reason ?? "FACEBOOK_RESULT_CANNOT_BE_VERIFIED")
            : verification.status === "not-found"
              ? "FACEBOOK_POST_NOT_FOUND_AFTER_VERIFICATION"
              : null,
        post: await responseForRow(
          updated,
          workspaceId,
          undefined,
          undefined,
          req.get("host") ? `${req.protocol}://${req.get("host")}` : undefined,
        ),
      });
    } catch (error) {
      logger.error(
        {
          errorName: error instanceof Error ? error.name : "UnknownError",
          errorMessage:
            error instanceof Error
              ? error.message
              : "FACEBOOK_STATUS_CHECK_FAILED",
        },
        "Facebook publish status check failed",
      );
      res.status(502).json({
        error:
          error instanceof Error
            ? error.message
            : "FACEBOOK_STATUS_CHECK_FAILED",
      });
    }
  },
);

router.post("/posts/:id/publish", requireWorkspace, async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  const workspaceId = requestWorkspaceId(req);
  if (!ownerId) return;

  const publishRequest = parsePublishRequestBody(req.body);
  if (!publishRequest) {
    res.status(400).json({ error: "بيانات طلب النشر غير صالحة." });
    return;
  }

  const paramResult = UpdatePostParams.safeParse(req.params);
  if (!paramResult.success) {
    res.status(400).json({ error: "معرّف المنشور غير صالح." });
    return;
  }

  try {
    const [row] = await db
      .select()
      .from(posts)
      .where(
        and(
          eq(posts.id, paramResult.data.id),
          eq(posts.workspaceId, workspaceId),
        ),
      )
      .limit(1);

    if (!row) {
      res.status(404).json({ error: "المنشور غير موجود." });
      return;
    }

    if (!canManuallyPublishStatus(row.status)) {
      if (row.status === "draft" || row.status === "review") {
        res.status(409).json({
          error: "اعتمد المنشور قبل نشره حتى يمر بفحص الجاهزية والمراجعة.",
          code: "POST_NOT_APPROVED",
        });
        return;
      }
    }

    const selectedChannels = normalizeChannels(
      publishRequest.channels ?? row.channels,
    );
    if (
      selectedChannels.some(
        (channel) => channel !== "facebook" && channel !== "instagram",
      )
    ) {
      res.status(400).json({ error: "النشر متاح لفيسبوك وإنستغرام فقط." });
      return;
    }
    // The guard above leaves exactly the channels Meta publishes to.
    const channels = publishableChannels(selectedChannels);
    const retryUncertain = publishRequest.retryUncertain;
    logger.info(
      {
        requestId: req.id,
        retryUncertain,
        channels,
      },
      "Post publish request received",
    );
    if (channels.length === 0) {
      res.status(400).json({ error: "اختر فيسبوك أو إنستغرام قبل النشر." });
      return;
    }
    const targetChannels = normalizeChannels([
      ...normalizeChannels(row.channels).filter(
        (channel) => channel === "facebook" || channel === "instagram",
      ),
      ...channels,
    ]);
    const currentResults = safeRecord(row.publishResults);
    const alreadyPublished = channels.filter(
      (channel) => safeRecord(currentResults[channel]).status === "published",
    );
    if (alreadyPublished.length > 0) {
      const channelNames = alreadyPublished
        .map((channel) => channel === "facebook" ? "فيسبوك" : "إنستغرام")
        .join(" و");
      res.status(409).json({
        error: `سبق نشر المنشور بنجاح على ${channelNames}. أزل هذه القناة من المحاولة لتجنب التكرار.`,
      });
      return;
    }
    const readinessIssue = await postReadinessIssueForRow(workspaceId, row);
    if (readinessIssue) {
      const metadata = safeRecord(row.metadata);
      res.status(422).json({
        error: postReadinessMessage(readinessIssue, {
          instagramCaptionLength: instagramCaptionForPost({
            title: row.title,
            body: row.body,
            sourceType: row.sourceType,
            instagramBody: typeof metadata.instagramBody === "string" ? metadata.instagramBody : undefined,
          }).length,
        }),
      });
      return;
    }
    if (row.status === "publishing" || row.status === "published") {
      // A row left in `publishing` by a process that died is not "being sent";
      // it is waiting for the recovery worker, and saying otherwise left the
      // merchant with a spinner they could do nothing about.
      const abandoned =
        row.status === "publishing" &&
        row.updatedAt.getTime() <= Date.now() - STALE_PUBLISHING_AFTER_MS;
      res.status(409).json({
        error: abandoned
          ? "توقفت محاولة نشر سابقة لهذا المنشور قبل اكتمالها؛ لا يمكن إعادة الإرسال قبل أن يراجع النظام نتيجتها."
          : "المنشور قيد الإرسال أو سبق نشره؛ لا يمكن إعادة إرساله.",
      });
      return;
    }

    const [claimed] = await db
      .update(posts)
      .set({
        channels: targetChannels,
        status: "publishing",
        error: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(posts.id, row.id),
          eq(posts.workspaceId, workspaceId),
          inArray(posts.status, [...MANUAL_PUBLISH_STATUSES]),
        ),
      )
      .returning();
    if (!claimed) {
      res
        .status(409)
        .json({ error: "هناك محاولة نشر أخرى جارية لهذا المنشور." });
      return;
    }

    // Sending it and recording the outcome is the same for every publish path.
    // A manual publish counts every channel the post carries, so a post that is
    // already on Instagram is only `published` once Facebook is published too.
    const outcome = await publishClaimedPost({
      post: claimed,
      channels,
      resultChannels: targetChannels,
      workspaceId,
      retryUncertain,
      finalChannels: targetChannels,
      thrownMessage: (error) => {
        const rawMessage = error instanceof Error ? error.message : "";
        return /[\u0600-\u06FF]/.test(rawMessage)
          ? rawMessage
          : "تعذّر نشر المنشور على القنوات المحددة. تحقق من حالة الاتصال ثم أعد المحاولة.";
      },
    });
    if (outcome.thrown) {
      logger.error(
        { error: outcome.thrown, postId: claimed.id },
        "Error publishing claimed post",
      );
      notifyPostsChanged(ownerId);
      notifyPostsChanged(workspaceId);
      res.status(400).json({
        error: outcome.error,
        results: outcome.publishResults,
      });
      return;
    }

    logger.info(
      {
        requestId: req.id,
        retryUncertain,
        channelStatuses: Object.fromEntries(
          Object.entries(outcome.publishResults).map(([channel, result]) => [
            channel,
            safeRecord(result).status,
          ]),
        ),
      },
      "Post publish request completed",
    );
    notifyPostsChanged(ownerId);
    notifyPostsChanged(workspaceId);
    if (!outcome.row) {
      // The post was deleted or moved while Meta was answering. The attempt is
      // over and its results are in hand, but there is no row to return.
      res.status(409).json({
        error: "تغيّرت حالة المنشور أثناء النشر؛ حدّث الصفحة للتحقق من النتيجة.",
        results: outcome.publishResults,
      });
      return;
    }
    // PostHog funnel event (opt-in, fire-and-forget, never blocks the reply).
    void capturePostHogEvent(MenaFlowEvent.POST_PUBLISH_COMPLETED, ownerId, {
      workspace_id: workspaceId,
      channel_count: channels.length,
      channels: channels.join(","),
      success: outcome.status === "published",
    });
    res.json({
      success: outcome.status === "published",
      results: outcome.publishResults,
      post: await responseForRow(
        outcome.row,
        workspaceId,
        undefined,
        undefined,
        req.get("host") ? `${req.protocol}://${req.get("host")}` : undefined,
      ),
    });
  } catch (error) {
    logger.error({ error }, "Error publishing post");
    const rawMessage = error instanceof Error ? error.message : "";
    const isUserMessage = /[\u0600-\u06FF]/.test(rawMessage);
    const clientMessage = isUserMessage
      ? rawMessage
      : "تعذّر إتمام عملية النشر حاليًا. أعد المحاولة بعد قليل.";
    try {
      await markPostPublishFailed({
        postId: paramResult.data.id,
        workspaceId,
        message: clientMessage,
      });
    } catch (markError) {
      logger.error({ error: markError, postId: paramResult.data.id }, "Failed to mark post publish failure");
    }
    notifyPostsChanged(ownerId);
    notifyPostsChanged(workspaceId);
    res.status(isUserMessage ? 400 : 500).json({ error: clientMessage });
  }
});

export default router;
