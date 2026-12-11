import { randomUUID } from "node:crypto";
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { Router } from "express";
import {
  db,
  menaMetaAutoReplyJobs,
  menaMetaAutoReplySettings,
  menaMetaConnections,
  menaMetaInboxItems,
  menaMetaWebhookSubscriptions,
  productPublicationJobs,
  posts,
  productPosts,
  products,
} from "@workspace/db";
import { requireOwnerId } from "../lib/owner-access";
import { classifyAiRouteError } from "../lib/ai-route-error";
import { logger } from "../lib/logger";
import {
  metaAutoReplyPermission,
  missingMetaIntegrationPermissions,
  type MetaIntegration,
} from "../lib/meta-oauth";
import { isRecord } from "../lib/value-utils.ts";
import { metaInboundDiagnostics } from "../lib/inbound-diagnostics";
import { fetchInboundWebhookAttempts } from "../lib/inbound-delivery-log";
import { requireWorkspace, requestWorkspaceId } from "../lib/workspace-context";
import {
  generateMetaAutoReply,
  metaPostSearchText,
  requestedMetaProductImages,
} from "../lib/meta-auto-reply";
import {
  resolveAutoReplyCatalogContext,
  toMetaAutoReplyProductContext,
} from "../lib/auto-reply-catalog";
import {
  mediaRequestOrigin,
  mediaUrls,
  productMediaPreviews,
} from "./product-route-helpers";
import { autoReplySettingsHash } from "../lib/whatsapp-auto-reply-policy";

const router = Router();

const defaults = {
  enabled: false,
  facebookMessagesEnabled: false,
  facebookCommentsEnabled: false,
  instagramMessagesEnabled: false,
  instagramCommentsEnabled: false,
  language: "ar" as const,
  tone: "friendly_professional" as const,
  instructions: "",
};

type ParsedSettings = {
  enabled: boolean;
  facebookMessagesEnabled: boolean;
  facebookCommentsEnabled: boolean;
  instagramMessagesEnabled: boolean;
  instagramCommentsEnabled: boolean;
  language: "ar" | "match_customer";
  tone: "friendly_professional" | "concise" | "formal";
  instructions: string;
};

function parseSettings(value: unknown): ParsedSettings | null {
  if (!isRecord(value)) return null;
  const {
    enabled,
    facebookMessagesEnabled,
    facebookCommentsEnabled,
    instagramMessagesEnabled,
    instagramCommentsEnabled,
    language,
    tone,
    instructions,
  } = value;
  if (
    typeof enabled !== "boolean" ||
    typeof facebookMessagesEnabled !== "boolean" ||
    typeof facebookCommentsEnabled !== "boolean" ||
    typeof instagramMessagesEnabled !== "boolean" ||
    typeof instagramCommentsEnabled !== "boolean" ||
    (language !== "ar" && language !== "match_customer") ||
    (tone !== "friendly_professional" &&
      tone !== "concise" &&
      tone !== "formal") ||
    typeof instructions !== "string" ||
    instructions.length > 2000
  ) {
    return null;
  }
  return {
    enabled,
    facebookMessagesEnabled,
    facebookCommentsEnabled,
    instagramMessagesEnabled,
    instagramCommentsEnabled,
    language,
    tone,
    instructions: instructions.trim(),
  };
}

