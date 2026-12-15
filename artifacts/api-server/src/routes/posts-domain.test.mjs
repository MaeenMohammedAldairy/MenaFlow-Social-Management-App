/**
 * Tests for `publishApprovedPosts`, the queue behind auto-publish on approval.
 *
 * What is pinned: which posts the queue takes, what claiming one writes onto
 * the row, what happens to a post that is not ready to go out, and what the
 * merchant is told when a channel fails. The Meta engine is stubbed here; it has
 * its own tests in `meta-publishing.test.mjs`.
 */

import assert from "node:assert/strict";
import { mock, test } from "node:test";

import {
  installDrizzleMock,
  installFakeDb,
} from "../lib/test-support/fake-db.mjs";
import {
  foreignProductMediaId,
  postRow,
  productMediaId,
} from "../lib/test-support/post-rows.mjs";

await installDrizzleMock();
const db = installFakeDb({
  posts: [],
  menaMetaConnections: [],
  menaWhatsAppMessageMedia: [],
  menaWhatsAppMessages: [],
});

const engineCalls = [];
let plan = () => ({});
mock.module("../lib/meta-publishing.ts", {
  namedExports: {
    publishPostToMeta: async (
      post,
      channels,
      onResult,
      workspaceId,
      retryUncertain,
      autoPublish,
    ) => {
      engineCalls.push({
        postId: post.id,
        channels: [...channels],
        workspaceId,
        retryUncertain,
        autoPublish,
      });
      return plan({ post, channels, onResult, workspaceId });
    },
    verifyFacebookPublishStatus: async () => ({ status: "unavailable" }),
  },
});

const alerts = [];
mock.module("../lib/post-publish-notification.ts", {
  namedExports: {
    notifyPostPublishFailure: async (input) => {
      alerts.push(input);
    },
  },
});
mock.module("../lib/logger.ts", {
  namedExports: {
    logger: { info() {}, warn() {}, error() {} },
  },
});

const { publishApprovedPosts } = await import("./posts-domain.ts");
const { subscribeToPostChanges } = await import("../lib/post-events.ts");

function approvedPost(overrides = {}) {
  return postRow({
    status: "approved",
    channels: ["facebook"],
    mediaUrls: [productMediaId("workspace-1", "jpg")],
    ...overrides,
  });
}

async function publishEverything({ channels, onResult }) {
  const results = {};
  for (const channel of channels) {
    results[channel] = { status: "published", postId: `${channel}-post-1` };
    await onResult(channel, results[channel]);
  }
  return results;
}

function seed(...rows) {
  db.state.tables.posts = rows;
  db.state.tables.menaWhatsAppMessageMedia = [];
  db.state.tables.menaWhatsAppMessages = [];
  engineCalls.length = 0;
  alerts.length = 0;
  plan = publishEverything;
}

const row = (id) => db.state.tables.posts.find((post) => post.id === id);

test("only approved posts of the workspace are published", async () => {
  seed(
    approvedPost({ id: "mine" }),
    approvedPost({
      id: "theirs",
      ownerId: "owner-2",
      workspaceId: "workspace-2",
    }),
    approvedPost({ id: "draft", status: "draft" }),
    approvedPost({ id: "review", status: "review" }),
    approvedPost({ id: "scheduled", status: "scheduled" }),
    approvedPost({ id: "publishing", status: "publishing" }),
    approvedPost({ id: "failed", status: "failed" }),
  );

  const summary = await publishApprovedPosts("owner-1", "workspace-1", [
    "facebook",
  ]);

  assert.deepEqual(summary, { processed: 1, published: 1, failed: 0 });
  assert.deepEqual(
    engineCalls.map((call) => call.postId),
    ["mine"],
  );
  assert.equal(row("theirs").status, "approved");
});

test("the claim narrows the post to the channels it was written for", async () => {
  seed(approvedPost({ id: "mine", channels: ["facebook", "whatsapp"] }));

  await publishApprovedPosts("owner-1", "workspace-1", [
    "facebook",
    "instagram",
  ]);

  const post = row("mine");
  // The setting permits Instagram too, but the post never asked for it.
  assert.deepEqual(post.channels, ["facebook"]);
  assert.equal(post.autoPublish, true);
  assert.deepEqual(post.autoPublishChannels, ["facebook"]);
  assert.equal(post.error, null);
  assert.deepEqual(engineCalls, [
    {
      postId: "mine",
      channels: ["facebook"],
      workspaceId: "workspace-1",
      retryUncertain: false,
      autoPublish: true,
    },
  ]);
});

test("a post approved for Instagram only is not published to Facebook", async () => {
  seed(approvedPost({ id: "mine", channels: ["instagram"] }));

  const summary = await publishApprovedPosts("owner-1", "workspace-1", [
    "facebook",
    "instagram",
  ]);

  assert.deepEqual(summary, { processed: 1, published: 1, failed: 0 });
  assert.deepEqual(row("mine").channels, ["instagram"]);
  assert.deepEqual(
    engineCalls.map((call) => call.channels),
    [["instagram"]],
  );
});

