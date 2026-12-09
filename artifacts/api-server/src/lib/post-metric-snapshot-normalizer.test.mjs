import assert from "node:assert/strict";
import test from "node:test";

import { buildMetricSnapshotRows } from "./post-metric-snapshot-normalizer.ts";

const collectedAt = new Date("2026-12-09T12:00:00.000Z");
const build = (channel, fields, overrides = {}) =>
  buildMetricSnapshotRows({
    workspaceId: "ws-1",
    publicationId: "publication-1",
    channel,
    outcome: { ok: true, fields },
    collectedAt,
    idFactory: (() => {
      let id = 0;
      return () => `row-${++id}`;
    })(),
    ...overrides,
  });

const find = (rows, name) => rows.find((row) => row.metricName === name);

test("zero is available data and unsupported metrics stay distinct", () => {
  const rows = build("facebook", {
    impressions: 0,
    nativeImpressions: 0,
    videoViews: null,
    reach: 0,
    likes: 0,
    comments: 0,
    shares: 0,
    saves: null,
    clicks: 0,
  });
  assert.deepEqual(
    [find(rows, "likes").availability, find(rows, "likes").metricValue],
    ["available", 0],
  );
  assert.deepEqual(
    [find(rows, "saves").availability, find(rows, "saves").metricValue],
    ["unsupported", null],
  );
  assert.equal(find(rows, "video_views").availability, "not_collected");
});

test("Instagram video views are not mislabeled as impressions", () => {
  const rows = build("instagram", {
    impressions: 1200,
    nativeImpressions: null,
    videoViews: 1200,
    reach: 800,
    likes: 40,
    comments: 4,
    shares: null,
    saves: 7,
    clicks: null,
  });
  assert.deepEqual(
    [
      find(rows, "impressions").availability,
      find(rows, "impressions").metricValue,
    ],
    ["unsupported", null],
  );
  assert.deepEqual(
    [
      find(rows, "video_views").availability,
      find(rows, "video_views").metricValue,
    ],
    ["available", 1200],
  );
  assert.equal(find(rows, "clicks").availability, "unsupported");
  assert.equal(find(rows, "shares").availability, "unavailable");
});

test("a failed sync records failure for collected metrics, not fake zeroes", () => {
  const rows = build("facebook", null, {
    outcome: { ok: false, error: "expired token" },
  });
  assert.equal(find(rows, "reach").availability, "failed");
  assert.equal(find(rows, "reach").metricValue, null);
  assert.equal(find(rows, "saves").availability, "unsupported");
  assert.equal(find(rows, "video_views").availability, "not_collected");
});

test("snapshot rows carry publication and workspace scope independently", () => {
  const fields = {
    impressions: 11,
    nativeImpressions: 11,
    videoViews: null,
    reach: 9,
    likes: 2,
    comments: 1,
    shares: 0,
    saves: null,
    clicks: 1,
  };
  const first = build("facebook", fields, {
    workspaceId: "ws-a",
    publicationId: "pub-a",
  });
  const second = build("facebook", fields, {
    workspaceId: "ws-b",
    publicationId: "pub-b",
  });
  assert.ok(
    first.every(
      (row) => row.workspaceId === "ws-a" && row.publicationId === "pub-a",
    ),
  );
  assert.ok(
    second.every(
      (row) => row.workspaceId === "ws-b" && row.publicationId === "pub-b",
    ),
  );
});
