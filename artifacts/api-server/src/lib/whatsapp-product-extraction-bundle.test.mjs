/**
 * Isolated extraction-worker test. Nothing here imports the live database:
 * drizzle operators and @workspace/db are replaced with an in-memory store, so
 * the worker's bundle → suggestion behaviour is exercised, not merely inferred.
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
  lt,
  lte,
  ne,
  notExists,
  or,
  sql,
  asc,
  desc,
} = drizzle;

const truePredicate = () => true;
// A selected community and its child have different ids. Preserve the group
// side of column-to-column comparisons instead of comparing to the string "id".
const column = (table, name) =>
  table === "menaWhatsAppGroups"
    ? { groupField: name, toString: () => name }
    : name;
const groupValue = (row, field) => (row.joinedGroup ?? row)[field.groupField];
const operators = {
  ...drizzle,
  eq: (field, value) => (row) => {
    const left = field?.groupField ? groupValue(row, field) : row[field];
    const right = value?.groupField ? groupValue(row, value) : value;
    return left != null && left === right;
  },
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
  "menaWhatsAppImageFingerprints",
  "menaWhatsAppGroupSelections",
  "menaWhatsAppGroups",
  "menaWhatsAppMessageMedia",
  "menaWhatsAppMessages",
  "menaProductExtractionEvents",
  "menaProductMatchCandidates",
  "menaProductSuppliers",
  "menaProductSupplierGroupMemberships",
  "menaProductSupplierOffers",
  "menaWhatsAppSenders",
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
            ? column(name, property)
            : Reflect.get(target, property),
    },
  );
const tables = Object.fromEntries(
  tableNames.map((name) => [name, table(name)]),
);
const rowsFor = (name) => {
  if (!store.has(name)) store.set(name, []);
  return store.get(name);
};

class Query {
  constructor(name) {
    this.name = name;
    this.predicate = truePredicate;
  }
  from(source) {
    this.name = source.__tableName;
    return this;
  }
  innerJoin(source, predicate) {
    assert.equal(source.__tableName, "menaWhatsAppGroups");
    this.join = (row) =>
      rowsFor(source.__tableName).some((joinedGroup) =>
        predicate({ ...row, joinedGroup }),
      );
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
    const rows = rowsFor(this.name).filter(
      (row) => (!this.join || this.join(row)) && this.predicate(row),
    );
    return Promise.resolve(this.max ? rows.slice(0, this.max) : rows).then(
      resolve,
      reject,
    );
  }
}
const db = {
  select: () => new Query(""),
  insert: (source) => ({
    values: (values) => {
      let inserted = false;
      let written = [];
      const write = () => {
        if (inserted) return;
        inserted = true;
        if (
          source.__tableName === "whatsappProductExtractionJobs" &&
          globalThis.__jobInsertConflict
        )
          return;
        const now = new Date();
        for (const value of Array.isArray(values) ? values : [values]) {
          const row = {
            createdAt: now,
            updatedAt: now,
            ...(source.__tableName === "whatsappProductExtractionJobs"
              ? { requestGeneration: 0, claimToken: null }
              : {}),
            ...value,
          };
          rowsFor(source.__tableName).push(row);
          written.push(row);
        }
      };
      const builder = {
        onConflictDoNothing() {
          write();
          return builder;
        },
        returning() {
          write();
          return Promise.resolve(written);
        },
        then(resolve, reject) {
          write();
          return Promise.resolve([]).then(resolve, reject);
        },
      };
      return builder;
    },
  }),
  update: (source) => ({
    set: (changes) => ({
      where: (predicate) => {
        const apply = () => {
          if (
            source.__tableName === "whatsappProductExtractionJobs" &&
            globalThis.__beforeJobUpdate
          ) {
            const hook = globalThis.__beforeJobUpdate;
            globalThis.__beforeJobUpdate = null;
            hook();
          }
          const touched = [];
          for (const row of rowsFor(source.__tableName)) {
            if (predicate(row)) {
              Object.assign(row, changes);
              touched.push({ ...row });
            }
          }
          return touched;
        };
        const touched = apply();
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
mock.module("./whatsapp-extraction-quota-recovery.ts", {
  namedExports: {
    hasActiveExtractionQuotaPause: async () => false,
    recoverStaleExtractionQuotaPauses: async () => {},
  },
});

const extraction = await import("./product-extraction.ts");
const { emptyProductFacts } = await import("./product-facts.ts");
mock.module("./product-extraction.ts", {
  namedExports: {
    ...extraction,
    // The extractor's contract after the simplification: ONE reading of the
    // whole group. One candidate carrying every message of the group, the facts
    // with their quotes, the prompt version, and the raw response to persist.
    extractWhatsAppProductCandidates: async (_workspaceId, sources) => {
      if (globalThis.__onAlbumExtraction)
        await globalThis.__onAlbumExtraction();
      if (globalThis.__rejectExtraction) {
        // The shape the real extractor throws: the classification in `message`,
        // the refused answers beside it.
        throw Object.assign(new Error("PRODUCT_EXTRACTION_INVALID_RESPONSE"), {
          rejectedResponses: ['{"products": tru}', "ليس JSON"],
        });
      }
      const candidate = (group, name) => ({
        classification: "product",
        sourceMessageIds: group.map((source) => source.id),
        data: {
          name,
          description: "ساعة يد",
          price: "25000",
          currency: "SAR",
          availability: "in_stock",
          sku: null,
          aliases: [],
          priceStatus: "confirmed",
          rawPriceText: "25,000 ريال",
        },
        evidence: { name, price: "25,000 ريال", currency: "ريال" },
        facts: {
          ...emptyProductFacts(),
          features: [
            {
              value: "مقاومة للماء",
              sourceId: group[0].id,
              quote: name,
              start: 0,
              end: name.length,
              verified: true,
            },
          ],
        },
        confidence: { name: 0.95, price: 0.9, currency: 0.9 },
        complete: true,
      });
      // A group may answer with more than one product (the three-photo album
      // that is genuinely three offers), and then each item has to be linked to
      // its own predecessor rather than to one shared row.
      const candidates = globalThis.__twoCandidates
        ? [
            candidate(sources.slice(0, 2), "ساعة NAVIFORCE"),
            candidate(sources.slice(2), "ساعة كاسيو"),
          ]
        : [candidate(sources, "ساعة NAVIFORCE")];
      return {
        model: "test-model",
        promptVersion: "v3",
        rawResponse: JSON.stringify({ candidates: [{ ok: true }] }),
        candidates,
        nonProductMessageIds: [],
      };
    },
  },
});
mock.module("./product-intake-service.ts", {
  namedExports: { recordExtractionEvent: async () => {} },
});
mock.module("./whatsapp-media-reset.ts", {
  namedExports: { resetFailedWhatsAppMedia: async () => 0 },
});
mock.module("./product-vision-extraction.ts", {
  namedExports: {
    visionProductExtractionEnabled: () => {
      globalThis.__onVisionCheck?.();
      return false;
    },
    extractProductCandidatesFromImages: async () => null,
    prepareVisionImage: async () => null,
    readStoredVisionMedia: async () => null,
    MAX_VISION_SOURCE_BYTES: 12 * 1024 * 1024,
    prepareStoredVisionEntry: async () => null,
    selectVisionMedia: () => [],
    selectVisionMediaEntries: () => [],
    VISION_READ_FAILED_EVENT: "EXTRACTION_VISION_READ_FAILED",
    totalVisionReadFailure: (input) =>
      input.stored > 0 && input.used === 0 && input.readFailures > 0
        ? {
            kind: "UNKNOWN",
            reason: String(input.firstReadFailureReason ?? "").slice(0, 160),
          }
        : null,
  },
});
mock.module("./logger.ts", {
  namedExports: {
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  },
});

const {
  processProductExtractionJob,
  requeueWhatsAppProductMessage,
  requeueWhatsAppProductBundle,
  whatsappProductBundleMemberIds,
  releaseJobsWaitingOnTerminalMedia,
} = await import("./whatsapp-product-extraction.ts");
const { reopenWhatsAppProductExtractionGroup } =
  await import("./whatsapp-product-group-reopen.ts");
const {
  autoAcceptWhatsAppSuggestions,
  decideWhatsAppContentAssociation,
  whatsappProductBundleId,
} = await import("./whatsapp-content-associations.ts");
const { whatsappProductExtractionGroupKey } =
  await import("./whatsapp-content-association-logic.ts");

function seedLateBundle() {
  seed();
  const oldId = "old-single-source";
  rowsFor("productExtractionSuggestions").push({
    id: oldId,
    ownerId: "owner",
    workspaceId,
    sourceKey: extraction.productExtractionSourceKey(["name"]),
    version: 1,
    // The default `ALTER TABLE … ADD COLUMN item_index … DEFAULT 1` gives every
    // pre-existing row, so a legacy suggestion is item 1 of its group.
    itemIndex: 1,
    status: "review",
    productId: null,
  });
  rowsFor("productExtractionSources").push({
    workspaceId,
    suggestionId: oldId,
    messageId: "name",
    itemIndex: 1,
  });
  job().status = "complete";
  job().rulesetVersion = "v1";
}

const workspaceId = "workspace-a";
const ids = ["name", "price", "color", "image"];
const bundleId = "bundle-test";

function seed() {
  for (const rows of store.values()) rows.length = 0;
  rowsFor("workspaces").push({ id: workspaceId, country: "SA" });
  rowsFor("menaWhatsAppGroups").push({
    id: "group-a",
    workspaceId,
    instanceName: "instance-a",
    name: "مجموعة المنتجات",
    parentGroupId: null,
  });
  rowsFor("menaWhatsAppGroupSelections").push({
    id: "selection-1",
    workspaceId,
    instanceName: "instance-a",
    groupId: "group-a",
    selected: true,
  });
  // Messages "just arrived": the settle-window rules (B5) age offers against
  // the real clock, so a fixture timeline must be fresh to mean live traffic.
  const base = Date.now() - 30_000;
  const texts = {
    name: "ساعة NAVIFORCE",
    price: "السعر 25,000 ريال",
    color: "متوفرة باللون الأسود والفضي",
    image: null,
  };
  rowsFor("menaWhatsAppMessages").push(
    ...ids.map((id, index) => ({
      id,
      ownerId: "owner",
      workspaceId,
      instanceName: "instance-a",
      groupId: "group-a",
      groupJid: "120363012345678901@g.us",
      remoteMessageId: `remote-${id}`,
      senderId: "sender-a",
      fromMe: false,
      messageType: "conversation",
      textBody: texts[id],
      caption: null,
      mediaAvailable: false,
      mediaDownloadStatus: "not_required",
      messageStatus: "received",
      messageTimestamp: new Date(base + index * 1000),
      createdAt: new Date(base + index * 1000),
      replyToRemoteId: null,
      mediaGroupId: null,
      mediaGroupSource: null,
    })),
  );
  for (const [index, id] of ids.entries()) {
    if (id === "name") continue;
    rowsFor("menaWhatsAppContentAssociations").push({
      id: `edge-${id}`,
      workspaceId,
      instanceName: "instance-a",
      groupId: "group-a",
      leftMessageId: "name",
      rightMessageId: id,
      decision: "accepted",
      contentBundleId: bundleId,
      createdAt: new Date(base + index * 1000),
    });
  }
  rowsFor("whatsappProductExtractionJobs").push({
    id: "job-1",
    ownerId: "owner",
    workspaceId,
    messageId: "name",
    status: "pending",
    stage: "received",
    attempts: 1,
    requestGeneration: 0,
    rulesetVersion: "v1",
    idempotencyKey: null,
    nextRunAt: new Date(base - 1000),
    createdAt: new Date(base - 1000),
    updatedAt: new Date(base - 1000),
  });
}

const job = () => rowsFor("whatsappProductExtractionJobs")[0];
const suggestions = () => rowsFor("productExtractionSuggestions");
const sources = () => rowsFor("productExtractionSources");

function seedMixedSourceAlbum() {
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  const messages = rowsFor("menaWhatsAppMessages");
  for (const row of messages) {
    if (row.id === "name" || row.id === "price") {
      row.mediaGroupId = "shared-album";
      row.mediaGroupSource =
        row.id === "name" ? "provider_album_container" : "protocol_association";
    } else {
      // An unverified marker with the same id must not enter the album.
      row.mediaGroupId = "shared-album";
      row.mediaGroupSource = null;
      row.textBody = null;
    }
  }
  job().messageId = "name";
}

function albumKey(source) {
  return whatsappProductExtractionGroupKey(
    {
      workspaceId,
      instanceName: "instance-a",
      groupId: "group-a",
    },
    { mediaGroupId: `shared-album:${source}`, messageId: "name" },
  );
}

function addAlbumHistory(source, id) {
  rowsFor("productExtractionSuggestions").push({
    id,
    ownerId: "owner",
    workspaceId,
    groupKey: albumKey(source),
    sourceKey: extraction.productExtractionSourceKey(["name"]),
    version: 1,
    itemIndex: 1,
    status: "review",
    productId: null,
    rulesetVersion: "v1",
    classification: "product",
    extractionInputHash: null,
  });
  rowsFor("productExtractionSources").push({
    workspaceId,
    suggestionId: id,
    messageId: "name",
    itemIndex: 1,
  });
}

test("mixed confirmed sources form one scoped album and a replay does not duplicate it", async () => {
  seedMixedSourceAlbum();
  const other = {
    ...rowsFor("menaWhatsAppMessages")[1],
    id: "other-workspace",
    workspaceId: "workspace-b",
  };
  rowsFor("menaWhatsAppMessages").push(other);
  const members = await whatsappProductBundleMemberIds(workspaceId, "name");
  assert.deepEqual(members.memberIds.sort(), ["name", "price"]);
  assert.deepEqual(
    (
      await whatsappProductBundleMemberIds(workspaceId, "price")
    ).memberIds.sort(),
    ["name", "price"],
  );
  await processProductExtractionJob(job());
  assert.equal(suggestions().length, 1);
  assert.deepEqual(
    sources()
      .map((row) => row.messageId)
      .sort(),
    ["name", "price"],
  );
  assert.equal(suggestions()[0].groupKey, albumKey("protocol_association"));
  job().messageId = "price";
  job().status = "pending";
  await processProductExtractionJob(job());
  assert.equal(suggestions().length, 1);
});

test("a prior container-key history is reused when the album gains protocol members", async () => {
  seedMixedSourceAlbum();
  addAlbumHistory("provider_album_container", "old-container");
  await processProductExtractionJob(job());
  assert.equal(suggestions().length, 2);
  const old = suggestions().find((row) => row.id === "old-container");
  const latest = suggestions().find((row) => row.id !== old.id);
  assert.equal(old.status, "superseded");
  assert.equal(latest.groupKey, albumKey("provider_album_container"));
  assert.equal(latest.previousSuggestionId, old.id);
  assert.equal(latest.version, 2);
  assert.deepEqual(
    sources()
      .filter((row) => row.suggestionId === latest.id)
      .map((row) => row.messageId)
      .sort(),
    ["name", "price"],
  );
});

test("two historical album keys are left unchanged and queued for review", async () => {
  seedMixedSourceAlbum();
  addAlbumHistory("provider_album_container", "old-container");
  addAlbumHistory("protocol_association", "old-protocol");
  await processProductExtractionJob(job());
  assert.equal(job().status, "waiting_association");
  assert.equal(job().lastError, "WHATSAPP_ALBUM_HISTORY_CONFLICT");
  assert.equal(suggestions().length, 2);
  assert.ok(suggestions().every((row) => row.status === "review"));
});

test("album key is rechecked under the write lock if a legacy worker wins the race", async () => {
  seedMixedSourceAlbum();
  globalThis.__onAlbumExtraction = () =>
    addAlbumHistory("provider_album_container", "race-container");
  try {
    await processProductExtractionJob(job());
  } finally {
    delete globalThis.__onAlbumExtraction;
  }
  assert.equal(job().status, "waiting_association");
  assert.equal(job().lastError, "WHATSAPP_ALBUM_HISTORY_CONFLICT");
  assert.equal(suggestions().length, 1);
  assert.equal(suggestions()[0].status, "review");
  job().status = "pending";
  await processProductExtractionJob(job());
  assert.equal(suggestions().length, 2);
  assert.equal(
    suggestions().find((row) => row.id !== "race-container").groupKey,
    albumKey("provider_album_container"),
  );
});

test("album key lookup ignores another workspace's history", async () => {
  seedMixedSourceAlbum();
  addAlbumHistory("provider_album_container", "other-history");
  suggestions()[0].workspaceId = "workspace-b";
  sources()[0].workspaceId = "workspace-b";
  await processProductExtractionJob(job());
  const current = suggestions().find((row) => row.workspaceId === workspaceId);
  assert.equal(current.groupKey, albumKey("protocol_association"));
  assert.equal(
    suggestions().find((row) => row.id === "other-history").status,
    "review",
  );
});

function seedAcceptedAlbum() {
  seed();
  const associations = rowsFor("menaWhatsAppContentAssociations");
  associations.splice(1); // Only the caption and first album member were accepted.
  for (const row of rowsFor("menaWhatsAppMessages")) {
    if (row.id === "price" || row.id === "color" || row.id === "image") {
      row.mediaGroupId = "accepted-album";
      row.mediaGroupSource =
        row.id === "price"
          ? "provider_album_container"
          : row.id === "color"
            ? "protocol_association"
            : null;
    }
  }
}

test("an accepted caption bundle includes confirmed album siblings from either job", async () => {
  seedAcceptedAlbum();
  for (const id of ["name", "price", "color"]) {
    const group = await whatsappProductBundleMemberIds(workspaceId, id);
    assert.equal(group.conflict, false);
    assert.equal(group.bundleId, bundleId);
    assert.deepEqual(group.memberIds.sort(), ["color", "name", "price"]);
  }
  await processProductExtractionJob(job());
  assert.equal(suggestions().length, 1);
  assert.deepEqual(
    sources()
      .map((row) => row.messageId)
      .sort(),
    ["color", "name", "price"],
  );
  job().messageId = "color";
  job().status = "pending";
  await processProductExtractionJob(job());
  assert.equal(suggestions().length, 1);
});

test("accepted album expansion stays inside its workspace and group", async () => {
  seedAcceptedAlbum();
  const template = rowsFor("menaWhatsAppMessages").find(
    (row) => row.id === "color",
  );
  rowsFor("menaWhatsAppMessages").push(
    { ...template, id: "foreign-workspace", workspaceId: "workspace-b" },
    {
      ...template,
      id: "foreign-group",
      groupId: "group-b",
      groupJid: "other@g.us",
    },
  );
  const group = await whatsappProductBundleMemberIds(workspaceId, "name");
  assert.equal(group.conflict, false);
  assert.deepEqual(group.memberIds.sort(), ["color", "name", "price"]);
});

test("a rejected album sibling blocks extraction instead of silently joining a bundle", async () => {
  seedAcceptedAlbum();
  rowsFor("menaWhatsAppContentAssociations").push({
    id: "rejected-album-sibling",
    workspaceId,
    instanceName: "instance-a",
    groupId: "group-a",
    leftMessageId: "color",
    rightMessageId: "name",
    decision: "rejected",
    contentBundleId: null,
    createdAt: new Date(),
  });
  for (const id of ["name", "color"]) {
    assert.equal(
      (await whatsappProductBundleMemberIds(workspaceId, id)).conflict,
      true,
    );
  }
  await processProductExtractionJob(job());
  assert.equal(job().status, "waiting_association");
  assert.equal(job().lastError, "WHATSAPP_CONTENT_ASSOCIATION_ALBUM_CONFLICT");
  assert.equal(suggestions().length, 0);
});

test("competing accepted bundles in one album block extraction", async () => {
  seedAcceptedAlbum();
  rowsFor("menaWhatsAppContentAssociations").push({
    id: "other-bundle",
    workspaceId,
    instanceName: "instance-a",
    groupId: "group-a",
    leftMessageId: "color",
    rightMessageId: "image",
    decision: "accepted",
    contentBundleId: "bundle-other",
    createdAt: new Date(),
  });
  for (const id of ["name", "price", "color"]) {
    assert.equal(
      (await whatsappProductBundleMemberIds(workspaceId, id)).conflict,
      true,
    );
  }
  await processProductExtractionJob(job());
  assert.equal(job().status, "waiting_association");
  assert.equal(suggestions().length, 0);
});

test("complete merchant-authored WhatsApp extraction remains a review suggestion", async () => {
  seed();
  for (const message of rowsFor("menaWhatsAppMessages")) message.fromMe = true;
  await processProductExtractionJob(job());
  assert.equal(suggestions().length, 1);
  assert.equal(suggestions()[0].senderRole, "merchant");
  assert.equal(suggestions()[0].classification, "product");
  assert.equal(suggestions()[0].status, "review");
  assert.equal(suggestions()[0].productId, null);
  assert.equal(rowsFor("products").length, 0);
  assert.equal(job().status, "complete");
});

test("worker persists one four-source suggestion for a confirmed bundle", async () => {
  seed();
  await processProductExtractionJob(job());
  assert.equal(suggestions().length, 1);
  assert.equal(sources().length, 4);
  assert.deepEqual(
    sources()
      .map((row) => row.messageId)
      .sort(),
    [...ids].sort(),
  );
  assert.equal(suggestions()[0].version, 1);
  assert.equal(
    suggestions()[0].sourceKey,
    extraction.productExtractionSourceKey(ids),
  );
  assert.equal(suggestions()[0].status, "review");
  assert.equal(job().status, "complete");
  assert.equal(rowsFor("products").length, 0);
  // What the run read, and from which prompt: the review screen shows the media
  // state and the reason codes instead of guessing.
  const row = suggestions()[0];
  assert.equal(row.promptVersion, "v3");
  assert.equal(row.itemIndex, 1);
  assert.equal(row.mediaState, "not_applicable");
  assert.equal(row.extractedData.features.length, 1);
  assert.equal(row.extractedData.fact_counts.features, 1);
  assert.deepEqual(
    [...row.extractedData.analyzed_message_ids].sort(),
    [...ids].sort(),
  );
  // The key names what was read as one offer: an accepted bundle, an album, or
  // the single message when neither exists.
  assert.ok(
    row.groupKey && /^(bundle|album|message):[0-9a-f]{32}$/.test(row.groupKey),
  );
  assert.ok(row.groupKey.startsWith("bundle:"));
  assert.equal(job().reasonCode, "RECORDED");
  // The same save resolves a workspace supplier from the primary sender,
  // records its group membership and observed offer, and stores the explicit
  // unmatched match row when the catalog has no candidate yet.
  assert.equal(rowsFor("menaProductSuppliers").length, 1);
  assert.equal(row.supplierId, rowsFor("menaProductSuppliers")[0].id);
  assert.equal(rowsFor("menaProductSupplierGroupMemberships").length, 1);
  assert.equal(rowsFor("menaProductSupplierOffers").length, 1);
  assert.equal(rowsFor("menaProductSupplierOffers")[0].suggestionId, row.id);
  assert.equal(
    rowsFor("menaProductSupplierOffers")[0].supplierId,
    row.supplierId,
  );
  assert.deepEqual(
    rowsFor("menaProductMatchCandidates").map(
      (candidate) => candidate.productId,
    ),
    ["unmatched"],
  );
});

test("worker replay of the same job creates no second suggestion", async () => {
  seed();
  await processProductExtractionJob(job());
  await processProductExtractionJob(job());
  assert.equal(suggestions().length, 1);
  assert.equal(sources().length, 4);
});

test("reprocessing a bundle keeps the old suggestion and links a new version", async () => {
  seed();
  await processProductExtractionJob(job());
  const firstId = suggestions()[0].id;
  job().rulesetVersion = "v2";
  job().status = "pending";
  await processProductExtractionJob(job());
  assert.equal(suggestions().length, 2);
  assert.equal(
    suggestions().find((row) => row.id === firstId).status,
    "superseded",
  );
  const latest = suggestions().find((row) => row.id !== firstId);
  assert.equal(latest.version, 2);
  assert.equal(latest.previousSuggestionId, firstId);
  // The chain belongs to the group, not to the message that happened to be
  // first: a re-run of the same group lands on the same key.
  assert.equal(
    latest.groupKey,
    suggestions().find((r) => r.id === firstId).groupKey,
  );
  assert.equal(latest.sourceKey, extraction.productExtractionSourceKey(ids));
  assert.equal(
    sources().filter((row) => row.suggestionId === latest.id).length,
    4,
  );
  await processProductExtractionJob(job());
  assert.equal(suggestions().length, 2);
});

test("a suggestion that already created a product is never silently merged", async () => {
  seed();
  await processProductExtractionJob(job());
  suggestions()[0].status = "draft_created";
  suggestions()[0].productId = "existing-product";
  const firstId = suggestions()[0].id;
  rowsFor("products").push({
    id: "existing-product",
    workspaceId,
    name: "ساعة NAVIFORCE",
    normalizedName: "ساعه naviforce",
    sku: "MF-TEST",
    aliases: [],
  });
  job().rulesetVersion = "v2";
  job().status = "pending";
  await processProductExtractionJob(job());
  // No second catalog row, and the accepted suggestion keeps the link it has:
  // a draft the merchant published is not ours to re-cut from behind.
  assert.equal(rowsFor("products").length, 1);
  const latest = suggestions().reduce((best, row) =>
    row.version > best.version ? row : best,
  );
  assert.equal(latest.version, 2);
  assert.equal(latest.previousSuggestionId, firstId);
  assert.equal(latest.productId, null);
  assert.ok(["review", "possible_duplicate"].includes(latest.status));
  const accepted = suggestions().find((row) => row.id === firstId);
  assert.equal(accepted.status, "draft_created");
  assert.equal(accepted.productId, "existing-product");
});

test("media completion preserves association waits for the message and its siblings", async () => {
  seed();
  Object.assign(job(), {
    status: "waiting_association",
    lastError: "WHATSAPP_CONTENT_ASSOCIATION_REQUIRES_REVIEW",
  });
  rowsFor("whatsappProductExtractionJobs").push({
    ...job(),
    id: "sibling-job",
    messageId: "image",
    status: "waiting_media",
    lastError: "WHATSAPP_MEDIA_PENDING",
  });
  await requeueWhatsAppProductBundle(workspaceId, "name");
  assert.equal(job().status, "waiting_association");
  assert.equal(job().lastError, "WHATSAPP_CONTENT_ASSOCIATION_REQUIRES_REVIEW");
  assert.equal(rowsFor("whatsappProductExtractionJobs")[1].status, "pending");

  Object.assign(job(), {
    status: "waiting_media",
    lastError: "WHATSAPP_MEDIA_PENDING",
  });
  Object.assign(rowsFor("whatsappProductExtractionJobs")[1], {
    status: "waiting_association",
    lastError: "WHATSAPP_BUNDLE_HISTORY_CONFLICT",
  });
  await requeueWhatsAppProductBundle(workspaceId, "name");
  assert.equal(job().status, "pending");
  assert.equal(
    rowsFor("whatsappProductExtractionJobs")[1].status,
    "waiting_association",
  );
  assert.equal(
    rowsFor("whatsappProductExtractionJobs")[1].lastError,
    "WHATSAPP_BUNDLE_HISTORY_CONFLICT",
  );
});

test("media completion cannot overwrite an association wait reached concurrently", async () => {
  seedLateBundle();
  rowsFor("menaWhatsAppGroupSelections")[0].productAutoExtract = true;
  Object.assign(job(), {
    status: "waiting_media",
    lastError: "WHATSAPP_MEDIA_PENDING",
  });
  globalThis.__beforeJobUpdate = () => {
    Object.assign(job(), {
      status: "waiting_association",
      lastError: "WHATSAPP_BUNDLE_HISTORY_CONFLICT",
    });
  };
  try {
    await requeueWhatsAppProductMessage(workspaceId, "name");
    assert.equal(job().status, "waiting_association");
    assert.equal(job().lastError, "WHATSAPP_BUNDLE_HISTORY_CONFLICT");
  } finally {
    globalThis.__beforeJobUpdate = null;
  }
});

test("a media or link wake-up does not reprocess a settled suggestion in manual mode", async () => {
  seedLateBundle();
  const before = { ...job() };
  await requeueWhatsAppProductMessage(workspaceId, "name");
  assert.equal(job().status, before.status);
  assert.equal(job().rulesetVersion, before.rulesetVersion);
  assert.equal(suggestions().length, 1);
});

test("a late accepted bundle reprocesses a single-source review suggestion in automatic mode", async () => {
  seedLateBundle();
  rowsFor("menaWhatsAppGroupSelections")[0].productAutoExtract = true;
  await requeueWhatsAppProductMessage(workspaceId, "name");
  assert.equal(job().rulesetVersion, "v2");
  assert.equal(job().status, "pending");
  await processProductExtractionJob(job());
  assert.equal(suggestions().length, 2);
  assert.equal(suggestions()[0].status, "superseded");
  const latest = suggestions()[1];
  assert.equal(latest.version, 2);
  assert.equal(latest.previousSuggestionId, "old-single-source");
  assert.equal(
    sources().filter((row) => row.suggestionId === latest.id).length,
    4,
  );
});

test("accepting a link in manual mode does not create jobs without an active request", async () => {
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  rowsFor("whatsappProductExtractionJobs").length = 0;
  await decideWhatsAppContentAssociation({
    workspaceId,
    decidedBy: "merchant",
    firstMessageId: "name",
    secondMessageId: "price",
    decision: "accepted",
  });
  assert.equal(rowsFor("menaWhatsAppContentAssociations").length, 1);
  assert.equal(rowsFor("whatsappProductExtractionJobs").length, 0);
});

test("accepting a link resumes an existing waiting request in manual mode", async () => {
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  job().status = "waiting_association";
  await decideWhatsAppContentAssociation({
    workspaceId,
    decidedBy: "merchant",
    firstMessageId: "name",
    secondMessageId: "price",
    decision: "accepted",
  });
  assert.equal(job().status, "pending");
  assert.equal(rowsFor("whatsappProductExtractionJobs").length, 2);
});

test("auto-accept follows explicit replies but leaves an unreferenced image for review", async () => {
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  const messages = rowsFor("menaWhatsAppMessages").map((row) => ({
    id: row.id,
    remoteMessageId: row.remoteMessageId,
    senderId: row.senderId,
    textBody: row.textBody,
    caption: row.caption,
    mediaAvailable: row.mediaAvailable,
    mediaGroupId: row.mediaGroupId,
    mediaGroupSource: row.mediaGroupSource,
    messageTimestamp: row.messageTimestamp.toISOString(),
    createdAt: row.createdAt.toISOString(),
    replyToRemoteId: row.replyToRemoteId,
    mediaCount: row.id === "image" ? 1 : 0,
    workspaceId,
    instanceName: row.instanceName,
    groupId: row.groupId,
    groupJid: row.groupJid,
  }));
  messages.find((row) => row.id === "price").replyToRemoteId = "remote-name";
  messages.find((row) => row.id === "color").replyToRemoteId = "remote-price";
  const input = {
    workspaceId,
    instanceName: "instance-a",
    groupId: "group-a",
    messages,
  };
  const first = await autoAcceptWhatsAppSuggestions(input);
  assert.equal(first.acceptedCount, 2);
  assert.deepEqual([...first.messageIds].sort(), ["color", "name", "price"]);
  const edges = rowsFor("menaWhatsAppContentAssociations");
  assert.equal(edges.length, 2);
  assert.ok(
    edges.every(
      (edge) =>
        edge.leftMessageId !== "image" && edge.rightMessageId !== "image",
    ),
  );
  assert.equal(new Set(edges.map((edge) => edge.contentBundleId)).size, 1);
  // New bundles get a deterministic id from their first accepted pair; later
  // members reuse it so existing links are never rewritten.
  assert.equal(
    edges[0].contentBundleId,
    whatsappProductBundleId(input, [
      edges[0].leftMessageId,
      edges[0].rightMessageId,
    ]),
  );
  const replay = await autoAcceptWhatsAppSuggestions(input);
  assert.equal(replay.acceptedCount, 0);
  assert.equal(rowsFor("menaWhatsAppContentAssociations").length, 2);
});

test("confirmed albums keep their provider identity without auto-created associations", async () => {
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  const messages = rowsFor("menaWhatsAppMessages").map((row) => {
    const isPhoto = row.id !== "name";
    if (isPhoto)
      Object.assign(row, {
        mediaAvailable: true,
        mediaGroupId: "album-id",
        mediaGroupSource: "protocol_association",
        textBody: null,
        caption: null,
      });
    return {
      ...row,
      messageTimestamp: row.messageTimestamp.toISOString(),
      createdAt: row.createdAt.toISOString(),
      mediaCount: isPhoto ? 1 : 0,
    };
  });
  const result = await autoAcceptWhatsAppSuggestions({
    workspaceId,
    instanceName: "instance-a",
    groupId: "group-a",
    messages,
  });
  assert.equal(result.acceptedCount, 0);
  assert.equal(rowsFor("menaWhatsAppContentAssociations").length, 0);
});

test("auto-accept preserves rejected pairs, including through an accepted component", async () => {
  seed();
  const edges = rowsFor("menaWhatsAppContentAssociations");
  edges.length = 0;
  edges.push({
    id: "rejected",
    workspaceId,
    instanceName: "instance-a",
    groupId: "group-a",
    leftMessageId: "name",
    rightMessageId: "price",
    decision: "rejected",
    contentBundleId: null,
    createdAt: new Date(),
  });
  const messages = rowsFor("menaWhatsAppMessages").map((row) => ({
    ...row,
    messageTimestamp: row.messageTimestamp.toISOString(),
    createdAt: row.createdAt.toISOString(),
    mediaCount: row.id === "image" ? 1 : 0,
    mediaAvailable: row.id === "image",
  }));
  const color = messages.find((row) => row.id === "color");
  const price = messages.find((row) => row.id === "price");
  color.replyToRemoteId = "remote-name";
  price.replyToRemoteId = "remote-color";
  price.messageTimestamp = new Date(
    Date.parse(color.messageTimestamp) + 1000,
  ).toISOString();
  await autoAcceptWhatsAppSuggestions({
    workspaceId,
    instanceName: "instance-a",
    groupId: "group-a",
    messages,
  });
  assert.equal(
    edges.find((edge) => edge.id === "rejected")?.decision,
    "rejected",
  );
  assert.ok(edges.some((edge) => edge.decision === "accepted"));
  assert.ok(
    !edges.some(
      (edge) =>
        edge.decision === "accepted" &&
        (edge.leftMessageId === "price" || edge.rightMessageId === "price"),
    ),
  );
});

test("auto-accept never links messages from a different workspace", async () => {
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  const base = rowsFor("menaWhatsAppMessages")[0];
  const toSuggestion = (row) => ({
    ...row,
    messageTimestamp: row.messageTimestamp.toISOString(),
    createdAt: row.createdAt.toISOString(),
    mediaCount: 0,
  });
  await autoAcceptWhatsAppSuggestions({
    workspaceId,
    instanceName: "instance-a",
    groupId: "group-a",
    messages: [
      toSuggestion(base),
      {
        ...toSuggestion(base),
        id: "other-workspace",
        workspaceId: "workspace-b",
      },
    ],
  });
  assert.equal(rowsFor("menaWhatsAppContentAssociations").length, 0);
});

test("a group already read together is not paid for twice", async () => {
  seed();
  await processProductExtractionJob(job());
  // The four messages have been read as one group at this version.
  const first = await reopenWhatsAppProductExtractionGroup({
    workspaceId,
    messageIds: [...ids],
    reason: "association_accepted",
  });
  assert.equal(
    first.reopened,
    0,
    "nothing joined the group, so nothing is reopened",
  );
  assert.equal(first.created, 0);
  // The message that has never been read with its group is a different case:
  // the caption is what the reading was missing, and re-running costs a call
  // that can actually answer.
  const grown = await reopenWhatsAppProductExtractionGroup({
    workspaceId,
    messageIds: [...ids, "caption-late"],
    reason: "bundle_grown",
  });
  assert.ok(grown.reopened + grown.created > 0, "a grown group is re-armed");
  assert.match(grown.rulesetVersion, /^v\d+$/);
});

test("a growing bundle waits for a new pending photo instead of completing without it", async () => {
  seed();
  await processProductExtractionJob(job());
  const original = suggestions()[0];
  const template = rowsFor("menaWhatsAppMessages")[0];
  rowsFor("menaWhatsAppMessages").push({
    ...template,
    id: "new-photo",
    remoteMessageId: "remote-new-photo",
    textBody: null,
    mediaAvailable: true,
    mediaDownloadStatus: "pending",
  });
  rowsFor("menaWhatsAppContentAssociations").push({
    id: "new-edge",
    workspaceId,
    instanceName: "instance-a",
    groupId: "group-a",
    leftMessageId: "name",
    rightMessageId: "new-photo",
    decision: "accepted",
    contentBundleId: bundleId,
    createdAt: new Date(),
  });
  Object.assign(job(), {
    status: "processing",
    stage: "received",
    claimToken: "rerun",
    rulesetVersion: "v2",
  });
  let calls = 0;
  globalThis.__onAlbumExtraction = async () => {
    calls++;
  };
  try {
    await processProductExtractionJob({ ...job() });
    assert.equal(job().status, "waiting_media");
    assert.equal(calls, 0);
    assert.equal(original.status, "review");
    assert.equal(suggestions().length, 1);
    rowsFor("menaWhatsAppMessages").find(
      (row) => row.id === "new-photo",
    ).mediaDownloadStatus = "stored";
    Object.assign(job(), {
      status: "processing",
      stage: "received",
      claimToken: "ready",
    });
    await processProductExtractionJob({ ...job() });
    assert.equal(calls, 1);
    assert.equal(suggestions().length, 2);
    assert.equal(original.status, "superseded");
    assert.ok(
      suggestions()[1].extractedData.analyzed_message_ids.includes("new-photo"),
    );
  } finally {
    delete globalThis.__onAlbumExtraction;
  }
});

test("a concurrent sibling yields while a group extraction is in progress", async () => {
  seed();
  Object.assign(job(), { status: "processing", claimToken: "first" });
  const first = { ...job() };
  const second = {
    ...job(),
    id: "second-job",
    messageId: ids[1],
    status: "processing",
    stage: "received",
    claimToken: "second",
    idempotencyKey: "second",
  };
  rowsFor("whatsappProductExtractionJobs").push(second);
  let entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  let finish;
  const wait = new Promise((resolve) => {
    finish = resolve;
  });
  let calls = 0;
  globalThis.__onAlbumExtraction = async () => {
    calls++;
    entered();
    await wait;
  };
  try {
    const firstRun = processProductExtractionJob(first);
    await started;
    await processProductExtractionJob({ ...second });
    assert.equal(second.status, "pending");
    assert.equal(calls, 1);
    finish();
    await firstRun;
    Object.assign(second, {
      status: "processing",
      stage: "received",
      claimToken: "next",
    });
    await processProductExtractionJob({ ...second });
    assert.equal(calls, 1);
    assert.equal(suggestions().length, 1);
    assert.equal(second.reasonCode, "SKIPPED_ALREADY_COVERED");
  } finally {
    finish();
    delete globalThis.__onAlbumExtraction;
  }
});

test("a second member does not re-read a group when candidate evidence omitted some inputs", async () => {
  seed();
  let calls = 0;
  globalThis.__onAlbumExtraction = async () => {
    calls++;
  };
  try {
    await processProductExtractionJob(job());
    // A model may cite one message for the product although it read all four.
    const recorded = sources();
    recorded.splice(1);
    const second = {
      ...job(),
      id: "second-job",
      messageId: ids[1],
      status: "processing",
      claimToken: "second",
      idempotencyKey: "second",
    };
    rowsFor("whatsappProductExtractionJobs").push(second);
    await processProductExtractionJob(second);
    assert.equal(calls, 1);
    assert.equal(suggestions().length, 1);
    assert.equal(second.reasonCode, "SKIPPED_ALREADY_COVERED");
  } finally {
    delete globalThis.__onAlbumExtraction;
  }
});

test("a caption edited after the reading is read again, not skipped as covered", async () => {
  // WhatsApp lets a merchant edit what they wrote; the message id does not
  // change. Coverage is decided from what was read, not from the id alone.
  seed();
  let calls = 0;
  globalThis.__onAlbumExtraction = async () => {
    calls++;
  };
  try {
    await processProductExtractionJob(job());
    assert.equal(calls, 1);
    const price = rowsFor("menaWhatsAppMessages").find(
      (row) => row.id === "price",
    );
    price.textBody = "السعر 22,000 ريال";
    const second = {
      ...job(),
      id: "second-job",
      messageId: "price",
      status: "processing",
      stage: "received",
      claimToken: "second",
      idempotencyKey: "second",
    };
    rowsFor("whatsappProductExtractionJobs").push(second);
    await processProductExtractionJob(second);
    assert.equal(calls, 2);
    assert.equal(suggestions().length, 2);
  } finally {
    delete globalThis.__onAlbumExtraction;
  }
});

test("a rejected answer is kept, not just counted", async () => {
  // «الاستخراج سيء» used to be the whole record of a failure, and the answer
  // that was refused vanished with it. The rejection has to reach the job row,
  // through the worker — not through a new state the queue has to reason about.
  seed();
  globalThis.__rejectExtraction = true;
  let thrown;
  try {
    await processProductExtractionJob(job());
  } catch (error) {
    thrown = error;
  } finally {
    delete globalThis.__rejectExtraction;
  }
  // The failure is still the queue's to classify — the extraction path adds the
  // evidence without taking the decision.
  assert.equal(thrown?.message, "PRODUCT_EXTRACTION_INVALID_RESPONSE");
  assert.equal(job().rawExtractionResponse.rejected.length, 2);
  assert.deepEqual(job().rawExtractionResponse, {
    rejected: ['{"products": tru}', "ليس JSON"],
  });
});

test("each item of a multi-product group links to its own predecessor", async () => {
  // `mena_product_extraction_version_key` is unique on
  // (workspace, previous_suggestion_id, version). If every item of a re-read
  // group names the same predecessor row, the second insert of that version
  // collides with the first — and a version that cannot be written is a
  // re-extraction that silently stores nothing.
  seedLateBundle();
  globalThis.__twoCandidates = true;
  await requeueWhatsAppProductMessage(workspaceId, "name");
  await processProductExtractionJob(job());
  delete globalThis.__twoCandidates;
  const versions = suggestions().filter((row) => row.version === 2);
  assert.equal(versions.length, 2, "one group, two products, two items");
  assert.deepEqual(versions.map((row) => row.itemIndex).sort(), [1, 2]);
  // The first item replaces the one review row that existed; the second is new
  // to this group, so it chains to nothing instead of stealing the link.
  assert.deepEqual(versions.map((row) => row.previousSuggestionId).sort(), [
    null,
    "old-single-source",
  ]);
});

function addIndependentBundleHistory(
  id,
  messageId,
  groupKey,
  status = "review",
  productId = null,
) {
  suggestions().push({
    id,
    ownerId: "owner",
    workspaceId,
    groupKey,
    version: 1,
    itemIndex: 1,
    status,
    productId,
    rulesetVersion: "v1",
    classification: "product",
    extractionInputHash: null,
  });
  sources().push({ workspaceId, suggestionId: id, messageId, itemIndex: 1 });
}

test("accepted album and caption with separate live histories stop for review", async () => {
  seedAcceptedAlbum();
  addIndependentBundleHistory("album-history", "price", "album:old");
  addIndependentBundleHistory(
    "text-history",
    "name",
    "message:old",
    "draft_created",
    "merchant-product",
  );
  await processProductExtractionJob(job());
  assert.equal(job().status, "waiting_association");
  assert.equal(job().lastError, "WHATSAPP_BUNDLE_HISTORY_CONFLICT");
  assert.equal(suggestions().length, 2);
  assert.equal(suggestions()[0].status, "review");
  assert.equal(suggestions()[1].productId, "merchant-product");
});

test("a concurrent independent history is detected under the persistence lock", async () => {
  seedAcceptedAlbum();
  addIndependentBundleHistory("album-history", "price", "album:old");
  globalThis.__onAlbumExtraction = () =>
    addIndependentBundleHistory("text-history", "name", "message:old");
  try {
    await processProductExtractionJob(job());
  } finally {
    delete globalThis.__onAlbumExtraction;
  }
  assert.equal(job().status, "waiting_association");
  assert.equal(job().lastError, "WHATSAPP_BUNDLE_HISTORY_CONFLICT");
  assert.equal(suggestions().length, 2);
  assert.ok(suggestions().every((row) => row.status === "review"));
});

test("superseded history alone does not create a bundle history conflict", async () => {
  seedAcceptedAlbum();
  addIndependentBundleHistory("album-history", "price", "album:old");
  addIndependentBundleHistory("old-text", "name", "message:old", "superseded");
  job().rulesetVersion = "v2";
  await processProductExtractionJob(job());
  assert.notEqual(job().lastError, "WHATSAPP_BUNDLE_HISTORY_CONFLICT");
});

test("only a selected manual parent in the same workspace and instance overrides a child reply gate", async () => {
  for (const [override, shouldWait] of [
    [{}, false],
    [{ selected: false }, true],
    [{ linkAutomation: "suggest" }, true],
    [{ groupId: "unrelated" }, true],
    [{ workspaceId: "other" }, true],
    [{ instanceName: "other" }, true],
  ]) {
    seed();
    rowsFor("menaWhatsAppGroups")[0].parentGroupId = "parent";
    rowsFor("menaWhatsAppGroupSelections").push({
      id: "parent-choice",
      workspaceId,
      instanceName: "instance-a",
      groupId: "parent",
      selected: true,
      linkAutomation: "manual",
      ...override,
    });
    rowsFor("menaWhatsAppContentAssociations").length = 0;
    const messages = rowsFor("menaWhatsAppMessages");
    messages.splice(2);
    messages[1].replyToRemoteId = "remote-name";
    job().messageId = "name";
    await processProductExtractionJob(job());
    assert.equal(
      job().status === "waiting_association",
      shouldWait,
      JSON.stringify(override),
    );
  }
});

test("unresolved explicit reply waits from either end, and a rejection releases both", async () => {
  for (const currentId of ["name", "price"]) {
    for (const rejected of [false, true]) {
      seed();
      rowsFor("menaWhatsAppContentAssociations").length = 0;
      const messages = rowsFor("menaWhatsAppMessages");
      messages.splice(2); // isolate the explicit reply from other candidates
      messages.find((row) => row.id === "price").replyToRemoteId =
        "remote-name";
      job().messageId = currentId;
      if (rejected)
        rowsFor("menaWhatsAppContentAssociations").push({
          workspaceId,
          instanceName: "instance-a",
          groupId: "group-a",
          leftMessageId: "name",
          rightMessageId: "price",
          decision: "rejected",
          contentBundleId: null,
          createdAt: new Date(),
        });
      await processProductExtractionJob(job());
      if (rejected) {
        assert.notEqual(
          job().status,
          "waiting_association",
          `${currentId}: rejected pair must not wait`,
        );
      } else {
        assert.equal(
          job().status,
          "waiting_association",
          `${currentId}: undecided reply must wait`,
        );
      }
    }
  }
});

test("group reopen reports an insert race instead of silently losing the request", async () => {
  for (const conflict of [false, true]) {
    seed();
    globalThis.__jobInsertConflict = conflict;
    try {
      const reopen = reopenWhatsAppProductExtractionGroup({
        workspaceId,
        messageIds: ["price"],
        reason: "media_arrived",
      });
      if (conflict) {
        await assert.rejects(
          reopen,
          /WHATSAPP_PRODUCT_GROUP_REOPEN_JOB_INSERT_CONFLICT/,
        );
      } else {
        const result = await reopen;
        assert.equal(result.reopened, 0);
        assert.equal(result.created, 1);
      }
      assert.equal(
        rowsFor("whatsappProductExtractionJobs").filter(
          (row) => row.messageId === "price",
        ).length,
        conflict ? 0 : 1,
      );
    } finally {
      delete globalThis.__jobInsertConflict;
    }
  }
});

test("association lookup includes the job's reply after more than 500 older messages", async () => {
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  const messages = rowsFor("menaWhatsAppMessages");
  messages.splice(2);
  messages.find((row) => row.id === "price").replyToRemoteId = "remote-name";
  const template = messages[0];
  const older = Array.from({ length: 510 }, (_, index) => ({
    ...template,
    id: `old-${index}`,
    remoteMessageId: `old-remote-${index}`,
    textBody: "old",
    messageTimestamp: new Date(
      template.messageTimestamp.getTime() - 60 * 60_000,
    ),
    createdAt: new Date(template.createdAt.getTime() - 60 * 60_000),
  }));
  messages.unshift(...older);
  job().messageId = "price";
  await processProductExtractionJob(job());
  assert.equal(job().status, "waiting_association");
});

test("association lookup retains explicit replies outside the context window", async () => {
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  const messages = rowsFor("menaWhatsAppMessages");
  messages.splice(2);
  const reply = messages.find((row) => row.id === "price");
  reply.replyToRemoteId = "remote-name";
  reply.messageTimestamp = new Date(
    reply.messageTimestamp.getTime() + 60 * 60_000,
  );
  job().messageId = "price";
  await processProductExtractionJob(job());
  assert.equal(job().status, "waiting_association");
});

test("manual acceptance cannot join components across an earlier rejection", async () => {
  seed();
  const edges = rowsFor("menaWhatsAppContentAssociations");
  edges.length = 0;
  edges.push(
    {
      id: "accepted",
      workspaceId,
      instanceName: "instance-a",
      groupId: "group-a",
      leftMessageId: "name",
      rightMessageId: "price",
      decision: "accepted",
      contentBundleId: "bundle-a",
      createdAt: new Date(),
    },
    {
      id: "rejected",
      workspaceId,
      instanceName: "instance-a",
      groupId: "group-a",
      leftMessageId: "color",
      rightMessageId: "name",
      decision: "rejected",
      contentBundleId: null,
      createdAt: new Date(),
    },
  );
  await assert.rejects(
    decideWhatsAppContentAssociation({
      workspaceId,
      decidedBy: "owner",
      firstMessageId: "price",
      secondMessageId: "color",
      decision: "accepted",
    }),
    (error) => error.code === "ASSOCIATION_DECISION_CONFLICT",
  );
  assert.equal(edges.length, 2);
  assert.equal(
    edges.find((edge) => edge.id === "rejected").decision,
    "rejected",
  );
});

test("a rejection cannot contradict messages already joined through accepted links", async () => {
  seed();
  const edges = rowsFor("menaWhatsAppContentAssociations");
  edges.length = 0;
  edges.push(
    {
      id: "a",
      workspaceId,
      instanceName: "instance-a",
      groupId: "group-a",
      leftMessageId: "name",
      rightMessageId: "price",
      decision: "accepted",
      contentBundleId: "bundle-a",
      createdAt: new Date(),
    },
    {
      id: "b",
      workspaceId,
      instanceName: "instance-a",
      groupId: "group-a",
      leftMessageId: "color",
      rightMessageId: "name",
      decision: "accepted",
      contentBundleId: "bundle-a",
      createdAt: new Date(),
    },
  );
  await assert.rejects(
    decideWhatsAppContentAssociation({
      workspaceId,
      decidedBy: "owner",
      firstMessageId: "price",
      secondMessageId: "color",
      decision: "rejected",
    }),
    (error) => error.code === "ASSOCIATION_DECISION_CONFLICT",
  );
  assert.equal(edges.length, 2);
});

test("valid decisions remain available and replaying one does not duplicate it", async () => {
  seed();
  const edges = rowsFor("menaWhatsAppContentAssociations");
  edges.length = 0;
  const input = {
    workspaceId,
    decidedBy: "owner",
    firstMessageId: "name",
    secondMessageId: "price",
    decision: "accepted",
  };
  const first = await decideWhatsAppContentAssociation(input);
  const replay = await decideWhatsAppContentAssociation(input);
  assert.equal(first.decision, "accepted");
  assert.equal(replay.contentBundleId, first.contentBundleId);
  assert.equal(edges.length, 1);
  const rejected = await decideWhatsAppContentAssociation({
    ...input,
    firstMessageId: "color",
    secondMessageId: "image",
    decision: "rejected",
  });
  assert.equal(rejected.decision, "rejected");
  assert.equal(edges.length, 2);
});

test("media sweep does not reset a job claimed after it was selected", async () => {
  seed();
  Object.assign(job(), {
    status: "waiting_media",
    lastError: "WHATSAPP_MEDIA_DOWNLOAD_FAILED",
  });
  globalThis.__beforeJobUpdate = () => {
    job().status = "processing";
  };
  try {
    const released = await releaseJobsWaitingOnTerminalMedia(
      Date.now() + 1_000_000,
    );
    assert.equal(job().status, "processing");
    assert.equal(released, 0);
  } finally {
    globalThis.__beforeJobUpdate = null;
  }
});

test("media sweep releases and counts a job still waiting", async () => {
  seed();
  Object.assign(job(), {
    status: "waiting_media",
    lastError: "WHATSAPP_MEDIA_DOWNLOAD_FAILED",
  });
  const released = await releaseJobsWaitingOnTerminalMedia(
    Date.now() + 2_000_000,
  );
  assert.equal(released, 1);
  assert.equal(job().status, "pending");
  assert.equal(job().lastError, null);
});

test("repeated manual group request leaves an active claim unchanged", async () => {
  seed();
  job().status = "processing";
  job().claimToken = "claim";
  const result = await reopenWhatsAppProductExtractionGroup({
    workspaceId,
    messageIds: ["name", "price"],
    reason: "manual_reprocess",
    skipActive: true,
  });
  assert.equal(result.reopened + result.deferred + result.created, 0);
  assert.equal(job().status, "processing");
  assert.equal(job().claimToken, "claim");
  assert.equal(rowsFor("whatsappProductExtractionJobs").length, 1);
});

test("manual reprocess reopens a group even when its sources were already read together", async () => {
  seed();
  await processProductExtractionJob(job());
  assert.equal(suggestions().length, 1);
  const previousId = suggestions()[0].id;
  const reopened = await reopenWhatsAppProductExtractionGroup({
    workspaceId,
    messageIds: [...ids],
    reason: "manual_reprocess",
  });
  assert.ok(reopened.reopened > 0);
  assert.equal(job().rulesetVersion, "v2");
  await processProductExtractionJob(job());
  assert.equal(suggestions().length, 2);
  assert.equal(suggestions()[0].status, "superseded");
  assert.equal(suggestions()[1].previousSuggestionId, previousId);
  assert.equal(suggestions()[1].version, 2);
});

test("manual reprocess re-reads a product-backed group without re-cutting the product", async () => {
  // S11 — «إعادة فتح الألبوم 0/234». This test used to pin the opposite: the
  // product freeze ate every member of a product-backed group, so an explicit
  // merchant press returned `reopened: 0` and 234 live re-opens produced zero
  // fresh readings. The freeze guards against SILENT re-cuts only; the merchant
  // who presses re-open asked for a reading, and the extraction side answers it
  // as a NEW suggestion version for review — the catalog row is still theirs.
  seed();
  await processProductExtractionJob(job());
  suggestions()[0].productId = "product-kept";
  job().status = "complete";
  const reopened = await reopenWhatsAppProductExtractionGroup({
    workspaceId,
    messageIds: [...ids],
    reason: "manual_reprocess",
  });
  assert.equal(reopened.reopened, 1);
  assert.equal(reopened.created, 3);
  assert.equal(job().status, "pending");
  assert.equal(job().rulesetVersion, "v2");
  assert.equal(suggestions()[0].productId, "product-kept");
});

test("a superseded worker claim cannot persist an old extraction result", async () => {
  seed();
  Object.assign(job(), { status: "processing", claimToken: "old-claim" });
  const oldClaim = { ...job() };
  globalThis.__onAlbumExtraction = () => {
    Object.assign(job(), { status: "processing", claimToken: "new-claim" });
  };
  try {
    await processProductExtractionJob(oldClaim);
    assert.equal(suggestions().length, 0);
    assert.equal(job().status, "processing");
    assert.equal(job().claimToken, "new-claim");
  } finally {
    delete globalThis.__onAlbumExtraction;
  }
});

test("a superseded worker cannot write its rejected response to a newer claim", async () => {
  seed();
  Object.assign(job(), {
    status: "processing",
    claimToken: "old-claim",
    rawExtractionResponse: null,
  });
  const oldClaim = { ...job() };
  globalThis.__rejectExtraction = true;
  globalThis.__onAlbumExtraction = () => {
    Object.assign(job(), { status: "processing", claimToken: "new-claim" });
  };
  try {
    await assert.rejects(
      processProductExtractionJob(oldClaim),
      /PRODUCT_EXTRACTION_INVALID_RESPONSE/,
    );
    assert.equal(job().rawExtractionResponse, null);
    assert.equal(job().claimToken, "new-claim");
  } finally {
    delete globalThis.__rejectExtraction;
    delete globalThis.__onAlbumExtraction;
  }
});

test("the current worker claim can persist and finish normally", async () => {
  seed();
  Object.assign(job(), { status: "processing", claimToken: "current-claim" });
  const currentClaim = { ...job() };
  await processProductExtractionJob(currentClaim);
  assert.equal(suggestions().length, 1);
  assert.equal(job().status, "complete");
  assert.equal(job().claimToken, null);
});

test("an earlier wider reading does not count as exactly the current group", async () => {
  seed();
  await processProductExtractionJob(job());
  assert.equal(sources().length, 4);
  const reopened = await reopenWhatsAppProductExtractionGroup({
    workspaceId,
    messageIds: ["name", "price"],
    reason: "association_accepted",
  });
  assert.ok(reopened.reopened + reopened.created > 0);
  assert.equal(
    suggestions().length,
    1,
    "history is kept until the new reading finishes",
  );
});

test("sources in another workspace do not change exact group coverage", async () => {
  seed();
  await processProductExtractionJob(job());
  sources().push({
    workspaceId: "workspace-b",
    suggestionId: suggestions()[0].id,
    messageId: "foreign",
  });
  const reopened = await reopenWhatsAppProductExtractionGroup({
    workspaceId,
    messageIds: [...ids],
    reason: "association_accepted",
  });
  assert.equal(reopened.reopened + reopened.created, 0);
});

test("reopen during extraction retains the new request without storing a stale result", async () => {
  seed();
  Object.assign(job(), {
    status: "processing",
    claimToken: "old",
    requestGeneration: 0,
  });
  const oldClaim = { ...job() };
  globalThis.__onAlbumExtraction = async () => {
    const result = await reopenWhatsAppProductExtractionGroup({
      workspaceId,
      messageIds: ["name"],
      reason: "association_accepted",
    });
    assert.equal(result.deferred, 1);
    assert.equal(job().status, "processing");
    assert.equal(job().requestGeneration, 1);
  };
  try {
    await processProductExtractionJob(oldClaim);
  } finally {
    delete globalThis.__onAlbumExtraction;
  }
  assert.equal(suggestions().length, 0);
  assert.equal(job().status, "pending");
  assert.equal(job().claimToken, null);
  assert.equal(job().rulesetVersion, "v2");
  Object.assign(job(), { status: "processing", claimToken: "new" });
  await processProductExtractionJob({ ...job() });
  assert.equal(job().status, "complete");
  assert.equal(suggestions().length, 1);
});

test("multiple reopen requests during one claim coalesce into the newest generation", async () => {
  seed();
  Object.assign(job(), {
    status: "processing",
    claimToken: "old",
    requestGeneration: 0,
  });
  const oldClaim = { ...job() };
  for (let i = 0; i < 2; i++) {
    await reopenWhatsAppProductExtractionGroup({
      workspaceId,
      messageIds: ["name"],
      reason: "association_accepted",
    });
  }
  assert.equal(job().requestGeneration, 2);
  assert.equal(job().rulesetVersion, "v3");
  await processProductExtractionJob(oldClaim);
  assert.equal(job().status, "pending");
  assert.equal(job().rulesetVersion, "v3");
  assert.equal(suggestions().length, 0);
});

test("reopen refuses more than 50 unique members instead of scheduling a partial group", async () => {
  seed();
  const before = { ...job() };
  await assert.rejects(
    reopenWhatsAppProductExtractionGroup({
      workspaceId,
      messageIds: [
        "name",
        ...Array.from({ length: 50 }, (_, i) => `extra-${i}`),
      ],
      reason: "manual_reprocess",
    }),
    /WHATSAPP_PRODUCT_GROUP_TOO_LARGE/,
  );
  assert.deepEqual(job(), before);
  assert.equal(rowsFor("whatsappProductExtractionJobs").length, 1);
});

test("acceptance cannot silently join more members than the reopen limit", async () => {
  seed();
  const edges = rowsFor("menaWhatsAppContentAssociations");
  edges.length = 0;
  for (let i = 0; i < 49; i++)
    edges.push({
      id: `edge-${i}`,
      workspaceId,
      instanceName: "instance-a",
      groupId: "group-a",
      leftMessageId: "name",
      rightMessageId: `extra-${i}`,
      decision: "accepted",
      contentBundleId: "old-bundle",
      createdAt: new Date(),
    });
  const before = structuredClone(edges);
  await assert.rejects(
    decideWhatsAppContentAssociation({
      workspaceId,
      decidedBy: "owner",
      firstMessageId: "name",
      secondMessageId: "price",
      decision: "accepted",
    }),
    (error) => error.code === "ASSOCIATION_BUNDLE_TOO_LARGE",
  );
  assert.deepEqual(edges, before);
});

test("the reopen limit counts unique members and permits exactly 50", async () => {
  seed();
  const idsAtLimit = [
    "name",
    ...Array.from({ length: 49 }, (_, i) => `extra-${i}`),
  ];
  const result = await reopenWhatsAppProductExtractionGroup({
    workspaceId,
    messageIds: [...idsAtLimit, "name"],
    reason: "manual_reprocess",
  });
  assert.equal(result.reopened, 1);
  assert.equal(job().status, "pending");
});

test("an independent image without readable text finishes with a visible needs-text reason when vision is disabled", async () => {
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  const image = rowsFor("menaWhatsAppMessages").find(
    (row) => row.id === "image",
  );
  Object.assign(image, {
    messageType: "imageMessage",
    mediaAvailable: true,
    mediaDownloadStatus: "stored",
  });
  job().messageId = image.id;
  await processProductExtractionJob(job());
  assert.equal(job().status, "complete");
  assert.equal(job().lastError, "PRODUCT_TEXT_REQUIRED");
  assert.equal(suggestions().length, 0);
});

test("an explicit reply on another album member blocks every carrier", async () => {
  async function run(carrier) {
    seed();
    rowsFor("menaWhatsAppContentAssociations").length = 0;
    const messages = rowsFor("menaWhatsAppMessages");
    messages.splice(3);
    const price = messages.find((row) => row.id === "price");
    const color = messages.find((row) => row.id === "color");
    for (const row of [price, color])
      Object.assign(row, {
        mediaGroupId: "album",
        mediaGroupSource: "protocol_association",
      });
    color.replyToRemoteId = "remote-name";
    job().messageId = carrier;
    await processProductExtractionJob(job());
    return {
      status: job().status,
      sources: sources()
        .map((source) => source.messageId)
        .sort(),
    };
  }
  assert.equal((await run("color")).status, "waiting_association");
  const other = await run("price");
  assert.equal(other.status, "waiting_association");
  assert.deepEqual(other.sources, []);
});

test("a reply within a confirmed album needs no redundant association edge", async () => {
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  const messages = rowsFor("menaWhatsAppMessages");
  messages.splice(2);
  for (const row of messages)
    Object.assign(row, {
      mediaGroupId: "album",
      mediaGroupSource: "protocol_association",
    });
  messages.find((row) => row.id === "price").replyToRemoteId = "remote-name";
  await processProductExtractionJob(job());
  assert.notEqual(job().status, "waiting_association");
  assert.equal(suggestions().length, 1);
});

test("rejected links across components do not leave the group waiting for auto-accept", async () => {
  seed();
  const edges = rowsFor("menaWhatsAppContentAssociations");
  edges.splice(0);
  const messages = rowsFor("menaWhatsAppMessages");
  messages.splice(3);
  const price = messages.find((row) => row.id === "price");
  const color = messages.find((row) => row.id === "color");
  for (const row of [price, color])
    Object.assign(row, {
      mediaGroupId: "album",
      mediaGroupSource: "protocol_association",
    });
  color.replyToRemoteId = "remote-name";
  edges.push({
    workspaceId,
    instanceName: "instance-a",
    groupId: "group-a",
    leftMessageId: "name",
    rightMessageId: "price",
    decision: "rejected",
    contentBundleId: null,
    createdAt: new Date(),
  });
  job().messageId = "color";
  await processProductExtractionJob(job());
  assert.notEqual(job().status, "waiting_association");
});

function seedAlbumWithPartialMedia(updatedAt) {
  seed();
  const messages = rowsFor("menaWhatsAppMessages");
  // The album must predate its own quiet window: the gate reads the members'
  // age as well as media activity, so seed it explicitly instead of leaning on
  // the fixture clock.
  const albumArrivedAt = new Date(
    (updatedAt instanceof Date ? updatedAt : Date.now()) - 10 * 60_000,
  );
  for (const row of messages) {
    if (row.id === "name" || row.id === "image") {
      row.mediaGroupId = "album-seal";
      row.mediaGroupSource = "protocol_association";
      row.mediaGroupExpectedCount = 4;
      row.messageTimestamp = albumArrivedAt;
      row.createdAt = albumArrivedAt;
    }
  }
  const jobRow = rowsFor("whatsappProductExtractionJobs")[0];
  jobRow.createdAt = albumArrivedAt;
  jobRow.updatedAt = albumArrivedAt;
  const image = messages.find((row) => row.id === "image");
  image.mediaAvailable = true;
  image.mediaDownloadStatus = updatedAt === null ? "stored" : "pending";
  image.messageType = "imageMessage";
  rowsFor("menaWhatsAppMessageMedia").push({
    id: "media-1",
    ownerId: "owner",
    workspaceId,
    instanceName: "instance-a",
    groupJid: "120363012345678901@g.us",
    groupId: "group-a",
    messageId: "image",
    mediaIndex: 0,
    mediaType: "image",
    storageKey: "key-1",
    storagePath: "path-1",
    downloadStatus: "stored",
    createdAt: updatedAt ?? new Date(),
    updatedAt: updatedAt ?? new Date(),
  });
}

test("an album with fresh media activity keeps waiting for the declared siblings", async () => {
  seedAlbumWithPartialMedia(new Date());
  await processProductExtractionJob(job());
  assert.equal(job().status, "waiting_media");
  assert.equal(job().lastError, "WHATSAPP_ALBUM_MEDIA_INCOMPLETE");
});

test("an album with no media activity for ten minutes extracts the partial album", async () => {
  seedAlbumWithPartialMedia(new Date(Date.now() - 20 * 60_000));
  const image = rowsFor("menaWhatsAppMessages").find(
    (row) => row.id === "image",
  );
  image.mediaDownloadStatus = "stored";
  await processProductExtractionJob(job());
  assert.equal(job().status, "complete");
  assert.ok(
    suggestions().length >= 1,
    "expected a suggestion for the partial album",
  );
  // The deadline expired before the declared photos arrived. That is sealed, not
  // lost: the reading is real, and the reason has to say which one happened.
  assert.equal(job().reasonCode, "RECORDED_ALBUM_SEALED_PARTIAL");
  assert.equal(
    suggestions()[0].extractedData.album_completion,
    "sealed_partial",
  );
});

test("an album whose media never arrived still extracts (seals) instead of waiting forever", async () => {
  seed();
  const messages = rowsFor("menaWhatsAppMessages");
  const albumArrivedAt = new Date(Date.now() - 20 * 60_000);
  for (const row of messages) {
    if (row.id === "name" || row.id === "image") {
      row.mediaGroupId = "album-seal";
      row.mediaGroupSource = "protocol_association";
      row.mediaGroupExpectedCount = 4;
      row.messageTimestamp = albumArrivedAt;
      row.createdAt = albumArrivedAt;
    }
  }
  const jobRow = rowsFor("whatsappProductExtractionJobs")[0];
  jobRow.createdAt = albumArrivedAt;
  jobRow.updatedAt = albumArrivedAt;
  await processProductExtractionJob(job());
  assert.equal(job().status, "complete");
  assert.ok(
    suggestions().length >= 1,
    "expected a suggestion for the sealed album",
  );
  // No media row ever arrived, so nothing moved and the seal fired. The stored
  // album state is what the review card reads long after the job row is gone.
  assert.equal(job().reasonCode, "RECORDED_ALBUM_SEALED_PARTIAL");
  assert.equal(
    suggestions()[0].extractedData.album_completion,
    "sealed_partial",
  );
});

test("an album whose declared photos all arrived is recorded as complete, not sealed", async () => {
  // Four declared, four stored: the one album ending that is evidence.
  seedAlbumWithPartialMedia(new Date(Date.now() - 20 * 60_000));
  const image = rowsFor("menaWhatsAppMessages").find(
    (row) => row.id === "image",
  );
  image.mediaDownloadStatus = "stored";
  for (const index of [1, 2, 3]) addStoredMediaRow("image", index);
  await processProductExtractionJob(job());
  assert.equal(job().status, "complete");
  assert.equal(suggestions()[0].extractedData.album_completion, "complete");
  // Arrival is not reading. Vision is off in this harness, so the photos are on
  // disk and unread — the reason must say `partial`, and never claim the album
  // expired, which would send the merchant to chase photos that are right here.
  assert.notEqual(job().reasonCode, "RECORDED_ALBUM_SEALED_PARTIAL");
  assert.equal(job().reasonCode, "RECORDED_MEDIA_PARTIAL");
});

test("a failed album download is neither complete nor a timeout", async () => {
  // One declared photo gave up downloading. The count proves nothing either way,
  // so the album must not be labelled `sealed_partial` as if the provider went
  // quiet — that wording sends the merchant looking upstream for a photo the
  // system simply failed to fetch.
  seedAlbumWithPartialMedia(new Date(Date.now() - 20 * 60_000));
  const image = rowsFor("menaWhatsAppMessages").find(
    (row) => row.id === "image",
  );
  image.mediaDownloadStatus = "failed";
  await processProductExtractionJob(job());
  expectNoSealedLabel();
  assert.equal(suggestions()[0].extractedData.album_completion, "unknown");
});

function expectNoSealedLabel() {
  assert.notEqual(job().reasonCode, "RECORDED_ALBUM_SEALED_PARTIAL");
  assert.notEqual(job().reasonCode, "RECORDED_ALBUM_COMPLETE");
}

function addStoredMediaRow(messageId, index = 0) {
  rowsFor("menaWhatsAppMessageMedia").push({
    id: `media-${messageId}-${index}`,
    ownerId: "owner",
    workspaceId,
    instanceName: "instance-a",
    groupJid: "120363012345678901@g.us",
    groupId: "group-a",
    messageId,
    mediaIndex: index,
    mediaType: "image",
    storageKey: `key-${messageId}-${index}`,
    storagePath: `path-${messageId}-${index}`,
    downloadStatus: "stored",
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

function seedRecentCaptionedAlbumFirstPhoto() {
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  const messages = rowsFor("menaWhatsAppMessages");
  messages.splice(1);
  const first = messages[0];
  Object.assign(first, {
    messageType: "imageMessage",
    textBody: null,
    caption: "ساعة NAVIFORCE",
    mediaAvailable: true,
    mediaDownloadStatus: "stored",
    mediaGroupId: "album-live",
    mediaGroupSource: "protocol_association",
    mediaGroupIsAlbum: true,
    mediaGroupExpectedCount: null,
    createdAt: new Date(),
  });
  addStoredMediaRow(first.id);
  job().messageId = first.id;
  job().createdAt = new Date();
  job().updatedAt = new Date();
}

test("a captioned first album photo waits for the album quiet window without calling AI", async () => {
  const previousSettle = process.env.WHATSAPP_ALBUM_SETTLE_MS;
  process.env.WHATSAPP_ALBUM_SETTLE_MS = "15000";
  let extractionCalls = 0;
  globalThis.__onAlbumExtraction = () => {
    extractionCalls += 1;
  };
  try {
    seedRecentCaptionedAlbumFirstPhoto();
    await processProductExtractionJob(job());
    assert.equal(job().status, "waiting_media");
    assert.equal(job().lastError, "WHATSAPP_ALBUM_SETTLING");
    assert.equal(suggestions().length, 0);
    assert.equal(extractionCalls, 0);
  } finally {
    delete globalThis.__onAlbumExtraction;
    if (previousSettle === undefined)
      delete process.env.WHATSAPP_ALBUM_SETTLE_MS;
    else process.env.WHATSAPP_ALBUM_SETTLE_MS = previousSettle;
  }
});

test("a stable album is read once and its sibling jobs are already covered", async () => {
  const previousSettle = process.env.WHATSAPP_ALBUM_SETTLE_MS;
  process.env.WHATSAPP_ALBUM_SETTLE_MS = "15000";
  let extractionCalls = 0;
  globalThis.__onAlbumExtraction = () => {
    extractionCalls += 1;
  };
  try {
    seed();
    rowsFor("menaWhatsAppContentAssociations").length = 0;
    const old = new Date(Date.now() - 60_000);
    const messages = rowsFor("menaWhatsAppMessages");
    for (const [index, row] of messages.entries()) {
      Object.assign(row, {
        messageType: "imageMessage",
        textBody: null,
        caption: row.id === "name" ? "ساعة NAVIFORCE" : null,
        mediaAvailable: true,
        mediaDownloadStatus: "stored",
        mediaGroupId: "album-stable",
        mediaGroupSource: "protocol_association",
        mediaGroupIsAlbum: true,
        mediaGroupExpectedCount: null,
        createdAt: new Date(old.getTime() + index * 1000),
      });
      addStoredMediaRow(row.id, index);
    }
    job().messageId = "name";
    job().createdAt = old;
    job().updatedAt = old;

    await processProductExtractionJob(job());
    assert.equal(job().status, "complete");
    assert.equal(suggestions().length, 1);
    assert.equal(suggestions()[0].version, 1);
    assert.equal(sources().length, messages.length);
    assert.equal(extractionCalls, 1);

    rowsFor("whatsappProductExtractionJobs").push({
      id: "job-sibling",
      ownerId: "owner",
      workspaceId,
      messageId: "price",
      status: "pending",
      stage: "received",
      attempts: 0,
      requestGeneration: 0,
      claimToken: null,
      rulesetVersion: "v1",
      idempotencyKey: "sibling-key",
      nextRunAt: old,
      createdAt: old,
      updatedAt: old,
    });
    const siblingJob = rowsFor("whatsappProductExtractionJobs").find(
      (row) => row.id === "job-sibling",
    );
    await processProductExtractionJob(siblingJob);
    assert.equal(siblingJob.status, "complete");
    assert.equal(siblingJob.reasonCode, "SKIPPED_ALREADY_COVERED");
    assert.equal(suggestions().length, 1);
    assert.equal(extractionCalls, 1);
  } finally {
    delete globalThis.__onAlbumExtraction;
    if (previousSettle === undefined)
      delete process.env.WHATSAPP_ALBUM_SETTLE_MS;
    else process.env.WHATSAPP_ALBUM_SETTLE_MS = previousSettle;
  }
});

test("a standalone captioned image is not delayed by the album quiet gate", async () => {
  let extractionCalls = 0;
  globalThis.__onAlbumExtraction = () => {
    extractionCalls += 1;
  };
  try {
    seed();
    rowsFor("menaWhatsAppContentAssociations").length = 0;
    const messages = rowsFor("menaWhatsAppMessages");
    messages.splice(1);
    Object.assign(messages[0], {
      messageType: "imageMessage",
      textBody: null,
      caption: "ساعة NAVIFORCE",
      mediaAvailable: true,
      mediaDownloadStatus: "stored",
      mediaGroupId: null,
      mediaGroupSource: null,
      createdAt: new Date(),
    });
    addStoredMediaRow(messages[0].id);
    job().messageId = messages[0].id;
    job().createdAt = new Date();
    job().updatedAt = new Date();

    await processProductExtractionJob(job());
    assert.equal(job().status, "complete");
    assert.equal(suggestions().length, 1);
    assert.equal(extractionCalls, 1);
  } finally {
    delete globalThis.__onAlbumExtraction;
  }
});

test("accepting two members of the same confirmed album does not create a redundant intra-album bundle", async () => {
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  rowsFor("whatsappProductExtractionJobs").length = 0;
  for (const row of rowsFor("menaWhatsAppMessages")) {
    if (row.id === "price" || row.id === "image") {
      row.mediaGroupId = "album-shared";
      row.mediaGroupSource = "protocol_association";
    }
  }
  const result = await decideWhatsAppContentAssociation({
    workspaceId,
    decidedBy: "merchant",
    firstMessageId: "price",
    secondMessageId: "image",
    decision: "accepted",
  });
  assert.equal(result.decision, "accepted");
  assert.equal(result.contentBundleId, null);
  assert.equal(rowsFor("menaWhatsAppContentAssociations").length, 0);
});

test("linking a caption to an album photo unifies with any existing bundle on another sibling of that album", async () => {
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  rowsFor("whatsappProductExtractionJobs").length = 0;
  for (const row of rowsFor("menaWhatsAppMessages")) {
    if (row.id === "price" || row.id === "color" || row.id === "image") {
      row.mediaGroupId = "album-live";
      row.mediaGroupSource = "protocol_association";
    }
  }
  // Legacy intra-album bundle on siblings `price` <-> `color`.
  rowsFor("menaWhatsAppContentAssociations").push({
    id: "legacy-intra",
    ownerId: "owner-1",
    workspaceId,
    instanceName: "instance-a",
    groupId: "group-a",
    leftMessageId: "color",
    rightMessageId: "price",
    decision: "accepted",
    contentBundleId: "bundle-legacy",
    decidedBy: "merchant",
    createdAt: new Date("2026-12-01T21:11:00.000Z"),
    updatedAt: new Date("2026-12-01T21:11:00.000Z"),
  });
  // Auto-association now links caption `name` to album sibling `image`.
  const result = await decideWhatsAppContentAssociation({
    workspaceId,
    decidedBy: "whatsapp-auto-association",
    firstMessageId: "name",
    secondMessageId: "image",
    decision: "accepted",
  });
  assert.equal(result.decision, "accepted");
  assert.equal(result.contentBundleId, "bundle-legacy");
  const distinctBundleIds = new Set(
    rowsFor("menaWhatsAppContentAssociations").map(
      (row) => row.contentBundleId,
    ),
  );
  assert.deepEqual([...distinctBundleIds], ["bundle-legacy"]);
});

test("accepting a link in manual mode reopens extraction when one side was already extracted earlier", async () => {
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  rowsFor("whatsappProductExtractionJobs").length = 0;
  rowsFor("menaWhatsAppGroupSelections")[0].productAutoExtract = false;
  rowsFor("productExtractionSources").push({
    id: "prior-src",
    workspaceId,
    suggestionId: "prior-sug",
    messageId: "name",
  });
  await decideWhatsAppContentAssociation({
    workspaceId,
    decidedBy: "whatsapp-auto-association",
    firstMessageId: "name",
    secondMessageId: "image",
    decision: "accepted",
  });
  assert.equal(rowsFor("whatsappProductExtractionJobs").length, 2);
  assert.ok(
    rowsFor("whatsappProductExtractionJobs").every(
      (row) => row.status === "pending",
    ),
    "expected the merged bundle to be reopened for re-extraction",
  );
});

test("four positive photo readings yield one incomplete review, never combine contradictory or missing readings", async () => {
  const { photoOnlyReview } = await import("./whatsapp-product-extraction.ts");
  const ids = ["a", "b", "c", "d"];
  const candidates = ids.map((id) => ({
    classification: "not_product",
    sourceMessageIds: [id],
    data: { name: null, price: null },
  }));
  const readings = ids.map(() => ({
    isProduct: true,
    brand: "SCARLETT",
    model: "SC-1589",
    category: "مطبخ",
  }));
  const candidate = photoOnlyReview(candidates, readings, ids, 4);
  assert.equal(candidate.complete, false);
  assert.equal(candidate.data.photoOnly, true);
  assert.equal(candidate.data.price, null);
  assert.deepEqual(candidate.sourceMessageIds, ids);
  assert.equal(photoOnlyReview(candidates, readings.slice(1), ids, 4), null);
  for (const change of [
    { isProduct: false },
    { model: "SC-1789" },
    { isLogoOnly: true },
  ]) {
    assert.equal(
      photoOnlyReview(
        candidates,
        [{ ...readings[0], ...change }, ...readings.slice(1)],
        ids,
        4,
      ),
      null,
    );
  }
});

test("conflicting members park a saved bundle before extraction without changing edges", async () => {
  seed();
  const messages = rowsFor("menaWhatsAppMessages");
  messages.find((m) => m.id === "name").textBody = "فرن غاز بسعر 4000 ريال";
  messages.find((m) => m.id === "price").textBody = "خيمة تخييم بسعر 4000 ريال";
  const edges = structuredClone(rowsFor("menaWhatsAppContentAssociations"));
  await processProductExtractionJob(job());
  assert.equal(job().status, "waiting_association");
  assert.equal(job().lastError, "WHATSAPP_BUNDLE_CATEGORY_CONFLICT");
  assert.equal(suggestions().length, 0);
  assert.deepEqual(rowsFor("menaWhatsAppContentAssociations"), edges);
});

test("terminal failure sets deadLetterAt while requeue, reopen, and waiting transitions clear it", async () => {
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  const messages = rowsFor("menaWhatsAppMessages");
  messages.splice(1);
  Object.assign(messages[0], {
    messageType: "imageMessage",
    textBody: null,
    caption: null,
    mediaAvailable: true,
    mediaDownloadStatus: "failed",
  });
  assert.equal(job().deadLetterAt ?? null, null);

  await processProductExtractionJob(job());
  assert.equal(job().status, "failed");
  assert.equal(job().reasonCode, "FAILED_MEDIA_UNRECOVERABLE");
  assert.ok(job().deadLetterAt instanceof Date);

  // Requeueing a failed job in automatic mode resets status to pending and clears deadLetterAt.
  rowsFor("menaWhatsAppGroupSelections")[0].productAutoExtract = true;
  await requeueWhatsAppProductMessage(workspaceId, "name");
  assert.equal(job().status, "pending");
  assert.equal(job().deadLetterAt, null);

  // Reopening a failed job via group review also clears deadLetterAt.
  job().status = "failed";
  job().deadLetterAt = new Date("2026-12-15T00:00:00.000Z");
  await reopenWhatsAppProductExtractionGroup({
    workspaceId,
    messageIds: ["name"],
    reason: "manual_reprocess",
  });
  assert.equal(job().status, "pending");
  assert.equal(job().deadLetterAt, null);

  // Parking in waiting_media clears any stale deadLetterAt.
  messages[0].mediaDownloadStatus = "pending";
  job().status = "processing";
  job().deadLetterAt = new Date("2026-12-15T00:00:00.000Z");
  await processProductExtractionJob(job());
  assert.equal(job().status, "waiting_media");
  assert.equal(job().deadLetterAt, null);
});

test("textless failed video records NEEDS_TEXT without deleting the video row, and pending captioned video extracts immediately", async () => {
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  const messages = rowsFor("menaWhatsAppMessages");
  messages.splice(1);
  Object.assign(messages[0], {
    messageType: "videoMessage",
    textBody: null,
    caption: null,
    mediaAvailable: true,
    mediaDownloadStatus: "failed",
  });
  await processProductExtractionJob(job());
  assert.equal(job().status, "complete");
  assert.equal(job().reasonCode, "NEEDS_TEXT");
  assert.equal(job().deadLetterAt ?? null, null);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].messageType, "videoMessage");
  assert.equal(messages[0].mediaDownloadStatus, "failed");

  // Pending video with caption proceeds immediately without waiting_media.
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  const captioned = rowsFor("menaWhatsAppMessages");
  captioned.splice(1);
  Object.assign(captioned[0], {
    messageType: "videoMessage",
    textBody: null,
    caption: "خلاط كهربائي 12000 ريال",
    mediaAvailable: true,
    mediaDownloadStatus: "pending",
  });
  await processProductExtractionJob(job());
  assert.notEqual(job().status, "waiting_media");
  assert.equal(suggestions().length, 1);
});

test("not_required media never stalls waiting_media and skipped album video counts toward completion", async () => {
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  const messages = rowsFor("menaWhatsAppMessages");
  messages.splice(1);
  Object.assign(messages[0], {
    messageType: "imageMessage",
    textBody: "سماعة بلوتوث 4500 ريال",
    mediaAvailable: true,
    mediaDownloadStatus: "not_required",
  });
  await processProductExtractionJob(job());
  assert.notEqual(job().status, "waiting_media");
  assert.equal(suggestions().length, 1);

  // Confirmed album of 3: 2 stored photos + 1 skipped video completes immediately.
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  const albumMessages = rowsFor("menaWhatsAppMessages");
  albumMessages.splice(3);
  const oldTs = new Date(Date.now() - 2 * 60_000);
  Object.assign(albumMessages[0], {
    id: "name",
    messageType: "imageMessage",
    textBody: "طقم عطر فاخر 9000 ريال",
    mediaAvailable: true,
    mediaDownloadStatus: "stored",
    mediaGroupId: "album-vid",
    mediaGroupSource: "protocol_association",
    mediaGroupExpectedCount: 3,
    messageTimestamp: oldTs,
    createdAt: oldTs,
  });
  Object.assign(albumMessages[1], {
    id: "img2",
    messageType: "imageMessage",
    textBody: null,
    caption: null,
    mediaAvailable: true,
    mediaDownloadStatus: "stored",
    mediaGroupId: "album-vid",
    mediaGroupSource: "protocol_association",
    mediaGroupExpectedCount: 3,
    messageTimestamp: oldTs,
    createdAt: oldTs,
  });
  Object.assign(albumMessages[2], {
    id: "vid3",
    messageType: "videoMessage",
    textBody: null,
    caption: null,
    mediaAvailable: false,
    mediaDownloadStatus: "not_required",
    mediaGroupId: "album-vid",
    mediaGroupSource: "protocol_association",
    mediaGroupExpectedCount: 3,
    messageTimestamp: oldTs,
    createdAt: oldTs,
  });
  addStoredMediaRow("name", 0);
  addStoredMediaRow("img2", 0);
  await processProductExtractionJob(job());
  assert.notEqual(job().status, "waiting_media");
  assert.equal(suggestions()[0].extractedData.album_completion, "complete");

  // Confirmed album of 2: 1 stored photo + 1 pending video proceeds without claiming complete or sealed_partial.
  seed();
  rowsFor("menaWhatsAppContentAssociations").length = 0;
  const pendingAlbum = rowsFor("menaWhatsAppMessages");
  pendingAlbum.splice(2);
  Object.assign(pendingAlbum[0], {
    id: "name",
    messageType: "imageMessage",
    textBody: "ساعة كلاسيك 7000 ريال",
    mediaAvailable: true,
    mediaDownloadStatus: "stored",
    mediaGroupId: "album-vid-pending",
    mediaGroupSource: "protocol_association",
    mediaGroupExpectedCount: 2,
    messageTimestamp: oldTs,
    createdAt: oldTs,
  });
  Object.assign(pendingAlbum[1], {
    id: "vid2",
    messageType: "videoMessage",
    textBody: null,
    caption: null,
    mediaAvailable: true,
    mediaDownloadStatus: "pending",
    mediaGroupId: "album-vid-pending",
    mediaGroupSource: "protocol_association",
    mediaGroupExpectedCount: 2,
    messageTimestamp: oldTs,
    createdAt: oldTs,
  });
  addStoredMediaRow("name", 0);
  await processProductExtractionJob(job());
  assert.notEqual(job().status, "waiting_media");
  assert.equal(suggestions()[0].extractedData.album_completion, "unknown");
});

test("album media wait backs off from 1m to 2m to 5m as the wait ages", async () => {
  const { resolveProductMediaWaitIntervalMs } =
    await import("./whatsapp-product-extraction.ts");
  const minute = 60_000;
  assert.equal(resolveProductMediaWaitIntervalMs(0), minute);
  assert.equal(resolveProductMediaWaitIntervalMs(minute), minute);
  assert.equal(resolveProductMediaWaitIntervalMs(2 * minute - 1), minute);
  assert.equal(resolveProductMediaWaitIntervalMs(2 * minute), 2 * minute);
  assert.equal(resolveProductMediaWaitIntervalMs(5 * minute), 2 * minute);
  assert.equal(resolveProductMediaWaitIntervalMs(6 * minute), 5 * minute);
  assert.equal(resolveProductMediaWaitIntervalMs(60 * minute), 5 * minute);
  // A job whose clock read wrong still gets the queue-pace interval, never a
  // negative or infinite wait.
  assert.equal(resolveProductMediaWaitIntervalMs(-1), minute);
  assert.equal(resolveProductMediaWaitIntervalMs(Number.NaN), minute);
});

test("a new generation during media preparation stops the obsolete paid call", async () => {
  seed();
  Object.assign(job(), {
    status: "processing",
    stage: "received",
    claimToken: "old",
    requestGeneration: 1,
  });
  let calls = 0;
  globalThis.__onAlbumExtraction = () => {
    calls++;
  };
  globalThis.__onVisionCheck = () => {
    if (job().stage === "extraction") job().requestGeneration = 2;
  };
  try {
    await processProductExtractionJob({ ...job() });
    assert.equal(job().requestGeneration, 2);
    assert.equal(calls, 0);
    assert.equal(job().status, "pending");
    assert.equal(suggestions().length, 0);
  } finally {
    delete globalThis.__onVisionCheck;
    delete globalThis.__onAlbumExtraction;
  }
});

for (const code of ["40001", "40P01", "23505", "ECONNRESET"]) {
  test(`persistence after extraction: ${code} only retries confirmed transaction conflicts`, async (t) => {
    seed();
    let calls = 0;
    const original = db.execute;
    const conflict = Object.assign(new Error("database failure"), { code });
    const failure =
      code === "40P01"
        ? new Error("Failed query:", { cause: conflict })
        : conflict;
    let attempts = 0;
    globalThis.__onAlbumExtraction = () => {
      calls++;
      db.execute = async () => {
        if (++attempts === 1) throw failure;
      };
    };
    t.after(() => {
      delete globalThis.__onAlbumExtraction;
      db.execute = original;
    });
    if (code === "40001" || code === "40P01") {
      await processProductExtractionJob(job());
      assert.equal(attempts, 2);
      assert.equal(suggestions().length, 1);
    } else {
      await assert.rejects(
        processProductExtractionJob(job()),
        (error) => error === failure,
      );
      assert.equal(attempts, 1);
    }
    assert.equal(calls, 1);
  });
}
