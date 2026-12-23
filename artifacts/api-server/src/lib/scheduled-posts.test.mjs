/**
 * Tests for the scheduled-posts worker.
 *
 * A scheduled post is a promise made to the merchant: "this goes out at 10:00".
 * These tests pin what happens between the promise and Meta — which posts are
 * claimed, what a claimed post looks like while it is in flight, when a post is
 * sent back for review instead of published, and what the merchant is told when
 * a channel fails.
 *
 * The Meta engine is stubbed here; it has its own tests in
 * `meta-publishing.test.mjs`.
 */

import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { installDrizzleMock, installFakeDb } from "./test-support/fake-db.mjs";
import {
  foreignProductMediaId,
  postRow,
  productMediaId,
} from "./test-support/post-rows.mjs";

await installDrizzleMock();
const db = installFakeDb({
  posts: [],
  menaMetaConnections: [],
  menaWhatsAppMessageMedia: [],
  menaWhatsAppMessages: [],
});

const engineCalls = [];
/** `plan` returns the per-channel results, or throws to end the attempt. */
let plan = () => ({});
mock.module("./meta-publishing.ts", {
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
        post,
        channels: [...channels],
        workspaceId,
        retryUncertain,
        autoPublish,
        rowAtCall: { ...post },
      });
      return plan({ post, channels, onResult, workspaceId });
    },
    verifyFacebookPublishStatus: async () => ({ status: "unavailable" }),
  },
});

const alerts = [];
mock.module("./post-publish-notification.ts", {
  namedExports: {
    notifyPostPublishFailure: async (input) => {
      alerts.push(input);
    },
  },
});
const logged = [];
mock.module("./logger.ts", {
  namedExports: {
    logger: {
      info() {},
      warn(entry) {
        logged.push(entry);
      },
      error(entry) {
        logged.push(entry);
      },
    },
  },
});

const { processScheduledPostsQueue } = await import("./scheduled-posts.ts");
const { subscribeToPostChanges } = await import("./post-events.ts");

const minutes = (count) => new Date(Date.now() + count * 60_000);

function scheduledPost(overrides = {}) {
  return postRow({
    status: "scheduled",
    channels: ["facebook", "instagram"],
    mediaUrls: [productMediaId("workspace-1", "jpg")],
    scheduledAt: minutes(-1),
    ...overrides,
  });
}

