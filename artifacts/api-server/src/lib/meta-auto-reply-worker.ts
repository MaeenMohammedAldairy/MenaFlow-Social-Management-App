import { recoverMetaInboundScheduling } from "./meta-inbound-recovery.ts";
import { randomUUID } from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  lt,
  lte,
  or,
  sql,
} from "drizzle-orm";
import {
  db,
  menaMetaAutoReplyJobs,
  menaMetaAutoReplySettings,
  menaMetaConnections,
  menaMetaInboxItems,
  productPosts,
  productPublicationJobs,
  products,
  menaWhatsAppMessageMedia,
  posts,
} from "@workspace/db";
import {
  generateMetaAutoReplyDecision,
  metaPostSearchTerms,
  metaAutoReplyEnabled,
  metaBusinessInfoRequested,
  metaPostSearchText,
  requestedMetaProductImages,
  resolveMetaAutoReplyProductMatch,
  retryMetaAutoReplyGeneration,
  metaAutoReplyLimitPauseMs,
  buildMetaAutoReplyConversationContext,
  hasPreviousMetaAutoReplyInteraction,
  matchMetaAutoReplyProductFromPublishedPost,
  metaAutoReplyHourlyLimit,
  type MetaAutoReplyConversationEvent,
} from "./meta-auto-reply";
import {
  loadAutoReplyProductCandidates,
  resolveAutoReplyCatalogContext,
  toCatalogSummaryItems,
  toMetaAutoReplyProductContext,
  type ResolvedAutoReplyCatalogContext,
} from "./auto-reply-catalog";
import {
  autoReplyLoopGuardCode,
  autoReplySupersededCode,
  sentAutoReplyDecision,
} from "./auto-reply-policy";
import { recordAutoReplyDecision } from "./auto-reply-decision";
import { notifyAutoReplyDraft } from "./push-notifications";
import { planAutoReplyFailure } from "./auto-reply-failure";
import { formatMetaOrderDraftReply } from "./meta-order-messages";
import { processMetaOrderIntake } from "./meta-order-intake";
import { signedWhatsAppMediaUrl } from "./public-media-url";
import { workspaceMediaKey } from "./product-utils.ts";
import {
  getMetaPublishedPosts,
  metaPageAccessToken,
  MetaInboxGraphError,
  getMetaPageBusinessInfo,
  sendMetaInboxReply,
} from "./meta-inbox-graph";
import {
  metaAutoReplyPermission,
  missingMetaIntegrationPermissions,
} from "./meta-oauth";
import { logger } from "./logger";
import {
  completeMetaInboxReply,
  releaseMetaInboxReplyReservation,
  reserveMetaInboxReply,
} from "./meta-inbox-reply-reservation";

const leaseMs = 90_000;
const maxAttempts = 3;
const messageReplyWindowMs = 24 * 60 * 60 * 1000;
// Meta allows replying to a comment only within a limited time after it was
// created; attempting to reply later returns an error, so skip stale comments
// instead of burning AI calls and send attempts that can never succeed.
const commentReplyWindowMs = 24 * 60 * 60 * 1000;
let processing = false;

function isMetaCdnUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return (
    url.protocol === "https:" &&
    !url.port &&
    (host === "fbcdn.net" ||
      host.endsWith(".fbcdn.net") ||
      host === "cdninstagram.com" ||
      host.endsWith(".cdninstagram.com") ||
      host === "fbsbx.com" ||
      host.endsWith(".fbsbx.com"))
  );
}

type RelevantPost = { title: string; body: string; mediaUrls: string[] };

/**
 * Two guards that must hold both *before* an AI generation is spent and again
 * immediately before the send leaves. A newer customer message can arrive, or
 * the conversation can hit the hourly ceiling, while the model is thinking;
 * without the second check the stale reply is what reaches the customer.
 */
async function conversationHitHourlyCeiling(
  workspaceId: string,
  platform: "facebook" | "instagram",
  conversationId: string,
): Promise<boolean> {
  const [recentReplies] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(menaMetaAutoReplyJobs)
    .innerJoin(
      menaMetaInboxItems,
      eq(menaMetaInboxItems.id, menaMetaAutoReplyJobs.inboxItemId),
    )
    .where(
      and(
        eq(menaMetaAutoReplyJobs.workspaceId, workspaceId),
        eq(menaMetaAutoReplyJobs.status, "sent"),
        eq(menaMetaInboxItems.platform, platform),
        eq(menaMetaInboxItems.conversationId, conversationId),
        gt(
          menaMetaAutoReplyJobs.completedAt,
          new Date(Date.now() - 60 * 60 * 1000),
        ),
      ),
    );
  return (recentReplies?.total ?? 0) >= metaAutoReplyHourlyLimit();
}

async function hasNewerPendingConversationJob(
  job: Pick<typeof menaMetaAutoReplyJobs.$inferSelect, "workspaceId">,
  item: Pick<
    typeof menaMetaInboxItems.$inferSelect,
    | "id"
    | "kind"
    | "platform"
    | "conversationId"
    | "actorId"
  >,
): Promise<boolean> {
  const [newestPendingJob] = await db
    .select({ inboxItemId: menaMetaAutoReplyJobs.inboxItemId })
    .from(menaMetaAutoReplyJobs)
    .innerJoin(
      menaMetaInboxItems,
      eq(menaMetaInboxItems.id, menaMetaAutoReplyJobs.inboxItemId),
    )
    .where(
      and(
        eq(menaMetaAutoReplyJobs.workspaceId, job.workspaceId),
        inArray(menaMetaAutoReplyJobs.status, ["queued", "processing"]),
        eq(menaMetaInboxItems.platform, item.platform),
        eq(menaMetaInboxItems.kind, item.kind),
        eq(menaMetaInboxItems.conversationId, item.conversationId),
        ...(item.kind === "comment" && item.actorId
          ? [eq(menaMetaInboxItems.actorId, item.actorId)]
          : []),
      ),
    )
    .orderBy(
      desc(menaMetaInboxItems.occurredAt),
      desc(menaMetaInboxItems.createdAt),
      desc(menaMetaInboxItems.id),
    )
    .limit(1);
  return Boolean(newestPendingJob && newestPendingJob.inboxItemId !== item.id);
}

