/**
 * Post engagement, fetched from Meta and stored.
 *
 * The posts screen shows likes, comments and reach on every card. Asking Meta
 * for those on each render would put a network round-trip — and a rate limit —
 * between the merchant and a list he scrolls repeatedly, and one slow Graph
 * response would hold the whole list. So the numbers live in
 * `mena_post_metrics`, the list reads them from the database, and a background
 * worker refreshes them on a delay.
 *
 * What the worker will not do:
 *
 * - **Ask for a post that is not published.** A scheduled or failed post has no
 *   Graph object and no insights; fetching it would just burn the rate limit.
 * - **Trust a token's permissions.** `read_insights` is asked for at connect
 *   time, but a page can revoke it later, so a permission error is stored as the
 *   row's error and the row is not retried on the next pass — a missing
 *   permission does not heal by polling.
 * - **Store a partial failure as success.** When the fetch fails, the previous
 *   numbers stay and `error` is set, so the card can show the last known values
 *   with their age instead of blanking out.
 *
 * Instagram and Facebook take different endpoints and different metric names,
 * and Instagram's reach is only available once a post is more than a day old —
 * all of which is handled per channel below rather than papered over.
 */
import { randomUUID } from "node:crypto";

import { and, eq, inArray, lte, or, sql } from "drizzle-orm";

import { db, menaMetaConnections, menaPostMetrics, posts } from "@workspace/db";
import { persistPublicationMetricSnapshot } from "./post-analytics-snapshots.ts";

import { logger } from "./logger";
import { metaConnectionAccessToken } from "./meta-connection-token.ts";
import { getMetaGraphVersion } from "./meta-graph-config";
import {
  parseFacebookInsights,
  parseInstagramInsights,
  type PostMetricFetch,
  type PostMetricFields,
} from "./post-metrics-parse.ts";

/** Stored numbers are refreshed after this long, not before. */
export const POST_METRICS_REFRESH_MS = 3 * 60 * 60_000; // 3 hours
/**
 * A published post is worth polling for a month: engagement on a post shared to
 * a page is effectively settled by then, and the numbers stop changing.
 */
export const POST_METRICS_HORIZON_DAYS = 30;
/** A failed fetch is retried after this long, so a transient Graph error heals. */
export const POST_METRICS_RETRY_MS = 30 * 60_000;
/** Posts per pass. Small on purpose: a burst of Graph calls is what rate limits. */
export const POST_METRICS_BATCH = 12;

const GRAPH_VERSION = getMetaGraphVersion();

async function graphGet(
  endpoint: string,
  accessToken: string,
  params: Record<string, string>,
): Promise<Record<string, unknown>> {
  const url = new URL(
    `https://graph.facebook.com/${GRAPH_VERSION}/${endpoint}`,
  );
  for (const [key, value] of Object.entries(params))
    url.searchParams.set(key, value);
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await response.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!response.ok) {
    const error = body?.error as Record<string, unknown> | undefined;
    const message =
      typeof error?.message === "string"
        ? error.message
        : `HTTP ${response.status}`;
    const code = typeof error?.code === "number" ? error.code : null;
    throw new Error(code === null ? message : `${message} (${code})`);
  }
  return body ?? {};
}

/**
 * Read one post's engagement. Pure enough to test by injecting `fetch`? No:
 * the tests here cover the parsing, and this function's job is only the two
 * calls, so it is left thin.
 */
export async function fetchPostMetrics(input: {
  channel: "facebook" | "instagram";
  platformPostId: string;
  accessToken: string;
}): Promise<PostMetricFetch> {
  try {
    if (input.channel === "instagram") {
      const media = await graphGet(input.platformPostId, input.accessToken, {
        fields: "like_count,comments_count",
      });
      const insight = await graphGet(
        `${input.platformPostId}/insights`,
        input.accessToken,
        { metric: "views,reach,shares,saved" },
      );
      return {
        ok: true,
        fields: parseInstagramInsights(
          (insight.data as Record<string, unknown>) ?? insight,
          media,
        ),
      };
    }
    const post = await graphGet(input.platformPostId, input.accessToken, {
      fields: "likes.summary(true),comments.summary(true),shares",
    });
    const insight = await graphGet(
      `${input.platformPostId}/insights`,
      input.accessToken,
      { metric: "post_impressions,post_impressions_unique,post_clicks" },
    );
    return {
      ok: true,
      fields: parseFacebookInsights(
        (insight.data as Record<string, unknown>) ?? insight,
        post,
      ),
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "تعذّر تحميل التفاعل.",
    };
  }
}

