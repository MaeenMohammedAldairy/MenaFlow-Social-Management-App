import assert from "node:assert/strict";
import { mock, test } from "node:test";
import express from "express";

const tables = new Map();
const table = (name) => {
  if (!tables.has(name)) {
    tables.set(
      name,
      new Proxy(
        { __table: name },
        {
          get: (target, key) =>
            key === "__table" ? name : { __table: name, __field: key },
        },
      ),
    );
  }
  return tables.get(name);
};
const collected = {
  selects: [],
  distinct: 0,
  seriesQueries: 0,
  seriesBatchSizes: [1],
  seriesError: null,
  workspaces: [],
};
const publicationRows = [
  {
    id: "pub-a",
    postId: "post-a",
    channel: "instagram",
    accountId: "ig-a",
    publishedAt: new Date("2026-12-01T10:00:00.000Z"),
    lastAttemptAt: new Date("2026-12-09T12:00:00.000Z"),
    syncStatus: "success",
    postStatus: "published",
    title: "Post A",
    body: "Body A",
    mediaUrls: [],
    metadata: {},
    scheduledAt: null,
    updatedAt: new Date("2026-12-01T10:00:00.000Z"),
  },
];
const snapshotRows = [
  {
    publicationId: "pub-a",
    metricName: "reach",
    metricValue: 100,
    availability: "available",
    collectedAt: new Date("2026-12-08T12:00:00.000Z"),
    sourceAt: null,
    sourceMetricName: "reach",
  },
  {
    publicationId: "pub-a",
    metricName: "likes",
    metricValue: 10,
    availability: "available",
    collectedAt: new Date("2026-12-08T12:00:00.000Z"),
    sourceAt: null,
    sourceMetricName: "like_count",
  },
  {
    publicationId: "pub-a",
    metricName: "comments",
    metricValue: 2,
    availability: "available",
    collectedAt: new Date("2026-12-08T12:00:00.000Z"),
    sourceAt: null,
    sourceMetricName: "comments_count",
  },
  {
    publicationId: "pub-a",
    metricName: "shares",
    metricValue: 1,
    availability: "available",
    collectedAt: new Date("2026-12-08T12:00:00.000Z"),
    sourceAt: null,
    sourceMetricName: "shares",
  },
  {
    publicationId: "pub-a",
    metricName: "saves",
    metricValue: 4,
    availability: "available",
    collectedAt: new Date("2026-12-08T12:00:00.000Z"),
    sourceAt: null,
    sourceMetricName: "saved",
  },
  {
    publicationId: "pub-a",
    metricName: "reach",
    metricValue: 120,
    availability: "available",
    collectedAt: new Date("2026-12-09T12:00:00.000Z"),
    sourceAt: null,
    sourceMetricName: "reach",
  },
  {
    publicationId: "pub-a",
    metricName: "likes",
    metricValue: 11,
    availability: "available",
    collectedAt: new Date("2026-12-09T12:00:00.000Z"),
    sourceAt: null,
    sourceMetricName: "like_count",
  },
  {
    publicationId: "pub-a",
    metricName: "comments",
    metricValue: 3,
    availability: "available",
    collectedAt: new Date("2026-12-09T12:00:00.000Z"),
    sourceAt: null,
    sourceMetricName: "comments_count",
  },
  {
    publicationId: "pub-a",
    metricName: "shares",
    metricValue: 1,
    availability: "available",
    collectedAt: new Date("2026-12-09T12:00:00.000Z"),
    sourceAt: null,
    sourceMetricName: "shares",
  },
  {
    publicationId: "pub-a",
    metricName: "saves",
    metricValue: 5,
    availability: "available",
    collectedAt: new Date("2026-12-09T12:00:00.000Z"),
    sourceAt: null,
    sourceMetricName: "saved",
  },
];
function builder(rows) {
  const query = {
    from(target) {
      query.source = target?.__table;
      return query;
    },
    innerJoin() {
      return query;
    },
    where(condition) {
      collected.workspaces.push(condition);
      return query;
    },
    orderBy() {
      return query;
    },
    limit() {
      return query;
    },
    then(resolve, reject) {
      return Promise.resolve(rows).then(resolve, reject);
    },
  };
  return query;
}
const db = {
  select() {
    const query = builder([]);
    const originalFrom = query.from;
    query.from = (target) => {
      const name = target?.__table;
      collected.selects.push(name);
      const chosen = name === "mena_post_publications" ? publicationRows : [];
      const delegated = builder(chosen);
      query.from = delegated.from;
      query.innerJoin = delegated.innerJoin;
      query.where = delegated.where;
      query.orderBy = delegated.orderBy;
      query.limit = delegated.limit;
      query.then = delegated.then;
      return query;
    };
    void originalFrom;
    return query;
  },
  selectDistinctOn() {
    const chosen =
      collected.distinct++ === 0 ? snapshotRows.slice(-5) : snapshotRows;
    return builder(chosen);
  },
  execute() {
    const batchSize =
      collected.seriesBatchSizes[collected.seriesQueries++] ?? 1;
    if (collected.seriesError) return Promise.reject(collected.seriesError);
    return Promise.resolve({
      rows: [
        {
          bucket: "2026-12-09T00:00:00.000Z",
          metric_name: "reach",
          value: batchSize,
          delta: batchSize,
          available_publications: batchSize,
          delta_publications: batchSize,
          reset_count: 0,
        },
      ],
    });
  },
};
const dbMock = mock.module("@workspace/db", {
  namedExports: {
    db,
    posts: table("mena_posts"),
    menaPostActivityEvents: table("mena_post_activity_events"),
    menaPostMetricSnapshots: table("mena_post_metric_snapshots"),
    menaPostPublications: table("mena_post_publications"),
  },
});
const modules = [
  mock.module("../lib/owner-access.ts", {
    namedExports: { requireOwnerId: () => "owner-1" },
  }),
  mock.module("../lib/workspace-context.ts", {
    namedExports: {
      requireWorkspace: (_req, _res, next) => next(),
      requestWorkspaceId: () => "ws-1",
    },
  }),
  mock.module("../lib/logger.ts", {
    namedExports: { logger: { error() {}, warn() {}, info() {} } },
  }),
];
test.after(() => {
  dbMock.restore();
  modules.forEach((entry) => entry.restore());
});
const { default: analyticsRouter } = await import("./analytics.ts");
const app = express();
app.use("/api", analyticsRouter);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => {
  server.once("listening", resolve);
});
const url = `http://127.0.0.1:${server.address().port}/api/analytics/dashboard`;
test.after(() => server.close());

