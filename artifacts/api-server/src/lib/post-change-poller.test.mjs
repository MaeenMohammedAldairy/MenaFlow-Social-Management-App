/**
 * Tests for the post-change poller behind `GET /posts/events`.
 *
 * Two things are pinned. First, the detector: `(count, max(updated_at))` per
 * owner and workspace must notice every insert, update and delete without
 * reporting a change when nothing happened — a false positive makes the app
 * refetch for nothing, a false negative leaves a merchant staring at
 * "publishing". Second, the lifecycle: the first read is a baseline, a failed
 * read must not lose the comparison, a slow read must not stack up, and the
 * shared poller must stop when the last stream closes.
 */

import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { installDrizzleMock, installFakeDb } from "./test-support/fake-db.mjs";
import { postRow } from "./test-support/post-rows.mjs";

await installDrizzleMock();
const db = installFakeDb({ posts: [] });

const warnings = [];
mock.module("./logger.ts", {
  namedExports: {
    logger: {
      info() {},
      warn(entry) {
        warnings.push(entry);
      },
      error() {},
    },
  },
});

const {
  diffPostChangeSnapshots,
  readPostChangeSnapshots,
  retainPostChangePoller,
  startPostChangePoller,
  POST_CHANGE_POLL_INTERVAL_MS,
} = await import("./post-change-poller.ts");
const { subscribeToPostChanges } = await import("./post-events.ts");

const snapshot = (ownerId, workspaceId, total, latest) => ({
  ownerId,
  workspaceId,
  total,
  latest,
});

/** Let every already-scheduled microtask and immediate run. */
const flush = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

test("the first read is a baseline and reports nothing", () => {
  assert.deepEqual(
    diffPostChangeSnapshots(null, [snapshot("o1", "w1", 3, "t1")]),
    [],
  );
});

test("an unchanged read reports nothing", () => {
  const previous = new Map([
    ["o1\u0000w1", snapshot("o1", "w1", 3, "2026-12-03T10:00:00.000Z")],
  ]);
  assert.deepEqual(
    diffPostChangeSnapshots(previous, [
      snapshot("o1", "w1", 3, "2026-12-03T10:00:00.000Z"),
    ]),
    [],
  );
});

test("a post added or removed is a change to both keys of its group", () => {
  const previous = new Map([["o1\u0000w1", snapshot("o1", "w1", 3, "t1")]]);
  assert.deepEqual(
    diffPostChangeSnapshots(previous, [snapshot("o1", "w1", 4, "t1")]).sort(),
    ["o1", "w1"],
  );
  assert.deepEqual(
    diffPostChangeSnapshots(previous, [snapshot("o1", "w1", 2, "t1")]).sort(),
    ["o1", "w1"],
  );
});

test("an edit that leaves the count alone is caught by the newest timestamp", () => {
  const previous = new Map([
    ["o1\u0000w1", snapshot("o1", "w1", 3, "2026-12-03T10:00:00.000Z")],
  ]);
  assert.deepEqual(
    diffPostChangeSnapshots(previous, [
      snapshot("o1", "w1", 3, "2026-12-03T10:00:01.000Z"),
    ]).sort(),
    ["o1", "w1"],
  );
});

test("a group that lost its last post counts as changed", () => {
  const previous = new Map([
    ["o1\u0000w1", snapshot("o1", "w1", 1, "t1")],
    ["o2\u0000w2", snapshot("o2", "w2", 5, "t2")],
  ]);
  assert.deepEqual(
    diffPostChangeSnapshots(previous, [snapshot("o2", "w2", 5, "t2")]).sort(),
    ["o1", "w1"],
  );
});

test("a group that appeared after the baseline counts as changed", () => {
  const previous = new Map([["o1\u0000w1", snapshot("o1", "w1", 1, "t1")]]);
  assert.deepEqual(
    diffPostChangeSnapshots(previous, [
      snapshot("o1", "w1", 1, "t1"),
      snapshot("o2", "w2", 1, "t9"),
    ]).sort(),
    ["o2", "w2"],
  );
});

test("only the groups that moved are reported, and each key once", () => {
  const previous = new Map([
    ["o1\u0000w1", snapshot("o1", "w1", 1, "t1")],
    ["o1\u0000w2", snapshot("o1", "w2", 1, "t1")],
    ["o2\u0000w3", snapshot("o2", "w3", 1, "t1")],
  ]);
  assert.deepEqual(
    diffPostChangeSnapshots(previous, [
      snapshot("o1", "w1", 2, "t2"),
      snapshot("o1", "w2", 2, "t2"),
      snapshot("o2", "w3", 1, "t1"),
    ]).sort(),
    ["o1", "w1", "w2"],
  );
});