async function integrationReadiness(
  workspaceId: string,
  platform: MetaIntegration,
  connection: typeof menaMetaConnections.$inferSelect | undefined,
) {
  const [subscription] = await db
    .select()
    .from(menaMetaWebhookSubscriptions)
    .where(
      and(
        eq(menaMetaWebhookSubscriptions.workspaceId, workspaceId),
        eq(menaMetaWebhookSubscriptions.platform, platform),
      ),
    )
    .limit(1);
  const accountId =
    platform === "facebook" ? connection?.pageId : connection?.instagramUserId;
  const subscriptionReady = Boolean(
    accountId &&
    subscription?.accountId === accountId &&
    subscription.subscribedAt,
  );
  const subscribedFields = subscription?.subscribedFields ?? [];
  const messagesSubscriptionReady =
    subscriptionReady && subscribedFields.includes("messages");
  const commentsSubscriptionReady =
    subscriptionReady &&
    subscribedFields.includes(platform === "facebook" ? "feed" : "comments");
  const tokenReady = Boolean(
    connection?.authorizationVerifiedAt &&
    (!connection.accessTokenExpiresAt ||
      connection.accessTokenExpiresAt > new Date()),
  );
  const webhookConfigured = Boolean(
    process.env.MENA_META_WEBHOOK_VERIFY_TOKEN?.trim(),
  );
  const permissions = connection
    ? missingMetaIntegrationPermissions(platform, connection.grantedPermissions)
    : [];
  const messagePermission = metaAutoReplyPermission(platform, "message");
  const commentPermission = metaAutoReplyPermission(platform, "comment");
  const integrationReady = Boolean(
    accountId && tokenReady && subscriptionReady && webhookConfigured,
  );
  const aiConfigured = Boolean(
    process.env.OPENAI_API_KEY?.trim() || process.env.GEMINI_API_KEY?.trim(),
  );
  return {
    connected: Boolean(accountId),
    tokenReady,
    webhookConfigured,
    subscriptionReady,
    messagesSubscriptionReady,
    commentsSubscriptionReady,
    aiConfigured,
    messagesReady:
      integrationReady &&
      messagesSubscriptionReady &&
      aiConfigured &&
      !permissions.includes(messagePermission),
    commentsReady:
      integrationReady &&
      commentsSubscriptionReady &&
      aiConfigured &&
      !permissions.includes(commentPermission),
    missingPermissions: permissions,
  };
}

function readinessMessage(
  readiness: Awaited<ReturnType<typeof integrationReadiness>>,
  platform: MetaIntegration,
  kind: "message" | "comment",
): string | null {
  if (!readiness.connected) return "اربط حساب المنصة أولًا.";
  if (!readiness.tokenReady) {
    return "تحقق من صلاحيات الحساب أو أعد ربطه من صفحة المصادر.";
  }
  if (
    kind === "message"
      ? !readiness.messagesSubscriptionReady
      : !readiness.commentsSubscriptionReady
  ) {
    return "فعّل اشتراك استقبال التفاعلات لهذا الحساب من صندوق الوارد.";
  }
  if (!readiness.aiConfigured) {
    return "خدمة الذكاء الاصطناعي غير مهيأة على الخادم.";
  }
  const permission = metaAutoReplyPermission(platform, kind);
  if (readiness.missingPermissions.includes(permission)) {
    return `الصلاحية ${permission} غير ممنوحة للحساب.`;
  }
  return null;
}

const historicalCommentWindowMs = 24 * 60 * 60 * 1000;
const historicalCommentBatchLimit = 20;

