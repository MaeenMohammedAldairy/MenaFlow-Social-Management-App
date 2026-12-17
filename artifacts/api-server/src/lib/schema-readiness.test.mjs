import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test, { mock } from "node:test";
import "./test-support/ts-extension-hooks.mjs";
import {
  REQUIRED_SCHEMA_COLUMNS,
  REQUIRED_SCHEMA_CONSTRAINTS,
  REQUIRED_SCHEMA_FUNCTIONS,
  REQUIRED_SCHEMA_INDEXES,
  createSchemaGate,
  flattenRequiredSchemaColumns,
  isMissingSchemaError,
  missingSchemaRequirementsSql,
} from "./schema-readiness.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SNAPSHOT_META_DIR = path.resolve(
  HERE,
  "../../../../lib/db/schema-snapshot/meta",
);

function readJournalSnapshots() {
  const journal = JSON.parse(
    readFileSync(path.join(SNAPSHOT_META_DIR, "_journal.json"), "utf8"),
  );
  return journal.entries.map(
    (entry) => `${String(entry.idx).padStart(4, "0")}_snapshot.json`,
  );
}

test("sentinel map covers every table and column added since the 0000 baseline snapshot", () => {
  const tags = readJournalSnapshots();
  assert.ok(tags.length >= 2, "snapshot journal must have baseline + latest");
  const baseline = JSON.parse(
    readFileSync(path.join(SNAPSHOT_META_DIR, tags[0]), "utf8"),
  );
  const latest = JSON.parse(
    readFileSync(path.join(SNAPSHOT_META_DIR, tags[tags.length - 1]), "utf8"),
  );

  const expected = new Set();
  for (const table of Object.values(latest.tables)) {
    const base = baseline.tables[`public.${table.name}`];
    const baseColumns = new Set(
      base ? Object.values(base.columns).map((col) => col.name) : [],
    );
    for (const col of Object.values(table.columns)) {
      if (!baseColumns.has(col.name)) {
        expected.add(`${table.name}.${col.name}`);
      }
    }
  }
  assert.ok(
    expected.size > 200,
    "snapshot diff should cover all post-baseline columns",
  );

  assert.ok(Object.keys(REQUIRED_SCHEMA_COLUMNS).length >= 30);
  const actual = new Set(
    flattenRequiredSchemaColumns().map(([table, col]) => `${table}.${col}`),
  );
  const uncovered = [...expected].filter((key) => !actual.has(key));
  assert.deepEqual(
    uncovered,
    [],
    "New columns/tables are missing from REQUIRED_SCHEMA_COLUMNS in lib/schema-readiness.ts. " +
      "Add them (one column per new table is enough, or all added columns) so /api/readyz and " +
      "the background-worker gate catch an unmigrated deploy.",
  );

  // Every sentinel must still exist in the latest snapshot (no stale names).
  for (const [tableName, columnName] of flattenRequiredSchemaColumns()) {
    const table = latest.tables[`public.${tableName}`];
    assert.ok(
      table,
      `sentinel table ${tableName} missing from latest snapshot`,
    );
    const hasColumn = Object.values(table.columns).some(
      (col) => col.name === columnName,
    );
    assert.ok(
      hasColumn,
      `sentinel ${tableName}.${columnName} not in latest snapshot`,
    );
  }

  // Includes the columns whose absence caused the 2026-12-05 Render worker storm.
  for (const key of [
    "mena_whatsapp_webhook_inbox.dead_lettered_at",
    "mena_whatsapp_message_media.thumbnail_lease_expires_at",
    "mena_whatsapp_direct_message_media.thumbnail_lease_expires_at",
    "mena_order_events.buyer_notify_next_attempt_at",
    "mena_whatsapp_group_selections.link_automation",
    "mena_whatsapp_link_candidates.id",
    "mena_whatsapp_senders.id",
    "mena_whatsapp_bundle_member_overrides.id",
  ]) {
    assert.ok(actual.has(key), `regression sentinel ${key} must be present`);
  }

  assert.ok(
    REQUIRED_SCHEMA_FUNCTIONS.some(
      (fn) =>
        fn.signature === "public.mena_enforce_post_subscription_limit()" &&
        fn.marker === "2000000000",
    ),
    "unlimited-free trigger sentinel must be present",
  );
  assert.ok(
    REQUIRED_SCHEMA_CONSTRAINTS.some(
      (item) =>
        item.table === "mena_operator_audit_events" &&
        item.name === "mena_operator_audit_events_action_check" &&
        item.marker === "plan.self_change",
    ),
    "plan.self_change audit constraint sentinel must be present",
  );
  assert.ok(
    REQUIRED_SCHEMA_CONSTRAINTS.some(
      (item) =>
        item.kind === "fk" &&
        item.table === "mena_whatsapp_message_media" &&
        item.name === "mena_whatsapp_message_media_message_fk",
    ),
    "H4-b composite message/media FK sentinel must be present",
  );

  // Every required index must exist in the latest snapshot with the exact
  // uniqueness flag, key columns, and column order.
  assert.ok(
    REQUIRED_SCHEMA_INDEXES.some(
      (item) =>
        item.table === "mena_whatsapp_messages" &&
        item.name ===
          "mena_whatsapp_messages_ws_instance_group_id_remote_id_key" &&
        item.unique === true,
    ),
    "whatsapp-sync ON CONFLICT unique index sentinel must be present",
  );
  assert.ok(
    REQUIRED_SCHEMA_INDEXES.some(
      (item) =>
        item.table === "mena_whatsapp_message_media" &&
        item.name === "mena_whatsapp_message_media_msg_ws_inst_idx" &&
        item.unique === false,
    ),
    "H4-b supporting FK child index sentinel must be present",
  );
  for (const item of REQUIRED_SCHEMA_INDEXES) {
    const table = latest.tables[`public.${item.table}`];
    assert.ok(
      table,
      `index sentinel table ${item.table} missing from snapshot`,
    );
    const snapIdx = table.indexes?.[item.name];
    assert.ok(
      snapIdx,
      `index sentinel ${item.table}.${item.name} missing from snapshot`,
    );
    assert.equal(
      Boolean(snapIdx.isUnique),
      item.unique,
      `index sentinel ${item.name} uniqueness mismatch`,
    );
    const snapCols = (snapIdx.columns ?? []).map((col) =>
      String(col.expression),
    );
    assert.deepEqual(
      snapCols,
      [...item.columns],
      `index sentinel ${item.name} columns/order mismatch`,
    );
  }
});

