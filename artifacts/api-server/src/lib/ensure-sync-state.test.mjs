/**
 * `ensureSyncState` is the per-group gate in front of the sync trigger's 202
 * response. It used to re-select the WhatsApp connection row once per selected
 * group, serialised in a loop, which made the trigger's latency proportional to
 * the group count and pushed it past the client deadline — the merchant saw
 * "sync failed" while the sync had already started. These tests pin the
 * contract the fix relies on: a prefetched connection skips the lookup, and the
 * conflict fallbacks still resolve to the existing row.
 *
 * One module mock, one import: the mocked `@workspace/db` routes every query
 * through a scriptable fake, and each case re-scripts it before calling.
 */
import assert from "node:assert/strict";
import test from "node:test";

const schema = await import("@workspace/db/schema");

const calls = [];
let scenario = {
  connectionRows: [],
  insertRows: [],
  existingByGroupRows: [],
  existingByJidRows: [],
};

function thenable(rows) {
  return {
    then: (resolve, reject) => Promise.resolve(rows).then(resolve, reject),
  };
}

const db = {
  select: (projection) => {
    let tableName = "";
    const chain = {
      from: (table) => {
        tableName =
          table === schema.menaWhatsAppConnections
            ? "menaWhatsAppConnections"
            : "menaWhatsAppSyncStates";
        return chain;
      },
      where: () => chain,
      limit: () => {
        calls.push({ op: "select", table: tableName });
        if (tableName === "menaWhatsAppConnections") {
          return thenable(scenario.connectionRows);
        }
        const stateSelects = calls.filter(
          (call) =>
            call.op === "select" && call.table === "menaWhatsAppSyncStates",
        ).length;
        return thenable(
          stateSelects === 1
            ? scenario.existingByGroupRows
            : scenario.existingByJidRows,
        );
      },
    };
    void projection;
    return chain;
  },
  insert: () => ({
    values: (row) => ({
      onConflictDoNothing: () => ({
        returning: () => {
          calls.push({ op: "insert", table: "menaWhatsAppSyncStates", row });
          return thenable(scenario.insertRows);
        },
      }),
    }),
  }),
  update: () => ({
    set: () => ({
      where: () => ({
        returning: () => {
          calls.push({ op: "update", table: "menaWhatsAppSyncStates" });
          return thenable([{ id: "sync-1" }]);
        },
      }),
    }),
  }),
};

function reset(script = {}) {
  calls.length = 0;
  scenario = {
    connectionRows: [],
    insertRows: [],
    existingByGroupRows: [],
    existingByJidRows: [],
    ...script,
  };
}

function callLog() {
  return calls.map((call) => `${call.op}:${call.table}`);
}

test("ensureSyncState round trips", async (t) => {
  t.mock.module("@workspace/db", {
    namedExports: { ...schema, db, pool: {} },
  });
  const { ensureSyncState } = await import("./whatsapp-sync-state.ts");
  const prefetched = { ownerId: "owner-1", workspaceId: "ws-1" };

  await t.test(
    "a prefetched connection skips the connection lookup entirely",
    () => {
      reset({ insertRows: [{ id: "sync-1", groupId: "group-1" }] });
      return ensureSyncState(
        "ws-1",
        "instance-1",
        "group-1@g.us",
        "group-1",
        prefetched,
      ).then((created) => {
        assert.deepEqual(created, { id: "sync-1", groupId: "group-1" });
        assert.deepEqual(callLog(), ["insert:menaWhatsAppSyncStates"]);
      });
    },
  );

  await t.test("without a prefetch the connection is selected first", () => {
    reset({
      connectionRows: [prefetched],
      insertRows: [{ id: "sync-1" }],
    });
    return ensureSyncState(
      "ws-1",
      "instance-1",
      "group-1@g.us",
      "group-1",
    ).then(() => {
      assert.deepEqual(callLog(), [
        "select:menaWhatsAppConnections",
        "insert:menaWhatsAppSyncStates",
      ]);
    });
  });

  await t.test(
    "a missing connection fails closed instead of creating an orphaned state",
    async () => {
      reset();
      await assert.rejects(
        () => ensureSyncState("ws-1", "instance-1", "group-1@g.us", "group-1"),
        /WHATSAPP_CONNECTION_NOT_FOUND/,
      );
    },
  );

  await t.test(
    "when the insert conflicts, the existing row is returned",
    async () => {
      const existing = { id: "sync-9", groupId: "group-1", status: "idle" };
      reset({
        connectionRows: [prefetched],
        insertRows: [],
        existingByGroupRows: [existing],
      });
      const resolved = await ensureSyncState(
        "ws-1",
        "instance-1",
        "group-1@g.us",
        "group-1",
        prefetched,
      );
      assert.equal(resolved, existing);
      assert.deepEqual(callLog(), [
        "insert:menaWhatsAppSyncStates",
        "select:menaWhatsAppSyncStates",
      ]);
    },
  );
});
