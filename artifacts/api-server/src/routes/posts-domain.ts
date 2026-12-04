import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import {
  db,
  menaMetaConnections,
  menaWhatsAppMessageMedia,
  menaWhatsAppMessages,
  posts,
} from "@workspace/db";

import { recordOrEmpty as safeRecord } from "../lib/value-utils.ts";
import { subscriptionDenial } from "../lib/subscription-denial.ts";
import { publishClaimedPost } from "../lib/post-publish.ts";
import {
  signedProductMediaUrl,
  signedWhatsAppMediaUrl,
} from "../lib/public-media-url.ts";
import {
  productMediaIdFromUrl,
  productMediaInfo,
} from "../lib/product-utils.ts";

import {
  postReadinessIssue,
  postReadinessMessage,
} from "../lib/post-readiness.ts";

import { notifyPostsChanged } from "../lib/post-events.ts";

import {
  makePostActivityEvent,
  type PostActivityEventType,
} from "../lib/post-activity.ts";

type InitialReviewPublishSummary = {
  processed: number;
  published: number;
  failed: number;
};

export function sendPostQuotaError(
  res: import("express").Response,
  error: unknown,
  quota?: { used: number; limit: number },
): boolean {
  const message = error instanceof Error ? error.message : "";
  if (!message.includes("SUBSCRIPTION_LIMIT_REACHED:posts")) return false;
  const denial = subscriptionDenial("postsCreated", quota);
  res.status(denial.status).json(denial.body);
  return true;
}

export function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter(Boolean)
    .filter((item, index, arr) => arr.indexOf(item) === index);
}

export function normalizePostMediaUrls(value: unknown): string[] {
  return normalizeStringArray(value).map((item) => {
    const productMediaId = productMediaIdFromUrl(item);
    if (productMediaId) return productMediaId;
    try {
      const mediaUrl = new URL(item);
      const match = mediaUrl.pathname.match(
        /^\/api\/social\/whatsapp\/public-media\/([^/]+)$/,
      );
      return match ? decodeURIComponent(match[1]) : item;
    } catch {
      return item;
    }
  });
}

export async function publishApprovedPosts(
  ownerId: string,
  workspaceId: string,
  channels: Array<"facebook" | "instagram">,
): Promise<InitialReviewPublishSummary> {
  const summary: InitialReviewPublishSummary = {
    processed: 0,
    published: 0,
    failed: 0,
  };

  while (true) {
    const candidates = await db
      .select({ id: posts.id })
      .from(posts)
      .where(
        and(eq(posts.workspaceId, workspaceId), eq(posts.status, "approved")),
      )
      .orderBy(asc(posts.createdAt), asc(posts.id))
      .limit(25);
    if (candidates.length === 0) break;

    for (const candidate of candidates) {
      const [post] = await db
        .select()
        .from(posts)
        .where(
          and(
            eq(posts.id, candidate.id),
            eq(posts.workspaceId, workspaceId),
            eq(posts.status, "approved"),
          ),
        )
        .limit(1);
      if (!post) continue;
      const readinessIssue = await postReadinessIssueForRow(workspaceId, post);
      if (readinessIssue) {
        // The reason the merchant reads, the same text the scheduled worker
        // writes and the manual route answers with.
        await db
          .update(posts)
          .set({
            status: "review",
            error: postReadinessMessage(readinessIssue),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(posts.id, candidate.id),
              eq(posts.workspaceId, workspaceId),
              eq(posts.status, "approved"),
            ),
          );
        summary.processed += 1;
        summary.failed += 1;
        continue;
      }
      const [claimed] = await db
        .update(posts)
        .set({
          status: "publishing",
          channels,
          autoPublish: true,
          autoPublishChannels: channels,
          error: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(posts.id, candidate.id),
            eq(posts.workspaceId, workspaceId),
            eq(posts.status, "approved"),
          ),
        )
        .returning();
      if (!claimed) continue;

      summary.processed += 1;
      // Sending it and recording the outcome is the same for every publish
      // path; an engine error comes back as `thrown`, already on the row.
      const outcome = await publishClaimedPost({
        post: claimed,
        channels,
        workspaceId,
        autoPublish: true,
      });
      if (outcome.status === "published") summary.published += 1;
      else summary.failed += 1;
    }
  }

  if (summary.processed > 0) {
    notifyPostsChanged(ownerId);
    notifyPostsChanged(workspaceId);
  }
  return summary;
}

export function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  return null;
}

export function normalizeStatus(value: unknown): string {
  return typeof value === "string" &&
    [
      "draft",
      "review",
      "approved",
      "scheduled",
      "publishing",
      "published",
      "failed",
    ].includes(value)
    ? value
    : "draft";
}

export function normalizeClientSettableStatus(
  value: unknown,
  fallback = "draft",
  allowApproved = false,
): string {
  if (fallback === "published" || fallback === "publishing") return fallback;
  if (value === "review" || value === "scheduled") return value;
  if (value === "approved" && allowApproved) return value;
  if (value === "draft") return "draft";
  return fallback;
}

export function postActivityEvents(
  ownerId: string,
  workspaceId: string,
  post: { id: string; title: string; channels: string[] },
  eventTypes: PostActivityEventType[],
  metaConnection: typeof menaMetaConnections.$inferSelect | undefined,
) {
  return post.channels.flatMap((channel) => {
    if (channel !== "facebook" && channel !== "instagram") return [];
    const accountId =
      channel === "facebook"
        ? (metaConnection?.pageId ?? null)
        : (metaConnection?.instagramUserId ?? null);
    return eventTypes.map((eventType) =>
      makePostActivityEvent({
        ownerId,
        workspaceId,
        postId: post.id,
        accountId,
        channel,
        eventType,
        actorId: ownerId,
        details: { title: post.title },
      }),
    );
  });
}

