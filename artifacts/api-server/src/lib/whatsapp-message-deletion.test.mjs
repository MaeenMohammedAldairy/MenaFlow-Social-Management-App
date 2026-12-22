import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test, { mock } from "node:test";

const here = path.dirname(fileURLToPath(import.meta.url));
const MESSAGES_TABLE = {
  __name: "mena_whatsapp_messages",
  id: { name: "id", key: "id" },
  workspaceId: { name: "workspace_id", key: "workspaceId" },
  instanceName: { name: "instance_name", key: "instanceName" },
  groupId: { name: "group_id", key: "groupId" },
  remoteMessageId: { name: "remote_message_id", key: "remoteMessageId" },
  messageStatus: { name: "message_status", key: "messageStatus" },
  mediaAvailable: { name: "media_available", key: "mediaAvailable" },
  mediaDownloadStatus: {
    name: "media_download_status",
    key: "mediaDownloadStatus",
  },
  mediaDownloadError: {
    name: "media_download_error",
    key: "mediaDownloadError",
  },
  mediaGroupId: { name: "media_group_id", key: "mediaGroupId" },
  sourceMediaPayload: {
    name: "source_media_payload",
    key: "sourceMediaPayload",
  },
  updatedAt: { name: "updated_at", key: "updatedAt" },
};
const MEDIA_TABLE = {
  __name: "mena_whatsapp_message_media",
  workspaceId: { name: "workspace_id", key: "workspaceId" },
  instanceName: { name: "instance_name", key: "instanceName" },
  messageId: { name: "message_id", key: "messageId" },
  downloadStatus: { name: "download_status", key: "downloadStatus" },
  nextAttemptAt: { name: "next_attempt_at", key: "nextAttemptAt" },
  updatedAt: { name: "updated_at", key: "updatedAt" },
};

mock.module("drizzle-orm", {
  namedExports: {
    and: (...args) => ({ op: "and", args }),
    or: (...args) => ({ op: "or", args }),
    eq: (col, val) => ({ op: "eq", col, val }),
    ne: (col, val) => ({ op: "ne", col, val }),
    inArray: (col, vals) => ({ op: "inArray", col, vals }),
    isNotNull: (col) => ({ op: "isNotNull", col }),
    sql: (strings, ...values) => ({ op: "sql", strings, values }),
  },
});
mock.module("@workspace/db", {
  namedExports: {
    db: {},
    menaWhatsAppMessages: MESSAGES_TABLE,
    menaWhatsAppMessageMedia: MEDIA_TABLE,
  },
});
mock.module("./logger.ts", {
  namedExports: {
    logger: { warn() {}, info() {}, error() {}, debug() {} },
  },
});
mock.module("./whatsapp-product-extraction.ts", {
  namedExports: {
    requeueWhatsAppProductBundle: async () => 0,
  },
});

const deletion = await import("./whatsapp-message-deletion.ts");

function evalPredicate(row, pred) {
  if (!pred) return true;
  switch (pred.op) {
    case "and":
      return pred.args.every((arg) => evalPredicate(row, arg));
    case "or":
      return pred.args.some((arg) => evalPredicate(row, arg));
    case "eq":
      return row[pred.col.key] === pred.val;
    case "ne":
      return row[pred.col.key] !== pred.val;
    case "inArray":
      return pred.vals.includes(row[pred.col.key]);
    case "isNotNull":
      return row[pred.col.key] !== null && row[pred.col.key] !== undefined;
    default:
      throw new Error(`Unsupported mock predicate op: ${pred.op}`);
  }
}

