import { enqueueProductPublications, retryProductPublications } from "../lib/product-publication-enqueue.ts";
import { and, asc, eq, inArray } from "drizzle-orm";
import { Router } from "express";
import {
  db,
  menaMetaConnections,
  productPublicationJobs,
  products,
} from "@workspace/db";
import { missingMetaIntegrationPermissions } from "../lib/meta-oauth.ts";
import {
  buildProductPublicationMatrix,
  samePublicationMatrix,
  describeInFlightPublications,
  inFlightPublicationPairs,
  type ProductPublicationTarget,
} from "../lib/product-publishing-logic.ts";
import {
  missingProductFieldMessages,
  productPublicationBlockers,
} from "../lib/product-draft-policy.ts";
import { requireWorkspace, requestWorkspaceId, requestWorkspaceUserId } from "../lib/workspace-context.ts";
import { requireOwnerId } from "../lib/owner-access.ts";
import { requireProductWriter } from "../lib/product-intake-service.ts";
import { processProductPublicationQueue } from "../lib/product-publishing.ts";
import { productPostText, validateProductPostText } from "../lib/product-post-text.ts";
import { getSubscriptionOverview } from "../lib/subscriptions.ts";
import { logger } from "../lib/logger.ts";

const router = Router();
const MAX_PUBLISH_PRODUCTS = 50;

type Channel = ProductPublicationTarget["channel"];

function isChannel(value: unknown): value is Channel {
  return value === "facebook" || value === "instagram";
}

function publicationSummary(jobs: Array<{ status: string }>) {
  return {
    total: jobs.length,
    successful: jobs.filter((job) => job.status === "published").length,
    failed: jobs.filter((job) => job.status === "failed").length,
    inProgress: jobs.filter((job) =>
      job.status === "queued" || job.status === "processing",
    ).length,
    needsAction: jobs.filter((job) => job.status === "action_required").length,
  };
}

function publicationJobResponse(job: typeof productPublicationJobs.$inferSelect) {
  return {
    id: job.id,
    productId: job.productId,
    channel: job.channel,
    accountId: job.accountId,
    status: job.status,
    postId: job.postId,
    permalink: job.permalink,
    error: job.lastError,
    attempts: job.attempts,
    startedAt: job.startedAt?.toISOString() ?? null,
    completedAt: job.completedAt?.toISOString() ?? null,
    createdAt: job.createdAt.toISOString(),
  };
}

function connectionIssue(
  connection: typeof menaMetaConnections.$inferSelect,
  channel: Channel,
): string | null {
  if (!connection.authorizationVerifiedAt) return "META_PERMISSIONS_UNVERIFIED";
  if (
    connection.accessTokenExpiresAt &&
    connection.accessTokenExpiresAt <= new Date()
  ) return "META_TOKEN_EXPIRED";
  const missing = missingMetaIntegrationPermissions(
    channel,
    connection.grantedPermissions,
  );
  return missing.length ? `META_PERMISSIONS_MISSING:${missing.join(",")}` : null;
}

