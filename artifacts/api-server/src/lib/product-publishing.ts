import { recoverLegacyQuotaPublications } from "./product-publication-enqueue.ts";
import { isPostQuotaError } from "./post-quota-error.ts";
import {
  getSubscriptionOverview,
  notifyPostQuotaDenial,
  notifyQuotaApproaching,
} from "./subscriptions.ts";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import {
  db,
  menaMetaConnections,
  posts,
  productPosts,
  productPublicationJobs,
  products,
} from "@workspace/db";
import { publishPostToMeta } from "./meta-publishing.ts";
import { notifyPostsChanged } from "./post-events.ts";
import {
  isProductPublicationActionRequired,
  isProductPublicationTransient,
  isVerifiedActiveProduct,
  PRODUCT_PUBLICATION_MAX_AUTO_ATTEMPTS,
  productPublicationBackoffMs,
  publicationJobFailureReason,
} from "./product-publishing-logic.ts";
import {
  productPostText,
  validateProductPostText,
} from "./product-post-text.ts";
import { productPublicationBlockers } from "./product-draft-policy.ts";
import {
  STALE_PUBLISHING_AFTER_MS,
  reconcileInterruptedPublish,
} from "./post-publish-recovery.ts";
import { logger } from "./logger.ts";
import { notifyPublishFailure } from "./push-notifications.ts";

type PublicationJob = typeof productPublicationJobs.$inferSelect;

/**
 * The product name for an alert body. Returns null when the product is gone,
 * in which case the notification falls back to generic wording.
 */
async function resolveProductName(job: PublicationJob): Promise<string | null> {
  const [product] = await db
    .select({ name: products.name })
    .from(products)
    .where(
      and(
        eq(products.id, job.productId),
        eq(products.workspaceId, job.workspaceId),
      ),
    )
    .limit(1);
  return product?.name ?? null;
}

/** True only while this exact claim still owns the publication job. */
function publicationJobFence(job: PublicationJob) {
  return sql`EXISTS (
    SELECT 1
    FROM public.mena_product_publication_jobs owning_job
    WHERE owning_job.id = ${job.id}
      AND owning_job.workspace_id = ${job.workspaceId}
      AND owning_job.status = 'processing'
      AND owning_job.attempts = ${job.attempts}
  )`;
}

async function updateJob(
  job: PublicationJob,
  values: Partial<typeof productPublicationJobs.$inferInsert>,
): Promise<void> {
  const updated = await db
    .update(productPublicationJobs)
    .set({ ...values, updatedAt: new Date() })
    .where(
      and(
        eq(productPublicationJobs.id, job.id),
        eq(productPublicationJobs.workspaceId, job.workspaceId),
        eq(productPublicationJobs.status, "processing"),
        eq(productPublicationJobs.attempts, job.attempts),
      ),
    )
    .returning({ id: productPublicationJobs.id });
  // A stale-recovery pass or a later claim owns the row now. The old worker
  // must neither overwrite its outcome nor enqueue a duplicate alert.
  if (updated.length === 0) return;

  // Hooked here rather than at each failure branch, so the four existing ones —
  // and any branch added later — cannot forget to tell the merchant. A job that
  // needs action is alerted about too: `action_required` means publishing
  // stopped and only the merchant can restart it, which is exactly the case
  // where silence is most expensive.
  //
  // Safe to call from here because no `updateJob` caller runs inside a
  // transaction; `notifyPublishFailure` writes through the shared pool and
  // never throws.
  if (values.status === "failed" || values.status === "action_required") {
    await notifyPublishFailure({
      workspaceId: job.workspaceId,
      subjectName: (await resolveProductName(job)) ?? "منتج",
      reason: values.lastError ?? null,
      jobId: job.id,
    });
  }
}

async function markActionRequired(
  job: PublicationJob,
  reason: string,
): Promise<void> {
  await updateJob(job, {
    status: "action_required",
    lastError: reason,
    completedAt: new Date(),
  });
}