test("missingSchemaRequirementsSql checks pg_index validity/readiness, columns, non-partial predicate, and FK/CHECK validation", () => {
  const query = missingSchemaRequirementsSql();
  const fragments = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node.queryChunks)) {
      for (const chunk of node.queryChunks) walk(chunk);
    } else if (Array.isArray(node.value)) {
      fragments.push(node.value.join(""));
    }
  };
  walk(query);
  const sqlText = fragments.join(" ");
  assert.match(sqlText, /FROM pg_index AS ix/i);
  assert.match(sqlText, /\bAND\s+ix\.indisvalid\s+AND\s+ix\.indisready\b/);
  assert.match(sqlText, /\bAND\s+ix\.indpred IS NULL\b/i);
  assert.match(sqlText, /\bAND\s+ix\.indisunique\s*=\s*required\.is_unique\b/);
  assert.match(sqlText, /\bAND\s+ix\.indnkeyatts\b/);
  assert.match(sqlText, /\bAND\s+c\.convalidated\b/);
  assert.match(sqlText, /required\.kind = 'fk' AND c\.contype = 'f'/i);
  assert.match(sqlText, /\bc\.confdeltype\b/);
  assert.match(sqlText, /\bc\.confupdtype\b/);
  assert.match(sqlText, /\bAS missing_indexes\b/i);
});

