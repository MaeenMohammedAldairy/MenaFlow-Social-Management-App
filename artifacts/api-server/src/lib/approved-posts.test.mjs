/**
 * Tests for the approved-posts worker.
 *
 * Approving a post no longer publishes inside the PATCH request; this worker
 * is the only thing that starts that work. What is pinned here is the policy
 * it applies — a workspace is published for only if its setting is on and names
 * at least one channel Meta can publish to — and the isolation between
 * workspaces, so one merchant's failure cannot stall every other merchant's
 * queue.
 */

import assert from "node:assert/strict";
import { mock, test } from "node:test";

import {
  installDrizzleMock,
  installFakeDb,
} from "./test-support/fake-db.mjs";

await installDrizzleMock();
const db = installFakeDb({ menaContentSettings: [] });

const calls = [];
let behaviour = () => ({ processed: 0, published: 0, failed: 0 });
mock.module("../routes/posts-domain.ts", {
  namedExports: {
    publishApprovedPosts: async (ownerId, workspaceId, channels) => {
      calls.push({ ownerId, workspaceId, channels });
      return behaviour({ ownerId, workspaceId, channels });
    },
  },
});
const errors = [];
mock.module("./logger.ts", {
  namedExports: {
    logger: {
      info() {},
      warn() {},
      error(entry) {
        errors.push(entry);
      },
    },
  },
});

const { processApprovedPostsQueue } = await import("./approved-posts.ts");

function settings(overrides = {}) {
  return {
    ownerId: "owner-1",
    workspaceId: "workspace-1",
    autoPublishEnabled: true,
    autoPublishChannels: ["facebook"],
    enabledAt: new Date("2026-12-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    ...overrides,
  };
}

function seed(...rows) {
  db.state.tables.menaContentSettings = rows;
  calls.length = 0;
  errors.length = 0;
  behaviour = () => ({ processed: 0, published: 0, failed: 0 });
}

test("only workspaces whose auto-publish setting is on are published for", async () => {
  seed(
    settings({ ownerId: "owner-1", workspaceId: "workspace-1" }),
    settings({
      ownerId: "owner-2",
      workspaceId: "workspace-2",
      autoPublishEnabled: false,
    }),
    settings({ ownerId: "owner-3", workspaceId: "workspace-3" }),
  );

  const summary = await processApprovedPostsQueue();

  assert.deepEqual(
    calls.map((call) => call.workspaceId),
    ["workspace-1", "workspace-3"],
  );
  assert.deepEqual(summary, { processed: 0 });
});

test("the worker publishes to the channels the setting names, and only those", async () => {
  seed(
    settings({
      autoPublishChannels: [" Facebook ", "whatsapp", "tiktok", "instagram"],
    }),
  );

  await processApprovedPostsQueue();

  assert.deepEqual(calls, [
    {
      ownerId: "owner-1",
      workspaceId: "workspace-1",
      channels: ["facebook", "instagram"],
    },
  ]);
});

test("a setting that is on with nothing publishable in it is left alone", async () => {
  seed(
    settings({ workspaceId: "workspace-1", autoPublishChannels: [] }),
    settings({ workspaceId: "workspace-2", autoPublishChannels: ["whatsapp"] }),
    settings({ workspaceId: "workspace-3", autoPublishChannels: ["tiktok"] }),
    settings({ workspaceId: "workspace-4", autoPublishChannels: null }),
  );

  const summary = await processApprovedPostsQueue();

  assert.deepEqual(calls, []);
  assert.deepEqual(summary, { processed: 0 });
  assert.deepEqual(errors, []);
});

test("no workspace with the setting on means no work", async () => {
  seed();
  assert.deepEqual(await processApprovedPostsQueue(), { processed: 0 });
  assert.deepEqual(calls, []);
});

test("the count returned is what the workspaces together published", async () => {
  seed(
    settings({ workspaceId: "workspace-1" }),
    settings({ workspaceId: "workspace-2" }),
    settings({ workspaceId: "workspace-3" }),
  );
  behaviour = ({ workspaceId }) =>
    workspaceId === "workspace-2"
      ? { processed: 4, published: 3, failed: 1 }
      : { processed: 1, published: 1, failed: 0 };

  assert.deepEqual(await processApprovedPostsQueue(), { processed: 6 });
});

test("a workspace that fails does not stop the others", async () => {
  seed(
    settings({ workspaceId: "workspace-1" }),
    settings({ workspaceId: "workspace-2" }),
    settings({ workspaceId: "workspace-3" }),
  );
  behaviour = ({ workspaceId }) => {
    if (workspaceId === "workspace-1") throw new Error("Meta is down");
    return { processed: 2, published: 2, failed: 0 };
  };

  const summary = await processApprovedPostsQueue();

  assert.equal(summary.processed, 4);
  assert.deepEqual(
    calls.map((call) => call.workspaceId),
    ["workspace-1", "workspace-2", "workspace-3"],
  );
  assert.equal(errors.length, 1);
  assert.equal(errors[0].workspaceId, "workspace-1");
  assert.match(errors[0].err.message, /Meta is down/);
});

test("a read that fails surfaces to the caller instead of being swallowed", async () => {
  seed(settings());
  const originalSelect = db.select;
  db.select = () => ({
    from() {
      return {
        where() {
          return Promise.reject(new Error("connection lost"));
        },
      };
    },
  });

  try {
    await assert.rejects(processApprovedPostsQueue(), /connection lost/);
  } finally {
    db.select = originalSelect;
  }
});