async function historicalCommentCandidates(
  workspaceId: string,
  platform: MetaIntegration,
  accountId: string,
  requestOrigin?: string,
) {
  const platformPostId = sql<string>`${posts.publishResults}->${platform}->>'postId'`;
  const platformPublished =
    platform === "facebook"
      ? sql`${posts.publishResults}->'facebook'->>'status' = 'published'`
      : sql`${posts.publishResults}->'instagram'->>'status' = 'published'`;
  const published = or(eq(posts.status, "published"), platformPublished);
  const rows = await db
    .select({
      id: posts.id,
      externalPostId: platformPostId,
      title: posts.title,
      body: posts.body,
      mediaUrls: posts.mediaUrls,
      createdAt: posts.createdAt,
      productName: products.name,
    })
    .from(posts)
    .innerJoin(
      productPosts,
      and(
        eq(productPosts.workspaceId, posts.workspaceId),
        eq(productPosts.postId, posts.id),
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
        eq(posts.workspaceId, workspaceId),
        published,
        isNotNull(platformPostId),
        ne(platformPostId, ""),
        eq(products.status, "active"),
        isNotNull(products.verifiedAt),
      ),
    )
    .orderBy(desc(posts.updatedAt));
  const productPublicationRows = await db
    .select({
      id: posts.id,
      externalPostId: platformPostId,
      title: posts.title,
      body: posts.body,
      mediaUrls: posts.mediaUrls,
      createdAt: posts.createdAt,
      productName: products.name,
    })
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
        eq(productPublicationJobs.channel, platform),
        eq(productPublicationJobs.accountId, accountId),
        eq(productPublicationJobs.status, "published"),
        isNotNull(productPublicationJobs.postId),
        eq(posts.workspaceId, workspaceId),
        published,
        isNotNull(platformPostId),
        ne(platformPostId, ""),
        eq(products.status, "active"),
        isNotNull(products.verifiedAt),
      ),
    )
    .orderBy(desc(posts.updatedAt));
  const grouped = new Map<
    string,
    {
      id: string;
      externalPostId: string;
      title: string;
      body: string;
      mediaUrls: string[];
      createdAt: Date;
      productNames: Set<string>;
    }
  >();
  for (const row of [...rows, ...productPublicationRows]) {
    let post = grouped.get(row.id);
    if (!post) {
      post = {
        id: row.id,
        externalPostId: row.externalPostId,
        title: row.title,
        body: row.body,
        mediaUrls: mediaUrls(row.mediaUrls),
        createdAt: row.createdAt,
        productNames: new Set(),
      };
      grouped.set(row.id, post);
    }
    post.productNames.add(row.productName);
  }
  if (!grouped.size) return [];

  const inboxItems = menaMetaInboxItems;
  const jobs = menaMetaAutoReplyJobs;
  const comments = await db
    .select({
      id: inboxItems.id,
      conversationId: inboxItems.conversationId,
    })
    .from(inboxItems)
    .leftJoin(
      jobs,
      and(
        eq(jobs.workspaceId, inboxItems.workspaceId),
        eq(jobs.inboxItemId, inboxItems.id),
      ),
    )
    .where(
      and(
        eq(inboxItems.workspaceId, workspaceId),
        eq(inboxItems.platform, platform),
        eq(inboxItems.kind, "comment"),
        inArray(
          inboxItems.conversationId,
          [...grouped.values()].map((post) => post.externalPostId),
        ),
        inArray(
          inboxItems.parentId,
          [...grouped.values()].map((post) => post.externalPostId),
        ),
        gte(
          inboxItems.occurredAt,
          new Date(Date.now() - historicalCommentWindowMs),
        ),
        isNull(inboxItems.replyText),
        isNull(inboxItems.replyStatus),
        isNotNull(inboxItems.actorId),
        ne(inboxItems.actorId, accountId),
        isNull(jobs.id),
      ),
    );
  const commentsByPost = new Map<string, string[]>();
  for (const comment of comments) {
    const ids = commentsByPost.get(comment.conversationId) ?? [];
    ids.push(comment.id);
    commentsByPost.set(comment.conversationId, ids);
  }
  const allMediaIds = [
    ...new Set(
      [...grouped.values()].flatMap((post) => post.mediaUrls.slice(0, 4)),
    ),
  ];
  const previews = await productMediaPreviews(
    workspaceId,
    allMediaIds,
    requestOrigin,
  );
  const previewById = new Map(previews.map((preview) => [preview.id, preview]));
  const candidates = [...grouped.values()].map((post) => ({
    id: post.id,
    title: post.title,
    body: post.body,
    createdAt: post.createdAt.toISOString(),
    imageUrl:
      post.mediaUrls
        .slice(0, 4)
        .map((id) => previewById.get(id))
        .find((preview) => preview?.mediaType === "image")?.url ?? null,
    products: [...post.productNames],
    eligibleCommentCount: commentsByPost.get(post.externalPostId)?.length ?? 0,
    eligibleCommentIds: commentsByPost.get(post.externalPostId) ?? [],
  }));
  return candidates.sort(
    (left, right) =>
      right.eligibleCommentCount - left.eligibleCommentCount ||
      Date.parse(right.createdAt) - Date.parse(left.createdAt),
  );
}