async function preparePost(job: PublicationJob) {
  const [product] = await db
    .select()
    .from(products)
    .where(
      and(
        eq(products.id, job.productId),
        eq(products.workspaceId, job.workspaceId),
      ),
    )
    .limit(1);
  if (!isVerifiedActiveProduct(product ?? null)) {
    await markActionRequired(job, "PRODUCT_NOT_AVAILABLE");
    return null;
  }
  // Guarded here as well as in the route: a product approved before this rule
  // existed, or edited after queueing, must not publish an empty listing.
  if (
    product &&
    productPublicationBlockers({
      name: product.name,
      description: product.description,
      price: product.price,
      currency: product.currency,
      availability: product.availability,
      mediaUrls: product.mediaUrls,
    }).length > 0
  ) {
    await markActionRequired(job, "PRODUCT_FIELDS_INCOMPLETE");
    return null;
  }
  const { publicationSourceConflict } = await import("./whatsapp-bundle-quality.ts");
  if (await publicationSourceConflict(job.workspaceId, job.productId, product.verifiedAt)) {
    await markActionRequired(job, "WHATSAPP_BUNDLE_REVIEW_REQUIRED");
    return null;
  }
  const [connection] = await db
    .select()
    .from(menaMetaConnections)
    .where(eq(menaMetaConnections.workspaceId, job.workspaceId))
    .limit(1);
  const accountId =
    job.channel === "facebook"
      ? connection?.pageId
      : connection?.instagramUserId;
  if (!connection || accountId !== job.accountId) {
    await markActionRequired(job, "META_ACCOUNT_NOT_CONNECTED");
    return null;
  }
  if (job.channel === "instagram" && !product.mediaUrls.length) {
    await markActionRequired(job, "INSTAGRAM_MEDIA_REQUIRED");
    return null;
  }
  const body = productPostText(product);
  if (!body.trim()) {
    await markActionRequired(job, "PRODUCT_POST_CONTENT_REQUIRED");
    return null;
  }
  // The publish route checks this before queueing; this is the last line of
  // defence for a job queued before the product's text changed.
  const textVerdict = validateProductPostText({
    text: body,
    product,
    channels: [job.channel],
  });
  if (!textVerdict.ok) {
    await markActionRequired(job, textVerdict.code);
    return null;
  }

  const postId = job.postId ?? randomUUID();
  const [post] = await db.transaction(async (transaction) => {
    // Fence before touching the post. A stale worker that arrives after
    // recovery or a newer claim must not resurrect the job by writing
    // `processing` back over it, nor reset the post to `publishing`.
    const [ownedJob] = await transaction
      .update(productPublicationJobs)
      .set({
        postId,
        status: "processing",
        lastError: null,
        startedAt: job.startedAt ?? new Date(),
        completedAt: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(productPublicationJobs.id, job.id),
          eq(productPublicationJobs.workspaceId, job.workspaceId),
          eq(productPublicationJobs.status, "processing"),
          eq(productPublicationJobs.attempts, job.attempts),
        ),
      )
      .returning();
    if (!ownedJob) throw new Error("PRODUCT_PUBLICATION_CLAIM_LOST");

    if (!job.postId) {
      await transaction.insert(posts).values({
        id: postId,
        ownerId: job.ownerId,
        workspaceId: job.workspaceId,
        title: product.name,
        body,
        channels: [job.channel],
        status: "publishing",
        sourceType: "product",
        sourceMessageId: product.id,
        sourceText: body,
        mediaUrls: product.mediaUrls,
        metadata: {
          productId: product.id,
          publicationJobId: job.id,
          accountId: job.accountId,
        },
        autoPublish: false,
        autoPublishChannels: [],
        publishResults: {},
        updatedAt: new Date(),
      });
      await transaction
        .insert(productPosts)
        .values({
          workspaceId: job.workspaceId,
          productId: product.id,
          postId,
        })
        .onConflictDoNothing();
    } else {
      await transaction
        .update(posts)
        .set({ status: "publishing", error: null, updatedAt: new Date() })
        .where(
          and(
            eq(posts.id, postId),
            eq(posts.workspaceId, job.workspaceId),
            publicationJobFence(job),
          ),
        );
    }
    const [createdPost] = await transaction
      .select()
      .from(posts)
      .where(and(eq(posts.id, postId), eq(posts.workspaceId, job.workspaceId)))
      .limit(1);
    if (!createdPost) {
      throw new Error("PRODUCT_POST_PREPARATION_FAILED");
    }
    return [createdPost];
  });
  if (!job.postId)
    await notifyQuotaApproaching(job.workspaceId, "postsCreated");
  return post;
}