export async function workspaceMediaIds(
  workspaceId: string,
  mediaIds: string[],
): Promise<Set<string>> {
  const localIds = [
    ...new Set(mediaIds.filter((id) => !/^https?:\/\//i.test(id))),
  ];
  if (localIds.length === 0) return new Set();
  const authorizedIds = new Set(
    localIds.filter((id) => productMediaInfo(id, workspaceId) !== null),
  );
  const whatsappMediaIds = localIds.filter((id) => !authorizedIds.has(id));
  for (let offset = 0; offset < whatsappMediaIds.length; offset += 1000) {
    const rows = await db
      .select({ id: menaWhatsAppMessageMedia.id })
      .from(menaWhatsAppMessageMedia)
      .innerJoin(
        menaWhatsAppMessages,
        and(
          eq(menaWhatsAppMessages.id, menaWhatsAppMessageMedia.messageId),
          eq(menaWhatsAppMessages.workspaceId, workspaceId),
          eq(
            menaWhatsAppMessages.instanceName,
            menaWhatsAppMessageMedia.instanceName,
          ),
          or(
            eq(menaWhatsAppMessages.groupId, menaWhatsAppMessageMedia.groupId),
            and(
              isNull(menaWhatsAppMessages.groupId),
              isNull(menaWhatsAppMessageMedia.groupId),
              eq(
                menaWhatsAppMessages.groupJid,
                menaWhatsAppMessageMedia.groupJid,
              ),
            ),
          ),
        ),
      )
      .where(
        and(
          eq(menaWhatsAppMessageMedia.workspaceId, workspaceId),
          eq(menaWhatsAppMessageMedia.downloadStatus, "stored"),
          inArray(
            menaWhatsAppMessageMedia.id,
            whatsappMediaIds.slice(offset, offset + 1000),
          ),
        ),
      );
    for (const row of rows) authorizedIds.add(row.id);
  }
  return authorizedIds;
}

export async function postReadinessIssueForRow(
  workspaceId: string,
  post: typeof posts.$inferSelect,
) {
  const mediaUrls = normalizePostMediaUrls(post.mediaUrls);
  const localMediaIds = mediaUrls.filter(
    (mediaUrl) => !/^https?:\/\//i.test(mediaUrl),
  );
  const availableMediaIds = await workspaceMediaIds(workspaceId, localMediaIds);
  const metadata = safeRecord(post.metadata);
  return postReadinessIssue({
    title: post.title,
    body: post.body,
    sourceType: post.sourceType,
    mediaUrls,
    availableMediaIds,
    sourceMediaComplete:
      typeof metadata.sourceMediaComplete === "boolean"
        ? metadata.sourceMediaComplete
        : undefined,
    expectedMediaCount:
      typeof metadata.sourceExpectedMediaCount === "number"
        ? metadata.sourceExpectedMediaCount
        : undefined,
    removedSourceMediaIds: Array.isArray(metadata.removedSourceMediaIds)
      ? metadata.removedSourceMediaIds.filter(
          (id): id is string => typeof id === "string",
        )
      : [],
  });
}

export async function responseForRow(
  row: typeof posts.$inferSelect,
  workspaceId: string,
  groupName?: string,
  authorizedMediaIds?: Set<string>,
  requestOrigin?: string,
) {
  const metadata = safeRecord(row.metadata);
  const mediaIds = normalizePostMediaUrls(row.mediaUrls);
  const authorizedIds =
    authorizedMediaIds ?? (await workspaceMediaIds(workspaceId, mediaIds));
  const mediaEntries = mediaIds
    .map((value, index) => {
      if (/^https?:\/\//i.test(value)) return { url: value, previewUrl: value };
      if (!authorizedIds.has(value)) return null;
      try {
        const isProductMedia = productMediaInfo(value, workspaceId) !== null;
        const url = isProductMedia
          ? signedProductMediaUrl(value, "original", requestOrigin)
          : signedWhatsAppMediaUrl(value, true, "original", requestOrigin);
        if (!url) return null;
        const thumbnailUrl = isProductMedia
          ? signedProductMediaUrl(value, "thumbnail", requestOrigin)
          : signedWhatsAppMediaUrl(value, true, "thumbnail", requestOrigin);
        return {
          url,
          previewUrl: index < 3 ? (thumbnailUrl ?? url) : url,
        };
      } catch {
        return null;
      }
    })
    .filter(
      (entry): entry is { url: string; previewUrl: string } => entry !== null,
    );
  const mediaUrls = mediaEntries.map(({ url }) => url);
  const mediaPreviewUrls = mediaEntries.map(({ previewUrl }) => previewUrl);
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    channels: Array.isArray(row.channels) ? row.channels : [],
    status: normalizeStatus(row.status),
    sourceType: row.sourceType ?? "manual",
    sourceMessageId: row.sourceMessageId ?? null,
    sourceGroupJid: row.sourceGroupJid ?? null,
    sourceGroupName:
      (typeof metadata.sourceGroupName === "string" &&
        metadata.sourceGroupName) ||
      groupName ||
      null,
    sourceMessageDate: toIso(row.sourceMessageDate ?? null),
    sourceText: row.sourceText ?? null,
    mediaUrls,
    mediaPreviewUrls,
    metadata,
    autoPublish: Boolean(row.autoPublish),
    autoPublishChannels: Array.isArray(row.autoPublishChannels)
      ? row.autoPublishChannels
      : [],
    publishResults: safeRecord(row.publishResults),
    scheduledAt: toIso(row.scheduledAt ?? null),
    error: row.error ?? null,
    createdAt: toIso(row.createdAt) ?? new Date().toISOString(),
    updatedAt: toIso(row.updatedAt) ?? null,
  };
}