function makeFakeDb({
  existingMessages = [],
  pendingMediaRows = [],
  beforeUpdate,
} = {}) {
  const messages = existingMessages.map((row) => ({
    workspaceId: "ws-1",
    instanceName: "inst-1",
    groupId: "grp-1",
    mediaAvailable: row.mediaDownloadStatus !== "not_required",
    mediaDownloadError: null,
    mediaGroupId: null,
    sourceMediaPayload: row.mediaDownloadStatus === "pending" ? [{}] : null,
    ...row,
  }));
  const media = pendingMediaRows.map((row) => ({
    workspaceId: "ws-1",
    instanceName: "inst-1",
    nextAttemptAt: row.downloadStatus === "pending" ? new Date() : null,
    ...row,
  }));
  const ops = { selects: [], updates: [], inserts: [] };

  const applyUpdate = (table, values, predicate) => {
    ops.updates.push({ table: table.__name, values, predicate });
    const store = table === MESSAGES_TABLE ? messages : media;
    const matched = [];
    for (const row of store) {
      if (!evalPredicate(row, predicate)) continue;
      const wasPending = row.mediaDownloadStatus === "pending";
      for (const [k, v] of Object.entries(values)) {
        if (v && typeof v === "object" && v.op === "sql") {
          const text = v.strings.join("");
          if (k === "mediaAvailable" && text.includes("THEN false")) {
            row.mediaAvailable = wasPending ? false : row.mediaAvailable;
          } else if (
            k === "mediaDownloadStatus" &&
            text.includes("THEN 'not_required'")
          ) {
            row.mediaDownloadStatus = wasPending
              ? "not_required"
              : row.mediaDownloadStatus;
          } else if (k === "mediaDownloadError" && text.includes("THEN NULL")) {
            row.mediaDownloadError = wasPending ? null : row.mediaDownloadError;
          } else {
            throw new Error(`Unsupported mock SQL expression for ${k}`);
          }
        } else {
          row[k] = v;
        }
      }
      matched.push({ ...row });
    }
    return matched;
  };

  const project = (rows, shape) => {
    if (!shape) return rows;
    return rows.map((row) => {
      const out = {};
      for (const [alias, col] of Object.entries(shape)) {
        out[alias] = row[col.key];
      }
      return out;
    });
  };

  const dbClient = {
    select(shape) {
      return {
        from(table) {
          return {
            async where(predicate) {
              ops.selects.push({ table: table.__name, predicate });
              const store = table === MESSAGES_TABLE ? messages : media;
              return project(
                store.filter((row) => evalPredicate(row, predicate)),
                shape,
              );
            },
          };
        },
      };
    },
    insert(table) {
      return {
        values(rows) {
          const list = Array.isArray(rows) ? rows : [rows];
          return {
            onConflictDoNothing() {
              return {
                async returning(shape) {
                  ops.inserts.push({ table: table.__name, rows: list });
                  const store = table === MESSAGES_TABLE ? messages : media;
                  const inserted = [];
                  for (const row of list) {
                    const conflict = store.some(
                      (existing) =>
                        existing.workspaceId === row.workspaceId &&
                        existing.instanceName === row.instanceName &&
                        existing.groupId === row.groupId &&
                        existing.remoteMessageId === row.remoteMessageId,
                    );
                    if (conflict) continue;
                    store.push({ ...row });
                    inserted.push(row);
                  }
                  return project(inserted, shape);
                },
              };
            },
          };
        },
      };
    },
    update(table) {
      return {
        set(values) {
          return {
            where(predicate) {
              const exec = async () => {
                if (beforeUpdate) await beforeUpdate(table.__name);
                // Execute check-and-mutate atomically in one JS turn to mirror
                // PostgreSQL READ COMMITTED row-level re-evaluation on UPDATE.
                return applyUpdate(table, values, predicate);
              };
              return {
                then: (resolve, reject) => exec().then(resolve, reject),
                returning: async (shape) => project(await exec(), shape),
              };
            },
          };
        },
      };
    },
  };
  return { dbClient, ops, messages, media };
}

test("detects MESSAGES_DELETE, deleted status, and REVOKE protocol messages", () => {
  assert.equal(
    deletion.isWhatsAppDeleteOrRevokeEvent("MESSAGES_DELETE", {}, {}),
    true,
  );
  assert.equal(
    deletion.isWhatsAppDeleteOrRevokeEvent(
      "MESSAGES_UPDATE",
      { status: "DELETED" },
      {},
    ),
    true,
  );
  assert.equal(
    deletion.isWhatsAppDeleteOrRevokeEvent("MESSAGES_UPSERT", null, {
      ephemeralMessage: {
        message: { protocolMessage: { type: 0, key: { id: "ORIG_1" } } },
      },
    }),
    true,
  );
  assert.equal(
    deletion.isWhatsAppDeleteOrRevokeEvent("MESSAGES_UPSERT", null, {
      protocolMessage: { type: "revoke", key: { id: "ORIG_2" } },
    }),
    true,
  );
  assert.equal(
    deletion.isWhatsAppDeleteOrRevokeEvent("MESSAGES_UPSERT", null, {
      conversation: "hello",
    }),
    false,
  );
});