test("readiness probe, worker loops and cron pass all delegate to the shared schema gate", () => {
  const health = readFileSync(
    path.resolve(HERE, "../routes/health.ts"),
    "utf8",
  );
  const appWorkers = readFileSync(
    path.resolve(HERE, "./app-workers.ts"),
    "utf8",
  );
  assert.match(health, /processSchemaGate\.shouldRun\(\)/);
  assert.doesNotMatch(
    health,
    /FROM \(VALUES\s*\('mena_/,
    "health.ts must not grow a second hardcoded column list",
  );
  assert.match(
    appWorkers,
    /beforeRun: \(\) => processSchemaGate\.shouldRun\(\)/,
  );
  assert.match(
    appWorkers,
    /schemaBehind: \[\.\.\.processSchemaGate\.snapshot\(\)\.missing\]/,
  );
});

test("recognises Drizzle-wrapped 42P01/42703 through cause chains without matching other errors", () => {
  const pgCause = Object.assign(
    new Error('column "dead_lettered_at" does not exist'),
    {
      code: "42703",
    },
  );
  const drizzleError = new Error("Failed query: select ...", {
    cause: pgCause,
  });
  assert.equal(isMissingSchemaError(drizzleError), true);
  assert.equal(
    isMissingSchemaError(
      new Error("outer", {
        cause: new Error("inner", { cause: { code: "42P01" } }),
      }),
    ),
    true,
  );
  // Cyclic cause chains terminate.
  const cyclic = new Error("cycle");
  cyclic.cause = cyclic;
  assert.equal(isMissingSchemaError(cyclic), false);
  assert.equal(
    isMissingSchemaError(
      Object.assign(new Error("deadlock"), { code: "40P01" }),
    ),
    false,
  );
  assert.equal(isMissingSchemaError(new Error("connect ECONNREFUSED")), false);
  assert.equal(isMissingSchemaError(null), false);
});

test("dedupes concurrent cold-start probes into one catalog query", async () => {
  let probeCalls = 0;
  let release;
  const blocked = new Promise((resolve) => {
    release = resolve;
  });
  const gate = createSchemaGate({
    probe: async () => {
      probeCalls += 1;
      await blocked;
      return [];
    },
  });
  const pending = Promise.all([
    gate.shouldRun(),
    gate.shouldRun(),
    gate.shouldRun(),
    gate.shouldRun(),
  ]);
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  release();
  const all = await pending;
  assert.deepEqual(all, [true, true, true, true]);
  assert.equal(probeCalls, 1);
  // Steady state adds zero queries.
  assert.equal(await gate.shouldRun(), true);
  assert.equal(probeCalls, 1);
  assert.equal(gate.snapshot().status, "ready");
});

test("backs off with one rate-limited actionable log, re-probes after recheckMs, and resumes automatically", async () => {
  let clock = 1_000;
  let missing = ["mena_whatsapp_webhook_inbox.dead_lettered_at"];
  let probeCalls = 0;
  const errors = [];
  const infos = [];
  const gate = createSchemaGate({
    now: () => clock,
    recheckMs: 15_000,
    logIntervalMs: 60_000,
    probe: async () => {
      probeCalls += 1;
      return missing;
    },
    logError: (fields, msg) => errors.push({ fields, msg }),
    logInfo: (fields, msg) => infos.push({ fields, msg }),
  });

  // 24 workers poll in the same tick: one probe, one log.
  const firstTick = await Promise.all(
    Array.from({ length: 24 }, () => gate.shouldRun()),
  );
  assert.ok(firstTick.every((allowed) => allowed === false));
  assert.equal(probeCalls, 1);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].fields.event, "SCHEMA_BEHIND_MIGRATIONS");
  assert.deepEqual(errors[0].fields.missingSchema, [
    "mena_whatsapp_webhook_inbox.dead_lettered_at",
  ]);
  assert.match(errors[0].fields.action, /supabase db push/);

  // 3s, 6s, 9s, 12s: held without querying or logging again.
  for (let step = 1; step <= 4; step += 1) {
    clock += 3_000;
    assert.equal(await gate.shouldRun(), false);
  }
  assert.equal(probeCalls, 1);
  assert.equal(errors.length, 1);

  // 16s: rechecks once, still behind, but under logIntervalMs so still 1 log.
  clock += 4_000;
  assert.equal(await gate.shouldRun(), false);
  assert.equal(probeCalls, 2);
  assert.equal(errors.length, 1);

  // Past 60s while still behind: one reminder log, not a stack storm.
  clock = 1_000 + 61_000;
  assert.equal(await gate.shouldRun(), false);
  assert.equal(errors.length, 2);

  // Migration lands on Supabase: next recheck resumes without a restart.
  missing = [];
  clock = 1_000 + 61_000 + 15_000;
  assert.equal(await gate.shouldRun(), true);
  assert.equal(infos.length, 1);
  assert.equal(infos[0].fields.event, "SCHEMA_READY_RESUMING_WORKERS");
  assert.equal(gate.snapshot().status, "ready");
  assert.deepEqual(gate.snapshot().missing, []);
});