async function processPublicationJob(job: PublicationJob): Promise<void> {
  const post = await preparePost(job);
  if (!post) return;
  let latestResults = post.publishResults ?? {};
  try {
    const results = await publishPostToMeta(
      post,
      [job.channel],
      async (channel, result) => {
        latestResults = { ...latestResults, [channel]: result };
        const [saved] = await db
          .update(posts)
          .set({ publishResults: latestResults, updatedAt: new Date() })
          .where(
            and(
              eq(posts.id, post.id),
              eq(posts.workspaceId, job.workspaceId),
              publicationJobFence(job),
            ),
          )
          .returning({ id: posts.id });
        // The engine awaits this marker before sending anything to Meta.
        if (!saved) throw new Error("PRODUCT_PUBLICATION_CLAIM_LOST");
      },
      job.workspaceId,
      false,
      false,
    );
    latestResults = { ...latestResults, ...results };
    const result = results[job.channel];
    if (!result) throw new Error("META_PUBLISH_RESULT_MISSING");
    if (
      isProductPublicationTransient(result) &&
      job.attempts < PRODUCT_PUBLICATION_MAX_AUTO_ATTEMPTS
    ) {
      const reason = result.reason ?? "META_TRANSIENT_FAILURE";
      await db
        .update(posts)
        .set({ status: "approved", error: reason, updatedAt: new Date() })
        .where(
          and(
            eq(posts.id, post.id),
            eq(posts.workspaceId, job.workspaceId),
            publicationJobFence(job),
          ),
        );
      await updateJob(job, {
        status: "queued",
        lastError: reason,
        nextRunAt: new Date(
          Date.now() + productPublicationBackoffMs(job.attempts),
        ),
        completedAt: null,
      });
      notifyPostsChanged(job.ownerId);
      return;
    }
    const status =
      result.status === "published"
        ? "published"
        : result.status === "unknown" ||
            isProductPublicationActionRequired(result.reason ?? "")
          ? "action_required"
          : "failed";
    const reason = result.reason ?? null;
    await db
      .update(posts)
      .set({
        status: status === "published" ? "published" : "failed",
        publishResults: latestResults,
        error: reason,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(posts.id, post.id),
          eq(posts.workspaceId, job.workspaceId),
          publicationJobFence(job),
        ),
      );
    await updateJob(job, {
      status,
      permalink: result.url ?? null,
      lastError:
        status === "published" ? null : publicationJobFailureReason(result),
      completedAt: new Date(),
    });
    notifyPostsChanged(job.ownerId);
  } catch (error) {
    const reason =
      error instanceof Error ? error.message : "META_PUBLISH_FAILED";
    const channelResult = latestResults[job.channel] as
      { status?: unknown; url?: unknown } | undefined;

    // The Graph request can succeed before a later database/activity write
    // fails. Never turn that confirmed success into a failed post or alert.
    if (channelResult?.status === "published") {
      try {
        await db
          .update(posts)
          .set({
            status: "published",
            publishResults: latestResults,
            error: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(posts.id, post.id),
              eq(posts.workspaceId, job.workspaceId),
              publicationJobFence(job),
            ),
          );
        await updateJob(job, {
          status: "published",
          permalink:
            typeof channelResult.url === "string" ? channelResult.url : null,
          lastError: null,
          completedAt: new Date(),
        });
        notifyPostsChanged(job.ownerId);
      } catch (settlementError) {
        logger.error(
          { err: settlementError, jobId: job.id, workspaceId: job.workspaceId },
          "Confirmed product publication could not be fully settled",
        );
      }
      return;
    }

    // `publishing` and `unknown` are intentionally not converted to failure:
    // stale recovery will eventually mark the result uncertain, preventing a
    // blind duplicate publish when the request may already have reached Meta.
    if (
      channelResult?.status === "publishing" ||
      channelResult?.status === "unknown"
    ) {
      try {
        await db
          .update(posts)
          .set({
            status: "publishing",
            publishResults: latestResults,
            error: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(posts.id, post.id),
              eq(posts.workspaceId, job.workspaceId),
              eq(posts.status, "publishing"),
              publicationJobFence(job),
            ),
          );
        await updateJob(job, {
          status: "processing",
          lastError: reason,
          completedAt: null,
        });
      } catch (settlementError) {
        logger.error(
          { err: settlementError, jobId: job.id, workspaceId: job.workspaceId },
          "Uncertain product publication could not be retained for recovery",
        );
      }
      return;
    }

    await db
      .update(posts)
      .set({
        status: "failed",
        publishResults: latestResults,
        error: reason,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(posts.id, post.id),
          eq(posts.workspaceId, job.workspaceId),
          eq(posts.status, "publishing"),
          publicationJobFence(job),
        ),
      );
    const failureReason = publicationJobFailureReason({
      status:
        (latestResults[job.channel] as { status?: string } | undefined)
          ?.status ?? "failed",
      reason,
    });
    await updateJob(job, {
      status:
        failureReason === "PUBLISH_RESULT_UNCERTAIN" ||
        isProductPublicationActionRequired(reason)
          ? "action_required"
          : "failed",
      lastError: failureReason,
      completedAt: new Date(),
    });
    notifyPostsChanged(job.ownerId);
  }
}