test("extracts target message id strictly from protocolMessage.key.id for REVOKE", () => {
  assert.equal(
    deletion.extractWhatsAppDeleteTargetId(
      "MESSAGES_UPSERT",
      { id: "REVOKE_ENVELOPE_ID" },
      null,
      { protocolMessage: { type: 0, key: { id: "TARGET_MSG_ID" } } },
    ),
    "TARGET_MSG_ID",
  );
  // Missing protocolMessage.key.id must NOT fall back to the revoke envelope id.
  assert.equal(
    deletion.extractWhatsAppDeleteTargetId(
      "MESSAGES_UPSERT",
      { id: "REVOKE_ENVELOPE_ID" },
      null,
      { protocolMessage: { type: "REVOKE" } },
    ),
    null,
  );
  assert.equal(
    deletion.extractWhatsAppDeleteTargetId(
      "MESSAGES_DELETE",
      { id: "DEL_1" },
      { id: "DEL_1" },
      {},
    ),
    "DEL_1",
  );
});

test("collects history revoke targets and marks out-of-order upserts deleted in the same batch", () => {
  const records = [
    // Revoke arrives BEFORE original message in history slice.
    {
      key: { id: "PROTO_1" },
      message: { protocolMessage: { type: 0, key: { id: "MSG_A" } } },
    },
    { key: { id: "MSG_A" }, message: { conversation: "original" } },
    { key: { id: "MSG_B" }, status: "deleted" },
    { key: { id: "MSG_C" }, message: { conversation: "kept" } },
  ];
  const targets = deletion.collectWhatsAppHistoryRevokeTargetIds(records);
  assert.deepEqual([...targets].sort(), ["MSG_A", "MSG_B"]);
  assert.equal(deletion.isWhatsAppHistoryRevokeRecord(records[0]), true);
  assert.equal(deletion.isWhatsAppHistoryRevokeRecord(records[1]), false);

  const preparedA = deletion.prepareWhatsAppHistoryImportPayload(
    records[1],
    "MSG_A",
    targets,
  );
  assert.equal(preparedA.messageStatus, "deleted");
  const preparedC = deletion.prepareWhatsAppHistoryImportPayload(
    records[3],
    "MSG_C",
    targets,
  );
  assert.equal(preparedC.messageStatus, undefined);
});

test("delete before upsert (rowCount === 0) logs structured warning and skips media update/requeue", async () => {
  const { dbClient, ops } = makeFakeDb({ existingMessages: [] });
  const warnings = [];
  const requeued = [];
  const result = await deletion.markWhatsAppGroupMessagesDeleted({
    workspaceId: "ws-1",
    instanceName: "inst-1",
    groupId: "grp-1",
    groupJid: "123@g.us",
    remoteMessageIds: ["MISSING_1", "MISSING_1", "  "],
    source: "webhook",
    dbClient,
    requeueBundle: async (ws, msg) => requeued.push({ ws, msg }),
    log: { warn: (meta, msg) => warnings.push({ meta, msg }), info() {} },
  });

  assert.equal(result.requested, 1);
  assert.deepEqual(result.unmatchedRemoteMessageIds, ["MISSING_1"]);
  assert.deepEqual(result.markedDeletedIds, []);
  assert.equal(result.requeuedCount, 0);
  // Single atomic conditional UPDATE RETURNING matched 0 rows; no media update or second sweep.
  assert.equal(ops.updates.length, 1);
  assert.equal(ops.updates[0].table, "mena_whatsapp_messages");
  assert.equal(requeued.length, 0);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].msg, "WHATSAPP_DELETE_TARGET_NOT_FOUND");
  assert.deepEqual(warnings[0].meta.unmatchedRemoteMessageIds, ["MISSING_1"]);
});