test("workspace dashboard returns per-account aggregates and cumulative trend changes", async () => {
  collected.distinct = 0;
  collected.seriesQueries = 0;
  collected.seriesBatchSizes = [1];
  const response = await fetch(
    `${url}?from=2026-12-01T00%3A00%3A00.000Z&to=2026-12-09T23%3A59%3A59.000Z`,
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.summary.publicationCount, 1);
  assert.equal(body.summary.uniquePublishedPostCount, 1);
  assert.equal(body.summary.metrics.reach.value, 120);
  assert.equal(body.summary.reachIsSummedAccountReadingsNotUniquePeople, true);
  assert.equal(body.summary.interactionSum, 20);
  assert.equal(body.summary.averageEngagementRate, 20 / 120);
  assert.equal(body.accounts[0].accountId, "ig-a");
  assert.equal(body.topPosts[0].rankingBasis, "single_publication_reach");
  assert.equal(body.completeness.topPostsTotal, 1);
  assert.equal(body.completeness.topPostsHasMore, false);
  assert.deepEqual(body.timeseries[0], {
    bucket: "2026-12-09T00:00:00.000Z",
    metricName: "reach",
    value: 1,
    delta: 1,
    availablePublications: 1,
    expectedPublications: 1,
    incomplete: false,
    resetCount: 0,
  });
  assert.equal(
    body.period.publicationBasis,
    "published_at_or_publish_succeeded_event",
  );
});