test("a 42703 mid-run invalidates a ready gate immediately; transient probe failures do not mark schema behind", async () => {
  let probeCalls = 0;
  let failProbe = false;
  const gate = createSchemaGate({
    probe: async () => {
      probeCalls += 1;
      if (failProbe) throw new Error("connection reset");
      return ["mena_order_events.buyer_notify_next_attempt_at"];
    },
    logError: () => {},
  });

  // Unknown + probe connection failure: let the caller run (real DB errors
  // surface through normal worker handling, never a false "behind" state).
  failProbe = true;
  assert.equal(await gate.shouldRun(), true);
  assert.equal(gate.snapshot().status, "unknown");

  failProbe = false;
  assert.equal(await gate.shouldRun(), false);
  assert.equal(gate.snapshot().status, "behind");

  const detected = gate.noteError(
    new Error("Failed query", {
      cause: Object.assign(new Error("missing"), { code: "42703" }),
    }),
  );
  assert.equal(detected, true);
  assert.equal(gate.snapshot().status, "unknown");
  assert.equal(await gate.shouldRun(), false);
  assert.ok(probeCalls >= 2);
});

test("startBackgroundWorkerLoop holds runs while gated without invoking onError", async () => {
  const { startBackgroundWorkerLoop } =
    await import("./background-worker-loop.ts");
  let allowed = false;
  let runs = 0;
  let reportedErrors = 0;
  const loop = startBackgroundWorkerLoop(
    "test-schema-gate-hold",
    async () => {
      runs += 1;
      return 0;
    },
    () => {
      reportedErrors += 1;
    },
    20,
    false,
    {
      beforeRun: async () => allowed,
      holdRetryMs: 15,
    },
  );
  try {
    await new Promise((resolve) => {
      setTimeout(resolve, 60);
    });
    assert.equal(runs, 0, "held loop must not execute runOnce");
    assert.equal(reportedErrors, 0, "holding is not a worker error");
    allowed = true;
    await new Promise((resolve) => {
      setTimeout(resolve, 60);
    });
    assert.ok(runs >= 1, "releasing the gate resumes the loop");
  } finally {
    await loop.stop();
  }
});

