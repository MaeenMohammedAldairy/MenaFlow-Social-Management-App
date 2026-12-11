import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAnalyticsSeries,
  mergeAnalyticsSeriesBatches,
  buildPublicationAnalytics,
  postContentType,
  sumMetricAggregates,
} from "./post-analytics-aggregation.ts";

const day = (n) =>
  new Date(`2026-12-${String(n).padStart(2, "0")}T12:00:00.000Z`);
const publication = (id, overrides = {}) => ({
  id,
  postId: `post-${id}`,
  channel: "facebook",
  accountId: "page-a",
  publishedAt: day(1),
  lastAttemptAt: day(4),
  syncStatus: "success",
  postStatus: "published",
  title: "Post",
  body: "Body",
  mediaUrls: [],
  metadata: {},
  ...overrides,
});
const snapshot = (
  publicationId,
  metricName,
  metricValue,
  n,
  availability = "available",
) => ({
  publicationId,
  metricName,
  metricValue,
  availability,
  collectedAt: day(n),
  sourceAt: null,
  sourceMetricName: metricName,
});

test("post type uses known media metadata and does not infer a video from plain text", () => {
  assert.equal(postContentType({ mediaUrls: [], metadata: {} }), "text");
  assert.equal(
    postContentType({
      mediaUrls: ["/media/video-id"],
      metadata: { sourceMedia: [{ id: "video-id", mediaType: "video" }] },
    }),
    "video",
  );
  assert.equal(
    postContentType({ mediaUrls: ["/media/photo-id"], metadata: {} }),
    "image",
  );
});

test("latest successful readings preserve values through a later failed poll", () => {
  const pub = publication("pub-a", { syncStatus: "failed" });
  const rows = [
    snapshot("pub-a", "reach", 100, 2),
    snapshot("pub-a", "reach", null, 4, "failed"),
    snapshot("pub-a", "likes", 8, 2),
    snapshot("pub-a", "comments", 2, 2),
    snapshot("pub-a", "shares", 1, 2),
    snapshot("pub-a", "saves", 0, 2),
  ];
  const [result] = buildPublicationAnalytics({
    publications: [pub],
    snapshots: rows,
    asOf: day(5),
  });
  assert.equal(result.metrics.reach.value, 100);
  assert.equal(result.interactions, 11);
  assert.equal(result.engagementRate, 0.11);
  assert.equal(result.lastSuccessfulAt.toISOString(), day(2).toISOString());
  assert.equal(result.publication.syncStatus, "failed");
});

test("missing metrics stay null; account sums report partial rather than converting to zero", () => {
  const pubs = [
    publication("a"),
    publication("b", { channel: "instagram", accountId: "ig-b" }),
  ];
  const rows = [snapshot("a", "reach", 40, 2), snapshot("b", "reach", 30, 2)];
  const analytics = buildPublicationAnalytics({
    publications: pubs,
    snapshots: rows,
    asOf: day(3),
  });
  const reach = sumMetricAggregates(analytics, "reach");
  assert.deepEqual(
    [reach.value, reach.availability, reach.availablePublicationCount],
    [70, "available", 2],
  );
  const likes = sumMetricAggregates(analytics, "likes");
  assert.deepEqual(
    [likes.value, likes.availability, likes.availablePublicationCount],
    [null, "no_history", 0],
  );
  assert.equal(
    analytics.every((row) => row.interactions === null),
    true,
  );
});

test("daily series keeps the latest cumulative reading and exposes adjacent deltas, never sums snapshots", () => {
  const pubs = [
    publication("a"),
    publication("b", { channel: "instagram", accountId: "ig-b" }),
  ];
  const rows = [
    {
      ...snapshot("a", "reach", 100, 1),
      collectedAt: new Date("2026-12-01T09:00:00.000Z"),
    },
    {
      ...snapshot("a", "reach", 110, 1),
      collectedAt: new Date("2026-12-01T13:00:00.000Z"),
    },
    snapshot("a", "reach", 150, 2),
    snapshot("b", "reach", 50, 1),
    snapshot("b", "reach", 80, 2),
  ];
  const series = buildAnalyticsSeries({
    publications: pubs,
    snapshots: rows,
    from: day(2),
    to: day(2),
    granularity: "day",
  });
  assert.equal(series.length, 1);
  assert.equal(series[0].metricName, "reach");
  assert.equal(series[0].value, 230);
  assert.equal(series[0].delta, 70);
  assert.equal(series[0].availablePublications, 2);
  assert.equal(
    series[0].incomplete,
    false,
    "coverage is complete for the metric that was sampled",
  );
});