router.get(
  "/social/meta-auto-replies/historical-comments",
  requireWorkspace,
  async (req, res) => {
    if (!requireOwnerId(req, res)) return;
    const workspaceId = requestWorkspaceId(req);
    const [[settings], [connection]] = await Promise.all([
      db
        .select()
        .from(menaMetaAutoReplySettings)
        .where(eq(menaMetaAutoReplySettings.workspaceId, workspaceId))
        .limit(1),
      db
        .select()
        .from(menaMetaConnections)
        .where(eq(menaMetaConnections.workspaceId, workspaceId))
        .limit(1),
    ]);
    const platforms = {} as Record<
      MetaIntegration,
      {
        ready: boolean;
        reason: string | null;
        posts: Array<{
          id: string;
          title: string;
          body: string;
          createdAt: string;
          imageUrl: string | null;
          products: string[];
          eligibleCommentCount: number;
        }>;
      }
    >;
    for (const platform of ["facebook", "instagram"] as const) {
      const commentReplyEnabled = Boolean(
        settings?.enabled &&
        (platform === "facebook"
          ? settings.facebookCommentsEnabled
          : settings.instagramCommentsEnabled),
      );
      const readiness = await integrationReadiness(
        workspaceId,
        platform,
        connection,
      );
      const ready = commentReplyEnabled && readiness.commentsReady;
      const accountId =
        platform === "facebook"
          ? connection?.pageId
          : connection?.instagramUserId;
      const candidates =
        ready && accountId
          ? await historicalCommentCandidates(
              workspaceId,
              platform,
              accountId,
              mediaRequestOrigin(req),
            )
          : [];
      platforms[platform] = {
        ready,
        reason: !commentReplyEnabled
          ? "فعّل الرد الآلي على تعليقات هذه المنصة أولًا."
          : readinessMessage(readiness, platform, "comment"),
        posts: candidates.map(
          ({
            id,
            title,
            body,
            createdAt,
            imageUrl,
            products: productNames,
            eligibleCommentCount,
          }) => ({
            id,
            title,
            body,
            createdAt,
            imageUrl,
            products: productNames,
            eligibleCommentCount,
          }),
        ),
      };
    }
    res.json({ platforms });
  },
);

router.post(
  "/social/meta-auto-replies/historical-comments",
  requireWorkspace,
  async (req, res) => {
    const ownerId = requireOwnerId(req, res);
    if (!ownerId) return;
    const platform = req.body?.platform;
    const allEligible = req.body?.allEligible === true;
    const postIds = req.body?.postIds;
    if (
      (platform !== "facebook" && platform !== "instagram") ||
      (allEligible
        ? postIds !== undefined
        : !Array.isArray(postIds) ||
          postIds.length < 1 ||
          postIds.length > 100 ||
          postIds.some((id) => typeof id !== "string" || !id.trim()))
    ) {
      res.status(400).json({ error: "حدد منصة ومنشورات صالحة للمعالجة." });
      return;
    }
    const selectedPostIds = allEligible ? [] : (postIds as string[]);
    if (
      !allEligible &&
      new Set(selectedPostIds).size !== selectedPostIds.length
    ) {
      res.status(400).json({ error: "تحتوي القائمة على منشورات مكررة." });
      return;
    }
    const workspaceId = requestWorkspaceId(req);
    const [[settings], [connection]] = await Promise.all([
      db
        .select()
        .from(menaMetaAutoReplySettings)
        .where(eq(menaMetaAutoReplySettings.workspaceId, workspaceId))
        .limit(1),
      db
        .select()
        .from(menaMetaConnections)
        .where(eq(menaMetaConnections.workspaceId, workspaceId))
        .limit(1),
    ]);
    const enabled = Boolean(
      settings?.enabled &&
      (platform === "facebook"
        ? settings.facebookCommentsEnabled
        : settings.instagramCommentsEnabled),
    );
    const readiness = await integrationReadiness(
      workspaceId,
      platform,
      connection,
    );
    const accountId =
      platform === "facebook"
        ? connection?.pageId
        : connection?.instagramUserId;
    if (!enabled || !readiness.commentsReady || !accountId) {
      res.status(409).json({
        error:
          "تعذر بدء المعالجة. تحقق من تفعيل الرد على تعليقات المنصة وصلاحية الحساب واشتراك Webhook.",
      });
      return;
    }
    const candidates = await historicalCommentCandidates(
      workspaceId,
      platform,
      accountId,
      mediaRequestOrigin(req),
    );
    const selected = allEligible
      ? candidates.filter((post) => post.eligibleCommentCount > 0)
      : candidates.filter((post) => selectedPostIds.includes(post.id));
    if (
      (!allEligible && selected.length !== selectedPostIds.length) ||
      selected.some((post) => post.eligibleCommentCount === 0)
    ) {
      res.status(409).json({
        error:
          "تغيرت أهلية بعض المنشورات أو لم تعد تحتوي على تعليقات مؤهلة. حدّث القائمة وحاول مجددًا.",
      });
      return;
    }
    const totalEligibleComments = selected.reduce(
      (total, post) => total + post.eligibleCommentCount,
      0,
    );
    if (!totalEligibleComments) {
      res.status(409).json({
        error: "لا توجد تعليقات مؤهلة متبقية للرد ضمن الفترة المحددة.",
      });
      return;
    }
    if (!allEligible && totalEligibleComments > historicalCommentBatchLimit) {
      res.status(400).json({
        error: `الحد الأقصى للدفعة ${historicalCommentBatchLimit} تعليقًا. قلل عدد المنشورات المحددة ثم أعد المحاولة.`,
      });
      return;
    }
    const inboxItemIds = selected.flatMap((post) => post.eligibleCommentIds);
    const queuedCount = await db.transaction(async (transaction) => {
      let totalQueued = 0;
      for (
        let offset = 0;
        offset < inboxItemIds.length;
        offset += historicalCommentBatchLimit
      ) {
        const batch = inboxItemIds.slice(
          offset,
          offset + historicalCommentBatchLimit,
        );
        const queued = await transaction
          .insert(menaMetaAutoReplyJobs)
          .values(
            batch.map((inboxItemId) => ({
              id: randomUUID(),
              ownerId,
              workspaceId,
              inboxItemId,
            })),
          )
          .onConflictDoNothing()
          .returning({ id: menaMetaAutoReplyJobs.id });
        totalQueued += queued.length;
      }
      return totalQueued;
    });
    res.status(202).json({
      queuedCount,
      batchCount: Math.ceil(queuedCount / historicalCommentBatchLimit),
    });
  },
);