test("startBackgroundWorkerLoop suppresses duplicate stack logs only for flagged errors", async () => {
  const { startBackgroundWorkerLoop } =
    await import("./background-worker-loop.ts");
  const boom = Object.assign(new Error("Failed query"), {
    cause: Object.assign(new Error("missing col"), { code: "42703" }),
  });
  const seen = [];
  const loop = startBackgroundWorkerLoop(
    "test-schema-gate-suppress",
    async () => {
      throw boom;
    },
    (err) => seen.push(err),
    5_000,
    false,
    {
      suppressErrorLog: (err) => err === boom,
    },
  );
  try {
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
    assert.equal(
      seen.length,
      0,
      "suppressed missing-schema error skips onError",
    );
  } finally {
    await loop.stop();
  }

  const other = new Error("real bug");
  const loop2 = startBackgroundWorkerLoop(
    "test-schema-gate-nosuppress",
    async () => {
      throw other;
    },
    (err) => seen.push(err),
    5_000,
    false,
    { suppressErrorLog: (err) => err === boom },
  );
  try {
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
    assert.deepEqual(seen, [other], "non-schema errors still log");
  } finally {
    await loop2.stop();
  }
});

test("isMissingSchemaError accepts 42P10 (direct and wrapped) and rejects non-schema PG errors", async () => {
  assert.equal(isMissingSchemaError({ code: "42P10" }), true);
  assert.equal(
    isMissingSchemaError({ cause: { cause: { code: "42P10" } } }),
    true,
  );
  assert.equal(
    isMissingSchemaError(
      new Error("wrapped", {
        cause: Object.assign(
          new Error("no unique or exclusion constraint matching ON CONFLICT"),
          { code: "42P10" },
        ),
      }),
    ),
    true,
  );
  for (const code of [
    "23505",
    "23503",
    "23514",
    "40P01",
    "42601",
    "55P03",
    "57014",
    "08006",
  ]) {
    assert.equal(
      isMissingSchemaError({ code }),
      false,
      `code ${code} must not match isMissingSchemaError`,
    );
  }
  assert.equal(isMissingSchemaError(new Error("generic error")), false);
  assert.equal(isMissingSchemaError(null), false);

  // createSchemaGate respects recheckMs on a fresh ready result, and re-probes
  // once the ready result ages past recheckMs.
  let clock = 1_000;
  let missing = [];
  let probes = 0;
  const errors = [];
  const infos = [];
  const gate = createSchemaGate({
    now: () => clock,
    probe: async () => {
      probes += 1;
      return missing;
    },
    recheckMs: 15_000,
    logError: (fields, message) => errors.push({ fields, message }),
    logInfo: (fields, message) => infos.push({ fields, message }),
  });
  assert.equal(await gate.shouldRun(), true);
  assert.equal(probes, 1);
  // Non-schema error does not invalidate cached ready state.
  assert.equal(gate.noteError({ code: "23505" }), false);
  assert.equal(await gate.shouldRun(), true);
  assert.equal(probes, 1);
  // Repeated 42P10 while ready is still fresh (< recheckMs) returns true
  // (suppressing noisy logs) without triggering a new catalog query per row.
  clock += 500;
  for (let i = 0; i < 5; i += 1) {
    assert.equal(gate.noteError({ cause: { code: "42P10" } }), true);
    assert.equal(await gate.shouldRun(), true);
  }
  assert.equal(probes, 1, "fresh ready cache avoids repeated catalog probes");
  // Once ready ages past recheckMs, 42P10 invalidates and detects missing schema.
  clock += 15_000;
  missing = ["index:mena_whatsapp_messages_ws_instance_group_id_remote_id_key"];
  assert.equal(gate.noteError({ cause: { code: "42P10" } }), true);
  assert.equal(await gate.shouldRun(), false);
  assert.equal(probes, 2);
  assert.equal(errors.length, 1);
  assert.equal(infos.length, 0);
});