router.post(
  "/social/products/publish",
  requireWorkspace,
  requireProductWriter,
  async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  if (!ownerId) return;
  const body = req.body as Record<string, unknown> | null;
  const requestKey = typeof body?.requestKey === "string"
    ? body.requestKey.trim()
    : "";
  const productIds = Array.isArray(body?.productIds)
    ? [...new Set(body.productIds.filter((id): id is string =>
        typeof id === "string" && id.length > 0,
      ))]
    : [];
  const rawTargets = Array.isArray(body?.targets) ? body.targets : [];
  const targets = rawTargets.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const target = item as Record<string, unknown>;
    if (
      !isChannel(target.channel) ||
      typeof target.accountId !== "string" ||
      !target.accountId.trim()
    ) return [];
    return [{
      channel: target.channel,
      accountId: target.accountId.trim(),
    }];
  });
  if (
    !/^[A-Za-z0-9._:-]{8,128}$/.test(requestKey) ||
    productIds.length === 0 ||
    productIds.length > MAX_PUBLISH_PRODUCTS ||
    productIds.length !== (Array.isArray(body?.productIds) ? body.productIds.length : 0) ||
    targets.length === 0 ||
    targets.length !== rawTargets.length ||
    new Set(targets.map((target) => `${target.channel}:${target.accountId}`)).size !== targets.length
  ) {
    res.status(400).json({ error: "بيانات طلب النشر غير صالحة." });
    return;
  }

  const workspaceId = requestWorkspaceId(req);
  const requestedMatrix = buildProductPublicationMatrix(productIds, targets);
  const replyExisting = async () => {
    const existing = await db.select().from(productPublicationJobs).where(and(
      eq(productPublicationJobs.workspaceId, workspaceId),
      eq(productPublicationJobs.requestKey, requestKey),
    )).orderBy(asc(productPublicationJobs.createdAt));
    if (!existing.length) return false;
    if (!samePublicationMatrix(requestedMatrix, existing)) {
      res.status(409).json({ error: "مفتاح طلب النشر مستخدم لمنتجات أو حسابات مختلفة. ابدأ طلبًا جديدًا.", code: "PRODUCT_PUBLICATION_KEY_CONFLICT" });
    } else {
      res.status(202).json({ requestKey, jobs: existing.map(publicationJobResponse), summary: publicationSummary(existing) });
    }
    return true;
  };
  // A replay must return its original batch before quota or connection checks;
  // that batch may itself have spent the last unit in the meantime.
  if (await replyExisting()) return;
  const [connection] = await db
    .select()
    .from(menaMetaConnections)
    .where(eq(menaMetaConnections.workspaceId, workspaceId))
    .limit(1);
  if (!connection) {
    res.status(409).json({ error: "اربط حساب Meta قبل بدء النشر." });
    return;
  }
  for (const target of targets) {
    const expectedAccountId = target.channel === "facebook"
      ? connection.pageId
      : connection.instagramUserId;
    if (
      !expectedAccountId ||
      expectedAccountId !== target.accountId ||
      (target.channel === "instagram" && !connection.instagramUsername)
    ) {
      res.status(409).json({
        error: "أحد الحسابات المختارة لم يعد متصلًا أو لا يطابق اتصال مساحة العمل.",
      });
      return;
    }
    const issue = connectionIssue(connection, target.channel);
    if (issue) {
      res.status(409).json({
        error: target.channel === "instagram"
          ? "تحقق من صلاحيات Instagram أو أعد ربط حساب Meta."
          : "تحقق من صلاحيات Facebook أو أعد ربط حساب Meta.",
        code: issue,
      });
      return;
    }
  }

  const productRows = await db
    .select({
      id: products.id,
      name: products.name,
      description: products.description,
      price: products.price,
      currency: products.currency,
      availability: products.availability,
      mediaUrls: products.mediaUrls,
      status: products.status,
      verifiedAt: products.verifiedAt,
    })
    .from(products)
    .where(and(
      eq(products.workspaceId, workspaceId),
      inArray(products.id, productIds),
    ));
  if (productRows.length !== productIds.length) {
    res.status(404).json({ error: "بعض المنتجات المحددة غير موجودة." });
    return;
  }
  const publishableProducts = productRows.filter(
    (product) => product.status === "active" && product.verifiedAt !== null,
  );
  if (publishableProducts.length !== productIds.length) {
    res.status(409).json({
      error: "لا يمكن نشر المسودات أو المنتجات غير المعتمدة. راجع بيانات المنتجات واعتمدها أولًا.",
      code: "PRODUCTS_NOT_APPROVED",
    });
    return;
  }

  // An approved product can still be missing the price: the extraction drafts
  // keep whatever the message stated, and publishing a listing without a price
  // costs the merchant comments and orders he cannot fulfil.
  const incompleteProducts = publishableProducts.flatMap((product) => {
    const blockers = productPublicationBlockers({
      name: product.name,
      description: product.description,
      price: product.price,
      currency: product.currency,
      availability: product.availability,
      mediaUrls: product.mediaUrls,
    });
    return blockers.length
      ? [{
          id: product.id,
          name: product.name,
          missingFields: blockers,
          missingFieldMessages: missingProductFieldMessages(blockers),
        }]
      : [];
  });
  if (incompleteProducts.length > 0) {
    const first = incompleteProducts[0]!;
    res.status(409).json({
      error: `أكمل بيانات المنتج قبل النشر: ${first.name} ينقصه ${first.missingFieldMessages.join(" و")}.`,
      code: "PRODUCT_FIELDS_INCOMPLETE",
      incompleteProducts,
    });
    return;
  }

  // Two failures this check exists for: Instagram silently truncated a caption
  // past 2200 characters, and a draft written before a price change went out
  // advertising the old number. Both are refused here, before a job exists.
  const requestedChannels = targets.map((target) => target.channel);
  for (const product of publishableProducts) {
    const verdict = validateProductPostText({
      text: productPostText(product),
      product,
      channels: requestedChannels,
    });
    if (!verdict.ok) {
      res.status(409).json({
        error: `«${product.name}»: ${verdict.message}`,
        code: verdict.code,
        productId: product.id,
      });
      return;
    }
  }

  const matrix = requestedMatrix;
  // The request key only survives as long as the app does. Without this check a
  // restart, a second phone, or a second tap after the spinner vanished queued
  // the same product on the same page again, and Meta received two posts.
  const running = await db
    .select({
      productId: productPublicationJobs.productId,
      channel: productPublicationJobs.channel,
      accountId: productPublicationJobs.accountId,
      status: productPublicationJobs.status,
    })
    .from(productPublicationJobs)
    .where(and(
      eq(productPublicationJobs.workspaceId, workspaceId),
      inArray(productPublicationJobs.productId, productIds),
      inArray(productPublicationJobs.status, ["queued", "processing"]),
    ));
  const inFlight = inFlightPublicationPairs(matrix, running);
  if (inFlight.length > 0) {
    if (await replyExisting()) return;
    // Which product, on which channel: the refusal is all-or-nothing, so a
    // merchant with nine products needs to know which one to wait for. The
    // sentence names them instead of saying «this product» about nine.
    const productNames = new Map(
      publishableProducts.map((product) => [product.id, product.name] as const),
    );
    res.status(409).json({
      error: `${describeInFlightPublications(inFlight, productNames)} قيد النشر بالفعل. انتظر انتهاء المحاولة الجارية بدلًا من تكرارها، أو راجع سجل النشر لمعرفة النتيجة.`,
      code: "PRODUCT_PUBLICATION_IN_FLIGHT",
      inFlight,
    });
    return;
  }

  // One job creates one post, so the queue asks the database for one unit of the
  // `posts` quota per job. Without this check the merchant watched nine of ten
  // publications fail on a limit he could have been told about before the tap:
  // the trigger refuses the row, the job records it as a publish failure, and the
  // reason never reaches a screen he reads.
  const overview = await getSubscriptionOverview(workspaceId);
  const planLimit =
    overview.plans.find((plan) => plan.id === overview.planId)?.limits
      .postsCreated ?? 0;
  const remaining = Math.max(0, planLimit - overview.usage.postsCreated);
  if (matrix.length > remaining) {
    if (await replyExisting()) return;
    res.status(409).json({
      error: `لا تكفي حصة المنشورات: المتبقي في خطتك خلال الفترة الحالية ${remaining} من ${planLimit}، وطلبك ينشر ${matrix.length}. قلّل عدد المنتجات أو القنوات، أو انتظر تجدد الحصة.`,
      code: "POSTS_QUOTA_INSUFFICIENT",
      remaining,
      limit: planLimit,
      requested: matrix.length,
    });
    return;
  }

  const now = new Date();
  const result = await enqueueProductPublications({
    workspaceId, requestKey, matrix, now, ownerId,
    createdBy: requestWorkspaceUserId(req) || ownerId,
  });
  if (result.kind === "uncertain") {
    res.status(409).json({ error: "نتيجة نشر سابقة لهذا المنتج والحساب غير مؤكدة. تحقّق من الحساب ونتيجة المنشور قبل إنشاء محاولة جديدة لتجنب التكرار.", code: "PRODUCT_PUBLICATION_OUTCOME_UNCERTAIN" });
    return;
  }
  if (result.kind === "in_flight") {
    const names = new Map(publishableProducts.map((product) => [product.id, product.name] as const));
    res.status(409).json({
      error: `${describeInFlightPublications(result.conflicts, names)} قيد النشر بالفعل. انتظر انتهاء المحاولة الجارية بدلًا من تكرارها، أو راجع سجل النشر لمعرفة النتيجة.`,
      code: "PRODUCT_PUBLICATION_IN_FLIGHT", inFlight: result.conflicts,
    });
    return;
  }
  const jobs = result.jobs;
  if (!samePublicationMatrix(matrix, jobs)) {
    res.status(409).json({ error: "مفتاح طلب النشر مستخدم لمنتجات أو حسابات مختلفة. ابدأ طلبًا جديدًا.", code: "PRODUCT_PUBLICATION_KEY_CONFLICT" });
    return;
  }
  res.status(202).json({
    requestKey,
    jobs: jobs.map(publicationJobResponse),
    summary: publicationSummary(jobs),
  });
  void processProductPublicationQueue().catch((error) => {
    logger.error(
      {
        workspaceId,
        reason:
          error instanceof Error
            ? error.message
            : "PRODUCT_PUBLISH_QUEUE_FAILED",
      },
      "Initial product publication queue processing failed",
    );
  });
});

