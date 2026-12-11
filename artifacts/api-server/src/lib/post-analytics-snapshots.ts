import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  db,
  menaPostMetricSnapshots,
  menaPostPublications,
} from "@workspace/db";
import type { PostMetricFetch } from "./post-metrics-parse.ts";
import {
  buildMetricSnapshotRows,
  type MetricChannel,
} from "./post-metric-snapshot-normalizer.ts";

function publishedAtFromResult(
  publishResults: unknown,
  channel: MetricChannel,
): Date | null {
  if (!publishResults || typeof publishResults !== "object") return null;
  const result = (publishResults as Record<string, unknown>)[channel];
  if (!result || typeof result !== "object") return null;
  const timestamp = (result as Record<string, unknown>).publishedAt;
  if (typeof timestamp !== "string") return null;
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? null : date;
}

function permalinkFromResult(
  publishResults: unknown,
  channel: MetricChannel,
): string | null {
  if (!publishResults || typeof publishResults !== "object") return null;
  const result = (publishResults as Record<string, unknown>)[channel];
  if (!result || typeof result !== "object") return null;
  const url = (result as Record<string, unknown>).url;
  return typeof url === "string" && url.startsWith("https://") ? url : null;
}

/** Persist a stable publication identity and an idempotent point per metric. */
export async function persistPublicationMetricSnapshot(input: {
  workspaceId: string;
  postId: string;
  channel: MetricChannel;
  accountId: string;
  platformPostId: string;
  publishResults: unknown;
  outcome: PostMetricFetch;
  collectedAt: Date;
}): Promise<{ publicationId: string; insertedMetricRows: number }> {
  // A missing `publishedAt` in publish_results means "unknown", not "never
  // published". Legacy rows only carry the date in publish_succeeded events,
  // which the migration backfilled into this column; overwriting it with null
  // erased the dashboard's publish date and forced every read onto the
  // activity-event fallback.
  const publishedAt = publishedAtFromResult(
    input.publishResults,
    input.channel,
  );
  return db.transaction(async (tx) => {
    const [publication] = await tx
      .insert(menaPostPublications)
      .values({
        id: randomUUID(),
        workspaceId: input.workspaceId,
        postId: input.postId,
        channel: input.channel,
        accountId: input.accountId,
        platformPostId: input.platformPostId,
        permalinkUrl: permalinkFromResult(input.publishResults, input.channel),
        publishedAt,
        lastSyncedAt: input.collectedAt,
        syncStatus: input.outcome.ok && !input.outcome.error ? "success" : "failed",
        syncError: input.outcome.ok
          ? (input.outcome.error ? input.outcome.error.slice(0, 500) : null)
          : input.outcome.error.slice(0, 500),
        updatedAt: input.collectedAt,
      })
      .onConflictDoUpdate({
        target: [
          menaPostPublications.workspaceId,
          menaPostPublications.channel,
          menaPostPublications.accountId,
          menaPostPublications.platformPostId,
        ],
        set: {
          permalinkUrl: permalinkFromResult(
            input.publishResults,
            input.channel,
          ),
          ...(publishedAt ? { publishedAt } : {}),
          lastSyncedAt: input.collectedAt,
          syncStatus: input.outcome.ok && !input.outcome.error ? "success" : "failed",
          syncError: input.outcome.ok
            ? (input.outcome.error ? input.outcome.error.slice(0, 500) : null)
            : input.outcome.error.slice(0, 500),
          updatedAt: input.collectedAt,
        },
      })
      .returning({ id: menaPostPublications.id });

    const publicationId = publication?.id;
    if (!publicationId) {
      const [existing] = await tx
        .select({ id: menaPostPublications.id })
        .from(menaPostPublications)
        .where(
          and(
            eq(menaPostPublications.workspaceId, input.workspaceId),
            eq(menaPostPublications.postId, input.postId),
            eq(menaPostPublications.channel, input.channel),
            eq(menaPostPublications.accountId, input.accountId),
            eq(menaPostPublications.platformPostId, input.platformPostId),
          ),
        )
        .limit(1);
      if (!existing) throw new Error("POST_PUBLICATION_UPSERT_FAILED");
      return { publicationId: existing.id, insertedMetricRows: 0 };
    }

    const snapshots = buildMetricSnapshotRows({
      workspaceId: input.workspaceId,
      publicationId,
      channel: input.channel,
      outcome: input.outcome,
      collectedAt: input.collectedAt,
    });
    const insertedSnapshots = await tx
      .insert(menaPostMetricSnapshots)
      .values(snapshots)
      .onConflictDoNothing({
        target: [
          menaPostMetricSnapshots.publicationId,
          menaPostMetricSnapshots.metricName,
          menaPostMetricSnapshots.collectedAt,
        ],
      })
      .returning({ id: menaPostMetricSnapshots.id });
    return { publicationId, insertedMetricRows: insertedSnapshots.length };
  });
}
