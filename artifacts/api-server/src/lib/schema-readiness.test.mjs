import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import "./test-support/ts-extension-hooks.mjs";
import {
  REQUIRED_SCHEMA_COLUMNS,
  REQUIRED_SCHEMA_CONSTRAINTS,
  REQUIRED_SCHEMA_FUNCTIONS,
  createSchemaGate,
  flattenRequiredSchemaColumns,
  isMissingSchemaError,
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