test("workspace dashboard accepts a string timestamp from the published-at fallback", async () => {
  const original = publicationRows[0].publishedAt;
  // The COALESCE(...) expression is raw SQL with no column decoder, so a driver
  // may hand back a timestamp string instead of a Date. Top posts serialize it
  // with toISOString(); that used to throw and answer 500 for legacy publications
  // whose date only exists as a publish_succeeded event.
  publicationRows[0].publishedAt = original.toISOString();
  collected.distinct = 0;
  collected.seriesQueries = 0;
  collected.seriesBatchSizes = [1];
  try {
    const response = await fetch(
      `${url}?from=2026-12-01T00%3A00%3A00.000Z&to=2026-12-09T23%3A59%3A59.000Z`,
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.summary.publicationCount, 1);
    assert.equal(body.topPosts[0].publishedAt, original.toISOString());
  } finally {
    publicationRows[0].publishedAt = original;
  }
});

test("workspace dashboard paginates ranked posts and applies valid dashboard filters", async () => {
  collected.distinct = 0;
  collected.seriesQueries = 0;
  collected.seriesBatchSizes = [1];
  const response = await fetch(
    `${url}?from=2026-12-01T00%3A00%3A00.000Z&to=2026-12-09T23%3A59%3A59.000Z&channel=instagram&accountId=ig-a&contentType=text&status=published&granularity=week&topPostsOffset=1&topPostsLimit=1`,
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.topPosts, []);
  assert.equal(body.completeness.topPostsTotal, 1);
  assert.equal(body.completeness.topPostsHasMore, false);
  assert.equal(body.period.granularity, "week");
});

test("workspace trends aggregate bounded SQL batches and merge complete-coverage totals", async () => {
  const savedPublications = publicationRows.splice(0);
  const savedSnapshots = snapshotRows.splice(0);
  const template = savedPublications[0];
  for (let index = 0; index < 501; index += 1) {
    publicationRows.push({
      ...template,
      id: `pub-${index}`,
      postId: `post-${index}`,
      accountId: "ig-a",
    });
  }
  collected.distinct = 0;
  collected.seriesQueries = 0;
  collected.seriesBatchSizes = [500, 1];
  try {
    const response = await fetch(`${url}?from=2026-12-01T00%3A00%3A00.000Z`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.summary.publicationCount, 501);
    assert.equal(
      collected.distinct,
      1,
      "latest metrics use one workspace query",
    );
    assert.equal(
      collected.seriesQueries,
      2,
      "series aggregate by bounded batches",
    );
    assert.equal(body.timeseries.length, 1);
    assert.equal(body.timeseries[0].value, 501);
    assert.equal(body.timeseries[0].delta, 501);
    assert.equal(body.timeseries[0].availablePublications, 501);
    assert.equal(body.timeseries[0].expectedPublications, 501);
    assert.equal(body.timeseries[0].incomplete, false);
  } finally {
    publicationRows.push(...savedPublications);
    snapshotRows.push(...savedSnapshots);
  }
});

test("workspace dashboard rejects invalid query filters before touching data", async () => {
  const previousQueries = collected.selects.length;
  const response = await fetch(`${url}?channel=whatsapp`);
  assert.equal(response.status, 400);
  const invalidPage = await fetch(`${url}?topPostsOffset=-1`);
  assert.equal(invalidPage.status, 400);
  assert.equal(collected.selects.length, previousQueries);
});

test("a wide but valid period with many publications is rejected before thousands of SQL batches", async () => {
  const saved = publicationRows.splice(0);
  const template = saved[0];
  const from = new Date(Date.now() - 365 * 86_400_000).toISOString();
  for (let index = 0; index < 12_000; index += 1) {
    publicationRows.push({ ...template, id: `pub-${index}` });
  }
  const before = collected.seriesQueries;
  collected.distinct = 0;
  try {
    const response = await fetch(
      `${url}?from=${encodeURIComponent(from)}&granularity=day`,
    );
    assert.equal(response.status, 422);
    assert.equal(collected.seriesQueries, before, "no batch query was issued");
  } finally {
    publicationRows.splice(0);
    publicationRows.push(...saved);
  }
});