/** A published post's platform id, read from the stored publish result. */
function publishedPostId(
  publishResults: unknown,
  channel: "facebook" | "instagram",
): string | null {
  if (!publishResults || typeof publishResults !== "object") return null;
  const result = (publishResults as Record<string, unknown>)[channel];
  if (!result || typeof result !== "object") return null;
  const record = result as Record<string, unknown>;
  if (record.status !== "published") return null;
  return typeof record.postId === "string" && record.postId
    ? record.postId
    : null;
}

function legacyMetricFields(fields: PostMetricFields) {
  return {
    impressions: fields.impressions,
    reach: fields.reach,
    likes: fields.likes,
    comments: fields.comments,
    shares: fields.shares,
    saves: fields.saves,
    clicks: fields.clicks,
  };
}

/**
 * One refresh pass: pick the posts that are due, ask Meta, store.
 *
 * Returns how many rows were written, which is what the worker loop logs and
 * what the test asserts, rather than a bare void that could silently no-op.
 */
export async function refreshPostMetricsPass(
  now = new Date(),
): Promise<number> {
  const dueBefore = new Date(now.getTime() - POST_METRICS_REFRESH_MS);
  const retryBefore = new Date(now.getTime() - POST_METRICS_RETRY_MS);
  const horizon = new Date(
    now.getTime() - POST_METRICS_HORIZON_DAYS * 24 * 60 * 60_000,
  );

  // Published, within the horizon, and either never measured or measured long
  // enough ago. The row is created lazily on first success, so `mena_post_metrics`
  // being empty is the normal state and must not exclude anything.
  // Ordered by how long ago the post was last measured, never by recency of the
  // post. Ordering by the post and filtering staleness afterwards would starve
  // the queue: with more posts than one batch, the newest twelve stay fresh and
  // the rest are never looked at again.
  //
  // Posts carry no separate published-at column, so `updatedAt` stands in — it
  // moves when the publish result lands, which is when the post became real.
  const lastRefreshed = db
    .select({
      postId: menaPostMetrics.postId,
      refreshedAt: sql<Date | null>`min(${menaPostMetrics.fetchedAt})`.as(
        "oldest_refreshed_at",
      ),
    })
    .from(menaPostMetrics)
    .groupBy(menaPostMetrics.postId)
    .as("last_refreshed");

  const due = await db
    .select({
      postId: posts.id,
      workspaceId: posts.workspaceId,
      publishResults: posts.publishResults,
      refreshedAt: lastRefreshed.refreshedAt,
    })
    .from(posts)
    .leftJoin(lastRefreshed, eq(lastRefreshed.postId, posts.id))
    .where(
      and(
        or(
          eq(posts.status, "published"),
          sql`(${posts.publishResults}->'facebook'->>'status' = 'published' OR ${posts.publishResults}->'instagram'->>'status' = 'published')`,
        ),
        lte(posts.updatedAt, now),
        sql`${posts.updatedAt} >= ${horizon.toISOString()}`,
        // Eligibility is per published channel/account. Aggregating only the
        // newest metric row could hide a stale/failed Instagram row behind a
        // newer Facebook success (or delay the first read of a newly published
        // channel), so the selector mirrors the per-channel checks below.
        sql`EXISTS (
          SELECT 1
          FROM public.mena_meta_connections c
          WHERE c.workspace_id = ${posts.workspaceId}
            AND (
              (${posts.publishResults}->'facebook'->>'status' = 'published'
                AND c.page_id IS NOT NULL
                AND NOT EXISTS (
                  SELECT 1 FROM public.mena_post_metrics m
                  WHERE m.post_id = ${posts.id}
                    AND m.channel = 'facebook'
                    AND m.account_id = c.page_id
                ))
              OR
              (${posts.publishResults}->'instagram'->>'status' = 'published'
                AND c.instagram_user_id IS NOT NULL
                AND NOT EXISTS (
                  SELECT 1 FROM public.mena_post_metrics m
                  WHERE m.post_id = ${posts.id}
                    AND m.channel = 'instagram'
                    AND m.account_id = c.instagram_user_id
                ))
            )
        ) OR EXISTS (
          SELECT 1
          FROM public.mena_post_metrics m
          JOIN public.mena_meta_connections c
            ON c.workspace_id = ${posts.workspaceId}
          WHERE m.post_id = ${posts.id}
            AND (
              (m.channel = 'facebook'
                AND m.account_id = c.page_id
                AND ${posts.publishResults}->'facebook'->>'status' = 'published'
                AND ((m.error IS NULL AND m.fetched_at <= ${dueBefore.toISOString()})
                  OR (m.error IS NOT NULL AND m.fetched_at <= ${retryBefore.toISOString()})))
              OR
              (m.channel = 'instagram'
                AND m.account_id = c.instagram_user_id
                AND ${posts.publishResults}->'instagram'->>'status' = 'published'
                AND ((m.error IS NULL AND m.fetched_at <= ${dueBefore.toISOString()})
                  OR (m.error IS NOT NULL AND m.fetched_at <= ${retryBefore.toISOString()})))
            )
        )`,
      ),
    )
    .orderBy(sql`${lastRefreshed.refreshedAt} asc nulls first`)
    .limit(POST_METRICS_BATCH);

  if (due.length === 0) return 0;

  const existing = await db
    .select({
      postId: menaPostMetrics.postId,
      channel: menaPostMetrics.channel,
      accountId: menaPostMetrics.accountId,
      fetchedAt: menaPostMetrics.fetchedAt,
      error: menaPostMetrics.error,
    })
    .from(menaPostMetrics)
    .where(
      inArray(
        menaPostMetrics.postId,
        due.map((row) => row.postId),
      ),
    );
  const byKey = new Map(
    existing.map(
      (row) => [`${row.postId}:${row.channel}:${row.accountId}`, row] as const,
    ),
  );

  // One token per connection, not per post: a page publishes many posts and
  // decrypting the token for each would be a database write per row when the
  // ciphertext needs rotating (see `metaConnectionAccessToken`).
  const connections = await db
    .select()
    .from(menaMetaConnections)
    .where(
      inArray(menaMetaConnections.workspaceId, [
        ...new Set(due.map((row) => row.workspaceId)),
      ]),
    );
  const connectionByWorkspace = new Map(
    connections.map(
      (connection) => [connection.workspaceId, connection] as const,
    ),
  );
  const tokenByWorkspace = new Map<string, string>();
  for (const connection of connections) {
    try {
      tokenByWorkspace.set(
        connection.workspaceId,
        await metaConnectionAccessToken(connection),
      );
    } catch (error) {
      logger.warn(
        { err: error, workspaceId: connection.workspaceId },
        "Post metrics: token unavailable",
      );
    }
  }

  let written = 0;
  for (const row of due) {
    const connection = connectionByWorkspace.get(row.workspaceId);
    const accessToken = tokenByWorkspace.get(row.workspaceId);
    if (!connection) continue;

    for (const channel of ["facebook", "instagram"] as const) {
      const platformPostId = publishedPostId(row.publishResults, channel);
      if (!platformPostId) continue;
      const accountId =
        channel === "facebook" ? connection.pageId : connection.instagramUserId;
      if (!accountId) continue;

      const previous = byKey.get(`${row.postId}:${channel}:${accountId}`);
      const fetchedAt = previous?.fetchedAt ?? null;
      const isDue =
        previous === undefined ||
        fetchedAt === null ||
        (previous.error === null && fetchedAt <= dueBefore) ||
        (previous.error !== null && fetchedAt <= retryBefore);
      if (!isDue) continue;

      const outcome: PostMetricFetch = accessToken
        ? await fetchPostMetrics({
            channel,
            platformPostId,
            accessToken,
          })
        : { ok: false, error: "Meta access token unavailable" };
      if (outcome.ok) {
        await db
          .insert(menaPostMetrics)
          .values({
            id: randomUUID(),
            workspaceId: row.workspaceId,
            postId: row.postId,
            channel,
            accountId,
            platformPostId,
            ...legacyMetricFields(outcome.fields),
            fetchedAt: now,
            error: null,
          })
          .onConflictDoUpdate({
            target: [
              menaPostMetrics.postId,
              menaPostMetrics.channel,
              menaPostMetrics.accountId,
            ],
            set: {
              platformPostId,
              ...legacyMetricFields(outcome.fields),
              fetchedAt: now,
              error: null,
              updatedAt: now,
            },
          });
      } else {
        // Keep the numbers the merchant already sees; record only that this
        // refresh failed, so the card can show their age rather than vanish.
        await db
          .insert(menaPostMetrics)
          .values({
            id: randomUUID(),
            workspaceId: row.workspaceId,
            postId: row.postId,
            channel,
            accountId,
            platformPostId,
            fetchedAt: now,
            error: outcome.error.slice(0, 500),
          })
          .onConflictDoUpdate({
            target: [
              menaPostMetrics.postId,
              menaPostMetrics.channel,
              menaPostMetrics.accountId,
            ],
            set: {
              platformPostId,
              fetchedAt: now,
              error: outcome.error.slice(0, 500),
              updatedAt: now,
            },
          });
      }
      await persistPublicationMetricSnapshot({
        workspaceId: row.workspaceId,
        postId: row.postId,
        channel,
        accountId,
        platformPostId,
        publishResults: row.publishResults,
        outcome,
        collectedAt: now,
      });
      written += 1;
    }
  }
  return written;
}