test("merged publication batches preserve summed deltas and use workspace completeness", () => {
  const publications = [publication("a"), publication("b")];
  const rows = [
    snapshot("a", "reach", 10, 1),
    snapshot("a", "reach", 15, 2),
    snapshot("b", "reach", 20, 1),
    snapshot("b", "reach", 30, 2),
  ];
  const batches = publications.map((pub) =>
    buildAnalyticsSeries({
      publications: [pub],
      snapshots: rows.filter((row) => row.publicationId === pub.id),
      from: day(1),
      to: day(2),
      granularity: "day",
    }),
  );
  const series = mergeAnalyticsSeriesBatches(
    batches,
    publications.length,
  ).filter((point) => point.metricName === "reach");
  assert.deepEqual(
    series.map((point) => point.value),
    [30, 45],
  );
  assert.deepEqual(
    series.map((point) => point.delta),
    [null, 15],
  );
  assert.deepEqual(
    series.map((point) => point.availablePublications),
    [2, 2],
  );
  assert.deepEqual(
    series.map((point) => point.expectedPublications),
    [2, 2],
  );
  assert.deepEqual(
    series.map((point) => point.incomplete),
    [false, false],
  );
});

test("merging two empty batches never fabricates a zero reading", () => {
  const point = (value) => ({
    bucket: "2026-12-01T00:00:00.000Z",
    metricName: "reach",
    value,
    delta: null,
    availablePublications: 0,
    expectedPublications: 1,
    incomplete: true,
    resetCount: 0,
  });
  const [merged] = mergeAnalyticsSeriesBatches(
    [[point(null)], [point(null)]],
    2,
  );
  assert.equal(merged.value, null);
  assert.equal(merged.delta, null);
  assert.equal(merged.incomplete, true);

  const [withReading] = mergeAnalyticsSeriesBatches(
    [[point(null)], [point(7)]],
    2,
  );
  assert.equal(withReading.value, 7);
});

test("a missing publication bucket does not bridge a delta to a later reading", () => {
  const pubs = [publication("a"), publication("b")];
  const rows = [
    snapshot("a", "likes", 10, 1),
    snapshot("b", "likes", 4, 2),
    snapshot("a", "likes", 15, 3),
  ];
  const series = buildAnalyticsSeries({
    publications: pubs,
    snapshots: rows,
    from: day(1),
    to: day(3),
    granularity: "day",
  }).filter((point) => point.metricName === "likes");
  assert.deepEqual(
    series.map((point) => point.value),
    [10, 4, 15],
  );
  assert.deepEqual(
    series.map((point) => point.delta),
    [null, null, null],
  );
  assert.equal(series[1].incomplete, true);
});

test("failed buckets and counter resets break delta continuity", () => {
  const pub = publication("a");
  const rows = [
    snapshot("a", "likes", 10, 1),
    snapshot("a", "likes", null, 2, "failed"),
    snapshot("a", "likes", 14, 3),
    snapshot("a", "likes", 2, 4),
  ];
  const series = buildAnalyticsSeries({
    publications: [pub],
    snapshots: rows,
    from: day(2),
    to: day(4),
    granularity: "day",
  });
  assert.deepEqual(
    series.map((point) => point.value),
    [14, 2],
  );
  assert.deepEqual(
    series.map((point) => point.delta),
    [null, null],
  );
  assert.deepEqual(
    series.map((point) => point.resetCount),
    [0, 1],
  );
});
