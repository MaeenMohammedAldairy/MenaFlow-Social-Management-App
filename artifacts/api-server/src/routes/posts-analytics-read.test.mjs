import assert from "node:assert/strict";
import { mock, test } from "node:test";
import express from "express";
import {
  installDrizzleMock,
  installFakeDb,
} from "../lib/test-support/fake-db.mjs";

const db = installFakeDb({
  posts: [
    { id: "post-a", workspaceId: "ws-a" },
    { id: "post-b", workspaceId: "ws-b" },
  ],
  menaPostPublications: [
    {
      id: "pub-a",
      workspaceId: "ws-a",
      postId: "post-a",
      channel: "instagram",
      accountId: "ig-a",
      platformPostId: "media-a",
      permalinkUrl: "https://instagram.test/p/a",
      publishedAt: new Date("2026-12-01T10:00:00.000Z"),
      lastSyncedAt: new Date("2026-12-09T12:00:00.000Z"),
      syncStatus: "success",
    },
    {
      id: "pub-b",
      workspaceId: "ws-b",
      postId: "post-b",
      channel: "facebook",
      accountId: "fb-b",
      platformPostId: "post-b-external",
      permalinkUrl: null,
      publishedAt: null,
      lastSyncedAt: null,
      syncStatus: "never",
    },
  ],
  menaPostMetricSnapshots: [
    {
      id: "snap-a",
      workspaceId: "ws-a",
      publicationId: "pub-a",
      metricName: "reach",
      metricValue: 0,
      availability: "available",
      collectedAt: new Date("2026-12-09T12:00:00.000Z"),
      sourceAt: null,
      sourceMetricName: "reach",
      sourceMetadata: { provider: "meta_graph" },
    },
    {
      id: "snap-b",
      workspaceId: "ws-b",
      publicationId: "pub-b",
      metricName: "reach",
      metricValue: 777,
      availability: "available",
      collectedAt: new Date("2026-12-09T12:00:00.000Z"),
      sourceAt: null,
      sourceMetricName: "post_impressions_unique",
      sourceMetadata: { provider: "meta_graph" },
    },
  ],
  menaWhatsAppGroupSelections: [],
  menaPostActivityEvents: [
    {
      id: "event-a",
      workspaceId: "ws-a",
      postId: "post-a",
      eventType: "post_edited",
      channel: "facebook",
      actorId: "owner-a",
      occurredAt: new Date("2026-12-10T12:00:00.000Z"),
      details: {
        changes: [
          { field: "body", before: "قديم", after: "جديد" },
          {
            field: "media",
            before: ["private-media-id"],
            after: ["new-media-id"],
          },
        ],
        externalPostId: "private-platform-id",
        url: "https://social.example/private",
        reason: "internal-provider-error",
      },
    },
    {
      id: "event-b",
      workspaceId: "ws-b",
      postId: "post-b",
      eventType: "post_edited",
      channel: "facebook",
      actorId: "owner-b",
      occurredAt: new Date("2026-12-10T13:00:00.000Z"),
      details: { secret: "other-workspace" },
    },
  ],
});
await installDrizzleMock();
const moduleMocks = [
  mock.module("../lib/owner-access.ts", {
    namedExports: { requireOwnerId: () => "owner-a" },
  }),
  mock.module("../lib/workspace-context.ts", {
    namedExports: {
      requireWorkspace: (_request, _response, next) => next(),
      requestWorkspaceId: () => "ws-a",
    },
  }),
  mock.module("../lib/post-events.ts", {
    namedExports: { subscribeToPostChanges: () => () => {} },
  }),
  mock.module("../lib/post-change-poller.ts", {
    namedExports: { retainPostChangePoller: () => () => {} },
  }),
  mock.module("../lib/post-metrics.ts", {
    namedExports: { postMetricsForPostIds: async () => new Map() },
  }),
  mock.module("../lib/logger.ts", {
    namedExports: { logger: { error() {}, warn() {}, info() {} } },
  }),
  mock.module("../lib/post-report-summary.ts", {
    namedExports: {
      normalizePostReportSummary: (value) => value,
      parsePostReportRange: () => "all",
      postReportCutoff: () => null,
    },
  }),
  mock.module("./posts-domain.ts", {
    namedExports: {
      normalizePostMediaUrls: (value) => (Array.isArray(value) ? value : []),
      toIso: (value) => new Date(value).toISOString(),
      workspaceMediaIds: async () => new Set(),
      responseForRow: async (row) => row,
    },
  }),
];

test.after(() => moduleMocks.forEach((entry) => entry.restore()));
const { default: postsReadRouter } = await import("./posts-read.ts");
const app = express();
app.use("/api", postsReadRouter);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => {
  server.once("listening", resolve);
});
const baseUrl = `http://127.0.0.1:${server.address().port}/api`;
test.after(() => server.close());

test("analytics history returns account-scoped snapshots and preserves reported zero", async () => {
  const response = await fetch(`${baseUrl}/posts/post-a/analytics`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.postId, "post-a");
  assert.equal(body.publications.length, 1);
  assert.equal(body.publications[0].accountId, "ig-a");
  assert.equal(body.publications[0].metrics[0].value, 0);
  assert.equal(body.publications[0].metrics[0].availability, "available");
  assert.equal(body.publications[0].metrics[0].sourceMetricName, "reach");
  assert.equal(body.publications[0].metrics[0].sourceAt, null);
});

test("analytics history cannot reveal another workspace's post or metrics", async () => {
  const response = await fetch(`${baseUrl}/posts/post-b/analytics`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    error: "المنشور غير موجود في مساحة العمل الحالية.",
  });
  assert.equal(db.state.tables.menaPostMetricSnapshots.length, 2);
});

test("analytics history can be scoped to an account and platform", async () => {
  const response = await fetch(
    `${baseUrl}/posts/post-a/analytics?channel=instagram&accountId=ig-a`,
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(
    body.publications.map((publication) => publication.accountId),
    ["ig-a"],
  );
  const missingAccount = await fetch(
    `${baseUrl}/posts/post-a/analytics?accountId=not-this-account`,
  );
  assert.equal(missingAccount.status, 200);
  assert.deepEqual((await missingAccount.json()).publications, []);
});

test("analytics history applies requested collection-time ranges", async () => {
  const response = await fetch(
    `${baseUrl}/posts/post-a/analytics?from=2026-12-10T00%3A00%3A00.000Z`,
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.publications[0].metrics.length, 0);
});

test("post change history returns workspace-scoped activity with bounded edit details", async () => {
  const response = await fetch(`${baseUrl}/posts/post-a/history`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.postId, "post-a");
  assert.equal(body.events.length, 1);
  assert.equal(body.events[0].actorId, "owner-a");
  assert.equal(body.events[0].occurredAt, "2026-12-10T12:00:00.000Z");
  assert.equal(body.events[0].details.changes[0].after, "جديد");
  assert.doesNotMatch(JSON.stringify(body), /other-workspace|owner-b/);
});

test("post change history returns 404 for a post from another workspace", async () => {
  const response = await fetch(`${baseUrl}/posts/post-b/history`);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    error: "المنشور غير موجود في مساحة العمل الحالية.",
  });
});

test("post change history rejects an invalid id", async () => {
  const response = await fetch(`${baseUrl}/posts/%20/history`);
  assert.equal(response.status, 400);
});

test("analytics history rejects malformed date ranges", async () => {
  const response = await fetch(
    `${baseUrl}/posts/post-a/analytics?from=not-a-date`,
  );
  assert.equal(response.status, 400);
});