test("a post that is not ready goes back to review and is counted as failed", async () => {
  seed(
    approvedPost({
      id: "no-media",
      channels: ["facebook", "instagram"],
      mediaUrls: [],
    }),
    approvedPost({ id: "no-text", body: " ", title: " " }),
    approvedPost({ id: "foreign-media", mediaUrls: [foreignProductMediaId()] }),
  );

  const summary = await publishApprovedPosts("owner-1", "workspace-1", [
    "facebook",
    "instagram",
  ]);

  assert.deepEqual(summary, { processed: 3, published: 0, failed: 3 });
  assert.deepEqual(engineCalls, []);
  assert.equal(row("no-media").status, "review");
  // The reason is the text the merchant reads — the same text the scheduled
  // worker writes and the manual route answers with — not the internal code.
  assert.equal(
    row("no-media").error,
    "إنستغرام يتطلب صورة أو فيديو واحداً على الأقل قبل اعتماده أو نشره.",
  );
  assert.equal(row("no-text").error, "أضف نصاً للمنشور قبل اعتماده أو نشره.");
  assert.equal(
    row("foreign-media").error,
    "هناك وسيط غير محفوظ أو غير متاح في مساحة العمل.",
  );
  // A readiness failure is the merchant's to fix; it is not a publish failure.
  assert.deepEqual(alerts, []);
});

test("a post with no channel the setting permits goes back to review", async () => {
  // A row whose `channels` is not an array, or names only channels Meta cannot
  // publish to, is still `approved`. It must not be claimed for a channel the
  // merchant never picked, and the queue must not crash on it.
  seed(approvedPost({ id: "mine", channels: null }));

  const summary = await publishApprovedPosts("owner-1", "workspace-1", [
    "facebook",
  ]);

  assert.deepEqual(summary, { processed: 1, published: 0, failed: 1 });
  assert.deepEqual(engineCalls, []);
  assert.equal(row("mine").status, "review");
  // The reason is the text the merchant reads, not an internal code.
  assert.equal(
    row("mine").error,
    "قنوات المنشور لا تتضمن أي قناة من قنوات النشر التلقائي؛ راجع القنوات أو انشره يدويًا.",
  );
  // Nothing was sent, so there is no publish failure to alert about.
  assert.deepEqual(alerts, []);
});

test("a post whose channels Meta cannot publish to is not claimed", async () => {
  seed(approvedPost({ id: "mine", channels: ["whatsapp"] }));

  const summary = await publishApprovedPosts("owner-1", "workspace-1", [
    "facebook",
  ]);

  assert.deepEqual(summary, { processed: 1, published: 0, failed: 1 });
  assert.deepEqual(engineCalls, []);
  assert.equal(row("mine").status, "review");
});

test("every channel published: the post is published and no alert is sent", async () => {
  seed(approvedPost({ id: "mine", channels: ["facebook", "instagram"] }));

  const summary = await publishApprovedPosts("owner-1", "workspace-1", [
    "facebook",
    "instagram",
  ]);

  assert.deepEqual(summary, { processed: 1, published: 1, failed: 0 });
  assert.equal(row("mine").status, "published");
  assert.equal(row("mine").error, null);
  assert.deepEqual(row("mine").publishResults, {
    facebook: { status: "published", postId: "facebook-post-1" },
    instagram: { status: "published", postId: "instagram-post-1" },
  });
  assert.deepEqual(alerts, []);
});

test("a channel that fails without throwing fails the post and alerts the workspace", async () => {
  seed(approvedPost({ id: "mine", channels: ["facebook", "instagram"] }));
  plan = async ({ channels, onResult }) => {
    const results = {
      facebook: { status: "published", postId: "fb-1" },
      instagram: {
        status: "unknown",
        reason: "META_GRAPH_NETWORK_FAILED:media_publish",
      },
    };
    for (const channel of channels) await onResult(channel, results[channel]);
    return results;
  };

  const summary = await publishApprovedPosts("owner-1", "workspace-1", [
    "facebook",
    "instagram",
  ]);

  assert.deepEqual(summary, { processed: 1, published: 0, failed: 1 });
  const post = row("mine");
  assert.equal(post.status, "failed");
  assert.equal(
    post.error,
    "instagram: META_GRAPH_NETWORK_FAILED:media_publish",
  );
  assert.equal(post.publishResults.facebook.status, "published");
  assert.deepEqual(alerts, [
    {
      postId: "mine",
      workspaceId: "workspace-1",
      message: "instagram: META_GRAPH_NETWORK_FAILED:media_publish",
    },
  ]);
});