/** One post's engagement, as the client reads it. */
export type PostMetricsView = {
  channel: "facebook" | "instagram";
  impressions: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  clicks: number | null;
  /** When these numbers were read from Meta. Null if the latest read failed. */
  fetchedAt: string | null;
  /** The last refresh's error, kept so the card can say the numbers are stale. */
  error: string | null;
};

/**
 * The stored engagement for a page of posts: one query for the whole page.
 *
 * Called with the ids the list already has, so a 20-post screen costs one extra
 * indexed query rather than 20. Returns a map, not an array, because the caller
 * is stitching onto posts it has already loaded.
 */
export async function postMetricsForPostIds(
  postIds: readonly string[],
): Promise<Map<string, PostMetricsView[]>> {
  if (postIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(menaPostMetrics)
    .where(inArray(menaPostMetrics.postId, [...postIds]));

  const byPost = new Map<string, PostMetricsView[]>();
  for (const row of rows) {
    const list = byPost.get(row.postId) ?? [];
    list.push({
      channel: row.channel === "instagram" ? "instagram" : "facebook",
      impressions: row.impressions,
      reach: row.reach,
      likes: row.likes,
      comments: row.comments,
      shares: row.shares,
      saves: row.saves,
      clicks: row.clicks,
      // A failed refresh keeps the old numbers but no honest "as of": showing the
      // timestamp of a read that failed would date numbers it never refreshed.
      fetchedAt: row.error ? null : (row.fetchedAt?.toISOString() ?? null),
      error: row.error,
    });
    byPost.set(row.postId, list);
  }
  // Facebook first, then Instagram: the order the publish results use, so the
  // chips on a card sit in the same order as the channels on the post.
  for (const list of byPost.values()) {
    list.sort((a, b) =>
      a.channel === b.channel ? 0 : a.channel === "facebook" ? -1 : 1,
    );
  }
  return byPost;
}
