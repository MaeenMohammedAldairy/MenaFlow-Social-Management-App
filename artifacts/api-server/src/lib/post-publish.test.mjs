/**
 * Tests for the shared publish routine.
 *
 * Every publish path — the manual route, the approved-posts queue, the
 * scheduled-posts worker — sends a claimed post through `publishClaimedPost`.
 * These tests pin what that routine guarantees to all three: the row says what
 * happened, a channel that failed is never silent, and what the caller gets
 * back is enough to answer a request or count a queue without re-reading the
 * row.
 */

import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { installDrizzleMock, installFakeDb } from "./test-support/fake-db.mjs";
import { postRow } from "./test-support/post-rows.mjs";

await installDrizzleMock();
const db = installFakeDb({ posts: [] });

const engineCalls = [];
let plan = async () => ({});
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
      });
      return plan({ post, channels, onResult, workspaceId });
    },
    verifyFacebookPublishStatus: async () => ({ status: "unavailable" }),
  },
});

const alerts = [];
let alertBehaviour = () => undefined;
mock.module("./post-publish-notification.ts", {
  namedExports: {
    notifyPostPublishFailure: async (input) => {
      alerts.push(input);
      alertBehaviour(input);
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

const { publishClaimedPost, summarizePublishResults } =
  await import("./post-publish.ts");

function claimedPost(overrides = {}) {
  return postRow({ status: "publishing", ...overrides });
}

async function publishEverything({ channels, onResult }) {
  const results = {};
  for (const channel of channels) {
    results[channel] = { status: "published", postId: `${channel}-1` };
    await onResult(channel, results[channel]);
  }
  return results;
}

function seed(post = claimedPost()) {
  db.state.tables.posts = [post];
  engineCalls.length = 0;
  alerts.length = 0;
  logged.length = 0;
  alertBehaviour = () => undefined;
  plan = publishEverything;
  return post;
}

const row = () => db.state.tables.posts[0];

// --- summarizePublishResults ---------------------------------------------

test("a post whose every channel succeeded is published and has no error", () => {
  assert.deepEqual(
    summarizePublishResults(["facebook", "instagram"], {
      facebook: { status: "published" },
      instagram: { status: "published" },
    }),
    { fullyPublished: true, error: null },
  );
});

test("the error names every channel that is not published, and only those", () => {
  assert.deepEqual(
    summarizePublishResults(["facebook", "instagram"], {
      facebook: { status: "published" },
      instagram: { status: "failed", reason: "Invalid parameter" },
    }),
    { fullyPublished: false, error: "instagram: Invalid parameter" },
  );
  assert.deepEqual(
    summarizePublishResults(["facebook", "instagram"], {
      facebook: {
        status: "unknown",
        reason: "META_GRAPH_NETWORK_FAILED:media_publish",
      },
      instagram: { status: "failed", reason: "Invalid parameter" },
    }),
    {
      fullyPublished: false,
      error:
        "facebook: META_GRAPH_NETWORK_FAILED:media_publish; instagram: Invalid parameter",
    },
  );
});

test("a channel with no result at all, or a result with no reason, still reads as failed", () => {
  assert.equal(
    summarizePublishResults(["facebook"], {}).error,
    "facebook: PUBLISH_FAILED",
  );
  assert.equal(
    summarizePublishResults(["facebook"], { facebook: { status: "skipped" } })
      .error,
    "facebook: skipped",
  );
  assert.equal(
    summarizePublishResults(["facebook"], { facebook: "published" }).error,
    "facebook: PUBLISH_FAILED",
  );
});

test("a result recorded for a channel nobody asked about is ignored", () => {
  assert.deepEqual(
    summarizePublishResults(["facebook"], {
      facebook: { status: "published" },
      instagram: { status: "failed", reason: "stale" },
    }),
    { fullyPublished: true, error: null },
  );
});

test("no channels means nothing to wait for", () => {
  assert.deepEqual(summarizePublishResults([], {}), {
    fullyPublished: true,
    error: null,
  });
});

test("summarizing reads the results without changing them", () => {
  const results = { facebook: { status: "failed", reason: "x" } };
  summarizePublishResults(["facebook"], results);
  assert.deepEqual(results, { facebook: { status: "failed", reason: "x" } });
});

// --- publishClaimedPost ---------------------------------------------------

test("the engine gets the claimed row, the channels and the caller's flags", async () => {
  const post = seed();

  await publishClaimedPost({
    post,
    channels: ["facebook", "instagram"],
    workspaceId: "workspace-1",
    retryUncertain: true,
    autoPublish: false,
  });

  assert.equal(engineCalls.length, 1);
  assert.equal(engineCalls[0].post, post);
  assert.deepEqual(engineCalls[0].channels, ["facebook", "instagram"]);
  assert.equal(engineCalls[0].workspaceId, "workspace-1");
  assert.equal(engineCalls[0].retryUncertain, true);
  assert.equal(engineCalls[0].autoPublish, false);
});

test("the flags default to the conservative choice", async () => {
  const post = seed();
  await publishClaimedPost({
    post,
    channels: ["facebook"],
    workspaceId: "workspace-1",
  });
  assert.equal(engineCalls[0].retryUncertain, false);
  assert.equal(engineCalls[0].autoPublish, false);
});

test("every channel published: the row is published, with no error and no alert", async () => {
  const post = seed();

  const outcome = await publishClaimedPost({
    post,
    channels: ["facebook", "instagram"],
    workspaceId: "workspace-1",
  });

  assert.equal(outcome.status, "published");
  assert.equal(outcome.error, null);
  assert.equal(outcome.thrown, null);
  assert.equal(outcome.row, row());
  assert.equal(row().status, "published");
  assert.equal(row().error, null);
  assert.deepEqual(row().publishResults, {
    facebook: { status: "published", postId: "facebook-1" },
    instagram: { status: "published", postId: "instagram-1" },
  });
  assert.deepEqual(outcome.publishResults, row().publishResults);
  assert.deepEqual(alerts, []);
});

test("a channel that fails without throwing fails the post and alerts the workspace", async () => {
  const post = seed();
  plan = async ({ channels, onResult }) => {
    const results = {
      facebook: { status: "published", postId: "facebook-1" },
      instagram: { status: "failed", reason: "META_ACCESS_TOKEN_EXPIRED" },
    };
    for (const channel of channels) await onResult(channel, results[channel]);
    return results;
  };

  const outcome = await publishClaimedPost({
    post,
    channels: ["facebook", "instagram"],
    workspaceId: "workspace-1",
  });

  assert.equal(outcome.status, "failed");
  assert.equal(outcome.error, "instagram: META_ACCESS_TOKEN_EXPIRED");
  assert.equal(outcome.thrown, null);
  assert.equal(row().status, "failed");
  assert.equal(row().error, "instagram: META_ACCESS_TOKEN_EXPIRED");
  // The channel that worked stays published.
  assert.equal(row().publishResults.facebook.status, "published");
  assert.deepEqual(alerts, [
    {
      postId: "post-1",
      workspaceId: "workspace-1",
      message: "instagram: META_ACCESS_TOKEN_EXPIRED",
    },
  ]);
});

test("the channels that decide success can be wider than the channels published to", async () => {
  const post = seed(
    claimedPost({
      channels: ["facebook", "instagram"],
      publishResults: { instagram: { status: "published", postId: "ig-old" } },
    }),
  );

  const outcome = await publishClaimedPost({
    post,
    channels: ["facebook"],
    resultChannels: ["facebook", "instagram"],
    workspaceId: "workspace-1",
  });

  assert.equal(outcome.status, "published");
  assert.equal(row().status, "published");
  assert.deepEqual(row().publishResults, {
    instagram: { status: "published", postId: "ig-old" },
    facebook: { status: "published", postId: "facebook-1" },
  });
  assert.deepEqual(alerts, []);
});

test("a channel outside this attempt that is not published keeps the post failed", async () => {
  const post = seed(
    claimedPost({
      channels: ["facebook", "instagram"],
      publishResults: {
        instagram: { status: "unknown", reason: "PREVIOUS_RESULT_UNCERTAIN" },
      },
    }),
  );

  const outcome = await publishClaimedPost({
    post,
    channels: ["facebook"],
    resultChannels: ["facebook", "instagram"],
    workspaceId: "workspace-1",
  });

  assert.equal(outcome.status, "failed");
  assert.equal(outcome.error, "instagram: PREVIOUS_RESULT_UNCERTAIN");
  assert.equal(row().status, "failed");
  assert.deepEqual(
    alerts.map((alert) => alert.message),
    ["instagram: PREVIOUS_RESULT_UNCERTAIN"],
  );
});

test("channels are written with the outcome only when the caller says so", async () => {
  const withChannels = seed(claimedPost({ channels: ["facebook"] }));
  await publishClaimedPost({
    post: withChannels,
    channels: ["facebook", "instagram"],
    finalChannels: ["facebook", "instagram"],
    workspaceId: "workspace-1",
  });
  assert.deepEqual(row().channels, ["facebook", "instagram"]);

  const withoutChannels = seed(claimedPost({ channels: ["facebook"] }));
  await publishClaimedPost({
    post: withoutChannels,
    channels: ["facebook"],
    workspaceId: "workspace-1",
  });
  assert.deepEqual(row().channels, ["facebook"]);
});

test("an engine that throws fails the post, says why, and hands the error back", async () => {
  const post = seed();
  const failure = new Error("META_GRAPH_NETWORK_FAILED:media_publish");
  plan = async ({ onResult }) => {
    await onResult("facebook", { status: "published", postId: "facebook-1" });
    throw failure;
  };

  const outcome = await publishClaimedPost({
    post,
    channels: ["facebook", "instagram"],
    workspaceId: "workspace-1",
  });

  assert.equal(outcome.status, "failed");
  assert.equal(outcome.thrown, failure);
  assert.equal(outcome.error, "META_GRAPH_NETWORK_FAILED:media_publish");
  assert.equal(row().status, "failed");
  assert.equal(row().error, "META_GRAPH_NETWORK_FAILED:media_publish");
  // What the engine had already reported is kept.
  assert.deepEqual(row().publishResults, {
    facebook: { status: "published", postId: "facebook-1" },
  });
  assert.deepEqual(
    alerts.map((alert) => alert.message),
    ["META_GRAPH_NETWORK_FAILED:media_publish"],
  );
});

test("the caller decides what a thrown error reads as", async () => {
  const post = seed();
  plan = async () => {
    throw new Error("connect ETIMEDOUT 157.240.1.1:443");
  };

  const outcome = await publishClaimedPost({
    post,
    channels: ["facebook"],
    workspaceId: "workspace-1",
    thrownMessage: () => "تعذّر نشر المنشور على القنوات المحددة.",
  });

  assert.equal(outcome.error, "تعذّر نشر المنشور على القنوات المحددة.");
  assert.equal(row().error, "تعذّر نشر المنشور على القنوات المحددة.");
  assert.deepEqual(
    alerts.map((alert) => alert.message),
    ["تعذّر نشر المنشور على القنوات المحددة."],
  );
});

test("an alert that cannot be sent does not change the outcome", async () => {
  const post = seed();
  plan = async ({ channels, onResult }) => {
    const results = {
      facebook: { status: "failed", reason: "Invalid parameter" },
    };
    for (const channel of channels) await onResult(channel, results[channel]);
    return results;
  };
  alertBehaviour = () => {
    throw new Error("notification queue is down");
  };

  const outcome = await publishClaimedPost({
    post,
    channels: ["facebook"],
    workspaceId: "workspace-1",
  });

  assert.equal(outcome.status, "failed");
  assert.equal(row().status, "failed");
  assert.ok(
    logged.some((entry) => entry?.postId === "post-1"),
    "the alert failure is logged with the post id",
  );
});

test("a post that disappeared while Meta was answering has no row to return", async () => {
  const post = seed();
  plan = async ({ channels, onResult }) => {
    const results = {};
    for (const channel of channels) {
      results[channel] = { status: "published", postId: `${channel}-1` };
      await onResult(channel, results[channel]);
    }
    // The merchant deleted the post from another device mid-publish.
    db.state.tables.posts = [];
    return results;
  };

  const outcome = await publishClaimedPost({
    post,
    channels: ["facebook"],
    workspaceId: "workspace-1",
  });

  assert.equal(outcome.status, "published");
  assert.equal(outcome.row, null);
  assert.deepEqual(outcome.publishResults, {
    facebook: { status: "published", postId: "facebook-1" },
  });
});

test("a database failure while recording the outcome is not swallowed", async () => {
  const post = seed();
  let engineDone = false;
  plan = async ({ channels, onResult }) => {
    const results = await publishEverything({ channels, onResult });
    engineDone = true;
    return results;
  };
  const originalUpdate = db.update;
  db.update = (target) => {
    if (engineDone) throw new Error("connection lost");
    return originalUpdate(target);
  };

  try {
    // Nothing can be written, so there is nothing to tell the merchant: the
    // post stays `publishing` and the recovery worker is what looks for it.
    await assert.rejects(
      publishClaimedPost({
        post,
        channels: ["facebook"],
        workspaceId: "workspace-1",
      }),
      /connection lost/,
    );
    assert.equal(row().status, "publishing");
    assert.deepEqual(alerts, []);
  } finally {
    db.update = originalUpdate;
  }
});
