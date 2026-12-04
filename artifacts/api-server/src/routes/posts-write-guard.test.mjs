import assert from "node:assert/strict";
import { mock, test } from "node:test";
import express from "express";

const state = {
  currentPost: null,
  insertedValues: null,
};

const chain = (rows) => ({
  from: () => ({
    where: () => ({
      limit: async () => rows,
    }),
  }),
});

const dbMock = mock.module("@workspace/db", {
  namedExports: {
    db: {
      select: () => chain(state.currentPost ? [state.currentPost] : []),
      insert: () => ({
        values: (values) => {
          state.insertedValues = values;
          return {
            onConflictDoNothing: () => ({
              returning: async () => [{ ...values, createdAt: new Date() }],
            }),
          };
        },
      }),
      update: () => ({
        set: () => ({
          where: () => ({ returning: async () => [] }),
        }),
      }),
    },
    posts: { id: "id", workspaceId: "workspace_id" },
    menaMetaConnections: { workspaceId: "workspace_id" },
    menaPostActivityEvents: {},
  },
});
const authMock = mock.module("../lib/owner-access.ts", {
  namedExports: { requireOwnerId: () => "owner-1" },
});
const wsMock = mock.module("../lib/workspace-context.ts", {
  namedExports: {
    requireWorkspace: (_req, _res, next) => next(),
    requestWorkspaceId: () => "ws-1",
  },
});
const eventsMock = mock.module("../lib/post-events.ts", {
  namedExports: { notifyPostsChanged: () => {} },
});
const domainMock = mock.module("./posts-domain.ts", {
  namedExports: {
    sendPostQuotaError: () => false,
    normalizePostMediaUrls: (value) => (Array.isArray(value) ? value.filter((v) => typeof v === "string") : []),
    normalizeClientSettableStatus: (value, fallback) => value ?? fallback,
    postActivityEvents: () => [],
    workspaceMediaIds: async (_ws, ids) => new Set(ids),
    postReadinessIssueForRow: async () => null,
    responseForRow: async (row) => row,
  },
});
const metaMock = mock.module("../lib/meta-publishing.ts", {
  namedExports: { verifyFacebookPublishStatus: async () => ({}) },
});
const publishMock = mock.module("../lib/post-publish.ts", {
  namedExports: {
    markPostPublishFailed: async () => {},
    publishClaimedPost: async () => ({}),
    summarizePublishResults: () => ({}),
  },
});
const recoveryMock = mock.module("../lib/post-publish-recovery.ts", {
  namedExports: {
    STALE_PUBLISHING_AFTER_MS: 3_600_000,
    reconcileInterruptedPublish: () => ({ fullyPublished: false, publishResults: {}, error: null }),
  },
});
const activityMock = mock.module("../lib/post-activity.ts", {
  namedExports: { makePostActivityEvent: () => ({}) },
});

test.after(() => {
  for (const m of [dbMock, authMock, wsMock, eventsMock, domainMock, metaMock, publishMock, recoveryMock, activityMock]) {
    m.restore();
  }
});

const [{ default: postsWriteRouter }, { default: postsPublishingRouter }] = await Promise.all([
  import("./posts-write.ts"),
  import("./posts-publishing.ts"),
]);

const app = express();
app.use(express.json());
app.use("/api", postsWriteRouter);
app.use("/api", postsPublishingRouter);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => {server.once("listening", resolve)});
const base = `http://127.0.0.1:${server.address().port}/api`;
test.after(() => server.close());

test("PATCH refuses content edits once any channel is published", async () => {
  state.currentPost = {
    id: "p1",
    ownerId: "owner-1",
    workspaceId: "ws-1",
    title: "عنوان",
    body: "نص",
    channels: ["facebook", "instagram"],
    status: "failed",
    sourceType: "manual",
    mediaUrls: ["m1"],
    metadata: {},
    publishResults: { facebook: { status: "published" }, instagram: { status: "failed" } },
    scheduledAt: null,
  };
  const res = await fetch(`${base}/posts/p1`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ body: "نص معدّل بعد النشر" }),
  });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, "PUBLISHED_CONTENT_IMMUTABLE");
});

test("POST /posts drops server-owned metadata keys supplied by the client", async () => {
  state.currentPost = null;
  state.insertedValues = null;
  const res = await fetch(`${base}/posts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: "p-new",
      title: "عنوان",
      body: "نص",
      channels: ["facebook"],
      status: "draft",
      mediaUrls: [],
      metadata: {
        sourceMediaComplete: true,
        sourceExpectedMediaCount: 0,
        aiGenerated: true,
        aiProvider: "openai",
      },
    }),
  });
  assert.equal(res.status, 201);
  assert.deepEqual(state.insertedValues.metadata, {
    aiGenerated: true,
    aiProvider: "openai",
  });
});

test("POST /posts/:id/publish refuses draft and review posts before claiming", async () => {
  for (const status of ["draft", "review"]) {
    state.currentPost = {
      id: `p-${status}`,
      ownerId: "owner-1",
      workspaceId: "ws-1",
      title: "عنوان",
      body: "نص",
      channels: ["facebook"],
      status,
      sourceType: "manual",
      mediaUrls: [],
      metadata: {},
      publishResults: {},
      updatedAt: new Date(),
      scheduledAt: null,
    };
    const res = await fetch(`${base}/posts/p-${status}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channels: ["facebook"] }),
    });
    assert.equal(res.status, 409, status);
    assert.equal((await res.json()).code, "POST_NOT_APPROVED", status);
  }
});
