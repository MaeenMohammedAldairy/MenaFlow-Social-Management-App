/**
 * Focused harness for the GROUP stage (`whatsapp-product-group.ts`).
 *
 * Unlike the worker test, this loads ONLY the resolver module, so the grouping
 * contract ("which messages are read together") is exercised directly: album
 * identity, accepted content associations, and conflict reporting. Nothing
 * here touches the network, storage, or the extractor.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { mock } from "node:test";

const drizzle = await import("drizzle-orm");
const {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  gt,
  gte,
  ne,
  notExists,
  or,
  sql,
  asc,
  desc,
} = drizzle;

const truePredicate = () => true;
const column = (name) => name;
const operators = {
  ...drizzle,
  eq: (field, value) => (row) => row[field] === value,
  and:
    (...predicates) =>
    (row) =>
      predicates.every((predicate) => !predicate || predicate(row)),
  or:
    (...predicates) =>
    (row) =>
      predicates.some((predicate) => predicate && predicate(row)),
  inArray: (field, values) => (row) => values.includes(row[field]),
  ne: (field, value) => (row) => row[field] !== value,
  lt: (field, value) => (row) => row[field] != null && row[field] < value,
  lte: (field, value) => (row) => row[field] != null && row[field] <= value,
  gt: (field, value) => (row) => row[field] != null && row[field] > value,
  gte: (field, value) => (row) => row[field] != null && row[field] >= value,
  isNotNull: () => truePredicate,
  isNull: (field) => (row) => row[field] == null,
  notExists: () => truePredicate,
  sql: () => truePredicate,
  asc: () => truePredicate,
  desc: () => truePredicate,
};
mock.module("drizzle-orm", { namedExports: operators });

const store = new Map();
const tableNames = [
  "menaWhatsAppGroupSelections",
  "menaWhatsAppGroups",
  "menaWhatsAppMessageMedia",
  "menaWhatsAppMessages",
  "menaProductExtractionEvents",
  "menaProductMatchCandidates",
  "productExtractionSources",
  "productExtractionSuggestions",
  "products",
  "whatsappProductExtractionJobs",
  "workspaces",
  "menaWhatsAppContentAssociations",
];
const table = (name) =>
  new Proxy(
    { __tableName: name },
    {
      get: (target, property) =>
        property === "__tableName"
          ? name
          : typeof property === "string"
            ? column(property)
            : Reflect.get(target, property),
    },
  );
const rowsFor = (name) => {
  if (!store.has(name)) store.set(name, []);
  return store.get(name);
};
const tables = Object.fromEntries(
  tableNames.map((name) => [name, table(name)]),
);

const inserts = [];
class Query {
  constructor(name = "") {
    this.name = name;
    this.predicate = truePredicate;
  }
  from(source) {
    this.name = source.__tableName;
    return this;
  }
  leftJoin() {
    return this;
  }
  where(predicate) {
    this.predicate = predicate;
    return this;
  }
  orderBy() {
    return this;
  }
  limit(count) {
    this.max = count;
    return this;
  }
  for() {
    return this;
  }
  then(resolve, reject) {
    const rows = rowsFor(this.name).filter((row) => this.predicate(row));
    return Promise.resolve(this.max ? rows.slice(0, this.max) : rows).then(
      resolve,
      reject,
    );
  }
}
const db = {
  select: () => new Query(),
  update: (source) => ({
    set: (changes) => ({
      where: (predicate) => {
        const touched = [];
        for (const row of rowsFor(source.__tableName)) {
          if (predicate(row)) {
            Object.assign(row, changes);
            touched.push({ ...row });
          }
        }
        const result = Promise.resolve(touched);
        result.returning = () => Promise.resolve(touched);
        return result;
      },
    }),
  }),
  transaction: (fn) => fn(db),
  execute: () => Promise.resolve(),
};
mock.module("@workspace/db", {
  namedExports: { db, ...tables },
});

const { resolveProductGroup, resolveProductGroups } = await import(
  "./whatsapp-product-group.ts"
);

const workspaceId = "ws-1";
const scope = { workspaceId, instanceName: "inst", groupId: "group-1" };

function seedMessage(overrides) {
  rowsFor("menaWhatsAppMessages").push({
    id: overrides.id,
    workspaceId,
    instanceName: "inst",
    groupId: "group-1",
    groupJid: "jid@g.us",
    mediaGroupId: null,
    mediaGroupSource: null,
    ...overrides,
  });
}
function seedAssociation(left, right, decision, contentBundleId) {
  rowsFor("menaWhatsAppContentAssociations").push({
    leftMessageId: left,
    rightMessageId: right,
    decision,
    contentBundleId,
    workspaceId,
    instanceName: "inst",
    groupId: "group-1",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  });
}
function reset() {
  store.clear();
}

test("unknown message resolves to null", async () => {
  reset();
  assert.equal(await resolveProductGroup(workspaceId, "ghost"), null);
});

test("message without a group resolves to itself only", async () => {
  reset();
  seedMessage({ id: "solo", groupId: null });
  const resolved = await resolveProductGroup(workspaceId, "solo");
  assert.deepEqual(resolved?.memberIds, ["solo"]);
  assert.equal(resolved?.bundleId, null);
  assert.equal(resolved?.conflict, false);
});

test("standalone message with no stored links resolves to itself only", async () => {
  reset();
  seedMessage({ id: "lone" });
  const resolved = await resolveProductGroup(workspaceId, "lone");
  assert.deepEqual(resolved?.memberIds, ["lone"]);
  assert.equal(resolved?.bundleId, null);
  assert.equal(resolved?.conflict, false);
});

test("confirmed provider album groups all siblings without any association rows", async () => {
  reset();
  seedMessage({
    id: "img-1",
    mediaGroupId: "album-1",
    mediaGroupSource: "protocol_association",
  });
  seedMessage({
    id: "img-2",
    mediaGroupId: "album-1",
    mediaGroupSource: "provider_album_container",
  });
  seedMessage({
    id: "img-3",
    mediaGroupId: "album-1",
    mediaGroupSource: "protocol_association",
  });
  seedMessage({ id: "other" });
  const resolved = await resolveProductGroup(workspaceId, "img-1");
  assert.deepEqual([...(resolved?.memberIds ?? [])].sort(), [
    "img-1",
    "img-2",
    "img-3",
  ]);
  assert.equal(resolved?.bundleId, null);
  assert.equal(resolved?.conflict, false);
});

test("unconfirmed album metadata is ignored for grouping", async () => {
  reset();
  seedMessage({
    id: "img-1",
    mediaGroupId: "album-1",
    mediaGroupSource: "provider_hint",
  });
  seedMessage({
    id: "img-2",
    mediaGroupId: "album-1",
    mediaGroupSource: "protocol_association",
  });
  const resolved = await resolveProductGroup(workspaceId, "img-1");
  assert.deepEqual(resolved?.memberIds, ["img-1"]);
});

test("merchant-accepted association beats a standalone message", async () => {
  reset();
  seedMessage({ id: "name" });
  seedMessage({ id: "price" });
  seedAssociation("name", "price", "accepted", "bundle-1");
  const resolved = await resolveProductGroup(workspaceId, "name");
  assert.deepEqual([...(resolved?.memberIds ?? [])].sort(), ["name", "price"]);
  assert.equal(resolved?.bundleId, "bundle-1");
  assert.equal(resolved?.conflict, false);
});

test("rejected associations never form a group", async () => {
  reset();
  seedMessage({ id: "name" });
  seedMessage({ id: "price" });
  seedAssociation("name", "price", "rejected", "bundle-1");
  const resolved = await resolveProductGroup(workspaceId, "name");
  assert.deepEqual(resolved?.memberIds, ["name"]);
  assert.equal(resolved?.conflict, false);
});

test("album sibling accepted into another bundle reports a conflict instead of guessing", async () => {
  reset();
  // P1 is itself accepted into bundle-B; P2 shares the confirmed album but is accepted into bundle-C.
  seedMessage({ id: "caption-1", mediaGroupId: null });
  seedMessage({
    id: "photo-1",
    mediaGroupId: "album-1",
    mediaGroupSource: "protocol_association",
  });
  seedMessage({ id: "caption-2", mediaGroupId: null });
  seedMessage({
    id: "photo-2",
    mediaGroupId: "album-1",
    mediaGroupSource: "protocol_association",
  });
  seedAssociation("photo-1", "caption-1", "accepted", "bundle-b");
  seedAssociation("photo-2", "caption-2", "accepted", "bundle-c");
  const resolved = await resolveProductGroup(workspaceId, "photo-1");
  assert.equal(resolved?.conflict, true);
  assert.equal(resolved?.bundleId, "bundle-b");
  assert.deepEqual(resolved?.memberIds, ["photo-1"]);
});

test("album siblings unified under the same bundle id resolve cleanly without conflict", async () => {
  reset();
  seedMessage({ id: "caption-1", mediaGroupId: null });
  seedMessage({
    id: "container",
    mediaGroupId: "album-1",
    mediaGroupSource: "protocol_association",
  });
  seedMessage({
    id: "photo-1",
    mediaGroupId: "album-1",
    mediaGroupSource: "protocol_association",
  });
  seedMessage({
    id: "photo-2",
    mediaGroupId: "album-1",
    mediaGroupSource: "protocol_association",
  });
  seedMessage({
    id: "photo-3",
    mediaGroupId: "album-1",
    mediaGroupSource: "protocol_association",
  });
  seedAssociation("container", "photo-2", "accepted", "bundle-unified");
  seedAssociation("caption-1", "photo-1", "accepted", "bundle-unified");
  const resolved = await resolveProductGroup(workspaceId, "caption-1");
  assert.equal(resolved?.conflict, false);
  assert.equal(resolved?.bundleId, "bundle-unified");
  assert.deepEqual([...(resolved?.memberIds ?? [])].sort(), [
    "caption-1",
    "container",
    "photo-1",
    "photo-2",
    "photo-3",
  ]);
});

test("deleted album and bundle members are excluded from memberIds while preserving deletedMemberIds and bridging", async () => {
  reset();
  seedMessage({
    id: "img-1",
    mediaGroupId: "album-del",
    mediaGroupSource: "protocol_association",
    messageStatus: "received",
  });
  seedMessage({
    id: "img-2",
    mediaGroupId: "album-del",
    mediaGroupSource: "protocol_association",
    messageStatus: "deleted",
  });
  const albumOnly = await resolveProductGroup(workspaceId, "img-1");
  assert.deepEqual(albumOnly?.memberIds, ["img-1"]);
  assert.deepEqual(albumOnly?.deletedMemberIds, ["img-2"]);

  seedMessage({ id: "cap", messageStatus: "received" });
  seedAssociation("cap", "img-2", "accepted", "bundle-del");
  const bridged = await resolveProductGroup(workspaceId, "cap");
  assert.equal(bridged?.bundleId, "bundle-del");
  assert.deepEqual(bridged?.memberIds, ["cap", "img-1"]);
  assert.deepEqual(bridged?.deletedMemberIds, ["img-2"]);
});

test("resolveProductGroups matches resolveProductGroup in a bounded batch of queries", async () => {
  reset();
  seedMessage({ id: "solo-no-group", groupId: null });
  seedMessage({ id: "lone-1" });
  seedMessage({
    id: "alb-a",
    mediaGroupId: "album-batch",
    mediaGroupSource: "protocol_association",
    messageStatus: "received",
  });
  seedMessage({
    id: "alb-b",
    mediaGroupId: "album-batch",
    mediaGroupSource: "protocol_association",
    messageStatus: "deleted",
  });
  seedMessage({ id: "cap-1", groupId: "group-2" });
  seedMessage({
    id: "photo-g2",
    groupId: "group-2",
    mediaGroupId: "album-g2",
    mediaGroupSource: "protocol_association",
    messageStatus: "received",
  });
  seedMessage({
    id: "photo-g2-b",
    groupId: "group-2",
    mediaGroupId: "album-g2",
    mediaGroupSource: "protocol_association",
    messageStatus: "received",
  });
  rowsFor("menaWhatsAppContentAssociations").push({
    leftMessageId: "cap-1",
    rightMessageId: "photo-g2",
    decision: "accepted",
    contentBundleId: "bundle-g2",
    workspaceId,
    instanceName: "inst",
    groupId: "group-2",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  });
  seedMessage({
    id: "inst-b-msg",
    instanceName: "inst-b",
    groupId: "group-1",
  });

  const ids = [
    "ghost",
    "solo-no-group",
    "lone-1",
    "alb-a",
    "cap-1",
    "inst-b-msg",
  ];
  const expected = new Map();
  for (const id of ids) {
    expected.set(id, await resolveProductGroup(workspaceId, id));
  }

  let selectCount = 0;
  const countingReader = {
    select: () => {
      selectCount += 1;
      return new Query();
    },
  };
  const batched = await resolveProductGroups(workspaceId, ids, countingReader);
  assert.ok(selectCount <= 6, `expected <= 6 queries, got ${selectCount}`);
  for (const id of ids) {
    assert.deepEqual(batched.get(id), expected.get(id), `mismatch for ${id}`);
  }
});
