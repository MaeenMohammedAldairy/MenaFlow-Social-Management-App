import { randomUUID } from "node:crypto";
import type {
  PostMetricFields,
  PostMetricFetch,
} from "./post-metrics-parse.ts";

export type MetricChannel = "facebook" | "instagram";
type MetricName =
  | "impressions"
  | "video_views"
  | "reach"
  | "likes"
  | "comments"
  | "shares"
  | "saves"
  | "clicks";

const METRICS: ReadonlyArray<{
  name: MetricName;
  facebook: { source: string | null; collected: boolean };
  instagram: { source: string | null; collected: boolean };
}> = [
  {
    name: "impressions",
    facebook: { source: "post_impressions", collected: true },
    instagram: { source: null, collected: false },
  },
  {
    name: "video_views",
    facebook: { source: "video_views", collected: false },
    instagram: { source: "views", collected: true },
  },
  {
    name: "reach",
    facebook: { source: "post_impressions_unique", collected: true },
    instagram: { source: "reach", collected: true },
  },
  {
    name: "likes",
    facebook: { source: "likes.summary.total_count", collected: true },
    instagram: { source: "like_count", collected: true },
  },
  {
    name: "comments",
    facebook: { source: "comments.summary.total_count", collected: true },
    instagram: { source: "comments_count", collected: true },
  },
  {
    name: "shares",
    facebook: { source: "shares", collected: true },
    instagram: { source: "shares", collected: true },
  },
  {
    name: "saves",
    facebook: { source: null, collected: false },
    instagram: { source: "saved", collected: true },
  },
  {
    name: "clicks",
    facebook: { source: "post_clicks", collected: true },
    instagram: { source: null, collected: false },
  },
];

function metricValue(
  fields: PostMetricFields,
  channel: MetricChannel,
  name: MetricName,
): number | null {
  if (name === "impressions") {
    return channel === "instagram"
      ? fields.nativeImpressions
      : fields.impressions;
  }
  if (name === "video_views") return fields.videoViews;
  return fields[name];
}

export type MetricSnapshotRow = {
  id: string;
  workspaceId: string;
  publicationId: string;
  metricName: MetricName;
  metricValue: number | null;
  availability:
    "available" | "unsupported" | "unavailable" | "failed" | "not_collected";
  collectedAt: Date;
  sourceAt: Date | null;
  sourceMetricName: string | null;
  sourceMetadata: Record<string, unknown>;
};

/** Convert Graph's platform-specific nullable counters without inventing zeroes. */
export function buildMetricSnapshotRows(input: {
  workspaceId: string;
  publicationId: string;
  channel: MetricChannel;
  outcome: PostMetricFetch;
  collectedAt: Date;
  idFactory?: () => string;
}): MetricSnapshotRow[] {
  const idFactory = input.idFactory ?? randomUUID;
  const fields: PostMetricFields | null = input.outcome.ok
    ? input.outcome.fields
    : null;

  return METRICS.map((metric) => {
    const definition = metric[input.channel];
    const sourceMetricName = definition.source;
    const rawValue = fields
      ? metricValue(fields, input.channel, metric.name)
      : null;
    const sourceTimestamp = sourceMetricName
      ? fields?.sourceTimestamps?.[sourceMetricName]
      : null;
    const sourceDate = sourceTimestamp ? new Date(sourceTimestamp) : null;
    const availability =
      sourceMetricName === null
        ? "unsupported"
        : !definition.collected
          ? "not_collected"
          : !input.outcome.ok
            ? "failed"
            : rawValue === null
              ? (input.outcome.error ? "failed" : "unavailable")
              : "available";
    return {
      id: idFactory(),
      workspaceId: input.workspaceId,
      publicationId: input.publicationId,
      metricName: metric.name,
      metricValue: availability === "available" ? rawValue : null,
      availability,
      collectedAt: input.collectedAt,
      sourceAt:
        availability === "available" &&
        sourceDate &&
        !Number.isNaN(sourceDate.getTime())
          ? sourceDate
          : null,
      sourceMetricName,
      sourceMetadata: {
        provider: "meta_graph",
        normalizedMetric: metric.name,
        sourceMetric: sourceMetricName,
        definitionVersion: 1,
      },
    };
  });
}