async function findRelevantCatalogContext(
  workspaceId: string,
  item: typeof menaMetaInboxItems.$inferSelect,
  conversationText: string,
  relevantPost: RelevantPost | null,
): Promise<ResolvedAutoReplyCatalogContext> {
  const empty: ResolvedAutoReplyCatalogContext = {
    matchingProduct: null,
    matchingProductCandidates: [],
    catalogSummary: [],
    totalVerifiedProducts: null,
    isBrowseQuery: false,
    isNewArrivalsQuery: false,
  };
  if (item.kind === "comment" && item.parentId) {
    const [manualLinkedRows, publicationLinkedRows] = await Promise.all([
      db
        .select({ product: products })
        .from(productPosts)
        .innerJoin(
          posts,
          and(
            eq(posts.workspaceId, productPosts.workspaceId),
            eq(posts.id, productPosts.postId),
          ),
        )
        .innerJoin(
          products,
          and(
            eq(products.workspaceId, productPosts.workspaceId),
            eq(products.id, productPosts.productId),
          ),
        )
        .where(
          and(
            eq(productPosts.workspaceId, workspaceId),
            sql`${posts.publishResults}->${item.platform}->>'postId' = ${item.parentId}`,
            eq(products.status, "active"),
            isNotNull(products.verifiedAt),
          ),
        )
        .limit(50),
      db
        .select({ product: products })
        .from(productPublicationJobs)
        .innerJoin(
          posts,
          and(
            eq(posts.workspaceId, productPublicationJobs.workspaceId),
            eq(posts.id, productPublicationJobs.postId),
          ),
        )
        .innerJoin(
          products,
          and(
            eq(products.workspaceId, productPublicationJobs.workspaceId),
            eq(products.id, productPublicationJobs.productId),
          ),
        )
        .where(
          and(
            eq(productPublicationJobs.workspaceId, workspaceId),
            eq(productPublicationJobs.channel, item.platform),
            eq(productPublicationJobs.status, "published"),
            isNotNull(productPublicationJobs.postId),
            sql`${posts.publishResults}->${item.platform}->>'postId' = ${item.parentId}`,
            eq(products.status, "active"),
            isNotNull(products.verifiedAt),
          ),
        )
        .limit(50),
    ]);
    const linkedById = new Map<string, typeof products.$inferSelect>();
    for (const row of [...manualLinkedRows, ...publicationLinkedRows]) {
      linkedById.set(row.product.id, row.product);
    }
    const linkedProducts = [...linkedById.values()];
    if (linkedProducts.length === 1) {
      return { ...empty, matchingProduct: linkedProducts[0] ?? null };
    }
    if (linkedProducts.length > 1) {
      const match = resolveMetaAutoReplyProductMatch(
        linkedProducts,
        conversationText,
      );
      return {
        ...empty,
        matchingProduct: match.product,
        matchingProductCandidates:
          match.tiedCandidates.length > 0
            ? toCatalogSummaryItems(match.tiedCandidates, 5)
            : [],
      };
    }
    if (!relevantPost) {
      return resolveAutoReplyCatalogContext({
        workspaceId,
        currentMessage: item.text,
        searchText: conversationText,
        allowBrowseSummary: true,
      });
    }
    const candidates = await loadAutoReplyProductCandidates({
      workspaceId,
      priorityText: relevantPost.title,
      text: relevantPost.body,
      maxStems: 6,
    });
    const postMatch = matchMetaAutoReplyProductFromPublishedPost(
      candidates,
      `${relevantPost.title}\n${relevantPost.body}`,
    );
    return { ...empty, matchingProduct: postMatch };
  }
  if (item.kind !== "message") return empty;
  return resolveAutoReplyCatalogContext({
    workspaceId,
    currentMessage: item.text,
    searchText: conversationText,
    allowBrowseSummary: true,
  });
}

function rankRelevantPost(
  candidates: Array<{ title: string; body: string; mediaUrls: unknown }>,
  conversationText: string,
): RelevantPost | null {
  const terms = metaPostSearchTerms(conversationText);
  if (!terms.size) return null;
  const ranked = candidates
    .map((post) => {
      const titleTerms = metaPostSearchTerms(post.title);
      const bodyTerms = metaPostSearchTerms(post.body);
      const titleMatches = [...terms].filter((term) =>
        titleTerms.has(term),
      ).length;
      const bodyMatches = [...terms].filter((term) =>
        bodyTerms.has(term),
      ).length;
      return { post, score: titleMatches * 2 + bodyMatches };
    })
    // One weak term (a single matching body word) is not enough to pull an
    // unrelated post — and its photos — into a customer reply.
    .filter(({ score }) => score >= 2)
    .sort((left, right) => right.score - left.score);
  if (!ranked[0] || (ranked[1] && ranked[1].score === ranked[0].score)) {
    return null;
  }
  return {
    title: ranked[0].post.title.slice(0, 250),
    body: ranked[0].post.body.slice(0, 3000),
    mediaUrls: Array.isArray(ranked[0].post.mediaUrls)
      ? ranked[0].post.mediaUrls.filter(
          (url): url is string => typeof url === "string",
        )
      : [],
  };
}

