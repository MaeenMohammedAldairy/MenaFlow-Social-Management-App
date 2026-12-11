import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { Router, type IRouter } from "express";
import {
  db,
  menaPostActivityEvents,
  menaPostMetricSnapshots,
  menaPostPublications,
  posts,
} from "@workspace/db";
import {
  mergeAnalyticsSeriesBatches,
  buildPublicationAnalytics,
  postContentType,
  sumMetricAggregates,
  type AnalyticsMetricName,
  type AnalyticsPublication,
  type AnalyticsSnapshot,
  type PublicationAnalytics,
} from "../lib/post-analytics-aggregation.ts";
import { dateValue, isoOrNull } from "../lib/date-values.ts";
import { logger } from "../lib/logger.ts";
import { requireOwnerId } from "../lib/owner-access.ts";
import { isTransientDatabaseUnavailableError } from "../lib/postgres-rate-limit-store.ts";
import { isMissingSchemaError } from "../lib/schema-readiness.ts";
import {
  requireWorkspace,
  requestWorkspaceId,
} from "../lib/workspace-context.ts";

const router: IRouter = Router();
const METRIC_NAMES: AnalyticsMetricName[] = [
  "reach",
  "impressions",
  "video_views",
  "likes",
  "comments",
  "shares",
  "saves",
  "clicks",
];
const POST_STATUSES = new Set([
  "draft",
  "review",
  "scheduled",
  "approved",
  "publishing",
  "published",
  "failed",
]);
const MAX_PUBLICATIONS = 20_000;
const MAX_SERIES_ROWS = 500_000;
// An unbounded custom range makes `safeBatchSize` collapse towards one
// publication per SQL batch (20,000 sequential queries for one screen).
// 366 days covers a leap year and every range the UI can produce.
const MAX_PERIOD_DAYS = 366;
const MAX_SERIES_BATCHES = 64;
const SERIES_BATCH_CONCURRENCY = 4;

type AnalyticsStatusRow = {
  id: string;
  status: string;
  scheduledAt: Date | null;
  updatedAt: Date | null;
  mediaUrls: unknown;
  metadata: unknown;
};

class AnalyticsRangeTooWideError extends Error {
  constructor() {
    super("ANALYTICS_RANGE_TOO_WIDE");
    this.name = "AnalyticsRangeTooWideError";
  }
}

function queryString(value: unknown): string | null | "invalid" {
  if (value === undefined) return null;
  return typeof value === "string" ? value : "invalid";
}

function dateParam(value: unknown): Date | null | "invalid" {
  const raw = queryString(value);
  if (raw === null) return null;
  if (raw === "invalid") return raw;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? "invalid" : date;
}

function groupBy<T, K>(rows: readonly T[], key: (row: T) => K): Map<K, T[]> {
  const result = new Map<K, T[]>();
  for (const row of rows) {
    const value = key(row);
    const group = result.get(value) ?? [];
    group.push(row);
    result.set(value, group);
  }
  return result;
}

function metricsFor(rows: readonly PublicationAnalytics[]) {
  return Object.fromEntries(
    METRIC_NAMES.map((name) => [name, sumMetricAggregates(rows, name)]),
  );
}

const MAX_SERIES_PUBLICATIONS_PER_BATCH = 500;