test("the same owner in two workspaces is two groups", () => {
  const previous = new Map([["o1\u0000w1", snapshot("o1", "w1", 1, "t1")]]);
  // The newer workspace has the same owner, a different workspace id and the
  // same numbers: it must still be seen as a new group.
  assert.deepEqual(
    diffPostChangeSnapshots(previous, [
      snapshot("o1", "w1", 1, "t1"),
      snapshot("o1", "w2", 1, "t1"),
    ]).sort(),
    ["o1", "w2"],
  );
});

test("snapshots are read per owner and workspace", async () => {
  db.state.tables.posts = [
    postRow({
      id: "a",
      ownerId: "o1",
      workspaceId: "w1",
      updatedAt: new Date("2026-12-03T10:00:00.000Z"),
    }),
    postRow({
      id: "b",
      ownerId: "o1",
      workspaceId: "w1",
      updatedAt: new Date("2026-12-03T11:30:00.000Z"),
    }),
    postRow({
      id: "c",
      ownerId: "o1",
      workspaceId: "w1",
      updatedAt: new Date("2026-12-03T09:00:00.000Z"),
    }),
    postRow({
      id: "d",
      ownerId: "o2",
      workspaceId: "w2",
      updatedAt: new Date("2026-12-02T08:00:00.000Z"),
    }),
  ];

  const rows = await readPostChangeSnapshots();

  assert.deepEqual(
    rows.sort((left, right) =>
      left.workspaceId.localeCompare(right.workspaceId),
    ),
    [
      snapshot("o1", "w1", 3, "2026-12-03T11:30:00.000Z"),
      snapshot("o2", "w2", 1, "2026-12-02T08:00:00.000Z"),
    ],
  );
});

test("a table with no posts reads as no groups at all", async () => {
  db.state.tables.posts = [];
  assert.deepEqual(await readPostChangeSnapshots(), []);
});

test("a timestamp the driver hands back as text is passed through as text", async () => {
  db.state.tables.posts = [
    postRow({ id: "a", updatedAt: "2026-12-03T10:00:00.000Z" }),
    postRow({ id: "b", updatedAt: "2026-12-03T12:00:00.000Z" }),
  ];
  assert.deepEqual(await readPostChangeSnapshots(), [
    snapshot("owner-1", "workspace-1", 2, "2026-12-03T12:00:00.000Z"),
  ]);
});

test("the poller notifies once a difference appears, and not before", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  const reads = [
    [snapshot("o1", "w1", 1, "t1")],
    [snapshot("o1", "w1", 1, "t1")],
    [snapshot("o1", "w1", 2, "t2")],
  ];
  const notified = [];
  try {
    const poller = startPostChangePoller({
      intervalMs: 5_000,
      read: async () => reads.shift() ?? [snapshot("o1", "w1", 2, "t2")],
      notify: (key) => notified.push(key),
    });
    try {
      await flush();
      assert.deepEqual(notified, [], "the baseline read notifies nobody");

      mock.timers.tick(5_000);
      await flush();
      assert.deepEqual(notified, [], "an identical read notifies nobody");

      mock.timers.tick(5_000);
      await flush();
      assert.deepEqual(notified.sort(), ["o1", "w1"]);
    } finally {
      poller.stop();
    }
  } finally {
    mock.timers.reset();
  }
});

test("a failed read keeps the last good snapshot as the comparison", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  let call = 0;
  const notified = [];
  warnings.length = 0;
  try {
    const poller = startPostChangePoller({
      intervalMs: 5_000,
      read: async () => {
        call += 1;
        if (call === 2) throw new Error("pool exhausted");
        return [snapshot("o1", "w1", 1, call === 1 ? "t1" : "t2")];
      },
      notify: (key) => notified.push(key),
    });
    try {
      await flush();
      assert.deepEqual(notified, []);
      // The change happened while the read was failing. If the failure had
      // reset the baseline, the next read would be treated as a baseline too
      // and the change would never reach the open stream.
      mock.timers.tick(5_000);
      await flush();
      assert.deepEqual(notified, []);
      assert.equal(warnings.length, 1);

      mock.timers.tick(5_000);
      await flush();
      assert.deepEqual(notified.sort(), ["o1", "w1"]);
    } finally {
      poller.stop();
    }
  } finally {
    mock.timers.reset();
  }
});

test("a read that is still running is not started again", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  let started = 0;
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  try {
    const poller = startPostChangePoller({
      intervalMs: 5_000,
      read: async () => {
        started += 1;
        await pending;
        return [snapshot("o1", "w1", 1, "t1")];
      },
      notify() {},
    });
    try {
      await flush();
      assert.equal(started, 1);

      mock.timers.tick(POST_CHANGE_POLL_INTERVAL_MS * 3);
      await flush();
      assert.equal(started, 1, "the slow read is not stacked behind itself");

      release();
      await flush();
      mock.timers.tick(POST_CHANGE_POLL_INTERVAL_MS);
      await flush();
      assert.equal(started, 2);
    } finally {
      poller.stop();
    }
  } finally {
    mock.timers.reset();
  }
});

