/**
 * Tests for the publish-recovery worker.
 *
 * The failure it exists for: a post is claimed (`status = 'publishing'`) and
 * the process dies before the Meta round-trip finishes. Nothing looked for such
 * rows, so they stayed `publishing` forever and every route answered 409.
 *
 * What these tests pin is the conservative half: a channel Meta may have
 * received becomes `unknown`, never `failed` and never retried; a channel that
 * was never reached becomes `failed`; a channel that already succeeded stays
 * published; and a row another writer has moved on is left alone.
 */

import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { installDrizzleMock, installFakeDb } from "./test-support/fake-db.mjs";
import { postRow } from "./test-support/post-rows.mjs";

await installDrizzleMock();
const db = installFakeDb({
  posts: [],
  menaMetaConnections: [],
  menaPostActivityEvents: [],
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

const {
  reconcileInterruptedPublish,
  recoverStalePublishingPosts,
  STALE_PUBLISHING_AFTER_MS,
  PUBLISH_RECOVERY_ACTOR,
} = await import("./post-publish-recovery.ts");
const { subscribeToPostChanges } = await import("./post-events.ts");

const NOW = new Date("2026-12-03T12:00:00.000Z");
const ATTEMPTED_AT = "2026-12-03T10:00:00.000Z";

function stalePost(overrides = {}) {
  return postRow({
    status: "publishing",
    channels: ["facebook", "instagram"],
    updatedAt: new Date(NOW.getTime() - STALE_PUBLISHING_AFTER_MS - 60_000),
    ...overrides,
  });
}

function seed(...rows) {
  db.state.tables.posts = rows;
  db.state.tables.menaMetaConnections = [];
  db.state.tables.menaPostActivityEvents = [];
  alerts.length = 0;
  logged.length = 0;
}

test("a channel with a publishing marker becomes uncertain and keeps its attempt time", () => {
  const outcome = reconcileInterruptedPublish(["facebook", "instagram"], {
    facebook: {
      status: "publishing",
      reason: "PUBLISH_RESULT_PENDING",
      attemptedAt: ATTEMPTED_AT,
    },
  });

  assert.deepEqual(outcome.publishResults.facebook, {
    status: "unknown",
    reason: "PUBLISH_INTERRUPTED",
    attemptedAt: ATTEMPTED_AT,
  });
  // Nothing was sent for Instagram, so a later retry cannot duplicate it.
  assert.deepEqual(outcome.publishResults.instagram, {
    status: "failed",
    reason: "PUBLISH_INTERRUPTED_BEFORE_SEND",
  });
  assert.deepEqual(outcome.changedChannels, [
    {
      channel: "facebook",
      status: "unknown",
      reason: "PUBLISH_INTERRUPTED",
      attemptedAt: ATTEMPTED_AT,
    },
    {
      channel: "instagram",
      status: "failed",
      reason: "PUBLISH_INTERRUPTED_BEFORE_SEND",
    },
  ]);
  assert.equal(outcome.fullyPublished, false);
  assert.equal(
    outcome.error,
    "facebook: PUBLISH_INTERRUPTED; instagram: PUBLISH_INTERRUPTED_BEFORE_SEND",
  );
});

test("a channel that already succeeded is not undone by another's interruption (BR-06)", () => {
  const outcome = reconcileInterruptedPublish(["facebook", "instagram"], {
    facebook: {
      status: "published",
      postId: "page-1_1",
      url: "https://example.test/1",
    },
    instagram: { status: "publishing", attemptedAt: ATTEMPTED_AT },
  });

  assert.deepEqual(outcome.publishResults.facebook, {
    status: "published",
    postId: "page-1_1",
    url: "https://example.test/1",
  });
  assert.equal(outcome.publishResults.instagram.status, "unknown");
  assert.deepEqual(
    outcome.changedChannels.map((entry) => entry.channel),
    ["instagram"],
  );
});

test("a channel whose earlier attempt already concluded is left exactly as it was", () => {
  const before = {
    facebook: {
      status: "unknown",
      reason: "PREVIOUS_RESULT_UNCERTAIN",
      attemptedAt: ATTEMPTED_AT,
    },
    instagram: { status: "failed", reason: "Invalid parameter" },
  };
  const outcome = reconcileInterruptedPublish(
    ["facebook", "instagram"],
    before,
  );

  assert.deepEqual(outcome.publishResults, before);
  assert.deepEqual(outcome.changedChannels, []);
});

test("only channels Meta can publish to are considered", () => {
  const outcome = reconcileInterruptedPublish(
    ["facebook", "whatsapp", "tiktok"],
    {},
  );
  assert.deepEqual(Object.keys(outcome.publishResults), ["facebook"]);
  assert.equal(
    outcome.publishResults.facebook.reason,
    "PUBLISH_INTERRUPTED_BEFORE_SEND",
  );
});

test("a post whose every channel succeeded is recognised as published", () => {
  const outcome = reconcileInterruptedPublish(["facebook", "instagram"], {
    facebook: { status: "published", postId: "1" },
    instagram: { status: "published", postId: "2" },
  });
  assert.equal(outcome.fullyPublished, true);
  assert.equal(outcome.error, null);
});

test("an abandoned attempt is marked failed, logged, announced and alerted", async () => {
  const post = stalePost({
    publishResults: {
      facebook: { status: "publishing", attemptedAt: ATTEMPTED_AT },
    },
  });
  seed(post);
  db.state.tables.menaMetaConnections = [
    {
      workspaceId: post.workspaceId,
      pageId: "page-1",
      instagramUserId: "ig-1",
    },
  ];
  const notified = [];
  const unsubscribeOwner = subscribeToPostChanges(post.ownerId, () =>
    notified.push(post.ownerId),
  );
  const unsubscribeWorkspace = subscribeToPostChanges(post.workspaceId, () =>
    notified.push(post.workspaceId),
  );

  try {
    const summary = await recoverStalePublishingPosts({ now: NOW });

    assert.deepEqual(summary, {
      scanned: 1,
      recovered: 1,
      published: 0,
      failed: 1,
    });
    assert.equal(post.status, "failed");
    assert.equal(
      post.error,
      "facebook: PUBLISH_INTERRUPTED; instagram: PUBLISH_INTERRUPTED_BEFORE_SEND",
    );
    assert.equal(post.publishResults.facebook.status, "unknown");
    assert.equal(post.publishResults.facebook.attemptedAt, ATTEMPTED_AT);
    assert.equal(post.publishResults.instagram.status, "failed");

    assert.deepEqual(
      db.state.tables.menaPostActivityEvents.map((event) => [
        event.channel,
        event.eventType,
        event.actorId,
        event.accountId,
      ]),
      [
        ["facebook", "publish_uncertain", PUBLISH_RECOVERY_ACTOR, "page-1"],
        ["instagram", "publish_failed", PUBLISH_RECOVERY_ACTOR, "ig-1"],
      ],
    );
    assert.deepEqual(alerts, [
      {
        postId: post.id,
        workspaceId: post.workspaceId,
        message: post.error,
      },
    ]);
    assert.deepEqual(notified.sort(), [post.ownerId, post.workspaceId].sort());
  } finally {
    unsubscribeOwner();
    unsubscribeWorkspace();
  }
});

test("a post whose channels all succeeded is settled as published without an alert", async () => {
  const post = stalePost({
    publishResults: {
      facebook: { status: "published", postId: "1" },
      instagram: { status: "published", postId: "2" },
    },
  });
  seed(post);

  const summary = await recoverStalePublishingPosts({ now: NOW });

  assert.deepEqual(summary, {
    scanned: 1,
    recovered: 1,
    published: 1,
    failed: 0,
  });
  assert.equal(post.status, "published");
  assert.equal(post.error, null);
  assert.deepEqual(alerts, []);
  assert.deepEqual(db.state.tables.menaPostActivityEvents, []);
});

test("an attempt that may still be running is left alone", async () => {
  const fresh = stalePost({
    id: "fresh",
    updatedAt: new Date(NOW.getTime() - STALE_PUBLISHING_AFTER_MS + 1_000),
  });
  seed(fresh);

  const summary = await recoverStalePublishingPosts({ now: NOW });

  assert.deepEqual(summary, {
    scanned: 0,
    recovered: 0,
    published: 0,
    failed: 0,
  });
  assert.equal(fresh.status, "publishing");
  assert.deepEqual(alerts, []);
});

test("posts in any other status are never touched", async () => {
  const approved = postRow({ id: "approved", status: "approved" });
  const failed = postRow({ id: "failed", status: "failed" });
  const scheduled = postRow({ id: "scheduled", status: "scheduled" });
  seed(approved, failed, scheduled);

  const summary = await recoverStalePublishingPosts({ now: NOW });

  assert.equal(summary.scanned, 0);
  assert.equal(approved.status, "approved");
  assert.equal(failed.status, "failed");
  assert.equal(scheduled.status, "scheduled");
});

test("two recoverers reading the same row produce one outcome and one alert", async () => {
  const post = stalePost();
  seed(post);

  // Both passes read the row before either writes. With a real database each
  // read is its own snapshot, so the second write's compare-and-set misses.
  const [first, second] = await Promise.all([
    recoverStalePublishingPosts({ now: NOW }),
    recoverStalePublishingPosts({ now: NOW }),
  ]);

  assert.equal(first.recovered + second.recovered, 1);
  assert.equal(post.status, "failed");
  assert.equal(alerts.length, 1);
  assert.equal(db.state.tables.menaPostActivityEvents.length, 2);
});

test("a pass recovers what it can and reports a post whose write failed", async () => {
  const good = stalePost({ id: "good" });
  const bad = stalePost({ id: "bad" });
  seed(good, bad);
  const originalUpdate = db.update;
  db.update = (target) => {
    const builder = originalUpdate(target);
    if (target.__table !== "posts") return builder;
    const originalWhere = builder.where.bind(builder);
    // Fail the write for one post only, the way a lost connection would.
    builder.where = (predicate) => {
      const guarded = originalWhere(predicate);
      if (predicate({ posts: bad })) {
        guarded.then = (resolve, reject) =>
          Promise.resolve()
            .then(() => {
              throw new Error("connection lost");
            })
            .then(resolve, reject);
      }
      return guarded;
    };
    return builder;
  };

  try {
    const summary = await recoverStalePublishingPosts({ now: NOW });
    assert.equal(summary.scanned, 2);
    assert.equal(summary.recovered, 1);
    assert.equal(good.status, "failed");
    // Still stale, so the next pass tries it again.
    assert.equal(bad.status, "publishing");
    assert.deepEqual(
      alerts.map((alert) => alert.postId),
      ["good"],
    );
    assert.ok(
      logged.some((entry) => entry?.postId === "bad"),
      "the failure is logged with the post id",
    );
  } finally {
    db.update = originalUpdate;
  }
});

test("the pass is bounded so one tick cannot run away", async () => {
  seed(
    ...Array.from({ length: 30 }, (_, index) =>
      stalePost({ id: `post-${index}` }),
    ),
  );

  const summary = await recoverStalePublishingPosts({ now: NOW, limit: 25 });

  assert.equal(summary.scanned, 25);
  assert.equal(summary.recovered, 25);
  assert.equal(
    db.state.tables.posts.filter((row) => row.status === "publishing").length,
    5,
  );
});

test("the staleness window can be overridden for a caller that knows better", async () => {
  const post = stalePost({ updatedAt: new Date(NOW.getTime() - 120_000) });
  seed(post);

  assert.equal((await recoverStalePublishingPosts({ now: NOW })).scanned, 0);
  assert.equal(
    (await recoverStalePublishingPosts({ now: NOW, staleAfterMs: 60_000 }))
      .recovered,
    1,
  );
});