async function loadSeriesInPublicationBatches(input: {
  publications: readonly AnalyticsPublication[];
  workspaceId: string;
  from: Date;
  to: Date;
  granularity: "day" | "week";
}) {
  if (input.publications.length === 0) return [];

  const periodDays = Math.max(
    1,
    Math.ceil((input.to.getTime() - input.from.getTime()) / 86_400_000) + 1,
  );
  const bucketsPerPublication =
    input.granularity === "week"
      ? Math.ceil(periodDays / 7) + 2
      : periodDays + 1;
  const rowsPerPublication = bucketsPerPublication * METRIC_NAMES.length;
  const safeBatchSize = Math.max(
    1,
    Math.min(
      MAX_SERIES_PUBLICATIONS_PER_BATCH,
      Math.floor(MAX_SERIES_ROWS / rowsPerPublication),
    ),
  );
  const batchCount = Math.ceil(input.publications.length / safeBatchSize);
  if (batchCount > MAX_SERIES_BATCHES) {
    throw new AnalyticsRangeTooWideError();
  }
  const fromWithPreviousBucket = new Date(
    input.from.getTime() - (input.granularity === "week" ? 7 : 1) * 86_400_000,
  );

  const publicationBatches = [];
  for (
    let start = 0;
    start < input.publications.length;
    start += safeBatchSize
  ) {
    publicationBatches.push(
      input.publications.slice(start, start + safeBatchSize),
    );
  }

  const batches: Awaited<ReturnType<typeof runSeriesBatch>>[] = new Array(
    publicationBatches.length,
  );
  // Bounded parallelism: one workspace can need dozens of batches, and running
  // them strictly one after another made wide ranges time out on the shared
  // five-connection pool. Four at a time keeps a single request from starving
  // every other API call. Results are stored by index so merge order is stable.
  for (
    let start = 0;
    start < publicationBatches.length;
    start += SERIES_BATCH_CONCURRENCY
  ) {
    await Promise.all(
      publicationBatches
        .slice(start, start + SERIES_BATCH_CONCURRENCY)
        .map(async (batch, offset) => {
          batches[start + offset] = await runSeriesBatch(batch);
        }),
    );
  }

  return mergeAnalyticsSeriesBatches(batches, input.publications.length);

  async function runSeriesBatch(
    publicationBatch: readonly AnalyticsPublication[],
  ) {
    const unit = sql.raw(`'${input.granularity}'`);
    const bucket = sql`date_trunc(${unit}, ${menaPostMetricSnapshots.collectedAt} AT TIME ZONE 'UTC')`;
    const interval = sql.raw(
      input.granularity === "week" ? "interval '7 days'" : "interval '1 day'",
    );
    const query = await db.execute(sql`
      WITH sampled AS (
        SELECT DISTINCT ON (
          ${menaPostMetricSnapshots.publicationId},
          ${menaPostMetricSnapshots.metricName},
          ${bucket}
        )
          ${menaPostMetricSnapshots.publicationId} AS publication_id,
          ${menaPostMetricSnapshots.metricName} AS metric_name,
          ${menaPostMetricSnapshots.metricValue} AS metric_value,
          ${menaPostMetricSnapshots.availability} AS availability,
          ${bucket} AS bucket_at
        FROM ${menaPostMetricSnapshots}
        WHERE ${menaPostMetricSnapshots.workspaceId} = ${input.workspaceId}
          AND ${inArray(
            menaPostMetricSnapshots.publicationId,
            publicationBatch.map((publication) => publication.id),
          )}
          AND ${gte(
            menaPostMetricSnapshots.collectedAt,
            fromWithPreviousBucket,
          )}
          AND ${lte(menaPostMetricSnapshots.collectedAt, input.to)}
        ORDER BY
          ${menaPostMetricSnapshots.publicationId},
          ${menaPostMetricSnapshots.metricName},
          ${bucket},
          ${menaPostMetricSnapshots.collectedAt} DESC
      ), adjacent AS (
        SELECT
          *,
          lag(bucket_at) OVER samples AS previous_bucket,
          lag(metric_value) OVER samples AS previous_value,
          lag(availability) OVER samples AS previous_availability
        FROM sampled
        WINDOW samples AS (
          PARTITION BY publication_id, metric_name ORDER BY bucket_at
        )
      ), aggregated AS (
        SELECT
          bucket_at,
          metric_name,
          (sum(metric_value) FILTER (
            WHERE availability = 'available'
          ))::double precision AS value,
          (sum(metric_value - previous_value) FILTER (
            WHERE availability = 'available'
              AND previous_availability = 'available'
              AND previous_bucket = bucket_at - ${interval}
              AND metric_value >= previous_value
          ))::double precision AS delta,
          count(*) FILTER (
            WHERE availability = 'available'
          )::integer AS available_publications,
          count(*) FILTER (
            WHERE availability = 'available'
              AND previous_availability = 'available'
              AND previous_bucket = bucket_at - ${interval}
              AND metric_value >= previous_value
          )::integer AS delta_publications,
          count(*) FILTER (
            WHERE availability = 'available'
              AND previous_availability = 'available'
              AND previous_bucket = bucket_at - ${interval}
              AND metric_value < previous_value
          )::integer AS reset_count
        FROM adjacent
        GROUP BY bucket_at, metric_name
        HAVING count(*) FILTER (WHERE availability = 'available') > 0
      )
      SELECT
        to_char(bucket_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS bucket,
        metric_name,
        value,
        delta,
        available_publications,
        delta_publications,
        reset_count
      FROM aggregated
      WHERE bucket_at >= date_trunc(${unit}, ${input.from} AT TIME ZONE 'UTC')
      ORDER BY bucket_at, metric_name
    `);
    const rows = query.rows as {
      bucket: string;
      metric_name: string;
      value: number | string | null;
      delta: number | string | null;
      available_publications: number | string;
      delta_publications: number | string;
      reset_count: number | string;
    }[];
    return rows.map((row) => {
      const availablePublications = Number(row.available_publications);
      const deltaPublications = Number(row.delta_publications);
      return {
        bucket: row.bucket,
        metricName: row.metric_name as AnalyticsMetricName,
        value: row.value === null ? null : Number(row.value),
        delta:
          row.delta === null || deltaPublications === 0
            ? null
            : Number(row.delta),
        availablePublications,
        expectedPublications: publicationBatch.length,
        incomplete: availablePublications !== publicationBatch.length,
        resetCount: Number(row.reset_count),
      };
    });
  }
}