test("transient probe failure after noteError preserves known behind status without altering unknown/ready behavior", async () => {
  let clock = 1_000;
  let failProbe = false;
  let missing = [
    "index:mena_whatsapp_messages_ws_instance_group_id_remote_id_key",
  ];
  let probes = 0;
  const gate = createSchemaGate({
    now: () => clock,
    recheckMs: 15_000,
    probe: async () => {
      probes += 1;
      if (failProbe) throw new Error("connection terminated unexpectedly");
      return missing;
    },
    logError: () => {},
    logInfo: () => {},
  });

  // 1. Gate is behind.
  assert.equal(await gate.shouldRun(), false);
  assert.equal(gate.snapshot().status, "behind");
  assert.equal(probes, 1);

  // 2. 42P10 occurs -> triggers re-probe on next shouldRun.
  assert.equal(gate.noteError({ cause: { code: "42P10" } }), true);

  // 3–4. Probe starts and fails with a transient DB connection error.
  failProbe = true;
  assert.equal(
    await gate.shouldRun(),
    false,
    "behind gate must NOT flip to ready on a transient probe error",
  );
  // 5. Status stays behind and missing list stays intact.
  assert.equal(gate.snapshot().status, "behind");
  assert.deepEqual(gate.snapshot().missing, missing);
  assert.equal(probes, 2);

  // Once the DB recovers and the migration is applied, gate resumes cleanly.
  failProbe = false;
  missing = [];
  clock += 15_000;
  assert.equal(await gate.shouldRun(), true);
  assert.equal(gate.snapshot().status, "ready");
  assert.equal(probes, 3);

  // After a confirmed ready state, a transient probe failure still does not
  // falsely mark the gate behind.
  clock += 20_000;
  assert.equal(gate.noteError({ cause: { code: "42P10" } }), true);
  failProbe = true;
  assert.equal(await gate.shouldRun(), true);
  assert.notEqual(gate.snapshot().status, "behind");
  assert.equal(probes, 4);
});