test("delete before upsert with an owner writes a tombstone, reports matched, and never requeues", async () => {
  const { dbClient, ops, messages } = makeFakeDb({ existingMessages: [] });
  const warnings = [];
  const requeued = [];
  const result = await deletion.markWhatsAppGroupMessagesDeleted({
    workspaceId: "ws-1",
    ownerId: "owner-1",
    instanceName: "inst-1",
    groupId: "grp-1",
    groupJid: "123@g.us",
    remoteMessageIds: ["MISSING_1"],
    source: "webhook",
    dbClient,
    requeueBundle: async (ws, msg) => requeued.push({ ws, msg }),
    log: { warn: (meta, msg) => warnings.push({ meta, msg }), info() {} },
  });

  assert.deepEqual(result.unmatchedRemoteMessageIds, []);
  assert.equal(result.markedDeletedIds.length, 1);
  assert.equal(result.requeuedCount, 0);
  assert.equal(requeued.length, 0);
  assert.equal(warnings.length, 0);
  assert.equal(ops.inserts.length, 1);
  const tombstone = messages.find((row) => row.remoteMessageId === "MISSING_1");
  assert.ok(tombstone, "tombstone row persisted");
  assert.equal(tombstone.messageType, "deletedTombstone");
  assert.equal(tombstone.messageStatus, "deleted");
  assert.equal(tombstone.mediaDownloadStatus, "not_required");
  assert.equal(tombstone.ownerId, "owner-1");
  assert.equal(
    tombstone.id,
    deletion.whatsAppDeletedTombstoneId({
      workspaceId: "ws-1",
      instanceName: "inst-1",
      groupId: "grp-1",
      remoteMessageId: "MISSING_1",
    }),
  );

  // A replayed delete finds the tombstone already deleted, so no second
  // insert is attempted and nothing is requeued.
  const replay = await deletion.markWhatsAppGroupMessagesDeleted({
    workspaceId: "ws-1",
    ownerId: "owner-1",
    instanceName: "inst-1",
    groupId: "grp-1",
    groupJid: "123@g.us",
    remoteMessageIds: ["MISSING_1"],
    source: "webhook",
    dbClient,
    requeueBundle: async (ws, msg) => requeued.push({ ws, msg }),
    log: { warn: (meta, msg) => warnings.push({ meta, msg }), info() {} },
  });
  assert.deepEqual(replay.unmatchedRemoteMessageIds, []);
  assert.equal(requeued.length, 0);
  assert.equal(warnings.length, 0);
});

test("clears sourceMediaPayload, marks pending child media not_required, and skips requeuing already-deleted rows even when stale media is cleaned", async () => {
  const { dbClient, ops, messages, media } = makeFakeDb({
    existingMessages: [
      {
        id: "m-1",
        remoteMessageId: "REM_1",
        messageStatus: "received",
        mediaDownloadStatus: "pending",
        mediaGroupId: null,
      },
      {
        id: "m-2",
        remoteMessageId: "REM_2",
        messageStatus: "deleted",
        mediaDownloadStatus: "not_required",
        sourceMediaPayload: [{ leftover: true }],
        mediaGroupId: null,
      },
    ],
    pendingMediaRows: [
      { messageId: "m-1", downloadStatus: "pending" },
      { messageId: "m-1", downloadStatus: "stored" },
      { messageId: "m-2", downloadStatus: "pending" },
    ],
  });
  const warnings = [];
  const requeued = [];
  const result = await deletion.markWhatsAppGroupMessagesDeleted({
    workspaceId: "ws-1",
    instanceName: "inst-1",
    groupId: "grp-1",
    groupJid: "123@g.us",
    remoteMessageIds: ["REM_1", "REM_2", "REM_MISSING"],
    source: "webhook",
    dbClient,
    requeueBundle: async (ws, msg) => requeued.push({ ws, msg }),
    log: { warn: (meta, msg) => warnings.push({ meta, msg }), info() {} },
  });

  assert.deepEqual(result.markedDeletedIds, ["m-1"]);
  assert.deepEqual(result.alreadyDeletedIds, ["m-2"]);
  assert.deepEqual(result.cleanedMediaMessageIds.sort(), ["m-1", "m-2"]);
  assert.deepEqual(result.unmatchedRemoteMessageIds, ["REM_MISSING"]);
  assert.equal(messages[0].messageStatus, "deleted");
  assert.equal(messages[0].mediaAvailable, false);
  assert.equal(messages[0].mediaDownloadStatus, "not_required");
  assert.equal(messages[0].sourceMediaPayload, null);
  assert.equal(messages[1].sourceMediaPayload, null);
  assert.equal(media[0].downloadStatus, "not_required");
  assert.equal(media[1].downloadStatus, "stored");
  assert.equal(media[2].downloadStatus, "not_required");
  // Only m-1 transitioned into `deleted`; m-2 must NOT be requeued.
  assert.deepEqual(requeued, [{ ws: "ws-1", msg: "m-1" }]);
  assert.equal(result.requeuedCount, 1);
  assert.equal(ops.updates.length, 3);
  assert.equal(warnings.length, 1);
});

