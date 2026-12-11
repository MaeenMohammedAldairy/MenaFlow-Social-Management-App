import assert from "node:assert/strict";
import { mock, test } from "node:test";

const state = { publications: [], snapshots: [] };
const table = (name) =>
  new Proxy(
    { __table: name },
    {
      get(target, key) {
        if (key === "__table") return name;
        return { __table: name, __field: key };
      },
    },
  );
const publicationTable = table("mena_post_publications");
const snapshotsTable = table("mena_post_metric_snapshots");
const tableRows = (name) =>
  name === "mena_post_publications" ? state.publications : state.snapshots;
const transactionDb = {
  insert(target) {
    let values = [];
    let conflict = null;
    let ignore = false;
    const builder = {
      values(input) {
        values = Array.isArray(input) ? input : [input];
        return builder;
      },
      onConflictDoUpdate(options) {
        conflict = options;
        return builder;
      },
      onConflictDoNothing(options) {
        ignore = true;
        conflict = options;
        return builder;
      },
      async returning(projection) {
        const rows = tableRows(target.__table);
        const returned = [];
        for (const value of values) {
          const targetFields =
            conflict?.target?.map((column) => column.__field) ?? [];
          const existing =
            targetFields.length === 0
              ? null
              : rows.find((row) =>
                  targetFields.every((field) =>
                    row[field] instanceof Date && value[field] instanceof Date
                      ? row[field].getTime() === value[field].getTime()
                      : row[field] === value[field],
                  ),
                );
          if (existing && ignore) continue;
          if (existing && conflict && !ignore) {
            Object.assign(existing, conflict.set);
            returned.push(existing);
          } else {
            const inserted = { ...value };
            rows.push(inserted);
            returned.push(inserted);
          }
        }
        return returned.map((row) =>
          Object.fromEntries(
            Object.entries(projection).map(([key, column]) => [
              key,
              row[column.__field],
            ]),
          ),
        );
      },
    };
    return builder;
  },
  transaction: (operation) => operation(transactionDb),
};
const dbMock = mock.module("@workspace/db", {
  namedExports: {
    db: transactionDb,
    menaPostPublications: publicationTable,
    menaPostMetricSnapshots: snapshotsTable,
  },
});
const { persistPublicationMetricSnapshot } =
  await import("./post-analytics-snapshots.ts");
test.after(() => dbMock.restore());

test.beforeEach(() => {
  state.publications.length = 0;
  state.snapshots.length = 0;
});

const successfulOutcome = {
  ok: true,
  fields: {
    impressions: 99,
    nativeImpressions: 99,
    videoViews: null,
    reach: 80,
    likes: 8,
    comments: 2,
    shares: 1,
    saves: null,
    clicks: 5,
  },
};
const input = (overrides = {}) => ({
  workspaceId: "ws-a",
  postId: "post-a",
  channel: "facebook",
  accountId: "page-a",
  platformPostId: "external-a",
  publishResults: { facebook: { status: "published", postId: "external-a" } },
  outcome: successfulOutcome,
  collectedAt: new Date("2026-12-09T12:00:00.000Z"),
  ...overrides,
});

test("publication upsert and metric snapshot collection are idempotent per metric and time", async () => {
  const first = await persistPublicationMetricSnapshot(input());
  assert.equal(state.publications.length, 1);
  assert.equal(state.snapshots.length, 8);
  assert.equal(first.insertedMetricRows, 8);

  const repeated = await persistPublicationMetricSnapshot(input());
  assert.equal(repeated.publicationId, first.publicationId);
  assert.equal(repeated.insertedMetricRows, 0);
  assert.equal(state.publications.length, 1);
  assert.equal(state.snapshots.length, 8);

  await persistPublicationMetricSnapshot(
    input({ collectedAt: new Date("2026-12-09T15:00:00.000Z") }),
  );
  assert.equal(state.snapshots.length, 16);
});

test("different social accounts and platforms get distinct publication histories", async () => {
  const facebook = await persistPublicationMetricSnapshot(input());
  const secondPage = await persistPublicationMetricSnapshot(
    input({ accountId: "page-b", platformPostId: "external-b" }),
  );
  const instagram = await persistPublicationMetricSnapshot(
    input({
      channel: "instagram",
      accountId: "instagram-actor",
      platformPostId: "media-ig",
      publishResults: {
        instagram: { status: "published", postId: "media-ig" },
      },
    }),
  );
  assert.equal(state.publications.length, 3);
  assert.equal(
    new Set([
      facebook.publicationId,
      secondPage.publicationId,
      instagram.publicationId,
    ]).size,
    3,
  );
  assert.equal(
    state.publications.find((row) => row.id === instagram.publicationId)
      .accountId,
    "instagram-actor",
  );
});

test("the same account and external post can have isolated publication identities in separate workspaces", async () => {
  const first = await persistPublicationMetricSnapshot(input());
  const second = await persistPublicationMetricSnapshot(
    input({ workspaceId: "ws-b", postId: "post-b" }),
  );
  assert.notEqual(first.publicationId, second.publicationId);
  assert.equal(state.publications.length, 2);
  assert.equal(state.snapshots.length, 16);
  assert.deepEqual(
    state.publications.map((publication) => publication.workspaceId).sort(),
    ["ws-a", "ws-b"],
  );
});

test("a publish result without a date keeps the already known publish date", async () => {
  const withDate = input({
    publishResults: {
      facebook: {
        status: "published",
        postId: "external-a",
        publishedAt: "2026-12-01T10:00:00.000Z",
      },
    },
  });
  await persistPublicationMetricSnapshot(withDate);
  const known = state.publications[0].publishedAt;
  assert.ok(known instanceof Date);

  // Legacy publish_results have no publishedAt; the refresh must not erase the
  // date the migration backfilled from the publish_succeeded event.
  await persistPublicationMetricSnapshot(
    input({ collectedAt: new Date("2026-12-09T15:00:00.000Z") }),
  );
  assert.equal(state.publications[0].publishedAt.getTime(), known.getTime());
});

test("failed synchronization records failure state without overwriting success with zero", async () => {
  await persistPublicationMetricSnapshot(input());
  const failed = await persistPublicationMetricSnapshot(
    input({
      collectedAt: new Date("2026-12-09T15:00:00.000Z"),
      outcome: { ok: false, error: "expired token" },
    }),
  );
  assert.equal(state.publications[0].syncStatus, "failed");
  assert.equal(state.publications[0].syncError, "expired token");
  assert.equal(failed.insertedMetricRows, 8);
  assert.ok(
    state.snapshots
      .filter(
        (row) =>
          row.collectedAt.getTime() === Date.parse("2026-12-09T15:00:00.000Z"),
      )
      .every(
        (row) =>
          row.availability === "failed" ||
          row.availability === "unsupported" ||
          row.availability === "not_collected",
      ),
  );
  const availablePrevious = state.snapshots.find(
    (row) => row.metricName === "reach" && row.availability === "available",
  );
  assert.equal(availablePrevious.metricValue, 80);
});