test("processWhatsAppWebhookInbox preserves attempts when behind + probe connection error, and avoids per-message catalog probes when ready", async (t) => {
  const previousKey = process.env.ENCRYPTION_KEY;
  process.env.ENCRYPTION_KEY = "test-only-encryption-key-for-readiness";
  const { encryptSensitiveValue } = await import("./meta-token-crypto.ts");
  const realSchema = await import("@workspace/db/schema");
  const { processSchemaGate } = await import("./schema-readiness.ts");

  let probeMode = "behind";
  let probeCalls = 0;
  const rows = [];
  const updateOps = [];
  const logs = [];
  let syncCalls = 0;

  const makeRow = (key, body) => ({
    deliveryKey: key,
    instanceName: "shop-1",
    encryptedPayload: encryptSensitiveValue(JSON.stringify(body)),
    attempts: 0,
    claimToken: null,
    deadLetteredAt: null,
    lastError: null,
    availableAt: new Date(Date.now() - 10_000),
    createdAt: new Date(),
  });

  const makeDb = () => ({
    execute: async () => {
      probeCalls += 1;
      if (probeMode === "error") {
        throw new Error("ECONNRESET during catalog probe");
      }
      if (probeMode === "behind") {
        return {
          rows: [
            {
              missing_columns: [],
              missing_functions: [],
              missing_constraints: [],
              missing_indexes: [
                "index:mena_whatsapp_messages_ws_instance_group_id_remote_id_key",
              ],
            },
          ],
        };
      }
      return {
        rows: [
          {
            missing_columns: [],
            missing_functions: [],
            missing_constraints: [],
            missing_indexes: [],
          },
        ],
      };
    },
    transaction: async (fn) => {
      let picked = null;
      const tx = {
        select: () => ({
          from: () => ({
            where: () => ({
              orderBy: () => ({
                limit: () => ({
                  for: async () => {
                    const nowMs = Date.now();
                    picked =
                      rows.find(
                        (r) =>
                          r.encryptedPayload !== null &&
                          r.deadLetteredAt === null &&
                          r.claimToken === null &&
                          r.availableAt.getTime() <= nowMs,
                      ) ?? null;
                    return picked ? [{ deliveryKey: picked.deliveryKey }] : [];
                  },
                }),
              }),
            }),
          }),
        }),
        update: () => ({
          set: (values) => ({
            where: () => ({
              returning: async () => {
                if (!picked) return [];
                picked.claimToken = values.claimToken;
                picked.attempts += 1;
                picked.availableAt = new Date(Date.now() + 60_000);
                return [{ ...picked }];
              },
            }),
          }),
        }),
      };
      return fn(tx);
    },
    update: () => ({
      set: (values) => ({
        where: async () => {
          const target = rows.find((r) => r.claimToken !== null);
          if (!target) return;
          updateOps.push({ key: target.deliveryKey, values });
          target.claimToken = values.claimToken;
          if ("deadLetteredAt" in values) {
            target.deadLetteredAt = values.deadLetteredAt;
          }
          if ("lastError" in values) target.lastError = values.lastError;
          if ("attempts" in values) {
            target.attempts = Math.max(target.attempts - 1, 0);
          }
          if ("availableAt" in values) {
            target.availableAt = new Date(Date.now() + 15_000);
          }
        },
      }),
    }),
  });

  const dbMock = mock.module("@workspace/db", {
    namedExports: { ...realSchema, db: makeDb() },
  });
  const loggerMock = mock.module("./logger.ts", {
    namedExports: {
      logger: {
        info: (...args) => logs.push({ level: "info", args }),
        warn: (...args) => logs.push({ level: "warn", args }),
        error: (...args) => logs.push({ level: "error", args }),
      },
    },
  });
  const syncMock = mock.module("./whatsapp-sync.ts", {
    namedExports: {
      processAcceptedWhatsAppWebhookEvent: async () => {
        syncCalls += 1;
        throw new Error("Failed query", {
          cause: Object.assign(new Error("no matching unique constraint"), {
            code: "42P10",
          }),
        });
      },
    },
  });

  t.after(() => {
    syncMock.restore();
    loggerMock.restore();
    dbMock.restore();
    processSchemaGate.invalidate();
    if (previousKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = previousKey;
  });

  const { processWhatsAppWebhookInbox } =
    await import("./whatsapp-webhook-inbox.ts?case=readiness-unit");

  // Scenario A: gate starts behind, then catalog probe throws a connection error
  // on 42P10 -> webhook delivery MUST be deferred without burning an attempt.
  processSchemaGate.invalidate();
  probeMode = "behind";
  assert.equal(await processSchemaGate.shouldRun(), false);
  assert.equal(probeCalls, 1);

  probeMode = "error";
  rows.push(
    makeRow("k1", { event: "messages.upsert", id: "1" }),
    makeRow("k2", { event: "messages.upsert", id: "2" }),
  );
  const countA = await processWhatsAppWebhookInbox();
  assert.equal(countA, 0);
  assert.equal(syncCalls, 1, "stops draining after first deferred row");
  assert.equal(probeCalls, 2);
  assert.equal(rows[0].attempts, 0, "attempt must not be burned");
  assert.equal(rows[0].claimToken, null);
  assert.equal(rows[0].deadLetteredAt, null);
  assert.equal(rows[1].attempts, 0);
  assert.equal(processSchemaGate.snapshot().status, "behind");

  // Scenario B: gate confirms ready, then 3 rows in one batch throw 42P10 ->
  // at most ONE catalog probe confirms ready; subsequent rows reuse cache/flag.
  processSchemaGate.invalidate();
  probeMode = "ready";
  probeCalls = 0;
  syncCalls = 0;
  rows.length = 0;
  rows.push(
    makeRow("r1", { event: "messages.upsert", id: "1" }),
    makeRow("r2", { event: "messages.upsert", id: "2" }),
    makeRow("r3", { event: "messages.upsert", id: "3" }),
  );
  const countB = await processWhatsAppWebhookInbox();
  assert.equal(countB, 3);
  assert.equal(syncCalls, 3);
  assert.equal(
    probeCalls,
    1,
    "ready batch must not run a catalog probe per failing webhook",
  );
  assert.deepEqual(
    rows.map((r) => r.attempts),
    [1, 1, 1],
  );
  assert.ok(logs.some((entry) => entry.level === "warn"));
});