router.get("/social/meta-auto-replies", requireWorkspace, async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  const workspaceId = requestWorkspaceId(req);
  if (!ownerId) return;
  const [[settings], [connection]] = await Promise.all([
    db
      .select()
      .from(menaMetaAutoReplySettings)
      .where(eq(menaMetaAutoReplySettings.workspaceId, workspaceId))
      .limit(1),
    db
      .select()
      .from(menaMetaConnections)
      .where(eq(menaMetaConnections.workspaceId, workspaceId))
      .limit(1),
  ]);
  const [facebook, instagram] = await Promise.all([
    integrationReadiness(workspaceId, "facebook", connection),
    integrationReadiness(workspaceId, "instagram", connection),
  ]);
  // Whether anything ever arrived from Meta. The settings can be fully enabled
  // and the connection verified while no event reaches the server (app still in
  // Development mode, callback URL pointing elsewhere), and the merchant has no
  // way to see that difference without these counters.
  const [[inboxSummary], inboxByPlatform, autoReplyJobCounts, subscriptions] =
    await Promise.all([
      db
        .select({
          lastAt: sql<string | null>`max(${menaMetaInboxItems.occurredAt})`,
          total: sql<number>`count(*)::int`,
        })
        .from(menaMetaInboxItems)
        .where(eq(menaMetaInboxItems.workspaceId, workspaceId)),
      db
        .select({
          platform: menaMetaInboxItems.platform,
          total: sql<number>`count(*)::int`,
        })
        .from(menaMetaInboxItems)
        .where(eq(menaMetaInboxItems.workspaceId, workspaceId))
        .groupBy(menaMetaInboxItems.platform),
      db
        .select({
          status: menaMetaAutoReplyJobs.status,
          total: sql<number>`count(*)::int`,
        })
        .from(menaMetaAutoReplyJobs)
        .where(eq(menaMetaAutoReplyJobs.workspaceId, workspaceId))
        .groupBy(menaMetaAutoReplyJobs.status),
      db
        .select({
          platform: menaMetaWebhookSubscriptions.platform,
          accountId: menaMetaWebhookSubscriptions.accountId,
          subscribedFields: menaMetaWebhookSubscriptions.subscribedFields,
          subscribedAt: menaMetaWebhookSubscriptions.subscribedAt,
          lastErrorCode: menaMetaWebhookSubscriptions.lastErrorCode,
        })
        .from(menaMetaWebhookSubscriptions)
        .where(eq(menaMetaWebhookSubscriptions.workspaceId, workspaceId)),
    ]);
  // Recorded Meta webhook calls, including the server-wide refusals that carry
  // no workspace: a rejected signature happens before the object type is read,
  // and it is the one attempt that explains "Meta is calling but nothing is
  // stored" for every merchant on the deployment at once.
  // Error codes of the reply jobs still waiting, for the same reason: a job
  // postponed by an exhausted quota is `queued` like any other.
  const waitingJobRows = await db
    .select({ errorCode: menaMetaAutoReplyJobs.errorCode })
    .from(menaMetaAutoReplyJobs)
    .where(
      and(
        eq(menaMetaAutoReplyJobs.workspaceId, workspaceId),
        inArray(menaMetaAutoReplyJobs.status, ["queued", "processing"]),
      ),
    )
    .limit(500);
  const webhookAttempts = await fetchInboundWebhookAttempts({
    workspaceId,
    platforms: ["facebook", "instagram"],
    accountIds: [
      ...subscriptions.map((subscription) => subscription.accountId),
      connection?.pageId ?? "",
      connection?.instagramUserId ?? "",
    ],
    includeUnattributed: true,
  });
  const inbound = metaInboundDiagnostics({
    lastInboxItemAt: inboxSummary?.lastAt ? new Date(inboxSummary.lastAt) : null,
    inboxItemCount: inboxSummary?.total ?? 0,
    inboxCountsByPlatform: inboxByPlatform,
    autoReplyJobCounts,
    subscriptions,
    verifyTokenConfigured: Boolean(
      process.env.MENA_META_WEBHOOK_VERIFY_TOKEN?.trim(),
    ),
    appSecretConfigured: Boolean(process.env.FACEBOOK_APP_SECRET?.trim()),
    webhookAttempts,
    queuedJobErrorCodes: waitingJobRows.map((row) => row.errorCode),
  });
  res.json({
    settings: settings
      ? {
          enabled: settings.enabled,
          facebookMessagesEnabled: settings.facebookMessagesEnabled,
          facebookCommentsEnabled: settings.facebookCommentsEnabled,
          instagramMessagesEnabled: settings.instagramMessagesEnabled,
          instagramCommentsEnabled: settings.instagramCommentsEnabled,
          language: settings.language,
          tone: settings.tone,
          instructions: settings.instructions,
        }
      : defaults,
    readiness: { facebook, instagram },
    inbound,
  });
});