async function findRelevantPost(
  workspaceId: string,
  item: typeof menaMetaInboxItems.$inferSelect,
  conversationText: string,
): Promise<RelevantPost | null> {
  const platformPostId = sql`${posts.publishResults}->${item.platform}->>'postId'`;
  if (item.kind === "comment" && item.parentId) {
    const [post] = await db
      .select({
        title: posts.title,
        body: posts.body,
        mediaUrls: posts.mediaUrls,
      })
      .from(posts)
      .where(
        and(
          eq(posts.workspaceId, workspaceId),
          sql`${platformPostId} = ${item.parentId}`,
          sql`${posts.publishResults}->${item.platform}->>'status' = 'published'`,
        ),
      )
      .limit(1);
    return post
      ? {
          title: post.title.slice(0, 250),
          body: post.body.slice(0, 3000),
          mediaUrls: Array.isArray(post.mediaUrls) ? post.mediaUrls : [],
        }
      : null;
  }

  if (item.kind !== "message") return null;
  const candidates = await db
    .select({
      title: posts.title,
      body: posts.body,
      mediaUrls: posts.mediaUrls,
    })
    .from(posts)
    .where(
      and(
        eq(posts.workspaceId, workspaceId),
        sql`${posts.publishResults}->${item.platform}->>'status' = 'published'`,
      ),
    )
    .orderBy(desc(posts.updatedAt))
    .limit(100);
  return rankRelevantPost(candidates, conversationText);
}

async function findRelevantMetaPost(
  connection: typeof menaMetaConnections.$inferSelect,
  item: typeof menaMetaInboxItems.$inferSelect,
  accessToken: string,
  conversationText: string,
): Promise<RelevantPost | null> {
  const posts = await getMetaPublishedPosts({
    platform: item.platform,
    pageId: connection.pageId,
    instagramUserId: connection.instagramUserId,
    accessToken,
    ...(item.kind === "comment" && item.parentId
      ? { postId: item.parentId }
      : {}),
  });
  if (item.kind === "comment" && item.parentId) {
    const post = posts.find(({ postId }) => postId === item.parentId);
    return post
      ? { title: post.title, body: post.body, mediaUrls: post.mediaUrls }
      : null;
  }
  if (item.kind !== "message") return null;
  return rankRelevantPost(posts, conversationText);
}

async function publishedPostImageUrls(
  workspaceId: string,
  mediaUrls: string[],
): Promise<string[]> {
  const mediaKey = workspaceMediaKey(workspaceId);
  const directUrls = mediaUrls.filter((value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        (/\.(?:jpe?g|png|gif|webp)$/i.test(url.pathname) || isMetaCdnUrl(url))
      );
    } catch {
      return false;
    }
  });
  const productMediaIds = mediaUrls.filter((value) => {
    const match =
      /^product-media-image-([a-f0-9]{16})-[a-f0-9-]{36}-(?:jpg|png|webp|heic|heif)$/.exec(
        value,
      );
    return match?.[1] === mediaKey;
  });
  const productImages = productMediaIds.flatMap((mediaId) => {
    try {
      const url = new URL(
        signedWhatsAppMediaUrl(mediaId, true, "instagram-jpeg"),
      );
      url.pathname = `/api/social/products/public-media/${encodeURIComponent(mediaId)}`;
      return [url.toString()];
    } catch (error) {
      logger.warn(
        {
          workspaceId,
          mediaId,
          errorCode:
            error instanceof Error ? error.message : "MEDIA_URL_UNAVAILABLE",
        },
        "Unable to create product image URL for Meta reply",
      );
      return [];
    }
  });
  const mediaIds = mediaUrls.filter((value) => !/^https?:\/\//i.test(value));
  const storedMedia = mediaIds.length
    ? await db
        .select({
          id: menaWhatsAppMessageMedia.id,
          mimeType: menaWhatsAppMessageMedia.mimeType,
          mediaType: menaWhatsAppMessageMedia.mediaType,
        })
        .from(menaWhatsAppMessageMedia)
        .where(
          and(
            eq(menaWhatsAppMessageMedia.workspaceId, workspaceId),
            eq(menaWhatsAppMessageMedia.downloadStatus, "stored"),
            inArray(menaWhatsAppMessageMedia.id, mediaIds),
          ),
        )
    : [];
  const localImages = storedMedia
    .filter(
      (media) =>
        media.mediaType === "image" &&
        media.mimeType?.toLowerCase().startsWith("image/"),
    )
    .flatMap((media) => {
      try {
        return [signedWhatsAppMediaUrl(media.id, false, "instagram-jpeg")];
      } catch (error) {
        logger.warn(
          {
            workspaceId,
            mediaId: media.id,
            errorCode:
              error instanceof Error ? error.message : "MEDIA_URL_UNAVAILABLE",
          },
          "Unable to create product image URL for Meta reply",
        );
        return [];
      }
    });
  return [...new Set([...directUrls, ...productImages, ...localImages])].slice(
    0,
    3,
  );
}

function accountContactInfo(
  platform: "facebook" | "instagram",
  connection: typeof menaMetaConnections.$inferSelect,
): string {
  if (platform === "facebook") {
    return `${connection.pageName} — صفحة Facebook: https://www.facebook.com/${encodeURIComponent(connection.pageId)}`;
  }
  if (connection.instagramUsername) {
    const username = connection.instagramUsername.replace(/^@/, "");
    return `حساب Instagram @${username}: https://www.instagram.com/${encodeURIComponent(username)}/`;
  }
  return "يمكن التواصل عبر الرسائل الخاصة لحساب Instagram المرتبط.";
}

async function markJob(
  id: string,
  workspaceId: string,
  status: "sent" | "failed" | "skipped" | "unknown",
  errorCode: string | null,
): Promise<void> {
  const now = new Date();
  await db
    .update(menaMetaAutoReplyJobs)
    .set({
      status,
      errorCode,
      leaseExpiresAt: null,
      updatedAt: now,
      completedAt: now,
    })
    .where(
      and(
        eq(menaMetaAutoReplyJobs.id, id),
        eq(menaMetaAutoReplyJobs.workspaceId, workspaceId),
      ),
    );

  // One settlement point for every call site. Customer-message push alerts are
  // created at ingestion time in the webhook, not here: a stopped or failing
  // auto-reply worker must not be the reason a merchant hears about a message.
  // This function only records the automation outcome.
}