test("an engine that throws fails the post with the thrown message", async () => {
  seed(approvedPost({ id: "mine" }));
  plan = async ({ onResult }) => {
    await onResult("facebook", { status: "published", postId: "fb-1" });
    throw new Error("META_ACCESS_TOKEN_EXPIRED");
  };

  const summary = await publishApprovedPosts("owner-1", "workspace-1", [
    "facebook",
  ]);

  assert.deepEqual(summary, { processed: 1, published: 0, failed: 1 });
  const post = row("mine");
  assert.equal(post.status, "failed");
  assert.equal(post.error, "META_ACCESS_TOKEN_EXPIRED");
  assert.deepEqual(post.publishResults, {
    facebook: { status: "published", postId: "fb-1" },
  });
  assert.deepEqual(
    alerts.map((alert) => alert.message),
    ["META_ACCESS_TOKEN_EXPIRED"],
  );
});

test("the whole queue is drained, not just the first page", async () => {
  seed(
    ...Array.from({ length: 30 }, (_, index) =>
      approvedPost({
        id: `post-${String(index).padStart(2, "0")}`,
        createdAt: new Date(Date.UTC(2026, 11, 1, 0, index)),
      }),
    ),
  );

  const summary = await publishApprovedPosts("owner-1", "workspace-1", [
    "facebook",
  ]);

  assert.deepEqual(summary, { processed: 30, published: 30, failed: 0 });
  assert.equal(
    db.state.tables.posts.every((post) => post.status === "published"),
    true,
  );
  // Oldest first, and each post exactly once.
  assert.deepEqual(
    engineCalls.map((call) => call.postId),
    Array.from(
      { length: 30 },
      (_, index) => `post-${String(index).padStart(2, "0")}`,
    ),
  );
});

test("a post another instance claimed first is skipped, and the pass still ends", async () => {
  seed(approvedPost({ id: "mine" }), approvedPost({ id: "other" }));
  // The other instance flips `mine` to `publishing` between this pass reading
  // it and claiming it, so the conditional UPDATE matches nothing.
  const originalUpdate = db.update;
  let stolen = false;
  db.update = (target) => {
    if (target.__table === "posts" && !stolen) {
      stolen = true;
      row("mine").status = "publishing";
    }
    return originalUpdate(target);
  };

  try {
    const summary = await publishApprovedPosts("owner-1", "workspace-1", [
      "facebook",
    ]);
    assert.deepEqual(summary, { processed: 1, published: 1, failed: 0 });
    assert.deepEqual(
      engineCalls.map((call) => call.postId),
      ["other"],
    );
    assert.equal(row("mine").status, "publishing");
  } finally {
    db.update = originalUpdate;
  }
});

test("one post failing does not stop the rest of the queue", async () => {
  seed(
    approvedPost({ id: "a", createdAt: new Date("2026-12-01T10:00:00.000Z") }),
    approvedPost({ id: "b", createdAt: new Date("2026-12-01T10:01:00.000Z") }),
    approvedPost({ id: "c", createdAt: new Date("2026-12-01T10:02:00.000Z") }),
  );
  plan = ({ post, channels, onResult }) => {
    if (post.id === "b")
      throw new Error("META_GRAPH_NETWORK_FAILED:media_creation");
    return publishEverything({ channels, onResult });
  };

  const summary = await publishApprovedPosts("owner-1", "workspace-1", [
    "facebook",
  ]);

  assert.deepEqual(summary, { processed: 3, published: 2, failed: 1 });
  assert.deepEqual(
    db.state.tables.posts.map((post) => post.status),
    ["published", "failed", "published"],
  );
});

test("the owner and the workspace are told once when anything was processed", async () => {
  seed(approvedPost({ id: "a" }), approvedPost({ id: "b" }));
  const notified = [];
  const unsubscribers = ["owner-1", "workspace-1"].map((key) =>
    subscribeToPostChanges(key, () => notified.push(key)),
  );

  try {
    await publishApprovedPosts("owner-1", "workspace-1", ["facebook"]);
    assert.deepEqual(notified.sort(), ["owner-1", "workspace-1"]);
  } finally {
    for (const unsubscribe of unsubscribers) unsubscribe();
  }
});

test("an empty queue announces nothing", async () => {
  seed(approvedPost({ id: "draft", status: "draft" }));
  const notified = [];
  const unsubscribe = subscribeToPostChanges("workspace-1", () =>
    notified.push("workspace-1"),
  );

  try {
    assert.deepEqual(
      await publishApprovedPosts("owner-1", "workspace-1", ["facebook"]),
      { processed: 0, published: 0, failed: 0 },
    );
    assert.deepEqual(notified, []);
  } finally {
    unsubscribe();
  }
});

test("a Facebook-only text post without media auto-publishes on Facebook", async () => {
  seed(approvedPost({ id: "fb-text", channels: ["facebook"], mediaUrls: [] }));
  const summary = await publishApprovedPosts("owner-1", "workspace-1", [
    "facebook",
  ]);
  assert.deepEqual(summary, { processed: 1, published: 1, failed: 0 });
  assert.equal(row("fb-text").status, "published");
});