test("M2-1: first delete uses UPDATE RETURNING without prior SELECT, repeat delete does not requeue, and stored media stays intact", async () => {
  const { dbClient, ops, messages, media } = makeFakeDb({
    existingMessages: [
      {
        id: "m-once",
        remoteMessageId: "REM_ONCE",
        messageStatus: "received",
        mediaAvailable: true,
        mediaDownloadStatus: "stored",
        sourceMediaPayload: null,
        mediaGroupId: "alb-9",
      },
    ],
    pendingMediaRows: [{ messageId: "m-once", downloadStatus: "stored" }],
  });
  const requeued = [];
  const first = await deletion.markWhatsAppGroupMessagesDeleted({
    workspaceId: "ws-1",
    instanceName: "inst-1",
    groupId: "grp-1",
    groupJid: "123@g.us",
    remoteMessageIds: ["REM_ONCE"],
    source: "webhook",
    dbClient,
    requeueBundle: async (ws, msg) => requeued.push({ ws, msg }),
  });
  assert.deepEqual(first.markedDeletedIds, ["m-once"]);
  assert.deepEqual(first.alreadyDeletedIds, []);
  assert.equal(first.requeuedCount, 1);
  assert.equal(ops.selects.length, 0);
  assert.equal(messages[0].mediaDownloadStatus, "stored");
  assert.equal(media[0].downloadStatus, "stored");

  const second = await deletion.markWhatsAppGroupMessagesDeleted({
    workspaceId: "ws-1",
    instanceName: "inst-1",
    groupId: "grp-1",
    groupJid: "123@g.us",
    remoteMessageIds: ["REM_ONCE"],
    source: "webhook",
    dbClient,
    requeueBundle: async (ws, msg) => requeued.push({ ws, msg }),
  });
  assert.deepEqual(second.markedDeletedIds, []);
  assert.deepEqual(second.alreadyDeletedIds, ["m-once"]);
  assert.equal(second.requeuedCount, 0);
  assert.deepEqual(requeued, [{ ws: "ws-1", msg: "m-once" }]);
});

test("M2-1: two concurrent deletes of the same message requeue its bundle only once (mocked atomic UPDATE RETURNING)", async () => {
  let arrived = 0;
  let releaseBarrier;
  const barrier = new Promise((resolve) => {
    releaseBarrier = resolve;
  });
  const { dbClient } = makeFakeDb({
    existingMessages: [
      {
        id: "m-race",
        remoteMessageId: "REM_RACE",
        messageStatus: "received",
        mediaDownloadStatus: "pending",
        mediaGroupId: "alb-race",
      },
    ],
    pendingMediaRows: [{ messageId: "m-race", downloadStatus: "pending" }],
    beforeUpdate: async (tableName) => {
      if (tableName === "mena_whatsapp_messages" && arrived < 2) {
        arrived += 1;
        if (arrived === 2) releaseBarrier();
        await barrier;
      }
    },
  });
  const requeued = [];
  const [r1, r2] = await Promise.all([
    deletion.markWhatsAppGroupMessagesDeleted({
      workspaceId: "ws-1",
      instanceName: "inst-1",
      groupId: "grp-1",
      groupJid: "123@g.us",
      remoteMessageIds: ["REM_RACE"],
      source: "webhook",
      dbClient,
      requeueBundle: async (ws, msg) => requeued.push({ ws, msg }),
    }),
    deletion.markWhatsAppGroupMessagesDeleted({
      workspaceId: "ws-1",
      instanceName: "inst-1",
      groupId: "grp-1",
      groupJid: "123@g.us",
      remoteMessageIds: ["REM_RACE"],
      source: "webhook",
      dbClient,
      requeueBundle: async (ws, msg) => requeued.push({ ws, msg }),
    }),
  ]);

  const totalMarked = r1.markedDeletedIds.length + r2.markedDeletedIds.length;
  const totalAlready =
    r1.alreadyDeletedIds.length + r2.alreadyDeletedIds.length;
  assert.equal(totalMarked, 1);
  assert.equal(totalAlready, 1);
  assert.equal(r1.requeuedCount + r2.requeuedCount, 1);
  assert.deepEqual(requeued, [{ ws: "ws-1", msg: "m-race" }]);
});