/**
 * Claims the next due job, honouring the "a later direct turn cannot overtake an
 * unfinished earlier one" rule shared with the WhatsApp queue.
 *
 * Exported because `journey-hardening.postgres.test.mjs` reproduces that ordering
 * against real DDL; it is not called from anywhere else in the server.
 */
const META_STALE_SWEEP_INTERVAL_MS = 30_000;
let lastMetaStaleSweepAt: number | null = null;

export async function claimNextMetaAutoReplyJob() {
  const now = new Date();
  const nowMs = now.getTime();
  if (
    lastMetaStaleSweepAt === null ||
    nowMs < lastMetaStaleSweepAt ||
    nowMs - lastMetaStaleSweepAt >= META_STALE_SWEEP_INTERVAL_MS
  ) {
    lastMetaStaleSweepAt = nowMs;
    await db
      .update(menaMetaInboxItems)
      .set({ replyStatus: "unknown", replyAttemptStartedAt: null })
      .where(
        and(
          eq(menaMetaInboxItems.replyStatus, "sending"),
          lt(
            menaMetaInboxItems.replyAttemptStartedAt,
            new Date(nowMs - leaseMs),
          ),
        ),
      );
    await db
      .update(menaMetaAutoReplyJobs)
      .set({
        status: "unknown",
        errorCode: "WORKER_INTERRUPTED_DURING_SEND",
        leaseExpiresAt: null,
        updatedAt: now,
        completedAt: now,
      })
      .where(
        and(
          eq(menaMetaAutoReplyJobs.status, "sending"),
          lt(menaMetaAutoReplyJobs.leaseExpiresAt, now),
        ),
      );
    await db
      .update(menaMetaAutoReplyJobs)
      .set({
        status: "failed",
        errorCode: "WORKER_RETRY_LIMIT_REACHED",
        leaseExpiresAt: null,
        updatedAt: now,
        completedAt: now,
      })
      .where(
        and(
          eq(menaMetaAutoReplyJobs.status, "processing"),
          lt(menaMetaAutoReplyJobs.leaseExpiresAt, now),
          sql`${menaMetaAutoReplyJobs.attempts} >= ${maxAttempts}`,
        ),
      );
  }

  return db.transaction(async (transaction) => {
    const [candidate] = await transaction
      .select()
      .from(menaMetaAutoReplyJobs)
      .where(
        and(
          or(
            and(
              eq(menaMetaAutoReplyJobs.status, "queued"),
              lte(menaMetaAutoReplyJobs.nextRunAt, now),
            ),
            and(
              eq(menaMetaAutoReplyJobs.status, "processing"),
              lt(menaMetaAutoReplyJobs.leaseExpiresAt, now),
            ),
          ),
          // A later direct message cannot overtake an unfinished earlier one.
          // The earlier row remains visible while locked by another worker.
          sql`NOT EXISTS (
            SELECT 1 FROM mena_meta_inbox_items current_item
            JOIN mena_meta_inbox_items earlier
              ON earlier.workspace_id = current_item.workspace_id
              AND earlier.platform = current_item.platform
              AND earlier.conversation_id = current_item.conversation_id
              AND earlier.kind = 'message'
              AND (earlier.occurred_at, earlier.created_at, earlier.id) <
                  (current_item.occurred_at, current_item.created_at, current_item.id)
            JOIN mena_meta_auto_reply_jobs prior
              ON prior.workspace_id = earlier.workspace_id AND prior.inbox_item_id = earlier.id
            WHERE current_item.id = ${menaMetaAutoReplyJobs.inboxItemId}
              AND current_item.kind = 'message'
              AND prior.status IN ('queued', 'processing', 'sending')
          )`,
        ),
      )
      .orderBy(asc(menaMetaAutoReplyJobs.createdAt))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!candidate) return null;
    const [claimed] = await transaction
      .update(menaMetaAutoReplyJobs)
      .set({
        status: "processing",
        attempts: sql`${menaMetaAutoReplyJobs.attempts} + 1`,
        leaseExpiresAt: new Date(now.getTime() + leaseMs),
        updatedAt: now,
      })
      .where(eq(menaMetaAutoReplyJobs.id, candidate.id))
      .returning();
    return claimed ?? null;
  });
}

/**
 * Settles a job whose attempt failed before anything could reach the customer.
 *
 * The decision itself — pause on a limit that lifts, retry a transient fault,
 * otherwise fail — is the one both queues share, in `auto-reply-failure.ts`.
 * A send that may have landed is settled by `processJob` before it gets here,
 * so `sendStarted` is always false; the `unknown` branch of the plan exists for
 * the caller that cannot know, and is applied rather than asserted away.
 *
 * The Meta-specific input is the Graph 429 (rate-limited, so retry).
 */
