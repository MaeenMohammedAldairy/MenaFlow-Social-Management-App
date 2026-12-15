import assert from "node:assert/strict";
import { mock, test } from "node:test";
import express from "express";

const state = {
  currentPost: null,
  insertedValues: null,
  verification: null,
  savedVerification: null,
  failActivity: false,
  changed: 0,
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
      select: (fields) =>
        chain(
          fields?.pageId
            ? [{ pageId: "page-1" }]
            : state.currentPost
              ? [state.currentPost]
              : [],
        ),
      insert: () => ({
        values: (values) => {
          if (state.failActivity) throw new Error("simulated activity failure");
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
const subscriptionMock = mock.module("../lib/subscriptions.ts", {
  namedExports: {
    notifyPostQuotaDenial: async () => {},
    notifyQuotaApproaching: async () => {},
  },
});
const verificationMock = mock.module(
  "../lib/product-publication-verification.ts",
  {
    namedExports: {
      saveFacebookVerification: async () => state.savedVerification,
    },
  },
);
const eventsMock = mock.module("../lib/post-events.ts", {
  namedExports: {
    notifyPostsChanged: () => {
      state.changed += 1;
    },
  },
});
const domainMock = mock.module("./posts-domain.ts", {
  namedExports: {
    sendPostQuotaError: () => false,
    normalizePostMediaUrls: (value) =>
      Array.isArray(value) ? value.filter((v) => typeof v === "string") : [],
    normalizeClientSettableStatus: (value, fallback) => value ?? fallback,
    postActivityEvents: () => [],
    workspaceMediaIds: async (_ws, ids) => new Set(ids),
    postReadinessIssueForRow: async () => null,
    responseForRow: async (row) => row,
  },
});
const metaMock = mock.module("../lib/meta-publishing.ts", {
  namedExports: {
    verifyFacebookPublishStatus: async () => state.verification ?? {},
  },
});
const publishMock = mock.module("../lib/post-publish.ts", {
  namedExports: {
    markPostPublishFailed: async () => {},
    publishClaimedPost: async () => ({}),
    summarizePublishResults: () => ({ fullyPublished: true, error: null }),
  },
});
const recoveryMock = mock.module("../lib/post-publish-recovery.ts", {
  namedExports: {
    STALE_PUBLISHING_AFTER_MS: 3_600_000,
    reconcileInterruptedPublish: () => ({
      fullyPublished: false,
      publishResults: {},
      error: null,
    }),
  },
});
const activityMock = mock.module("../lib/post-activity.ts", {
  namedExports: { makePostActivityEvent: () => ({}) },
});

test.after(() => {
  for (const m of [
    dbMock,
    authMock,
    wsMock,
    subscriptionMock,
    verificationMock,
    eventsMock,
    domainMock,
    metaMock,
    publishMock,
    recoveryMock,
    activityMock,
  ]) {
    m.restore();
  }
});

const [{ default: postsWriteRouter }, { default: postsPublishingRouter }] =
  await Promise.all([
    import("./posts-write.ts"),
    import("./posts-publishing.ts"),
  ]);

const app = express();
app.use(express.json());
app.use("/api", postsWriteRouter);
app.use("/api", postsPublishingRouter);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => {
  server.once("listening", resolve);
});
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
    publishResults: {
      facebook: { status: "published" },
      instagram: { status: "failed" },
    },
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

test("Facebook verification remains successful if the activity record fails after saving", async () => {
  state.currentPost = {
    id: "p-verify",
    workspaceId: "ws-1",
    status: "failed",
    channels: ["facebook"],
    publishResults: { facebook: { status: "unknown" } },
    updatedAt: new Date(),
  };
  state.savedVerification = {
    ...state.currentPost,
    status: "published",
    publishResults: { facebook: { status: "published", postId: "remote" } },
  };
  state.verification = {
    status: "found",
    result: { status: "published", postId: "remote", url: null },
  };
  state.failActivity = true;
  state.changed = 0;
  try {
    const response = await fetch(`${base}/posts/p-verify/verify-facebook`, {
      method: "POST",
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, "found");
    assert.equal(body.post.status, "published");
    assert.equal(state.changed, 1);
  } finally {
    state.failActivity = false;
    state.verification = null;
    state.savedVerification = null;
  }
});
