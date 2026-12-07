/**
 * Turning a Meta insights payload into stored engagement numbers.
 *
 * Kept apart from `post-metrics.ts` — which opens the database and holds a
 * token — so the shapes Graph actually sends can be tested without a connection
 * or a network. Every branch here is a shape difference observed in Graph's own
 * docs and error messages, not defensive guesswork.
 */

export type PostMetricFields = {
  impressions: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  clicks: number | null;
};

export type PostMetricFetch =
  | { ok: true; fields: PostMetricFields }
  | { ok: false; error: string };

/** The last of Graph's `values` points, which is the most recent one. */
function lastValue(entry: Record<string, unknown>): number | null {
  const points = entry.values;
  if (!Array.isArray(points) || points.length === 0) {
    const direct = entry.value;
    return typeof direct === "number" ? direct : null;
  }
  const last = points[points.length - 1];
  if (typeof last === "number") return last;
  if (last && typeof last === "object") {
    const value = (last as Record<string, unknown>).value;
    return typeof value === "number" ? value : null;
  }
  return null;
}

/**
 * One insight value.
 *
 * Graph sends three shapes for the same metric depending on the endpoint and the
 * metric: a bare number, a `{value}` object (post-level metrics), and
 * `{values:[{value,end_time}]}` (the insights edge, one point per period). A
 * parser that handles one and returns null for the others shows a blank card
 * for the metrics it did not anticipate, which is why all three are here.
 */
function insightNumber(
  payload: Record<string, unknown>,
  name: string,
): number | null {
  const entry = payload[name];
  if (typeof entry === "number") return entry;
  if (Array.isArray(entry)) {
    // The insights edge: `[{name, values:[…]}]` for this one metric.
    for (const item of entry) {
      if (item && typeof item === "object") {
        const value = lastValue(item as Record<string, unknown>);
        if (value !== null) return value;
      } else if (typeof item === "number") {
        return item;
      }
    }
    return null;
  }
  if (entry && typeof entry === "object") {
    return lastValue(entry as Record<string, unknown>);
  }
  return null;
}

function counterNumber(
  payload: Record<string, unknown>,
  summaryKey: string,
  fallbackKey: string,
): number | null {
  const entry = payload[summaryKey];
  if (typeof entry === "number") return entry;
  if (entry && typeof entry === "object") {
    const record = entry as Record<string, unknown>;
    // `likes.summary(true)` nests the count; `shares` does not — it is a bare
    // `{count}`, which is a different shape for the same idea and the reason
    // this reads both names instead of one.
    const summary = record.summary;
    if (summary && typeof summary === "object") {
      const total = (summary as Record<string, unknown>).total_count;
      if (typeof total === "number") return total;
    }
    if (typeof record.count === "number") return record.count;
    if (typeof record.total_count === "number") return record.total_count;
  }
  const direct = payload[fallbackKey];
  return typeof direct === "number" ? direct : null;
}

/**
 * Instagram insights, turned into the shared shape.
 *
 * `impressions` is gone from the Instagram API (replaced by `views`), so it is
 * read from `views` and named for what it means to the merchant: how many times
 * the post was seen. Saves and profile clicks are Instagram-only; Facebook
 * leaves them null rather than zero, because a zero would read as "nobody saved
 * it" on a platform that has no saves.
 */
export function parseInstagramInsights(
  insight: Record<string, unknown>,
  media: Record<string, unknown>,
): PostMetricFields {
  return {
    impressions: insightNumber(insight, "views") ?? insightNumber(insight, "impressions"),
    reach: insightNumber(insight, "reach"),
    likes: counterNumber(media, "like_count", "like_count"),
    comments: counterNumber(media, "comments_count", "comments_count"),
    shares: insightNumber(insight, "shares"),
    saves: insightNumber(insight, "saved"),
    clicks: null,
  };
}

/**
 * Facebook post insights.
 *
 * Facebook splits engagement across two objects: the post's own
 * `likes.summary`/`comments.summary`/`shares` counters, and `post_impressions` /
 * `post_impressions_unique` from the insights edge. Shares has no insights metric
 * at all, only the counter, which is why it is read from the post object.
 */
export function parseFacebookInsights(
  insight: Record<string, unknown>,
  post: Record<string, unknown>,
): PostMetricFields {
  return {
    impressions: insightNumber(insight, "post_impressions"),
    reach: insightNumber(insight, "post_impressions_unique"),
    likes: counterNumber(post, "likes", "likes"),
    comments: counterNumber(post, "comments", "comments"),
    shares: counterNumber(post, "shares", "shares"),
    saves: null,
    clicks: insightNumber(insight, "post_clicks"),
  };
}
