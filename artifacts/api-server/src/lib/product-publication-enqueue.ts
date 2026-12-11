import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, posts, productPublicationJobs } from "@workspace/db";
import {
  inFlightPublicationPairs,
  isProductPublicationRetryable,
  publicationPairKey,
  publicationOutcomeUncertain,
  type ProductPublicationTarget,
} from "./product-publishing-logic.ts";

type PublicationItem = ProductPublicationTarget & { productId: string };

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export async function lockPublicationWorkspace(
  transaction: Transaction,
  workspaceId: string,
): Promise<void> {
  await transaction.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(["product-publication", workspaceId])}, 0))`,
  );
}

/** Unresolved results may already be live, including legacy provider-specific errors. */
async function uncertainPairs(
  tx: Transaction,
  workspaceId: string,
  productIds: string[],
) {
  if (!productIds.length) return [];
  const rows = await tx
    .select({
      productId: productPublicationJobs.productId,
      channel: productPublicationJobs.channel,
      accountId: productPublicationJobs.accountId,
      lastError: productPublicationJobs.lastError,
      publishResults: posts.publishResults,
    })
    .from(productPublicationJobs)
    .leftJoin(
      posts,
      and(
        eq(posts.id, productPublicationJobs.postId),
        eq(posts.workspaceId, productPublicationJobs.workspaceId),
      ),
    )
    .where(
      and(
        eq(productPublicationJobs.workspaceId, workspaceId),
        inArray(productPublicationJobs.productId, productIds),
        inArray(productPublicationJobs.status, ["failed", "action_required"]),
      ),
    );
  return rows.filter(publicationOutcomeUncertain);
}

/** Same-workspace enqueue attempts serialize before checking overlapping work. */
export async function enqueueProductPublications(input: {
  workspaceId: string;
  ownerId: string;
  createdBy: string;
  requestKey: string;
  matrix: PublicationItem[];
  now: Date;
}) {
  const { workspaceId, requestKey, matrix, now } = input;
  const productIds = [...new Set(matrix.map((item) => item.productId))];
  return db.transaction(async (transaction) => {
    await lockPublicationWorkspace(transaction, workspaceId);
    const existing = await transaction
      .select()
      .from(productPublicationJobs)
      .where(
        and(
          eq(productPublicationJobs.workspaceId, workspaceId),
          eq(productPublicationJobs.requestKey, requestKey),
        ),
      )
      .orderBy(asc(productPublicationJobs.createdAt));
    if (existing.length) return { kind: "jobs" as const, jobs: existing };
    const uncertain = await uncertainPairs(
      transaction,
      workspaceId,
      productIds,
    );
    if (
      inFlightPublicationPairs(
        matrix,
        uncertain.map((job) => ({ ...job, status: "processing" })),
      ).length
    ) {
      return { kind: "uncertain" as const };
    }
    const active = await transaction
      .select({
        productId: productPublicationJobs.productId,
        channel: productPublicationJobs.channel,
        accountId: productPublicationJobs.accountId,
        status: productPublicationJobs.status,
      })
      .from(productPublicationJobs)
      .where(
        and(
          eq(productPublicationJobs.workspaceId, workspaceId),
          inArray(productPublicationJobs.productId, productIds),
          inArray(productPublicationJobs.status, ["queued", "processing"]),
        ),
      );
    const conflicts = inFlightPublicationPairs(matrix, active);
    if (conflicts.length) return { kind: "in_flight" as const, conflicts };
    const jobs = await transaction
      .insert(productPublicationJobs)
      .values(
        matrix.map((item) => ({
          id: randomUUID(),
          ownerId: input.ownerId,
          workspaceId,
          requestKey,
          productId: item.productId,
          channel: item.channel,
          accountId: item.accountId,
          status: "queued" as const,
          attempts: 0,
          nextRunAt: now,
          createdBy: input.createdBy,
          createdAt: now,
          updatedAt: now,
        })),
      )
      .returning();
    return { kind: "jobs" as const, jobs };
  });
}

/** Retrying must participate in the same lock as a newly enqueued batch. */
export async function retryProductPublications(
  workspaceId: string,
  jobIds: string[],
  now: Date,
) {
  return db.transaction(async (tx) => {
    await lockPublicationWorkspace(tx, workspaceId);
    const candidates = await tx
      .select()
      .from(productPublicationJobs)
      .where(
        and(
          eq(productPublicationJobs.workspaceId, workspaceId),
          inArray(productPublicationJobs.id, jobIds),
        ),
      )
      .for("update");
    const retryable = candidates.filter(isProductPublicationRetryable);
    if (!retryable.length)
      return {
        kind: "none" as const,
        uncertain: candidates.some(
          (job) => job.lastError === "PUBLISH_RESULT_UNCERTAIN",
        ),
      };
    const unresolved = await uncertainPairs(tx, workspaceId, [
      ...new Set(retryable.map((job) => job.productId)),
    ]);
    if (
      inFlightPublicationPairs(
        retryable,
        unresolved.map((job) => ({ ...job, status: "processing" })),
      ).length
    ) {
      return { kind: "none" as const, uncertain: true };
    }
    const pairs = new Set(retryable.map(publicationPairKey));
    if (pairs.size !== retryable.length) return { kind: "conflict" as const };
    const running = await tx
      .select({
        productId: productPublicationJobs.productId,
        channel: productPublicationJobs.channel,
        accountId: productPublicationJobs.accountId,
        status: productPublicationJobs.status,
      })
      .from(productPublicationJobs)
      .where(
        and(
          eq(productPublicationJobs.workspaceId, workspaceId),
          inArray(productPublicationJobs.productId, [
            ...new Set(retryable.map((job) => job.productId)),
          ]),
          inArray(productPublicationJobs.status, ["queued", "processing"]),
        ),
      );
    if (inFlightPublicationPairs(retryable, running).length)
      return { kind: "conflict" as const };
    const jobs = await tx
      .update(productPublicationJobs)
      .set({
        status: "queued",
        attempts: 0,
        lastError: null,
        nextRunAt: now,
        startedAt: null,
        completedAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(productPublicationJobs.workspaceId, workspaceId),
          inArray(
            productPublicationJobs.id,
            retryable.map((job) => job.id),
          ),
        ),
      )
      .returning();
    return { kind: "jobs" as const, jobs };
  });
}

/** Recover only never-sent legacy quota failures; conflicting work stays for review. */
export async function recoverLegacyQuotaPublications(
  workspaceId: string,
  now: Date,
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockPublicationWorkspace(tx, workspaceId);
    const candidates = await tx
      .select()
      .from(productPublicationJobs)
      .where(
        and(
          eq(productPublicationJobs.workspaceId, workspaceId),
          inArray(productPublicationJobs.status, ["failed", "action_required"]),
          eq(
            productPublicationJobs.lastError,
            "SUBSCRIPTION_LIMIT_REACHED:posts",
          ),
          isNull(productPublicationJobs.postId),
        ),
      )
      .orderBy(asc(productPublicationJobs.updatedAt))
      .limit(25)
      .for("update");
    if (!candidates.length) return;
    const active = await tx
      .select({
        productId: productPublicationJobs.productId,
        channel: productPublicationJobs.channel,
        accountId: productPublicationJobs.accountId,
        status: productPublicationJobs.status,
      })
      .from(productPublicationJobs)
      .where(
        and(
          eq(productPublicationJobs.workspaceId, workspaceId),
          inArray(productPublicationJobs.productId, [
            ...new Set(candidates.map((job) => job.productId)),
          ]),
          inArray(productPublicationJobs.status, ["queued", "processing"]),
        ),
      );
    const unresolved = await uncertainPairs(tx, workspaceId, [
      ...new Set(candidates.map((job) => job.productId)),
    ]);
    const occupied = new Set(
      [...active, ...unresolved].map(publicationPairKey),
    );
    const ready: string[] = [];
    const conflicting: string[] = [];
    for (const job of candidates) {
      const key = publicationPairKey(job);
      if (occupied.has(key)) conflicting.push(job.id);
      else {
        occupied.add(key);
        ready.push(job.id);
      }
    }
    if (ready.length)
      await tx
        .update(productPublicationJobs)
        .set({
          status: "queued",
          attempts: 0,
          nextRunAt: now,
          completedAt: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(productPublicationJobs.workspaceId, workspaceId),
            inArray(productPublicationJobs.id, ready),
          ),
        );
    if (conflicting.length)
      await tx
        .update(productPublicationJobs)
        .set({
          status: "action_required",
          lastError: "PRODUCT_PUBLICATION_DUPLICATE_IN_FLIGHT",
          completedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(productPublicationJobs.workspaceId, workspaceId),
            inArray(productPublicationJobs.id, conflicting),
          ),
        );
  });
}