const PUBLICATION_HOUSEKEEPING_INTERVAL_MS = 60_000;
let publicationQueueRunning = false;
let lastPublicationHousekeepingAt: number | null = null;

async function runPublicationHousekeeping(nowMs: number): Promise<void> {
  // The threshold is the publish engine's own worst case, not a guess: an
  // Instagram carousel can spend ~46 minutes inside Graph calls before it
  // writes its first result (`post-publish-recovery.ts` explains the sum). A
  // shorter threshold declared a live publish abandoned, alerted the merchant
  // that the result was uncertain, and left the window open for a duplicate.
  const staleBefore = new Date(nowMs - STALE_PUBLISHING_AFTER_MS);
  const stale = await db
    .update(productPublicationJobs)
    .set({
      status: "action_required",
      lastError: "PUBLISH_RESULT_UNCERTAIN",
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(productPublicationJobs.status, "processing"),
        lt(productPublicationJobs.updatedAt, staleBefore),
      ),
    )
    .returning();
  for (const job of stale) {
    let notify = true;
    if (job.postId) {
      const [post] = await db
        .select()
        .from(posts)
        .where(
          and(
            eq(posts.id, job.postId),
            eq(posts.workspaceId, job.workspaceId),
          ),
        )
        .limit(1);
      if (post?.status === "published") {
        // The post result committed but the job settlement did not. Do not
        // report a successful Meta publish as uncertain just because the
        // product-job write was interrupted.
        const results =
          post.publishResults && typeof post.publishResults === "object"
            ? (post.publishResults as Record<string, unknown>)
            : {};
        const channelResult =
          results[job.channel] && typeof results[job.channel] === "object"
            ? (results[job.channel] as Record<string, unknown>)
            : {};
        await db
          .update(productPublicationJobs)
          .set({
            status: "published",
            permalink:
              typeof channelResult.url === "string"
                ? channelResult.url
                : null,
            lastError: null,
            completedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(productPublicationJobs.id, job.id),
              eq(productPublicationJobs.status, "action_required"),
            ),
          );
        notify = false;
      } else if (post?.status === "publishing") {
        // Share the same conservative interrupted-publish policy as the post
        // recovery worker. Compare the exact version read so only one worker
        // can settle and notify for this interrupted attempt.
        const outcome = reconcileInterruptedPublish(
          post.channels,
          post.publishResults,
        );
        const reconciled = await db
          .update(posts)
          .set({
            status: outcome.fullyPublished ? "published" : "failed",
            publishResults: outcome.publishResults,
            error: outcome.error,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(posts.id, post.id),
              eq(posts.workspaceId, job.workspaceId),
              eq(posts.status, "publishing"),
              eq(posts.updatedAt, post.updatedAt),
            ),
          )
          .returning({ id: posts.id });
        notify = reconciled.length > 0;
        if (notify && outcome.fullyPublished) {
          const results = outcome.publishResults as Record<string, unknown>;
          const channelResult =
            results[job.channel] && typeof results[job.channel] === "object"
              ? (results[job.channel] as Record<string, unknown>)
              : {};
          await db
            .update(productPublicationJobs)
            .set({
              status: "published",
              permalink:
                typeof channelResult.url === "string"
                  ? channelResult.url
                  : null,
              lastError: null,
              completedAt: new Date(),
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(productPublicationJobs.id, job.id),
                eq(productPublicationJobs.status, "action_required"),
              ),
            );
          notify = false;
        }
      } else if (post) {
        // The general post recovery or publisher already settled this row.
        // It owns the corresponding notification; avoid sending a duplicate.
        notify = false;
      }
    }
    if (notify) {
      await notifyPublishFailure({
        workspaceId: job.workspaceId,
        subjectName: (await resolveProductName(job)) ?? "منتج",
        reason: "PUBLISH_RESULT_UNCERTAIN",
        jobId: job.id,
      });
    }
  }

  // Recheck each workspace under the same lock as enqueue and retry, so a
  // legacy recovery cannot resurrect a duplicate while another job is active.
  const old = await db
    .selectDistinct({ workspaceId: productPublicationJobs.workspaceId })
    .from(productPublicationJobs)
    .where(
      and(
        inArray(productPublicationJobs.status, ["failed", "action_required"]),
        eq(
          productPublicationJobs.lastError,
          "SUBSCRIPTION_LIMIT_REACHED:posts",
        ),
        isNull(productPublicationJobs.postId),
      ),
    )
    .limit(25);
  for (const entry of old)
    await recoverLegacyQuotaPublications(entry.workspaceId, new Date());
}

