import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, lt, lte, sql } from "drizzle-orm";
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
        await db
          .update(posts)
          .set({ publishResults: latestResults, updatedAt: new Date() })
          .where(
            and(
              eq(posts.id, post.id),
              eq(posts.workspaceId, job.workspaceId),
              publicationJobFence(job),
            ),
          );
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
      lastError: status === "published" ? null : (reason ?? result.status),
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
    await updateJob(job, {
      status: isProductPublicationActionRequired(reason)
        ? "action_required"
        : "failed",
      lastError: reason,
      completedAt: new Date(),
    });
    notifyPostsChanged(job.ownerId);
  }
}

let publicationQueueRunning = false;

export async function processProductPublicationQueue(): Promise<void> {
  if (publicationQueueRunning) return;
  publicationQueueRunning = true;
  try {
    // The threshold is the publish engine's own worst case, not a guess: an
    // Instagram carousel can spend ~46 minutes inside Graph calls before it
    // writes its first result (`post-publish-recovery.ts` explains the sum). A
    // shorter threshold declared a live publish abandoned, alerted the merchant
    // that the result was uncertain, and left the window open for a duplicate.
    const staleBefore = new Date(Date.now() - STALE_PUBLISHING_AFTER_MS);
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

    const jobs = await db.transaction(async (transaction) => {
      const queued = await transaction
        .select()
        .from(productPublicationJobs)
        .where(
          and(
            eq(productPublicationJobs.status, "queued"),
            lte(productPublicationJobs.nextRunAt, new Date()),
          ),
        )
        .orderBy(asc(productPublicationJobs.createdAt))
        .limit(2)
        .for("update", { skipLocked: true });
      if (queued.length === 0) return [];
      return transaction
        .update(productPublicationJobs)
        .set({
          status: "processing",
          attempts: sql`${productPublicationJobs.attempts} + 1`,
          startedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          inArray(
            productPublicationJobs.id,
            queued.map((job) => job.id),
          ),
        )
        .returning();
    });
    for (const job of jobs) {
      try {
        await processPublicationJob(job);
      } catch (error) {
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
  } finally {
    publicationQueueRunning = false;
  }
}