router.put("/social/meta-auto-replies", requireWorkspace, async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  const workspaceId = requestWorkspaceId(req);
  if (!ownerId) return;
  const settings = parseSettings(req.body);
  if (!settings) {
    res.status(400).json({ error: "إعدادات الرد الآلي غير صالحة." });
    return;
  }
  const anyEnabled = Object.entries(settings).some(
    ([key, value]) => key.endsWith("Enabled") && value === true,
  );
  if (settings.enabled && !anyEnabled) {
    res.status(400).json({
      error: "فعّل قناة واحدة على الأقل قبل تشغيل الرد الآلي.",
      code: "META_AUTO_REPLY_CHANNEL_REQUIRED",
    });
    return;
  }
  const [connection] = await db
    .select()
    .from(menaMetaConnections)
    .where(eq(menaMetaConnections.workspaceId, workspaceId))
    .limit(1);
  if (settings.enabled && anyEnabled && !connection) {
    res.status(409).json({ error: "اربط حساب Meta أولاً." });
    return;
  }
  const [facebook, instagram] = await Promise.all([
    integrationReadiness(workspaceId, "facebook", connection),
    integrationReadiness(workspaceId, "instagram", connection),
  ]);
  const requested = [
    {
      enabled: settings.facebookMessagesEnabled,
      ready: facebook.messagesReady,
      platform: "Facebook",
    },
    {
      enabled: settings.facebookCommentsEnabled,
      ready: facebook.commentsReady,
      platform: "Facebook",
    },
    {
      enabled: settings.instagramMessagesEnabled,
      ready: instagram.messagesReady,
      platform: "Instagram",
    },
    {
      enabled: settings.instagramCommentsEnabled,
      ready: instagram.commentsReady,
      platform: "Instagram",
    },
  ];
  const unavailable = requested.find(
    ({ enabled, ready }) => settings.enabled && enabled && !ready,
  );
  if (unavailable) {
    res.status(409).json({
      error: `تعذر التفعيل على ${unavailable.platform}. تحقق من الصلاحيات الممنوحة، والاشتراك في Webhook، وإعدادات مزود الذكاء الاصطناعي.`,
      code: "META_AUTO_REPLY_NOT_READY",
    });
    return;
  }

  const [existingSettings] = await db
    .select({
      language: menaMetaAutoReplySettings.language,
      tone: menaMetaAutoReplySettings.tone,
      instructions: menaMetaAutoReplySettings.instructions,
      autoReplyTestedHash: menaMetaAutoReplySettings.autoReplyTestedHash,
    })
    .from(menaMetaAutoReplySettings)
    .where(eq(menaMetaAutoReplySettings.workspaceId, workspaceId))
    .limit(1);
  const settingsHash = autoReplySettingsHash(settings);
  const settingsChanged =
    !existingSettings ||
    existingSettings.language !== settings.language ||
    existingSettings.tone !== settings.tone ||
    (existingSettings.instructions ?? "") !== settings.instructions;
  // Enabling requires a successful test with these exact settings, same
  // contract as the WhatsApp channel: a reply that was never previewed with
  // this language/tone/instructions tuple must not reach customers.
  if (
    settings.enabled &&
    anyEnabled &&
    existingSettings?.autoReplyTestedHash !== settingsHash
  ) {
    res.status(409).json({
      error: "اختبر الرد بهذه الإعدادات أولاً قبل تفعيل الإرسال الآلي.",
      code: "META_AUTO_REPLY_NOT_TESTED",
    });
    return;
  }
  const clearTestedHash = settingsChanged && !settings.enabled;
  const saved = await db.transaction(async (transaction) => {
    const [updated] = await transaction
      .insert(menaMetaAutoReplySettings)
      .values({
        id: randomUUID(),
        ownerId,
        workspaceId,
        ...settings,
        ...(clearTestedHash ? { autoReplyTestedHash: null } : {}),
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: menaMetaAutoReplySettings.workspaceId,
        set: {
          ...settings,
          ...(clearTestedHash ? { autoReplyTestedHash: null } : {}),
          updatedAt: new Date(),
        },
      })
      .returning();
    if (!updated) return undefined;
    if (!settings.enabled) {
      await transaction
        .update(menaMetaAutoReplyJobs)
        .set({
          status: "skipped",
          errorCode: "AUTOMATION_DISABLED",
          leaseExpiresAt: null,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(menaMetaAutoReplyJobs.workspaceId, workspaceId),
            eq(menaMetaAutoReplyJobs.status, "queued"),
          ),
        );
    }
    return updated;
  });
  if (!saved) {
    res.status(500).json({ error: "تعذر حفظ إعدادات الرد الآلي." });
    return;
  }
  res.json({
    enabled: saved.enabled,
    facebookMessagesEnabled: saved.facebookMessagesEnabled,
    facebookCommentsEnabled: saved.facebookCommentsEnabled,
    instagramMessagesEnabled: saved.instagramMessagesEnabled,
    instagramCommentsEnabled: saved.instagramCommentsEnabled,
    language: saved.language,
    tone: saved.tone,
    instructions: saved.instructions,
  });
});