function mean(values: readonly (number | null)[]): number | null {
  const usable = values.filter((value): value is number => value !== null);
  return usable.length
    ? usable.reduce((sum, value) => sum + value, 0) / usable.length
    : null;
}

router.get("/analytics/dashboard", requireWorkspace, async (req, res) => {
  const startedAt = Date.now();
  const ownerId = requireOwnerId(req, res);
  const workspaceId = requestWorkspaceId(req);
  if (!ownerId) return;

  const requestedFrom = dateParam(req.query.from);
  const requestedTo = dateParam(req.query.to);
  const channel = queryString(req.query.channel);
  const accountId = queryString(req.query.accountId);
  const contentType = queryString(req.query.contentType);
  const status = queryString(req.query.status);
  const granularity = queryString(req.query.granularity);
  const topPostsOffsetRaw = queryString(req.query.topPostsOffset);
  const topPostsLimitRaw = queryString(req.query.topPostsLimit);
  const topPostsOffset =
    topPostsOffsetRaw === null ? 0 : Number(topPostsOffsetRaw);
  const topPostsLimit =
    topPostsLimitRaw === null ? 20 : Number(topPostsLimitRaw);
  if (
    requestedFrom === "invalid" ||
    requestedTo === "invalid" ||
    (requestedFrom && requestedTo && requestedFrom > requestedTo) ||
    (channel !== null && channel !== "facebook" && channel !== "instagram") ||
    (accountId !== null && (!accountId || accountId.length > 150)) ||
    (contentType !== null &&
      contentType !== "image" &&
      contentType !== "video" &&
      contentType !== "text") ||
    (status !== null && !POST_STATUSES.has(status)) ||
    (granularity !== null && granularity !== "day" && granularity !== "week") ||
    !Number.isInteger(topPostsOffset) ||
    topPostsOffset < 0 ||
    topPostsOffset > 10_000 ||
    !Number.isInteger(topPostsLimit) ||
    topPostsLimit < 1 ||
    topPostsLimit > 50
  ) {
    res.status(400).json({ error: "فلاتر التحليلات غير صالحة." });
    return;
  }

  // Never ask the database for future rows: a custom range ending today is
  // sent as end-of-day, and a `to` beyond `now` used to make `collectedFrom`
  // later than `collectedTo` while still querying the whole range.
  const now = new Date();
  const to = requestedTo && requestedTo < now ? requestedTo : now;
  const from = requestedFrom ?? new Date(to.getTime() - 30 * 86_400_000);
  if (from > to) {
    res.status(400).json({ error: "بداية الفترة يجب أن تسبق نهايتها." });
    return;
  }
  if (to.getTime() - from.getTime() > MAX_PERIOD_DAYS * 86_400_000) {
    res.status(400).json({
      error: `فترة التحليلات طويلة جداً. الحد الأقصى ${MAX_PERIOD_DAYS} يوماً.`,
    });
    return;
  }
  const asOf = to;
  const publishedAt = sql<Date | null>`COALESCE(
    ${menaPostPublications.publishedAt},
    (SELECT max(${menaPostActivityEvents.occurredAt})
     FROM ${menaPostActivityEvents}
     WHERE ${menaPostActivityEvents.workspaceId} = ${menaPostPublications.workspaceId}
       AND ${menaPostActivityEvents.postId} = ${menaPostPublications.postId}
       AND ${menaPostActivityEvents.channel} = ${menaPostPublications.channel}
       AND ${menaPostActivityEvents.accountId} = ${menaPostPublications.accountId}
       AND ${menaPostActivityEvents.eventType} = 'publish_succeeded'
       AND ${menaPostActivityEvents.details}->>'externalPostId' = ${menaPostPublications.platformPostId})
  )`;
  const publicationFilters = [
    eq(menaPostPublications.workspaceId, workspaceId),
    gte(publishedAt, from),
    lte(publishedAt, to),
  ];
  if (channel === "facebook" || channel === "instagram") {
    publicationFilters.push(eq(menaPostPublications.channel, channel));
  }
  if (typeof accountId === "string") {
    publicationFilters.push(eq(menaPostPublications.accountId, accountId));
  }
  if (typeof status === "string") {
    publicationFilters.push(eq(posts.status, status));
  }

  try {
    const rawPublications = await db
      .select({
        id: menaPostPublications.id,
        postId: menaPostPublications.postId,
        channel: menaPostPublications.channel,
        accountId: menaPostPublications.accountId,
        publishedAt,
        lastAttemptAt: menaPostPublications.lastSyncedAt,
        syncStatus: menaPostPublications.syncStatus,
        postStatus: posts.status,
        title: posts.title,
        body: posts.body,
        mediaUrls: posts.mediaUrls,
        metadata: posts.metadata,
        scheduledAt: posts.scheduledAt,
        updatedAt: posts.updatedAt,
      })
      .from(menaPostPublications)
      .innerJoin(
        posts,
        and(
          eq(posts.workspaceId, menaPostPublications.workspaceId),
          eq(posts.id, menaPostPublications.postId),
        ),
      )
      .where(and(...publicationFilters))
      .orderBy(asc(publishedAt), asc(menaPostPublications.id))
      .limit(MAX_PUBLICATIONS + 1);
    if (rawPublications.length > MAX_PUBLICATIONS) {
      res.status(422).json({
        error: "نطاق التحليلات واسع جداً. ضيّق الفترة أو الحساب ثم أعد المحاولة.",
      });
      return;
    }

    const publicationsAll: AnalyticsPublication[] = rawPublications.map(
      (row) => ({
        ...row,
        publishedAt: dateValue(row.publishedAt),
        channel: row.channel === "instagram" ? "instagram" : "facebook",
        syncStatus:
          row.syncStatus === "success" || row.syncStatus === "failed"
            ? row.syncStatus
            : "never",
        postStatus: row.postStatus,
        title: row.title ?? "",
        body: row.body ?? "",
        mediaUrls: Array.isArray(row.mediaUrls)
          ? row.mediaUrls.filter(
              (value): value is string => typeof value === "string",
            )
          : [],
        metadata:
          row.metadata &&
          typeof row.metadata === "object" &&
          !Array.isArray(row.metadata)
            ? (row.metadata as Record<string, unknown>)
            : {},
      }),
    );
    const publications = contentType
      ? publicationsAll.filter(
          (publication) => postContentType(publication) === contentType,
        )
      : publicationsAll;
    const publicationIds = publications.map((publication) => publication.id);

    // The scheduled/failed counts are explicitly unavailable with an account
    // filter, and a `published` filter cannot match the pending/failed states
    // this query looks for. Skip the extra full-range scan in both cases.
    const needsStatusRows =
      accountId === null &&
      status !== "published" &&
      status !== "draft" &&
      status !== "review";
    const [latestRows, series, statusRows] = await Promise.all([
      publicationIds.length
        ? db
            .selectDistinctOn(
              [
                menaPostMetricSnapshots.publicationId,
                menaPostMetricSnapshots.metricName,
              ],
              {
                publicationId: menaPostMetricSnapshots.publicationId,
                metricName: menaPostMetricSnapshots.metricName,
                metricValue: menaPostMetricSnapshots.metricValue,
                availability: menaPostMetricSnapshots.availability,
                collectedAt: menaPostMetricSnapshots.collectedAt,
                sourceAt: menaPostMetricSnapshots.sourceAt,
                sourceMetricName: menaPostMetricSnapshots.sourceMetricName,
              },
            )
            .from(menaPostMetricSnapshots)
            .where(
              and(
                eq(menaPostMetricSnapshots.workspaceId, workspaceId),
                inArray(menaPostMetricSnapshots.publicationId, publicationIds),
                lte(menaPostMetricSnapshots.collectedAt, asOf),
                sql`${menaPostMetricSnapshots.availability} <> 'failed'`,
              ),
            )
            .orderBy(
              asc(menaPostMetricSnapshots.publicationId),
              asc(menaPostMetricSnapshots.metricName),
              desc(menaPostMetricSnapshots.collectedAt),
            )
        : Promise.resolve([]),
      publicationIds.length
        ? loadSeriesInPublicationBatches({
            publications,
            workspaceId,
            from,
            to: asOf,
            granularity: granularity === "week" ? "week" : "day",
          })
        : Promise.resolve([]),
      needsStatusRows
        ? db
            .select({
              id: posts.id,
              status: posts.status,
              scheduledAt: posts.scheduledAt,
              updatedAt: posts.updatedAt,
              mediaUrls: posts.mediaUrls,
              metadata: posts.metadata,
            })
            .from(posts)
            .where(
              and(
                eq(posts.workspaceId, workspaceId),
                sql`(
                  (${posts.status} IN ('scheduled', 'approved') AND ${posts.scheduledAt} >= ${from} AND ${posts.scheduledAt} <= ${to})
                  OR (${posts.status} IN ('failed', 'publishing') AND ${posts.updatedAt} >= ${from} AND ${posts.updatedAt} <= ${to})
                )`,
                typeof status === "string"
                  ? eq(posts.status, status)
                  : undefined,
                channel === "facebook" || channel === "instagram"
                  ? sql`${posts.channels} ? ${channel}`
                  : undefined,
              ),
            )
            .limit(MAX_PUBLICATIONS + 1)
        : Promise.resolve<AnalyticsStatusRow[]>([]),
    ]);
    if (statusRows.length > MAX_PUBLICATIONS) {
      res.status(422).json({
        error: "نطاق حالات المنشورات واسع جداً. ضيّق الفترة أو أضف فلتر المنصة.",
      });
      return;
    }

    const snapshots: AnalyticsSnapshot[] = latestRows.map((row) => ({
      ...row,
      metricName: row.metricName as AnalyticsMetricName,
      availability: row.availability as AnalyticsSnapshot["availability"],
    }));
    const publicationAnalytics = buildPublicationAnalytics({
      publications,
      snapshots,
      asOf,
    });
    const groupRows = (key: (row: PublicationAnalytics) => string) =>
      [...groupBy(publicationAnalytics, key).entries()].map(
        ([groupKey, rows]) => ({
          key: groupKey,
          publicationCount: rows.length,
          metrics: metricsFor(rows),
          averageEngagementRate: mean(rows.map((row) => row.engagementRate)),
          comparableRateCount: rows.filter((row) => row.engagementRate !== null)
            .length,
        }),
      );
    const byAccount = groupRows(
      (row) => `${row.publication.channel}:${row.publication.accountId}`,
    );
    const byChannel = groupRows((row) => row.publication.channel);
    const byContentType = groupRows((row) => postContentType(row.publication));
    const postGroups = groupBy(
      publicationAnalytics,
      (row) => row.publication.postId,
    );
    const rankedTopPosts = [...postGroups.entries()]
      .map(([postId, rows]) => {
        const best = [...rows].sort(
          (a, b) =>
            (b.metrics.reach.value ?? -1) - (a.metrics.reach.value ?? -1) ||
            a.publication.id.localeCompare(b.publication.id),
        )[0];
        const post = best.publication;
        return {
          postId,
          title: post.title,
          bodyExcerpt: post.body.slice(0, 180),
          contentType: postContentType(post),
          publishedAt: isoOrNull(post.publishedAt),
          rankingBasis: "single_publication_reach",
          rankedPublication: {
            channel: best.publication.channel,
            accountId: best.publication.accountId,
            reach: best.metrics.reach,
            interactions: best.interactions,
            engagementRate: best.engagementRate,
          },
          publicationCount: rows.length,
        };
      })
      .filter((row) => row.rankedPublication.reach.value !== null)
      .sort(
        (a, b) =>
          (b.rankedPublication.reach.value ?? -1) -
            (a.rankedPublication.reach.value ?? -1) ||
          a.postId.localeCompare(b.postId),
      );
    const topPosts = rankedTopPosts.slice(
      topPostsOffset,
      topPostsOffset + topPostsLimit,
    );

    const uniquePostIds = new Set(publications.map((row) => row.postId));
    const statusRowsInScope = contentType
      ? statusRows.filter(
          (row) =>
            postContentType({
              mediaUrls: Array.isArray(row.mediaUrls)
                ? row.mediaUrls.filter(
                    (value): value is string => typeof value === "string",
                  )
                : [],
              metadata:
                row.metadata &&
                typeof row.metadata === "object" &&
                !Array.isArray(row.metadata)
                  ? (row.metadata as Record<string, unknown>)
                  : {},
            }) === contentType,
        )
      : statusRows;
    const statusCountsAvailable = accountId === null;
    const scheduledCount = statusCountsAvailable
      ? new Set(
          statusRowsInScope
            .filter((row) =>
              ["scheduled", "approved", "publishing"].includes(row.status),
            )
            .map((row) => row.id),
        ).size
      : null;
    const failedCount = statusCountsAvailable
      ? new Set(
          statusRowsInScope
            .filter((row) => row.status === "failed")
            .map((row) => row.id),
        ).size
      : null;
    res.json({
      period: {
        publishedFrom: from.toISOString(),
        publishedTo: to.toISOString(),
        collectedFrom: from.toISOString(),
        collectedTo: asOf.toISOString(),
        granularity: granularity === "week" ? "week" : "day",
        publicationBasis: "published_at_or_publish_succeeded_event",
        collectionBasis: "collected_at",
      },
      summary: {
        publicationCount: publications.length,
        uniquePublishedPostCount: uniquePostIds.size,
        scheduledPostCount: scheduledCount,
        failedPostCount: failedCount,
        statusCountsAvailability: statusCountsAvailable
          ? "available"
          : "not_comparable_with_account_filter",
        metrics: metricsFor(publicationAnalytics),
        interactionSum:
          publicationAnalytics.length > 0 &&
          publicationAnalytics.every((row) => row.interactions !== null)
            ? publicationAnalytics.reduce(
                (sum, row) => sum + (row.interactions ?? 0),
                0,
              )
            : null,
        averageEngagementRate: mean(
          publicationAnalytics.map((row) => row.engagementRate),
        ),
        comparableRatePublicationCount: publicationAnalytics.filter(
          (row) => row.engagementRate !== null,
        ).length,
        reachIsSummedAccountReadingsNotUniquePeople: true,
      },
      platforms: byChannel,
      accounts: byAccount.map((row) => {
        // Account ids come from the platform and may contain a colon; splitting
        // on every colon used to truncate them and mislabel the whole group.
        const separator = row.key.indexOf(":");
        return {
          ...row,
          platform: row.key.slice(0, separator),
          accountId: row.key.slice(separator + 1),
        };
      }),
      contentTypes: byContentType,
      timeseries: series,
      topPosts,
      completeness: {
        publicationsWithHistory: new Set(
          snapshots.map((row) => row.publicationId),
        ).size,
        historyTruncated: false,
        trendHasGaps: series.some((point) => point.incomplete),
        unrankedPosts: Math.max(uniquePostIds.size - rankedTopPosts.length, 0),
        topPostsTotal: rankedTopPosts.length,
        topPostsHasMore:
          topPostsOffset + topPosts.length < rankedTopPosts.length,
      },
      lastAttemptAt:
        publications
          .map((row) => isoOrNull(row.lastAttemptAt))
          .filter((value): value is string => value !== null)
          .sort()
          .at(-1) ?? null,
      lastSuccessfulAt:
        publicationAnalytics
          .map((row) => isoOrNull(row.lastSuccessfulAt))
          .filter((value): value is string => value !== null)
          .sort()
          .at(-1) ?? null,
    });
  } catch (error) {
    logger.error(
      {
        error,
        workspaceId,
        durationMs: Date.now() - startedAt,
        range: { from: from.toISOString(), to: to.toISOString(), granularity },
        filters: {
          channel,
          accountId: accountId !== null,
          contentType,
          status,
        },
      },
      "Error loading analytics dashboard",
    );
    if (error instanceof AnalyticsRangeTooWideError) {
      res.status(422).json({
        error: "نطاق التحليلات واسع جداً. ضيّق الفترة أو الحساب ثم أعد المحاولة.",
      });
      return;
    }
    // Keep the same retryable contract as the global API error handler instead
    // of masking an unmigrated database or a dropped connection as a generic
    // 500; the client can then back off rather than blame its own filters.
    if (isMissingSchemaError(error)) {
      res.status(503).json({
        error: "يجري تحديث قاعدة البيانات حاليًا. حاول مرة أخرى بعد قليل.",
        code: "SCHEMA_BEHIND_MIGRATIONS",
      });
      return;
    }
    if (isTransientDatabaseUnavailableError(error)) {
      res.status(503).json({
        error: "الخدمة غير متاحة مؤقتًا. حاول مرة أخرى بعد قليل.",
        code: "SERVICE_UNAVAILABLE",
      });
      return;
    }
    res.status(500).json({
      error: "تعذّر تحميل مركز التحليلات.",
      code: "ANALYTICS_DASHBOARD_FAILED",
    });
  }
});

export default router;