async function retryOrFail(
  job: typeof menaMetaAutoReplyJobs.$inferSelect,
  error: unknown,
): Promise<void> {
  const reason =
    error instanceof Error ? error.message : "META_AUTO_REPLY_FAILED";
  const plan = planAutoReplyFailure({
    errorCode: reason,
    retryable:
      job.attempts < maxAttempts &&
      (retryMetaAutoReplyGeneration(error, job.attempts) ||
        (error instanceof MetaInboxGraphError && error.status === 429)),
    attempts: job.attempts,
    sendStarted: false,
    quotaPauseMs: metaAutoReplyLimitPauseMs(),
  });

  if (plan.kind === "quota_pause") {
    // Nothing left the server: the workspace has no AI budget or the provider is
    // not configured. Both lift without the merchant — the quota at the next
    // period, the key as soon as an operator adds it — so the job waits instead
    // of ending. `skipped` was terminal unless someone pressed retry, which made
    // a monthly limit cost the merchant a reply they had already paid for.
    //
    // The wait is bounded by the reply window checked before generation: a limit
    // that never lifts ends with the job skipped as window-expired and the
    // conversation handed to a human, never with a reply sent a day late. The
    // attempt is handed back because it was claimed but never spent, and the
    // column is capped at 3 — an attempt burned on nothing would strand the job
    // even after the quota returned.
    logger.warn(
      {
        workspaceId: job.workspaceId,
        jobId: job.id,
        errorCode: plan.errorCode,
        nextRunAt: plan.nextRunAt.toISOString(),
      },
      "META_AUTO_REPLY_PAUSED_FOR_LIMIT",
    );
    await db
      .update(menaMetaAutoReplyJobs)
      .set({
        status: "queued",
        errorCode: plan.errorCode,
        nextRunAt: plan.nextRunAt,
        leaseExpiresAt: null,
        attempts: sql`GREATEST(${menaMetaAutoReplyJobs.attempts} - 1, 0)`,
        updatedAt: new Date(),
      })
      .where(eq(menaMetaAutoReplyJobs.id, job.id));
    return;
  }
  if (plan.kind === "retry") {
    await db
      .update(menaMetaAutoReplyJobs)
      .set({
        status: "queued",
        errorCode: plan.errorCode,
        nextRunAt: plan.nextRunAt,
        leaseExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(eq(menaMetaAutoReplyJobs.id, job.id));
    return;
  }

  logger.warn(
    {
      workspaceId: job.workspaceId,
      jobId: job.id,
      errorCode: plan.errorCode,
    },
    "Meta automatic reply failed",
  );
  await markJob(job.id, job.workspaceId, plan.status, plan.errorCode);
}

async function processJob(job: typeof menaMetaAutoReplyJobs.$inferSelect) {
  const [[item], [connection], [settings]] = await Promise.all([
    db
      .select()
      .from(menaMetaInboxItems)
      .where(
        and(
          eq(menaMetaInboxItems.id, job.inboxItemId),
          eq(menaMetaInboxItems.workspaceId, job.workspaceId),
        ),
      )
      .limit(1),
    db
      .select()
      .from(menaMetaConnections)
      .where(eq(menaMetaConnections.workspaceId, job.workspaceId))
      .limit(1),
    db
      .select()
      .from(menaMetaAutoReplySettings)
      .where(eq(menaMetaAutoReplySettings.workspaceId, job.workspaceId))
      .limit(1),
  ]);
  if (!item || item.replyText) {
    await markJob(job.id, job.workspaceId, "skipped", "ITEM_ALREADY_REPLIED");
    return;
  }
  if (
    Date.now() - item.occurredAt.getTime() >
    (item.kind === "message" ? messageReplyWindowMs : commentReplyWindowMs)
  ) {
    await markJob(
      job.id,
      job.workspaceId,
      "skipped",
      item.kind === "message"
        ? "META_MESSAGE_WINDOW_EXPIRED"
        : "META_COMMENT_WINDOW_EXPIRED",
    );
    return;
  }
  if (
    !connection ||
    !settings ||
    !settings.enabled ||
    !metaAutoReplyEnabled(settings, item.platform, item.kind)
  ) {
    await markJob(job.id, job.workspaceId, "skipped", "AUTOMATION_DISABLED");
    return;
  }
  const permission = metaAutoReplyPermission(item.platform, item.kind);
  const missing = missingMetaIntegrationPermissions(
    item.platform,
    connection.grantedPermissions,
  );
  if (!connection.authorizationVerifiedAt || missing.includes(permission)) {
    await markJob(
      job.id,
      job.workspaceId,
      "skipped",
      "META_PERMISSION_REQUIRED",
    );
    return;
  }
  if (
    connection.accessTokenExpiresAt &&
    connection.accessTokenExpiresAt <= new Date()
  ) {
    await markJob(job.id, job.workspaceId, "skipped", "META_TOKEN_EXPIRED");
    return;
  }
  const expectedAccount =
    item.platform === "facebook"
      ? connection.pageId
      : connection.instagramUserId;
  if (
    item.parentId &&
    item.kind === "message" &&
    item.parentId !== expectedAccount
  ) {
    await markJob(job.id, job.workspaceId, "skipped", "META_ACCOUNT_MISMATCH");
    return;
  }
  if (item.kind === "comment" && item.actorId === expectedAccount) {
    await markJob(job.id, job.workspaceId, "skipped", "OWN_COMMENT");
    return;
  }

  // A page and another automated page can answer each other forever and spend
  // the workspace AI quota on messages no customer reads.
  if (await conversationHitHourlyCeiling(
    job.workspaceId,
    item.platform,
    item.conversationId,
  )) {
    await markJob(
      job.id,
      job.workspaceId,
      "skipped",
      autoReplyLoopGuardCode,
    );
    return;
  }

  // Coalesce a burst: when a newer message/comment in the same conversation is
  // already waiting its own reply, let that one answer the whole thread instead
  // of sending one AI reply (and one AI generation) per message.
  if (await hasNewerPendingConversationJob(job, item)) {
    await markJob(
      job.id,
      job.workspaceId,
      "skipped",
      autoReplySupersededCode,
    );
    return;
  }

  const contextConditions = [
    eq(menaMetaInboxItems.workspaceId, job.workspaceId),
    eq(menaMetaInboxItems.platform, item.platform),
    eq(menaMetaInboxItems.conversationId, item.conversationId),
  ];
  if (item.kind === "comment") {
    if (!item.actorId) {
      await markJob(
        job.id,
        job.workspaceId,
        "skipped",
        "COMMENT_ACTOR_UNAVAILABLE",
      );
      return;
    }
    contextConditions.push(eq(menaMetaInboxItems.actorId, item.actorId));
  }
  const eventBeforeCurrent = or(
    lt(menaMetaInboxItems.occurredAt, item.occurredAt),
    and(
      eq(menaMetaInboxItems.occurredAt, item.occurredAt),
      lt(menaMetaInboxItems.createdAt, item.createdAt),
    ),
    and(
      eq(menaMetaInboxItems.occurredAt, item.occurredAt),
      eq(menaMetaInboxItems.createdAt, item.createdAt),
      lt(menaMetaInboxItems.id, item.id),
    ),
  );
  const [previousInteraction] = await db
    .select()
    .from(menaMetaInboxItems)
    .where(
      and(
        ...contextConditions,
        eq(menaMetaInboxItems.kind, item.kind),
        eventBeforeCurrent,
      ),
    )
    .limit(1);
  const conversation = await db
    .select({
      id: menaMetaInboxItems.id,
      workspaceId: menaMetaInboxItems.workspaceId,
      platform: menaMetaInboxItems.platform,
      conversationId: menaMetaInboxItems.conversationId,
      kind: menaMetaInboxItems.kind,
      actorId: menaMetaInboxItems.actorId,
      text: menaMetaInboxItems.text,
      replyText: menaMetaInboxItems.replyText,
      occurredAt: menaMetaInboxItems.occurredAt,
      createdAt: menaMetaInboxItems.createdAt,
    })
    .from(menaMetaInboxItems)
    .where(
      and(
        ...contextConditions,
        eq(menaMetaInboxItems.kind, item.kind),
        or(
          lt(menaMetaInboxItems.occurredAt, item.occurredAt),
          and(
            eq(menaMetaInboxItems.occurredAt, item.occurredAt),
            lt(menaMetaInboxItems.createdAt, item.createdAt),
          ),
          and(
            eq(menaMetaInboxItems.occurredAt, item.occurredAt),
            eq(menaMetaInboxItems.createdAt, item.createdAt),
            lte(menaMetaInboxItems.id, item.id),
          ),
        ),
      ),
    )
    .orderBy(
      desc(menaMetaInboxItems.occurredAt),
      desc(menaMetaInboxItems.createdAt),
      desc(menaMetaInboxItems.id),
    )
    .limit(30);
  const currentEvent: MetaAutoReplyConversationEvent = {
    id: item.id,
    workspaceId: job.workspaceId,
    platform: item.platform,
    conversationId: item.conversationId,
    kind: item.kind,
    actorId: item.actorId,
    text: item.text,
    replyText: item.replyText,
    occurredAt: item.occurredAt,
    createdAt: item.createdAt,
  };
  const context = buildMetaAutoReplyConversationContext(
    currentEvent,
    conversation,
  );
  const isFirstCustomerMessage =
    context.length <= 1 ||
    !hasPreviousMetaAutoReplyInteraction(
      currentEvent,
      previousInteraction ? [previousInteraction] : [],
    );
  let accessToken: string | null = null;
  const getAccessToken = async (): Promise<string> => {
    if (accessToken) return accessToken;
    const token = await metaPageAccessToken(
      connection.encryptedPageAccessToken,
    );
    if (token.rotatedCiphertext) {
      await db
        .update(menaMetaConnections)
        .set({ encryptedPageAccessToken: token.rotatedCiphertext })
        .where(
          and(
            eq(menaMetaConnections.workspaceId, job.workspaceId),
            eq(
              menaMetaConnections.encryptedPageAccessToken,
              connection.encryptedPageAccessToken,
            ),
          ),
        );
    }
    accessToken = token.accessToken;
    return accessToken;
  };
  const searchText = metaPostSearchText(item.text, context);
  let post =
    item.kind === "comment" || searchText.trim()
      ? await findRelevantPost(job.workspaceId, item, searchText)
      : null;
  if (!post && (item.kind === "comment" || searchText.trim())) {
    const readPermission =
      item.platform === "facebook"
        ? "pages_read_engagement"
        : "instagram_basic";
    if (connection.grantedPermissions.includes(readPermission)) {
      try {
        post = await findRelevantMetaPost(
          connection,
          item,
          await getAccessToken(),
          searchText,
        );
      } catch (error) {
        logger.warn(
          {
            workspaceId: job.workspaceId,
            jobId: job.id,
            platform: item.platform,
            errorCode:
              error instanceof Error
                ? error.message
                : "META_POST_LOOKUP_FAILED",
            ...(error instanceof MetaInboxGraphError
              ? { graphStatus: error.status, graphCode: error.code }
              : {}),
          },
          "Unable to load published Meta posts for automatic reply",
        );
      }
    } else {
      logger.warn(
        {
          workspaceId: job.workspaceId,
          jobId: job.id,
          platform: item.platform,
          requiredPermission: readPermission,
        },
        "Meta post lookup skipped because its read permission is not granted",
      );
    }
  }
  const catalogContext = await findRelevantCatalogContext(
    job.workspaceId,
    item,
    searchText,
    post,
  );
  const matchingProduct = catalogContext.matchingProduct;
  const wantsProductImages =
    item.kind === "message" && requestedMetaProductImages(item.text, context);
  const productImageUrls =
    wantsProductImages && (matchingProduct?.mediaUrls.length || post)
      ? await publishedPostImageUrls(
          job.workspaceId,
          matchingProduct?.mediaUrls.length
            ? matchingProduct.mediaUrls
            : (post?.mediaUrls ?? []),
        )
      : [];
  let pageBusinessInfo: string | null = null;
  if (metaBusinessInfoRequested(item.text)) {
    const readPermission =
      item.platform === "facebook"
        ? "pages_read_engagement"
        : "instagram_basic";
    if (connection.grantedPermissions.includes(readPermission)) {
      try {
        pageBusinessInfo = await getMetaPageBusinessInfo({
          platform: item.platform,
          pageId: connection.pageId,
          instagramUserId: connection.instagramUserId,
          accessToken: await getAccessToken(),
        });
      } catch (error) {
        logger.warn(
          {
            workspaceId: job.workspaceId,
            jobId: job.id,
            platform: item.platform,
            errorCode:
              error instanceof Error
                ? error.name
                : "META_PROFILE_LOOKUP_FAILED",
            ...(error instanceof MetaInboxGraphError
              ? { graphStatus: error.status, graphCode: error.code }
              : {}),
          },
          "Unable to load Meta business profile information for automatic reply",
        );
      }
    } else {
      logger.warn(
        {
          workspaceId: job.workspaceId,
          jobId: job.id,
          platform: item.platform,
          requiredPermission: readPermission,
        },
        "Meta business profile lookup skipped because its read permission is not granted",
      );
    }
  }

  let externalSendStarted = false;
  let externalSendSucceeded = false;
  try {
    const orderIntake =
      item.kind === "message"
        ? await processMetaOrderIntake({
            item,
            workspaceId: job.workspaceId,
          })
        : { kind: "ignored" as const };
    const orderProductImageUrls =
      orderIntake.kind === "draft"
        ? (
            await publishedPostImageUrls(
              job.workspaceId,
              orderIntake.productMediaUrls,
            )
          ).slice(0, 1)
        : [];
    const replyImages =
      orderIntake.kind === "draft" ? orderProductImageUrls : productImageUrls;
    const generation =
      orderIntake.kind === "reply"
        ? { text: orderIntake.text, decision: "grounded" as const }
        : orderIntake.kind === "draft"
          ? { text: formatMetaOrderDraftReply(orderIntake), decision: "grounded" as const }
          : await generateMetaAutoReplyDecision({
              workspaceId: job.workspaceId,
              context,
              post,
              contactInfo: metaBusinessInfoRequested(item.text)
                ? accountContactInfo(item.platform, connection)
                : "",
              pageBusinessInfo,
              customerRequestedImages: wantsProductImages,
              productImagesWillBeSent: productImageUrls.length > 0,
              isFirstCustomerMessage,
              platform: item.platform,
              kind: item.kind,
              settings: {
                language: settings.language,
                tone: settings.tone,
                instructions: settings.instructions,
              },
              matchingProduct: matchingProduct
                ? toMetaAutoReplyProductContext(matchingProduct)
                : null,
              catalogSummary: catalogContext.catalogSummary,
              matchingProductCandidates: catalogContext.matchingProductCandidates,
              totalVerifiedProducts: catalogContext.totalVerifiedProducts,
              isNewArrivalsQuery: catalogContext.isNewArrivalsQuery,
            });
    const reply = generation.text;
    if (generation.decision === "withheld") {
      // Do NOT send anything. The rejected suggestion is stored on the item
      // for the merchant to review and send manually from the inbox —
      // the auto reply never reaches the customer on its own.
      await stashMetaAutoReplyDraft({
        itemId: item.id,
        workspaceId: job.workspaceId,
        text: reply,
        code: generation.code ?? null,
      });
      await markJob(job.id, job.workspaceId, "skipped", "AUTO_REPLY_FACTS_UNVERIFIED");
      await recordAutoReplyDecision({
        table: "meta",
        id: job.id,
        workspaceId: job.workspaceId,
        decision: "withheld",
      });
      await notifyAutoReplyDraft({
        workspaceId: job.workspaceId,
        channel: item.platform,
        conversationId: item.conversationId,
        platform: item.platform,
      });
      return;
    }
    const [latestSettings] = await db
      .select()
      .from(menaMetaAutoReplySettings)
      .where(eq(menaMetaAutoReplySettings.workspaceId, job.workspaceId))
      .limit(1);
    if (
      !latestSettings ||
      !latestSettings.enabled ||
      !metaAutoReplyEnabled(latestSettings, item.platform, item.kind)
    ) {
      await markJob(job.id, job.workspaceId, "skipped", "AUTOMATION_DISABLED");
      return;
    }
    const [latestItem] = await db
      .select({ replyText: menaMetaInboxItems.replyText })
      .from(menaMetaInboxItems)
      .where(
        and(
          eq(menaMetaInboxItems.id, item.id),
          eq(menaMetaInboxItems.workspaceId, job.workspaceId),
        ),
      )
      .limit(1);
    if (!latestItem || latestItem.replyText) {
      await markJob(job.id, job.workspaceId, "skipped", "ITEM_ALREADY_REPLIED");
      return;
    }
    // Final gate immediately before the send: the model may have thought for
    // seconds. A newer message waiting on its own reply, or a conversation
    // that hit the hourly ceiling while the reply was being generated, both
    // mean this answer must not reach the customer.
    if (await conversationHitHourlyCeiling(
      job.workspaceId,
      item.platform,
      item.conversationId,
    )) {
      await markJob(
        job.id,
        job.workspaceId,
        "skipped",
        autoReplyLoopGuardCode,
      );
      return;
    }
    if (await hasNewerPendingConversationJob(job, item)) {
      await markJob(
        job.id,
        job.workspaceId,
        "skipped",
        autoReplySupersededCode,
      );
      return;
    }
    const reservation = await reserveMetaInboxReply(job.workspaceId, item.id);
    if (reservation !== "reserved") {
      if (reservation === "in_progress") {
        await markJob(
          job.id,
          job.workspaceId,
          "skipped",
          "MANUAL_REPLY_IN_PROGRESS",
        );
        return;
      }
      await markJob(
        job.id,
        job.workspaceId,
        reservation === "unknown" ? "unknown" : "skipped",
        reservation === "unknown"
          ? "META_SEND_RESULT_UNKNOWN"
          : "ITEM_ALREADY_REPLIED",
      );
      return;
    }
    const [sending] = await db
      .update(menaMetaAutoReplyJobs)
      .set({
        status: "sending",
        leaseExpiresAt: new Date(Date.now() + leaseMs),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(menaMetaAutoReplyJobs.id, job.id),
          eq(menaMetaAutoReplyJobs.workspaceId, job.workspaceId),
          eq(menaMetaAutoReplyJobs.status, "processing"),
          // A worker that lost its lease (slow model call, GC pause) must not
          // send: another worker reclaimed the job, and the same customer would
          // otherwise get the reply twice.
          eq(menaMetaAutoReplyJobs.attempts, job.attempts),
          gt(menaMetaAutoReplyJobs.leaseExpiresAt, new Date()),
        ),
      )
      .returning({ id: menaMetaAutoReplyJobs.id });
    if (!sending) {
      await releaseMetaInboxReplyReservation(
        job.workspaceId,
        item.id,
        "available",
      );
      return;
    }

    const pageAccessToken = await getAccessToken();
    externalSendStarted = true;
    const replyExternalIds: string[] = [];
    // Finding 3: send the text bubble BEFORE attachment bubbles so the buyer
    // reads the explanation first (and an image-attachment failure never leaves
    // unexplained photos with no answer).
    const replyText = reply;
    if (replyText.trim() || replyImages.length === 0) {
      externalSendStarted = true;
      const result = await sendMetaInboxReply({
        platform: item.platform,
        kind: item.kind,
        pageId: connection.pageId,
        instagramUserId: connection.instagramUserId,
        recipientId: item.conversationId,
        externalId: item.externalId,
        accessToken: pageAccessToken,
        text: replyText,
      });
      const textReplyExternalId =
        (typeof result.message_id === "string" && result.message_id) ||
        (typeof result.id === "string" && result.id);
      if (textReplyExternalId) replyExternalIds.push(textReplyExternalId);
      externalSendSucceeded = true;
    }
    for (const imageUrl of replyImages) {
      externalSendStarted = true;
      const imageResult = await sendMetaInboxReply({
        platform: item.platform,
        kind: "message",
        pageId: connection.pageId,
        instagramUserId: connection.instagramUserId,
        recipientId: item.conversationId,
        externalId: item.externalId,
        accessToken: pageAccessToken,
        text: "",
        imageUrl,
      });
      const id =
        (typeof imageResult.message_id === "string" &&
          imageResult.message_id) ||
        (typeof imageResult.id === "string" && imageResult.id);
      if (id) replyExternalIds.push(id);
      externalSendSucceeded = true;
    }
    const replyExternalId = replyExternalIds.join(",").slice(0, 1000) || null;
    const repliedAt = new Date();
    const saved = await completeMetaInboxReply(job.workspaceId, item.id, {
      text: replyText,
      externalId: replyExternalId,
      repliedAt,
    });
    if (!saved) {
      await releaseMetaInboxReplyReservation(
        job.workspaceId,
        item.id,
        "unknown",
      );
      await markJob(
        job.id,
        job.workspaceId,
        "unknown",
        "META_SEND_RESULT_UNKNOWN",
      );
      return;
    }
    await markJob(job.id, job.workspaceId, "sent", null);
    await recordAutoReplyDecision({
      table: "meta",
      id: job.id,
      workspaceId: job.workspaceId,
      decision: sentAutoReplyDecision(generation.decision),
    });
  } catch (error) {
    if (
      externalSendStarted &&
      error instanceof MetaInboxGraphError &&
      (error.networkFailure ||
        (error.status !== undefined && error.status >= 500))
    ) {
      await releaseMetaInboxReplyReservation(
        job.workspaceId,
        item.id,
        "unknown",
      );
      await markJob(
        job.id,
        job.workspaceId,
        "unknown",
        "META_SEND_RESULT_UNKNOWN",
      );
      return;
    }
    if (
      externalSendStarted &&
      (externalSendSucceeded ||
        !(error instanceof MetaInboxGraphError && error.status === 429))
    ) {
      await releaseMetaInboxReplyReservation(
        job.workspaceId,
        item.id,
        "unknown",
      );
      await markJob(
        job.id,
        job.workspaceId,
        "unknown",
        "META_SEND_RESULT_UNKNOWN",
      );
      return;
    }
    await releaseMetaInboxReplyReservation(
      job.workspaceId,
      item.id,
      "available",
    );
    await retryOrFail(job, error);
  }
}

export async function processMetaAutoReplyQueue(limit = 5): Promise<number> {
  await recoverMetaInboundScheduling();
  if (processing) return 0;
  processing = true;
  let processed = 0;
  try {
    for (let count = 0; count < limit; count += 1) {
      const job = await claimNextMetaAutoReplyJob();
      if (!job) break;
      processed += 1;
      try {
        await processJob(job);
      } catch (error) {
        logger.error(
          { err: error, workspaceId: job.workspaceId, jobId: job.id },
          "Meta automatic reply worker failed",
        );
        await markJob(
          job.id,
          job.workspaceId,
          "failed",
          "WORKER_PROCESSING_FAILED",
        );
      }
    }
    return processed;
  } finally {
    processing = false;
  }
}

export function createMetaAutoReplyJobId(): string {
  return randomUUID();
}


/**
 * The auto reply was generated but failed the deterministic fact check even
 * after one self-correction pass. Persist the best rejected suggestion on the
 * inbox item so the merchant sees it in the conversation and can send it
 * (or something else) manually. Never sent automatically.
 */
async function stashMetaAutoReplyDraft(input: {
  itemId: string;
  workspaceId: string;
  text: string;
  code: string | null;
}): Promise<void> {
  try {
    await db
      .update(menaMetaInboxItems)
      .set({
        metadata: sql`coalesce(${menaMetaInboxItems.metadata}, '{}'::jsonb)
          || ${JSON.stringify({
            autoReplyDraft: {
              text: input.text,
              code: input.code,
              at: new Date().toISOString(),
            },
          })}::jsonb`,
      })
      .where(
        and(
          eq(menaMetaInboxItems.id, input.itemId),
          eq(menaMetaInboxItems.workspaceId, input.workspaceId),
        ),
      );
  } catch (error) {
    logger.warn(
      {
        workspaceId: input.workspaceId,
        itemId: input.itemId,
        errorCode:
          error instanceof Error ? error.message : "DRAFT_STASH_FAILED",
      },
      "Failed to store the withheld auto-reply draft for merchant review",
    );
  }
}