test("a stopped poller reads no more", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  let started = 0;
  try {
    const poller = startPostChangePoller({
      intervalMs: 5_000,
      read: async () => {
        started += 1;
        return [snapshot("o1", "w1", 1, "t1")];
      },
      notify() {},
    });
    await flush();
    assert.equal(started, 1);

    poller.stop();
    mock.timers.tick(POST_CHANGE_POLL_INTERVAL_MS * 2);
    await flush();
    assert.equal(started, 1);
  } finally {
    mock.timers.reset();
  }
});

test("one poller serves every open stream and stops with the last of them", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  db.state.tables.posts = [
    postRow({ id: "a", updatedAt: new Date("2026-12-03T10:00:00.000Z") }),
  ];
  const notified = [];
  const unsubscribe = subscribeToPostChanges("workspace-1", () =>
    notified.push("workspace-1"),
  );
  const releaseFirst = retainPostChangePoller();
  const releaseSecond = retainPostChangePoller();
  const reads = () =>
    db.state.log.filter((entry) => entry.op === "select").length;
  db.state.log.length = 0;

  try {
    await flush();
    assert.equal(reads(), 1, "two streams share one baseline read");

    // A worker in another process finishes a publish.
    db.state.tables.posts[0].updatedAt = new Date("2026-12-03T10:05:00.000Z");
    mock.timers.tick(POST_CHANGE_POLL_INTERVAL_MS);
    await flush();
    assert.deepEqual(notified, ["workspace-1"]);

    // The first stream closing leaves the poller running for the second.
    releaseFirst();
    releaseFirst();
    mock.timers.tick(POST_CHANGE_POLL_INTERVAL_MS);
    await flush();
    assert.equal(reads(), 3);

    releaseSecond();
    const afterLastRelease = reads();
    mock.timers.tick(POST_CHANGE_POLL_INTERVAL_MS * 2);
    await flush();
    assert.equal(reads(), afterLastRelease, "no stream left, no polling");
  } finally {
    unsubscribe();
    releaseFirst();
    releaseSecond();
    mock.timers.reset();
  }
});

test("a stream that connects later starts from a fresh baseline", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  db.state.tables.posts = [
    postRow({ id: "a", updatedAt: new Date("2026-12-03T10:00:00.000Z") }),
  ];
  const notified = [];
  const unsubscribe = subscribeToPostChanges("workspace-1", () =>
    notified.push("workspace-1"),
  );
  const releaseFirst = retainPostChangePoller();
  await flush();
  releaseFirst();
  db.state.log.length = 0;

  try {
    // The post changed while nobody was listening.
    db.state.tables.posts[0].updatedAt = new Date("2026-12-03T10:05:00.000Z");
    const releaseSecond = retainPostChangePoller();
    try {
      await flush();
      mock.timers.tick(POST_CHANGE_POLL_INTERVAL_MS);
      await flush();
      assert.equal(
        db.state.log.filter((entry) => entry.op === "select").length,
        2,
      );
      assert.deepEqual(
        notified,
        [],
        "a new stream is not told to refetch for what it never saw",
      );
    } finally {
      releaseSecond();
    }
  } finally {
    unsubscribe();
    releaseFirst();
    mock.timers.reset();
  }
});

test("poller scopes queries to watched listener keys and baselines newly joined streams silently", async () => {
  mock.timers.enable({ apis: ["setInterval"] });
  assert.deepEqual(await readPostChangeSnapshots([]), []);

  let watched = ["workspace-1"];
  const seenWatched = [];
  const notified = [];
  const poller = startPostChangePoller({
    getWatchedKeys: () => watched,
    read: async (keys) => {
      seenWatched.push([...keys]);
      const rows = [
        snapshot("o1", "workspace-1", 1, "t1"),
        snapshot("o2", "workspace-2", 5, "t1"),
      ];
      return rows.filter(
        (r) => keys.includes(r.workspaceId) || keys.includes(r.ownerId),
      );
    },
    notify: (key) => notified.push(key),
  });

  try {
    await flush();
    assert.deepEqual(seenWatched, [["workspace-1"]]);
    assert.deepEqual(notified, []);

    // A second stream connects: it gets a silent baseline, not a false change.
    watched = ["workspace-1", "workspace-2"];
    mock.timers.tick(POST_CHANGE_POLL_INTERVAL_MS);
    await flush();
    assert.deepEqual(seenWatched[1], ["workspace-1", "workspace-2"]);
    assert.deepEqual(notified, []);

    // Closing workspace-2 drops it silently without spurious notifications.
    watched = ["workspace-1"];
    mock.timers.tick(POST_CHANGE_POLL_INTERVAL_MS);
    await flush();
    assert.deepEqual(seenWatched[2], ["workspace-1"]);
    assert.deepEqual(notified, []);
  } finally {
    poller.stop();
    mock.timers.reset();
  }
});
