import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import {
  db,
  menaMetaConnections,
  menaWhatsAppMessageMedia,
  menaWhatsAppMessages,
  posts,
} from "@workspace/db";

import { recordOrEmpty as safeRecord } from "../lib/value-utils.ts";
import { isoOrNull } from "../lib/date-values.ts";
import { isPostQuotaError } from "../lib/post-quota-error.ts";
import { subscriptionDenial } from "../lib/subscription-denial.ts";
import { publishClaimedPost } from "../lib/post-publish.ts";
import { publishableChannels } from "../lib/post-channels.ts";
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
import type { PostMetricsView } from "../lib/post-metrics.ts";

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
  if (!isPostQuotaError(error)) return false;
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

/**
 * How long one call may keep publishing approved posts.
 *
 * The worker runs every five seconds and shares a single pass with the other
 * queues. Without this bound, one workspace with a full page of approved posts
 * held the pass for one Meta round-trip per post — minutes — and every worker
 * registered after it was reported `deferred` on every tick. What does not fit
 * stays `approved` and is picked up by the next tick, which is five seconds
 * away. A single publish that is already in flight is not interrupted: its
 * result is written and the loop then stops.
 */
const APPROVED_POSTS_PASS_BUDGET_MS = 15_000;

/**
 * What a post reads when the merchant approved it for one channel and the
 * workspace's auto-publish setting names another. Publishing it anyway would
 * create a post on a channel nobody chose.
 */
const AUTO_PUBLISH_CHANNEL_MISMATCH =
  "قنوات المنشور لا تتضمن أي قناة من قنوات النشر التلقائي؛ راجع القنوات أو انشره يدويًا.";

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
  const deadline = Date.now() + APPROVED_POSTS_PASS_BUDGET_MS;

  while (Date.now() < deadline) {
    const candidates = await db
      .select({ id: posts.id })
      .from(posts)
      .where(
        and(eq(posts.workspaceId, workspaceId), eq(posts.status, "approved")),
      )
      .orderBy(asc(posts.createdAt), asc(posts.id))
      .limit(25);
    if (candidates.length === 0) break;
    // False when this batch changed nothing that the queue selects on; the next
    // query would return the same rows, so there is no point taking it.
    let progressed = false;

    for (const candidate of candidates) {
      if (Date.now() >= deadline) break;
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
      // The setting says which channels may be published automatically; the
      // post says which ones it was written for. The setting is a permission,
      // not a destination: intersecting them is what keeps a post approved for
      // Instagram from being published to Facebook as well.
      const postChannels = publishableChannels(post.channels);
      const targets = postChannels.filter((channel) =>
        channels.includes(channel),
      );
      if (targets.length === 0) {
        await db
          .update(posts)
          .set({
            status: "review",
            error: AUTO_PUBLISH_CHANNEL_MISMATCH,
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
        progressed = true;
        continue;
      }
      // Readiness is judged against the channels actually being published:
      // a text-only post approved for FB+IG can auto-publish to FB alone when
      // only Facebook is enabled, while targeting Instagram still needs media.
      const readinessIssue = await postReadinessIssueForRow(workspaceId, {
        ...post,
        channels: targets,
      });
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
        progressed = true;
        continue;
      }
      const [claimed] = await db
        .update(posts)
        .set({
          status: "publishing",
          channels: targets,
          autoPublish: true,
          autoPublishChannels: targets,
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
      // Another instance claimed it between the read and the update; that is a
      // change to the queue even though this pass did no work.
      progressed = true;
      if (!claimed) continue;

      summary.processed += 1;
      // Sending it and recording the outcome is the same for every publish
      // path; an engine error comes back as `thrown`, already on the row.
      const outcome = await publishClaimedPost({
        post: claimed,
        channels: targets,
        workspaceId,
        autoPublish: true,
      });
      if (outcome.status === "published") summary.published += 1;
      else summary.failed += 1;
    }

    if (!progressed) break;
  }

  if (summary.processed > 0) {
    notifyPostsChanged(ownerId);
    notifyPostsChanged(workspaceId);
  }
  return summary;
}

export function toIso(value: Date | string | null | undefined): string | null {
  // Shared with the analytics routes: an invalid Date or a driver-supplied
  // timestamp string must become `null`, never a thrown RangeError/TypeError.
  return isoOrNull(value);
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
  extraDetails: Record<string, unknown> = {},
  occurredAt = new Date(),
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
        occurredAt,
        details: { title: post.title, ...extraDetails },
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
    channels: publishableChannels(post.channels),
    instagramBody:
      typeof metadata.instagramBody === "string"
        ? metadata.instagramBody
        : undefined,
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
  /**
   * Engagement already loaded for the whole page. Passed in rather than fetched
   * here on purpose: this function runs once per post, and a query inside it
   * would turn a twenty-post page into twenty round trips.
   */
  metrics?: PostMetricsView[],
) {
  const metadata = safeRecord(row.metadata);
  const mediaIds = normalizePostMediaUrls(row.mediaUrls);
  const authorizedIds =
    authorizedMediaIds ?? (await workspaceMediaIds(workspaceId, mediaIds));
  const mediaEntries = mediaIds
    .map((value) => {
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
        // Previews are list imagery: always the thumbnail derivative. Serving
        // the original beyond the third item burned storage egress on every
        // feed render for a derivative that already exists.
        return {
          url,
          previewUrl: thumbnailUrl ?? url,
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
    /** Empty until the worker has measured a published post at least once. */
    metrics: metrics ?? [],
    error: row.error ?? null,
    createdAt: toIso(row.createdAt) ?? new Date().toISOString(),
    updatedAt: toIso(row.updatedAt) ?? null,
  };
}