export async function processProductPublicationQueue(): Promise<number> {
  if (publicationQueueRunning) return 0;
  publicationQueueRunning = true;
  try {
    const nowMs = Date.now();
    if (
      lastPublicationHousekeepingAt === null ||
      nowMs < lastPublicationHousekeepingAt ||
      nowMs - lastPublicationHousekeepingAt >= PUBLICATION_HOUSEKEEPING_INTERVAL_MS
    ) {
      lastPublicationHousekeepingAt = nowMs;
      await runPublicationHousekeeping(nowMs);
    }

    // Claim just before execution: a slow first publish must not consume
    // the next job's recovery window or strand it if this process exits.
    let processed = 0;
    while (processed < 2) {
      const [job] = await db.transaction(async (transaction) => {
        const [queued] = await transaction
          .select({ id: productPublicationJobs.id })
          .from(productPublicationJobs)
          .where(
            and(
              eq(productPublicationJobs.status, "queued"),
              lte(productPublicationJobs.nextRunAt, new Date(nowMs)),
            ),
          )
          .orderBy(asc(productPublicationJobs.createdAt), asc(productPublicationJobs.id))
          .limit(1)
          .for("update", { skipLocked: true });
        if (!queued) return [];
        return transaction
          .update(productPublicationJobs)
          .set({
            status: "processing",
            attempts: sql`${productPublicationJobs.attempts} + 1`,
            startedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(productPublicationJobs.id, queued.id))
          .returning();
      });
      if (!job) break;
      processed++;
      try {
        await processPublicationJob(job);
      } catch (error) {
        // The trigger runs before any post or external publish is committed. A
        // quota denial is safe to retry, unlike an uncertain Meta publish.
        if (!job.postId && isPostQuotaError(error)) {
          await notifyPostQuotaDenial(job.workspaceId);
          let retryAt = new Date(Date.now() + 60 * 60 * 1000);
          try {
            const overview = await getSubscriptionOverview(job.workspaceId);
            const end = overview.periodEnd
              ? new Date(overview.periodEnd)
              : null;
            if (end && Number.isFinite(end.getTime()) && end > new Date())
              retryAt = end;
          } catch (overviewError) {
            logger.warn(
              { err: overviewError, jobId: job.id },
              "Could not determine quota renewal; retrying later",
            );
          }
          await updateJob(job, {
            status: "queued",
            lastError: "SUBSCRIPTION_LIMIT_REACHED:posts",
            nextRunAt: retryAt,
            attempts: Math.max(0, job.attempts - 1),
            completedAt: null,
          });
          continue;
        }
        const reason =
          error instanceof Error ? error.message : "PRODUCT_PUBLISH_FAILED";
        await updateJob(job, {
          status: "failed",
          lastError: reason,
          completedAt: new Date(),
        });
        logger.error(
          {
            jobId: job.id,
            workspaceId: job.workspaceId,
            productId: job.productId,
            channel: job.channel,
            reason,
          },
          "Product publication job failed",
        );
      }
    }
    return processed;
  } finally {
    publicationQueueRunning = false;
  }
}