router.post(
  "/social/meta-auto-replies/test",
  requireWorkspace,
  async (req, res) => {
    const ownerId = requireOwnerId(req, res);
    const workspaceId = requestWorkspaceId(req);
    if (!ownerId) return;
    const message =
      typeof req.body?.message === "string" ? req.body.message.trim() : "";
    const platform =
      req.body?.platform === "facebook" ? "facebook" : "instagram";
    const kind = req.body?.kind === "comment" ? "comment" : "message";
    const settings = parseSettings(req.body?.settings ?? req.body);
    if (!message || message.length > 1000) {
      res
        .status(400)
        .json({ error: "أدخل رسالة اختبار صالحة (حتى 1000 حرف)." });
      return;
    }
    if (!settings) {
      res.status(400).json({ error: "إعدادات الرد غير صالحة." });
      return;
    }
    const aiConfigured = Boolean(
      process.env.OPENAI_API_KEY?.trim() || process.env.GEMINI_API_KEY?.trim(),
    );
    if (!aiConfigured) {
      const classified = classifyAiRouteError(new Error("MISSING_AI_API_KEY"));
      res.status(classified.status).json({ error: classified.message });
      return;
    }
    try {
      let matchingProduct = null;
      let catalogSummary: Awaited<
        ReturnType<typeof resolveAutoReplyCatalogContext>
      >["catalogSummary"] = [];
      let matchingProductCandidates: Awaited<
        ReturnType<typeof resolveAutoReplyCatalogContext>
      >["matchingProductCandidates"] = [];
      let totalVerifiedProducts: number | null = null;
      let isNewArrivalsQuery = false;
      const context = [{ role: "customer" as const, text: message.slice(0, 2000) }];
      try {
        const catalogContext = await resolveAutoReplyCatalogContext({
          workspaceId,
          currentMessage: message,
          searchText: metaPostSearchText(message, context),
          allowBrowseSummary: true,
        });
        matchingProduct = catalogContext.matchingProduct
          ? toMetaAutoReplyProductContext(catalogContext.matchingProduct)
          : null;
        catalogSummary = catalogContext.catalogSummary;
        matchingProductCandidates = catalogContext.matchingProductCandidates;
        totalVerifiedProducts = catalogContext.totalVerifiedProducts;
        isNewArrivalsQuery = catalogContext.isNewArrivalsQuery;
      } catch {
        // ignore product lookup error during test
      }

      const customerRequestedImages =
        kind === "message" && requestedMetaProductImages(message, context);
      const reply = await generateMetaAutoReply({
        workspaceId,
        context,
        post: null,
        contactInfo: "",
        pageBusinessInfo: null,
        customerRequestedImages,
        productImagesWillBeSent: false,
        isFirstCustomerMessage: true,
        platform,
        kind,
        settings: {
          language: settings.language,
          tone: settings.tone,
          instructions: settings.instructions,
        },
        matchingProduct,
        catalogSummary,
        matchingProductCandidates,
        totalVerifiedProducts,
        isNewArrivalsQuery,
      });
      try {
        await db
          .insert(menaMetaAutoReplySettings)
          .values({
            id: randomUUID(),
            ownerId,
            workspaceId,
            ...parseSettings({
              ...settings,
              enabled: false,
              facebookMessagesEnabled: false,
              facebookCommentsEnabled: false,
              instagramMessagesEnabled: false,
              instagramCommentsEnabled: false,
            })!,
            autoReplyTestedHash: autoReplySettingsHash(settings),
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: menaMetaAutoReplySettings.workspaceId,
            set: {
              autoReplyTestedHash: autoReplySettingsHash(settings),
              updatedAt: new Date(),
            },
          });
      } catch (hashError) {
        // The test itself succeeded; a hash persistence failure must not
        // hide that from the merchant, only block the enable gate.
        logger.warn(
          { workspaceId, errorCode: hashError instanceof Error ? hashError.message : "UNKNOWN" },
          "Meta auto-reply test passed but the tested hash was not persisted",
        );
      }
      res.json({ reply, matchedProduct: matchingProduct?.name ?? null });
    } catch (error) {
      const classified = classifyAiRouteError(
        error,
        "تعذّر إنشاء الرد التجريبي الآن. أعد المحاولة بعد قليل.",
      );
      logger.error(
        { workspaceId, reason: classified.reason.slice(0, 80) },
        "Meta auto-reply test generation failed",
      );
      res.status(classified.status).json({ error: classified.message });
    }
  },
);

export default router;