test("M2-1: delete is strictly scoped to workspace, instance, and group", async () => {
  const { dbClient, messages } = makeFakeDb({
    existingMessages: [
      {
        id: "m-target",
        workspaceId: "ws-1",
        instanceName: "inst-1",
        groupId: "grp-1",
        remoteMessageId: "SHARED_REM",
        messageStatus: "received",
        mediaDownloadStatus: "pending",
      },
      {
        id: "m-other-group",
        workspaceId: "ws-1",
        instanceName: "inst-1",
        groupId: "grp-2",
        remoteMessageId: "SHARED_REM",
        messageStatus: "received",
        mediaDownloadStatus: "pending",
      },
      {
        id: "m-other-ws",
        workspaceId: "ws-2",
        instanceName: "inst-1",
        groupId: "grp-1",
        remoteMessageId: "SHARED_REM",
        messageStatus: "received",
        mediaDownloadStatus: "pending",
      },
    ],
  });
  const requeued = [];
  const res = await deletion.markWhatsAppGroupMessagesDeleted({
    workspaceId: "ws-1",
    instanceName: "inst-1",
    groupId: "grp-1",
    groupJid: "123@g.us",
    remoteMessageIds: ["SHARED_REM"],
    source: "webhook",
    dbClient,
    requeueBundle: async (ws, msg) => requeued.push({ ws, msg }),
  });
  assert.deepEqual(res.markedDeletedIds, ["m-target"]);
  assert.equal(messages[0].messageStatus, "deleted");
  assert.equal(messages[1].messageStatus, "received");
  assert.equal(messages[2].messageStatus, "received");
  assert.deepEqual(requeued, [{ ws: "ws-1", msg: "m-target" }]);
});

test("multi-delete batch deduplicates album requeues and continues if one requeue throws", async () => {
  const batch = deletion.createWhatsAppDeleteRequeueBatch();
  const { dbClient } = makeFakeDb({
    existingMessages: [
      {
        id: "m-alb-1",
        remoteMessageId: "R1",
        messageStatus: "received",
        mediaDownloadStatus: "stored",
        mediaGroupId: "alb-1",
      },
      {
        id: "m-alb-2",
        remoteMessageId: "R2",
        messageStatus: "received",
        mediaDownloadStatus: "stored",
        mediaGroupId: "alb-1",
      },
      {
        id: "m-solo",
        remoteMessageId: "R3",
        messageStatus: "received",
        mediaDownloadStatus: "not_required",
        mediaGroupId: null,
      },
    ],
  });
  const res = await deletion.markWhatsAppGroupMessagesDeleted({
    workspaceId: "ws-1",
    instanceName: "inst-1",
    groupId: "grp-1",
    groupJid: "123@g.us",
    remoteMessageIds: ["R1", "R2", "R3"],
    source: "webhook",
    pendingRequeue: batch,
    dbClient,
  });
  assert.equal(res.requeuedCount, 0);
  assert.equal(batch.size, 2);

  const calls = [];
  const warnings = [];
  const flushed = await deletion.flushWhatsAppDeleteRequeueBatch(batch, {
    requeueBundle: async (ws, msg) => {
      calls.push(`${ws}:${msg}`);
      if (msg === "m-alb-1") throw new Error("transient requeue failure");
    },
    log: { warn: (meta, msg) => warnings.push({ meta, msg }) },
  });
  assert.deepEqual(calls, ["ws-1:m-alb-1", "ws-1:m-solo"]);
  assert.equal(flushed, 1);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].msg, "WHATSAPP_DELETE_BUNDLE_REQUEUE_FAILED");
  assert.equal(batch.size, 0);
});

test("whatsapp-sync keeps deletes active when autoSyncEnabled is false, checks saved.messageStatus, and defers DM delete", () => {
  const src = fs.readFileSync(path.join(here, "whatsapp-sync.ts"), "utf8");
  assert.match(
    src,
    /if \(!connection\.autoSyncEnabled && !isDeleteEvent\) return;/,
  );
  assert.match(src, /saved\.messageStatus === "received"/);
  assert.match(src, /WHATSAPP_DIRECT_MESSAGE_DELETE_DEFERRED/);
  assert.match(src, /waDelete\.applyWhatsAppHistoryRevokes/);
});