/** Publish every channel successfully, reporting each one as it lands. */
async function publishEverything({ channels, onResult }) {
  const results = {};
  for (const channel of channels) {
    results[channel] = {
      status: "published",
      postId: `${channel}-post-1`,
      url: `https://example.test/${channel}/1`,
    };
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
  logged.length = 0;
  plan = publishEverything;
}

const row = (id) => db.state.tables.posts.find((post) => post.id === id);

test("only posts whose time has come are claimed", async () => {
  seed(
    scheduledPost({ id: "due" }),
    scheduledPost({ id: "later", scheduledAt: minutes(30) }),
    scheduledPost({ id: "unscheduled", scheduledAt: null }),
    scheduledPost({ id: "approved", status: "approved" }),
    scheduledPost({ id: "draft", status: "draft" }),
    scheduledPost({ id: "publishing", status: "publishing" }),
  );

  const summary = await processScheduledPostsQueue();

  assert.deepEqual(summary, { processed: 1 });
  assert.deepEqual(
    engineCalls.map((call) => call.post.id),
    ["due"],
  );
  for (const id of [
    "later",
    "unscheduled",
    "approved",
    "draft",
    "publishing",
  ]) {
    assert.equal(
      row(id).status,
      id === "publishing"
        ? "publishing"
        : id === "approved"
          ? "approved"
          : id === "draft"
            ? "draft"
            : "scheduled",
    );
  }
});

test("a claimed post says it is being published, and its old error is cleared", async () => {
  seed(scheduledPost({ id: "due", error: "محاولة سابقة فشلت" }));
  const seen = [];
  plan = async ({ post, channels, onResult }) => {
    seen.push({
      status: post.status,
      autoPublish: post.autoPublish,
      error: post.error,
    });
    return publishEverything({ channels, onResult });
  };

  await processScheduledPostsQueue();

  assert.deepEqual(seen, [
    { status: "publishing", autoPublish: true, error: null },
  ]);
});

test("a scheduled post goes to the channels on the post, never to the settings", async () => {
  seed(
    scheduledPost({
      id: "due",
      channels: ["whatsapp", " Facebook ", "instagram", "tiktok"],
      autoPublishChannels: ["instagram"],
    }),
  );

  await processScheduledPostsQueue();

  assert.deepEqual(engineCalls[0].channels, ["facebook", "instagram"]);
  assert.equal(engineCalls[0].workspaceId, "workspace-1");
  // A scheduled publish is the merchant's own choice, not an automatic retry.
  assert.equal(engineCalls[0].retryUncertain, false);
  assert.equal(engineCalls[0].autoPublish, true);
  // The claim does not rewrite the post's channels.
  assert.deepEqual(row("due").channels, [
    "whatsapp",
    " Facebook ",
    "instagram",
    "tiktok",
  ]);
});

test("every channel published: the post is published, with no error and no alert", async () => {
  seed(scheduledPost({ id: "due" }));

  const summary = await processScheduledPostsQueue();

  assert.deepEqual(summary, { processed: 1 });
  const post = row("due");
  assert.equal(post.status, "published");
  assert.equal(post.error, null);
  assert.deepEqual(post.publishResults, {
    facebook: {
      status: "published",
      postId: "facebook-post-1",
      url: "https://example.test/facebook/1",
    },
    instagram: {
      status: "published",
      postId: "instagram-post-1",
      url: "https://example.test/instagram/1",
    },
  });
  assert.deepEqual(alerts, []);
  // A scheduled post that went out is no longer scheduled.
  assert.equal(post.scheduledAt instanceof Date, true);
});

test("each channel's result is on the row before the next channel is attempted", async () => {
  seed(scheduledPost({ id: "due" }));
  const seenBeforeSecondChannel = [];
  plan = async ({ channels, onResult }) => {
    await onResult("facebook", { status: "published", postId: "fb-1" });
    seenBeforeSecondChannel.push(structuredClone(row("due").publishResults));
    await onResult("instagram", {
      status: "failed",
      reason: "Invalid parameter",
    });
    return {
      facebook: { status: "published", postId: "fb-1" },
      instagram: { status: "failed", reason: "Invalid parameter" },
    };
  };

  await processScheduledPostsQueue();

  assert.deepEqual(seenBeforeSecondChannel, [
    { facebook: { status: "published", postId: "fb-1" } },
  ]);
  assert.equal(row("due").status, "failed");
});

test("a channel that fails without throwing fails the post and alerts the workspace", async () => {
  seed(scheduledPost({ id: "due" }));
  plan = async ({ channels, onResult }) => {
    const results = {
      facebook: { status: "published", postId: "fb-1" },
      instagram: {
        status: "failed",
        reason: "META_PUBLISH_PERMISSION_MISSING:instagram_content_publish",
      },
    };
    for (const channel of channels) await onResult(channel, results[channel]);
    return results;
  };

  await processScheduledPostsQueue();

  const post = row("due");
  assert.equal(post.status, "failed");
  assert.equal(
    post.error,
    "instagram: META_PUBLISH_PERMISSION_MISSING:instagram_content_publish",
  );
  // The channel that worked is not undone by the one that did not.
  assert.equal(post.publishResults.facebook.status, "published");
  assert.deepEqual(alerts, [
    {
      postId: "due",
      workspaceId: "workspace-1",
      message:
        "instagram: META_PUBLISH_PERMISSION_MISSING:instagram_content_publish",
    },
  ]);
});

test("an engine that throws fails the post with the thrown message", async () => {
  seed(scheduledPost({ id: "due" }));
  plan = async ({ onResult }) => {
    await onResult("facebook", { status: "published", postId: "fb-1" });
    throw new Error("META_GRAPH_NETWORK_FAILED:media_publish");
  };

  const summary = await processScheduledPostsQueue();

  assert.deepEqual(summary, { processed: 1 });
  const post = row("due");
  assert.equal(post.status, "failed");
  assert.equal(post.error, "META_GRAPH_NETWORK_FAILED:media_publish");
  assert.deepEqual(post.publishResults, {
    facebook: { status: "published", postId: "fb-1" },
  });
  assert.deepEqual(
    alerts.map((alert) => alert.message),
    ["META_GRAPH_NETWORK_FAILED:media_publish"],
  );
  assert.ok(
    logged.some((entry) => entry?.postId === "due"),
    "the throw is logged with the post id",
  );
});

test("a post with no publishable channel goes back to review and leaves the schedule", async () => {
  seed(scheduledPost({ id: "due", channels: ["whatsapp"] }));

  await processScheduledPostsQueue();

  const post = row("due");
  assert.equal(post.status, "review");
  assert.equal(
    post.error,
    "لا توجد قناة قابلة للنشر (فيسبوك أو إنستغرام) في المنشور المجدول.",
  );
  assert.equal(post.scheduledAt, null);
  assert.deepEqual(engineCalls, []);
  assert.deepEqual(alerts, []);
});

test("a post that lost its media between scheduling and its time goes back to review", async () => {
  seed(
    scheduledPost({ id: "no-media", mediaUrls: [] }),
    scheduledPost({ id: "no-text", body: "   ", title: "  " }),
    scheduledPost({
      id: "foreign-media",
      mediaUrls: [foreignProductMediaId()],
    }),
  );

  const summary = await processScheduledPostsQueue();

  assert.deepEqual(summary, { processed: 3 });
  assert.deepEqual(engineCalls, []);
  assert.equal(row("no-media").status, "review");
  assert.equal(
    row("no-media").error,
    "إنستغرام يتطلب صورة أو فيديو واحداً على الأقل قبل اعتماده أو نشره.",
  );
  assert.equal(row("no-text").status, "review");
  assert.equal(row("no-text").error, "أضف نصاً للمنشور قبل اعتماده أو نشره.");
  assert.equal(row("foreign-media").status, "review");
  assert.equal(
    row("foreign-media").error,
    "هناك وسيط غير محفوظ أو غير متاح في مساحة العمل.",
  );
  for (const id of ["no-media", "no-text", "foreign-media"]) {
    assert.equal(row(id).scheduledAt, null);
  }
});

test("a WhatsApp-sourced post is ready once its media is stored in the workspace", async () => {
  seed(
    scheduledPost({
      id: "wa",
      sourceType: "whatsapp",
      mediaUrls: ["whatsapp-media-1"],
    }),
    scheduledPost({
      id: "wa-pending",
      sourceType: "whatsapp",
      mediaUrls: ["whatsapp-media-2"],
    }),
  );
  db.state.tables.menaWhatsAppMessages = [
    {
      id: "message-1",
      workspaceId: "workspace-1",
      instanceName: "store",
      groupId: "group-1",
      groupJid: "120363@g.us",
    },
  ];
  db.state.tables.menaWhatsAppMessageMedia = [
    {
      id: "whatsapp-media-1",
      messageId: "message-1",
      instanceName: "store",
      groupId: "group-1",
      groupJid: "120363@g.us",
      workspaceId: "workspace-1",
      downloadStatus: "stored",
    },
    {
      id: "whatsapp-media-2",
      messageId: "message-1",
      instanceName: "store",
      groupId: "group-1",
      groupJid: "120363@g.us",
      workspaceId: "workspace-1",
      downloadStatus: "pending",
    },
  ];

  await processScheduledPostsQueue();

  assert.deepEqual(
    engineCalls.map((call) => call.post.id),
    ["wa"],
  );
  assert.equal(row("wa").status, "published");
  assert.equal(row("wa-pending").status, "review");
  assert.equal(
    row("wa-pending").error,
    "هناك وسيط غير محفوظ أو غير متاح في مساحة العمل.",
  );
});

test("a pass takes at most ten posts; the rest wait for the next pass", async () => {
  seed(
    ...Array.from({ length: 12 }, (_, index) =>
      scheduledPost({ id: `post-${index}`, scheduledAt: minutes(-10 + index) }),
    ),
  );

  const summary = await processScheduledPostsQueue();

  assert.deepEqual(summary, { processed: 10 });
  assert.equal(
    db.state.tables.posts.filter((post) => post.status === "scheduled").length,
    2,
  );
  // The two left behind are the latest ones.
  assert.deepEqual(
    db.state.tables.posts
      .filter((post) => post.status === "scheduled")
      .map((post) => post.id)
      .sort(),
    ["post-10", "post-11"],
  );
});

test("posts of every workspace are due on the same pass, and each is announced once", async () => {
  seed(
    scheduledPost({ id: "a1", ownerId: "owner-1", workspaceId: "workspace-1" }),
    scheduledPost({ id: "a2", ownerId: "owner-1", workspaceId: "workspace-1" }),
    scheduledPost({ id: "b1", ownerId: "owner-2", workspaceId: "workspace-2" }),
  );
  const notified = [];
  const unsubscribers = [
    "owner-1",
    "workspace-1",
    "owner-2",
    "workspace-2",
  ].map((key) => subscribeToPostChanges(key, () => notified.push(key)));

  try {
    const summary = await processScheduledPostsQueue();
    assert.deepEqual(summary, { processed: 3 });
    assert.deepEqual(notified.sort(), [
      "owner-1",
      "owner-2",
      "workspace-1",
      "workspace-2",
    ]);
  } finally {
    for (const unsubscribe of unsubscribers) unsubscribe();
  }
});

test("a post one worker lost to another is not published twice", async () => {
  seed(scheduledPost({ id: "due" }));
  // Another instance claims the row between the select and the update, the way
  // `FOR UPDATE SKIP LOCKED` lets it: the status is already `publishing` when
  // this worker's UPDATE runs.
  const originalUpdate = db.update;
  let stolen = false;
  db.update = (target) => {
    if (target.__table === "posts" && !stolen) {
      stolen = true;
      row("due").status = "publishing";
    }
    return originalUpdate(target);
  };

  try {
    const summary = await processScheduledPostsQueue();
    assert.deepEqual(summary, { processed: 0 });
    assert.deepEqual(engineCalls, []);
  } finally {
    db.update = originalUpdate;
  }
});

test("nothing due means no engine call and no announcement", async () => {
  seed(scheduledPost({ id: "later", scheduledAt: minutes(30) }));
  const notified = [];
  const unsubscribe = subscribeToPostChanges("workspace-1", () =>
    notified.push("workspace-1"),
  );

  try {
    assert.deepEqual(await processScheduledPostsQueue(), { processed: 0 });
    assert.deepEqual(engineCalls, []);
    assert.deepEqual(notified, []);
  } finally {
    unsubscribe();
  }
});

test("later due posts stay scheduled until the worker can send them", async () => {
  seed(
    scheduledPost({ id: "first", scheduledAt: minutes(-3) }),
    scheduledPost({ id: "second", scheduledAt: minutes(-2) }),
  );
  const snapshots = [];
  plan = async (input) => {
    snapshots.push([input.post.id, row("first").status, row("second").status]);
    return publishEverything(input);
  };
  assert.deepEqual(await processScheduledPostsQueue(), { processed: 2 });
  assert.deepEqual(snapshots, [
    ["first", "publishing", "scheduled"],
    ["second", "published", "publishing"],
  ]);
});

test("a failed second claim announces completed work and leaves the next post scheduled", async () => {
  seed(
    scheduledPost({ id: "first", scheduledAt: minutes(-3) }),
    scheduledPost({ id: "second", scheduledAt: minutes(-2) }),
  );
  const original = db.transaction;
  let claims = 0;
  let notices = 0;
  const unsubscribe = subscribeToPostChanges("workspace-1", () => notices++);
  db.transaction = async (operation) => {
    if (++claims === 2) throw new Error("claim interrupted");
    return original(operation);
  };
  try {
    await assert.rejects(processScheduledPostsQueue(), /claim interrupted/);
    assert.equal(notices, 1);
    assert.equal(row("first").status, "published");
    assert.equal(row("second").status, "scheduled");
  } finally {
    db.transaction = original;
    unsubscribe();
  }
  assert.deepEqual(await processScheduledPostsQueue(), { processed: 1 });
  assert.deepEqual(
    engineCalls.map(({ post }) => post.id),
    ["first", "second"],
  );
});