test("workspace dashboard bounds the requested period", async () => {
  const previousQueries = collected.selects.length;
  const response = await fetch(
    `${url}?from=2020-01-01T00%3A00%3A00.000Z&to=2026-12-09T00%3A00%3A00.000Z`,
  );
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /366/);
  const reversed = await fetch(
    `${url}?from=2026-12-09T00%3A00%3A00.000Z&to=2026-12-01T00%3A00%3A00.000Z`,
  );
  assert.equal(reversed.status, 400);
  assert.equal(collected.selects.length, previousQueries);
});

test("a future range end is clamped so collection bounds stay ordered", async () => {
  collected.distinct = 0;
  collected.seriesQueries = 0;
  collected.seriesBatchSizes = [1];
  const future = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const from = new Date(Date.now() - 86_400_000).toISOString();
  const before = Date.now();
  const response = await fetch(
    `${url}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(future)}`,
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(Date.parse(body.period.collectedTo) <= before + 1_000);
  assert.equal(body.period.publishedTo, body.period.collectedTo);
  assert.ok(body.period.collectedFrom <= body.period.collectedTo);
});

test("an account filter skips the status-count scan entirely", async () => {
  collected.distinct = 0;
  collected.seriesQueries = 0;
  collected.seriesBatchSizes = [1];
  const before = collected.selects.filter(
    (name) => name === "mena_posts",
  ).length;
  const response = await fetch(
    `${url}?from=2026-12-01T00%3A00%3A00.000Z&to=2026-12-09T00%3A00%3A00.000Z&accountId=ig-a`,
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.summary.scheduledPostCount, null);
  assert.equal(body.summary.failedPostCount, null);
  assert.equal(
    collected.selects.filter((name) => name === "mena_posts").length,
    before,
    "no status query is issued for an unusable count",
  );
});

test("account ids containing a colon survive the group key split", async () => {
  const original = publicationRows[0].accountId;
  publicationRows[0].accountId = "actor:123:456";
  collected.distinct = 0;
  collected.seriesQueries = 0;
  collected.seriesBatchSizes = [1];
  try {
    const response = await fetch(
      `${url}?from=2026-12-01T00%3A00%3A00.000Z&to=2026-12-09T00%3A00%3A00.000Z`,
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.accounts[0].platform, "instagram");
    assert.equal(body.accounts[0].accountId, "actor:123:456");
  } finally {
    publicationRows[0].accountId = original;
  }
});

test("a driver string in lastAttemptAt cannot crash the response", async () => {
  const original = publicationRows[0].lastAttemptAt;
  publicationRows[0].lastAttemptAt = original.toISOString();
  collected.distinct = 0;
  collected.seriesQueries = 0;
  collected.seriesBatchSizes = [1];
  try {
    const response = await fetch(
      `${url}?from=2026-12-01T00%3A00%3A00.000Z&to=2026-12-09T00%3A00%3A00.000Z`,
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).lastAttemptAt, original.toISOString());
  } finally {
    publicationRows[0].lastAttemptAt = original;
  }
});

test("transient database failures are retryable 503s, not generic 500s", async () => {
  collected.distinct = 0;
  collected.seriesQueries = 0;
  collected.seriesBatchSizes = [1];
  collected.seriesError = Object.assign(new Error("connection terminated"), {
    code: "08006",
  });
  try {
    const response = await fetch(
      `${url}?from=2026-12-01T00%3A00%3A00.000Z&to=2026-12-09T00%3A00%3A00.000Z`,
    );
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "SERVICE_UNAVAILABLE");
  } finally {
    collected.seriesError = null;
  }
});

test("unmigrated schema errors are surfaced as SCHEMA_BEHIND_MIGRATIONS", async () => {
  collected.distinct = 0;
  collected.seriesQueries = 0;
  collected.seriesBatchSizes = [1];
  collected.seriesError = Object.assign(
    new Error(
      'column "published_at" of relation "mena_post_publications" does not exist',
    ),
    { code: "42703" },
  );
  try {
    const response = await fetch(
      `${url}?from=2026-12-01T00%3A00%3A00.000Z&to=2026-12-09T00%3A00%3A00.000Z`,
    );
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "SCHEMA_BEHIND_MIGRATIONS");
  } finally {
    collected.seriesError = null;
  }
});
