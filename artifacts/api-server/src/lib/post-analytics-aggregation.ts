export type AnalyticsMetricName =
  | "reach"
  | "impressions"
  | "video_views"
  | "likes"
  | "comments"
  | "shares"
  | "saves"
  | "clicks";
export type AnalyticsAvailability =
  "available" | "unsupported" | "unavailable" | "failed" | "not_collected";
export type AnalyticsPublication = {
  id: string;
  postId: string;
  channel: "facebook" | "instagram";
  accountId: string;
  publishedAt: Date | null;
  lastAttemptAt: Date | null;
  syncStatus: "never" | "success" | "failed";
  postStatus: string;
  title: string;
  body: string;
  mediaUrls: string[];
  metadata: Record<string, unknown>;
};
export type AnalyticsSnapshot = {
  publicationId: string;
  metricName: AnalyticsMetricName;
  metricValue: number | null;
  availability: AnalyticsAvailability;
  collectedAt: Date;
  sourceAt: Date | null;
  sourceMetricName: string | null;
};

export function postContentType(post: {
  mediaUrls: string[];
  metadata: Record<string, unknown>;
}): "text" | "image" | "video" {
  if (!post.mediaUrls.length) return "text";
  const sourceMedia = Array.isArray(post.metadata.sourceMedia)
    ? post.metadata.sourceMedia
    : [];
  const hasVideo = post.mediaUrls.some((url) => {
    const id = /\/media\/([^/?#]+)/.exec(url)?.[1];
    const metadata = sourceMedia.find(
      (item) =>
        item &&
        typeof item === "object" &&
        "id" in item &&
        item.id === id &&
        "mediaType" in item &&
        typeof item.mediaType === "string",
    );
    if (
      metadata &&
      typeof metadata === "object" &&
      "mediaType" in metadata &&
      metadata.mediaType === "video"
    ) {
      return true;
    }
    return /\.(?:mp4|mov|m4v|webm)(?:[?#]|$)/i.test(url);
  });
  return hasVideo ? "video" : "image";
}

const METRICS: readonly AnalyticsMetricName[] = [
  "reach",
  "impressions",
  "video_views",
  "likes",
  "comments",
  "shares",
  "saves",
  "clicks",
];
const INTERACTION_METRICS = ["likes", "comments", "shares", "saves"] as const;

function latestByPublicationMetric(
  rows: readonly AnalyticsSnapshot[],
): Map<string, Map<AnalyticsMetricName, AnalyticsSnapshot>> {
  const byPublication = new Map<
    string,
    Map<AnalyticsMetricName, AnalyticsSnapshot>
  >();
  for (const row of rows) {
    const metrics = byPublication.get(row.publicationId) ?? new Map();
    const previous = metrics.get(row.metricName);
    if (!previous || row.collectedAt > previous.collectedAt) {
      metrics.set(row.metricName, row);
    }
    byPublication.set(row.publicationId, metrics);
  }
  return byPublication;
}

function availableValue(row: AnalyticsSnapshot | undefined): number | null {
  return row?.availability === "available" ? row.metricValue : null;
}

export type MetricAggregate = {
  value: number | null;
  availability: AnalyticsAvailability | "partial" | "no_history";
  publicationCount: number;
  availablePublicationCount: number;
};

function aggregateMetric(
  publications: readonly AnalyticsPublication[],
  latest: Map<string, Map<AnalyticsMetricName, AnalyticsSnapshot>>,
  metricName: AnalyticsMetricName,
): MetricAggregate {
  let value = 0;
  let availablePublicationCount = 0;
  let hasUnsupported = false;
  let hasFailed = false;
  let hasUnavailable = false;
  for (const publication of publications) {
    const row = latest.get(publication.id)?.get(metricName);
    if (!row) continue;
    if (row.availability === "available" && row.metricValue !== null) {
      value += row.metricValue;
      availablePublicationCount += 1;
    } else if (row.availability === "unsupported") {
      hasUnsupported = true;
    } else if (row.availability === "failed") {
      hasFailed = true;
    } else {
      hasUnavailable = true;
    }
  }
  const availability: MetricAggregate["availability"] =
    availablePublicationCount === publications.length && publications.length > 0
      ? "available"
      : availablePublicationCount > 0
        ? "partial"
        : publications.length === 0 || latest.size === 0
          ? "no_history"
          : hasFailed
            ? "failed"
            : hasUnsupported && !hasUnavailable
              ? "unsupported"
              : hasUnavailable
                ? "unavailable"
                : "no_history";
  return {
    value: availablePublicationCount > 0 ? value : null,
    availability,
    publicationCount: publications.length,
    availablePublicationCount,
  };
}

export type AnalyticsSeriesPoint = {
  bucket: string;
  metricName: AnalyticsMetricName;
  value: number | null;
  delta: number | null;
  availablePublications: number;
  expectedPublications: number;
  incomplete: boolean;
  resetCount: number;
};

function bucketStart(date: Date, granularity: "day" | "week"): number {
  const day = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  if (granularity === "week") {
    const weekday = day.getUTCDay();
    day.setUTCDate(day.getUTCDate() - ((weekday + 6) % 7));
  }
  return day.getTime();
}

/**
 * Snapshot values are cumulative counters. Keep one last observation per
 * publication/metric/bucket; expose the cross-publication sum as a sum of
 * readings (never unique people), and calculate deltas only across adjacent,
 * available buckets for the same publication.
 */
export function buildAnalyticsSeries(input: {
  publications: readonly AnalyticsPublication[];
  snapshots: readonly AnalyticsSnapshot[];
  from: Date;
  to: Date;
  granularity: "day" | "week";
}): AnalyticsSeriesPoint[] {
  const expectedByMetric = new Map<AnalyticsMetricName, number>();
  for (const publication of input.publications) {
    for (const metric of METRICS) {
      expectedByMetric.set(metric, (expectedByMetric.get(metric) ?? 0) + 1);
    }
  }
  const bucketed = new Map<string, Map<string, AnalyticsSnapshot>>();
  for (const row of input.snapshots) {
    if (row.collectedAt > input.to) continue;
    const bucket = bucketStart(row.collectedAt, input.granularity);
    const key = `${bucket}:${row.metricName}`;
    const samples = bucketed.get(key) ?? new Map();
    const old = samples.get(row.publicationId);
    if (!old || old.collectedAt < row.collectedAt) {
      samples.set(row.publicationId, row);
    }
    bucketed.set(key, samples);
  }

  const publicationIds = new Set(input.publications.map((row) => row.id));
  const bucketStep = input.granularity === "day" ? 86_400_000 : 604_800_000;
  const series = new Map<string, AnalyticsSeriesPoint>();
  for (const metricName of METRICS) {
    const bucketTimes = [...bucketed.keys()]
      .filter((key) => key.endsWith(`:${metricName}`))
      .map((key) => Number(key.split(":", 1)[0]))
      .sort((a, b) => a - b);
    const previousByPublication = new Map<
      string,
      { bucket: number; value: number; available: boolean }
    >();
    for (const bucket of bucketTimes) {
      const rows = bucketed.get(`${bucket}:${metricName}`);
      if (!rows) continue;
      let sum = 0;
      let availablePublications = 0;
      let delta = 0;
      let deltaPublications = 0;
      let resetCount = 0;
      for (const [publicationId, sample] of rows) {
        if (!publicationIds.has(publicationId)) continue;
        const currentValue = availableValue(sample);
        const previous = previousByPublication.get(publicationId);
        if (currentValue !== null) {
          sum += currentValue;
          availablePublications += 1;
          if (previous?.available && previous.bucket + bucketStep === bucket) {
            if (currentValue >= previous.value) {
              delta += currentValue - previous.value;
              deltaPublications += 1;
            } else {
              resetCount += 1;
            }
          }
        }
        previousByPublication.set(publicationId, {
          bucket,
          value: currentValue ?? 0,
          available: currentValue !== null,
        });
      }
      if (availablePublications === 0) continue;
      if (bucket >= bucketStart(input.from, input.granularity)) {
        const key = `${bucket}:${metricName}`;
        series.set(key, {
          bucket: new Date(bucket).toISOString(),
          metricName,
          value: sum,
          delta: deltaPublications > 0 ? delta : null,
          availablePublications,
          expectedPublications: expectedByMetric.get(metricName) ?? 0,
          incomplete:
            availablePublications !== (expectedByMetric.get(metricName) ?? 0),
          resetCount,
        });
      }
    }
  }
  return [...series.values()].sort(
    (a, b) =>
      a.bucket.localeCompare(b.bucket) ||
      a.metricName.localeCompare(b.metricName),
  );
}

/** Merge bounded publication batches into one workspace-level trend. Batches
 * are independent per publication, so their deltas and reset counts are
 * additive; the completeness denominator must use the full publication set. */
export function mergeAnalyticsSeriesBatches(
  batches: readonly (readonly AnalyticsSeriesPoint[])[],
  expectedPublications: number,
): AnalyticsSeriesPoint[] {
  const merged = new Map<string, AnalyticsSeriesPoint>();
  const hasDelta = new Set<string>();
  for (const batch of batches) {
    for (const point of batch) {
      const key = `${point.bucket}:${point.metricName}`;
      const current = merged.get(key);
      if (!current) {
        merged.set(key, {
          ...point,
          expectedPublications,
          incomplete: point.availablePublications !== expectedPublications,
        });
        if (point.delta !== null) hasDelta.add(key);
        continue;
      }
      // A `null` reading means "no valid data for this batch", not zero. Adding
      // `?? 0` for both sides used to fabricate a 0-valued point out of two
      // empty batches and hide a gap from the completeness indicator.
      if (point.value !== null) {
        current.value = (current.value ?? 0) + point.value;
      }
      current.availablePublications += point.availablePublications;
      current.resetCount += point.resetCount;
      current.incomplete =
        current.availablePublications !== expectedPublications;
      if (point.delta !== null) {
        current.delta = (current.delta ?? 0) + point.delta;
        hasDelta.add(key);
      }
    }
  }
  for (const [key, point] of merged) {
    if (!hasDelta.has(key)) point.delta = null;
  }
  return [...merged.values()].sort(
    (a, b) =>
      a.bucket.localeCompare(b.bucket) ||
      a.metricName.localeCompare(b.metricName),
  );
}

export type PublicationAnalytics = {
  publication: AnalyticsPublication;
  metrics: Record<AnalyticsMetricName, MetricAggregate>;
  interactions: number | null;
  engagementRate: number | null;
  lastSuccessfulAt: Date | null;
};

export function buildPublicationAnalytics(input: {
  publications: readonly AnalyticsPublication[];
  snapshots: readonly AnalyticsSnapshot[];
  asOf: Date;
}): PublicationAnalytics[] {
  const latest = latestByPublicationMetric(
    input.snapshots.filter(
      (row) => row.collectedAt <= input.asOf && row.availability !== "failed",
    ),
  );
  const lastSuccessfulAtByPublication = new Map<string, number>();
  for (const row of input.snapshots) {
    if (
      row.collectedAt <= input.asOf &&
      (row.availability === "available" || row.availability === "unavailable")
    ) {
      const collectedAt = row.collectedAt.getTime();
      const previous = lastSuccessfulAtByPublication.get(row.publicationId);
      if (previous === undefined || collectedAt > previous) {
        lastSuccessfulAtByPublication.set(row.publicationId, collectedAt);
      }
    }
  }
  return input.publications.map((publication) => {
    const metrics = Object.fromEntries(
      METRICS.map((name) => [
        name,
        aggregateMetric([publication], latest, name),
      ]),
    ) as Record<AnalyticsMetricName, MetricAggregate>;
    const interactionValues = INTERACTION_METRICS.map((name) =>
      availableValue(latest.get(publication.id)?.get(name)),
    );
    const reach = availableValue(latest.get(publication.id)?.get("reach"));
    const completeInteractions = interactionValues.every(
      (value) => value !== null,
    );
    const interactions = completeInteractions
      ? interactionValues.reduce<number>(
          (total, value) => total + (value ?? 0),
          0,
        )
      : null;
    const engagementRate =
      interactions !== null && reach !== null && reach > 0
        ? interactions / reach
        : null;
    const lastSuccessfulAt = lastSuccessfulAtByPublication.get(publication.id);
    return {
      publication,
      metrics,
      interactions,
      engagementRate,
      lastSuccessfulAt:
        lastSuccessfulAt === undefined ? null : new Date(lastSuccessfulAt),
    };
  });
}

export function sumMetricAggregates(
  rows: readonly PublicationAnalytics[],
  metricName: AnalyticsMetricName,
): MetricAggregate {
  const aggregates = rows.map((row) => row.metrics[metricName]);
  const available = aggregates.filter((row) => row.value !== null);
  const value = available.reduce((sum, row) => sum + (row.value ?? 0), 0);
  return {
    value: available.length > 0 ? value : null,
    availability:
      available.length === rows.length && rows.length > 0
        ? "available"
        : available.length > 0
          ? "partial"
          : rows.length === 0
            ? "no_history"
            : aggregates.some((row) => row.availability === "failed")
              ? "failed"
              : aggregates.every((row) => row.availability === "unsupported")
                ? "unsupported"
                : aggregates.some((row) => row.availability === "unavailable")
                  ? "unavailable"
                  : "no_history",
    publicationCount: rows.length,
    availablePublicationCount: available.length,
  };
}