router.get("/social/products/publish-jobs", requireWorkspace, async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  if (!ownerId) return;
  const requestKey = typeof req.query.requestKey === "string"
    ? req.query.requestKey.trim()
    : "";
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(requestKey)) {
    res.status(400).json({ error: "معرّف عملية النشر غير صالح." });
    return;
  }
  const jobs = await db
    .select()
    .from(productPublicationJobs)
    .where(and(
      eq(productPublicationJobs.workspaceId, requestWorkspaceId(req)),
      eq(productPublicationJobs.requestKey, requestKey),
    ))
    .orderBy(asc(productPublicationJobs.createdAt));
  res.json({
    requestKey,
    jobs: jobs.map(publicationJobResponse),
    summary: publicationSummary(jobs),
  });
});

router.post(
  "/social/products/publish-jobs/retry",
  requireWorkspace,
  requireProductWriter,
  async (req, res) => {
  const ownerId = requireOwnerId(req, res);
  if (!ownerId) return;
  const rawJobIds: unknown[] = Array.isArray(req.body?.jobIds)
    ? req.body.jobIds
    : [];
  const jobIds = [...new Set(rawJobIds.filter((id): id is string =>
        typeof id === "string" && id.length > 0,
      ))];
  if (jobIds.length === 0 || jobIds.length > 50) {
    res.status(400).json({ error: "حدد عمليات فاشلة لإعادة المحاولة." });
    return;
  }
  const workspaceId = requestWorkspaceId(req);
  const outcome = await retryProductPublications(workspaceId, jobIds, new Date());
  if (outcome.kind === "none") {
    res.status(409).json({
      error: outcome.uncertain
        ? "نتيجة المحاولة السابقة غير مؤكدة؛ راجع الحساب على Meta قبل إعادة النشر حتى لا يتكرر المنشور."
        : "لا توجد عمليات قابلة لإعادة المحاولة ضمن التحديد.",
      code: outcome.uncertain ? "PRODUCT_PUBLICATION_OUTCOME_UNCERTAIN" : "PRODUCT_PUBLICATION_NOT_RETRYABLE",
    });
    return;
  }
  if (outcome.kind === "conflict") {
    res.status(409).json({
      error: "توجد عملية نشر جارية للمنتج والحساب نفسيهما، أو يتضمن التحديد عمليات مكررة. انتظر انتهاءها وراجع النتائج قبل إعادة المحاولة.",
      code: "PRODUCT_PUBLICATION_IN_FLIGHT",
    });
    return;
  }
  const retried = outcome.jobs;
  const requestKeys: string[] = [...new Set(retried.map((job) => job.requestKey))];
  const jobs = await db
    .select()
    .from(productPublicationJobs)
    .where(and(
      eq(productPublicationJobs.workspaceId, workspaceId),
      inArray(productPublicationJobs.requestKey, requestKeys),
    ))
    .orderBy(asc(productPublicationJobs.createdAt));
  res.status(202).json({
    jobs: jobs.map(publicationJobResponse),
    summary: publicationSummary(jobs),
  });
  void processProductPublicationQueue().catch((error) => {
    logger.error(
      {
        workspaceId,
        reason:
          error instanceof Error
            ? error.message
            : "PRODUCT_PUBLISH_QUEUE_FAILED",
      },
      "Retried product publication queue processing failed",
    );
  });
});

export default router;
