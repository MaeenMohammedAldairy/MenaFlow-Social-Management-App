/**
 * Applies every `supabase/migrations/*.sql` file verbatim, in filename order,
 * against a fresh disposable scratch PostgreSQL database created from template0
 * and compares it against the latest Drizzle snapshot: presence, nullability and
 * type, then defaults, foreign keys, indexes, CHECK coverage and row level
 * security. Each comparison is one-directional — a thing the snapshot declares
 * and the database lacks is drift; a thing only the database has is allowed,
 * because migrations keep legacy columns, hand-written indexes and
 * deny-by-default policies the Drizzle schema does not model.
 *
 * `schema-migration-parity.mjs` holds the comparisons and is unit-tested without
 * a database; this file supplies the catalog queries and fails on the first
 * group that disagrees.
 *
 * The scratch database is dropped on exit — so CI's migration gate never mutates
 * the database that the integration test step uses next.
 *
 * Usage:
 *   MENAFLOW_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/menaflow_test \
 *     node scripts/verify-migrations.mjs
 */
import { createRequire } from "node:module";
import path from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import {
  mismatchedSnapshotColumnTypes,
  mismatchedSnapshotDefaults,
  mismatchedSnapshotForeignKeys,
  mismatchedSnapshotNullability,
  missingSnapshotChecks,
  missingSnapshotColumns,
  missingSnapshotIndexes,
  rlsGaps,
  referentialAction,
} from "./schema-migration-parity.mjs";
import { fileURLToPath } from "node:url";
import {
  ensureVanillaPgShims,
  readMigrationFiles,
} from "../artifacts/api-server/src/lib/test-support/pg-test-harness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(
  path.resolve(here, "../artifacts/api-server/package.json"),
);
const pg = require("pg");

const scratchDb = `menaflow_migrations_${process.pid}`;
const socket = process.env.MENAFLOW_TEST_PG_SOCKET;
const rawUrl =
  process.env.MENAFLOW_TEST_DATABASE_URL ||
  process.env.WHATSAPP_TEST_DATABASE_URL;

function optionsForDatabase(database) {
  if (socket) {
    if (!socket.startsWith("/")) {
      throw new Error(
        "MENAFLOW_TEST_PG_SOCKET must be an absolute local socket directory",
      );
    }
    return { host: socket, database };
  }
  if (!rawUrl) {
    throw new Error(
      "Set MENAFLOW_TEST_DATABASE_URL or MENAFLOW_TEST_PG_SOCKET.",
    );
  }
  const url = new URL(rawUrl);
  if (!/^postgres(ql)?:$/.test(url.protocol)) {
    throw new Error(`Unsupported database URL protocol: ${url.protocol}`);
  }
  url.pathname = `/${database}`;
  return { connectionString: url.toString() };
}

const admin = new pg.Client(optionsForDatabase("postgres"));
let scratch = null;
await admin.connect();
try {
  await admin.query(`CREATE DATABASE "${scratchDb}" TEMPLATE template0`);
  scratch = new pg.Client(optionsForDatabase(scratchDb));
  await scratch.connect();
  await ensureVanillaPgShims(scratch);
  const migrations = readMigrationFiles();
  for (const { name, sql } of migrations) {
    try {
      await scratch.query(sql);
    } catch (error) {
      throw new Error(`Migration ${name} failed: ${error.message}`, {
        cause: error,
      });
    }
  }
  const snapshotDir = path.resolve(here, "../lib/db/schema-snapshot/meta");
  const latestSnapshot = readdirSync(snapshotDir)
    .filter((name) => /^\d+_snapshot\.json$/.test(name))
    .sort()
    .at(-1);
  if (!latestSnapshot) throw new Error("No Drizzle schema snapshot found");
  const snapshot = JSON.parse(
    readFileSync(path.join(snapshotDir, latestSnapshot), "utf8"),
  );
  // `format_type` rather than `information_schema.data_type`: the latter drops
  // the type modifier, so every `numeric(12, 2)` would read as `numeric` and the
  // comparison would be against half a type.
  const columns = await scratch.query(`
    SELECT
      c.relname AS table_name,
      a.attname AS column_name,
      format_type(a.atttypid, a.atttypmod) AS format_type,
      a.attnotnull AS not_null
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND a.attnum > 0
      AND NOT a.attisdropped
  `);
  const missing = missingSnapshotColumns(snapshot, columns.rows);
  if (missing.length)
    throw new Error(
      `Migrations are missing Drizzle schema columns:\n${missing.join("\n")}`,
    );
  const nullability = mismatchedSnapshotNullability(snapshot, columns.rows);
  if (nullability.length) {
    throw new Error(
      `Migrations disagree with the Drizzle schema on nullability:\n${nullability.join("\n")}`,
    );
  }
  const types = mismatchedSnapshotColumnTypes(snapshot, columns.rows);
  if (types.length) {
    throw new Error(
      `Migrations disagree with the Drizzle schema on column types:\n${types.join("\n")}`,
    );
  }

  // Defaults: `pg_get_expr` is PostgreSQL's own rendering of what it stored, so
  // the comparison is between two spellings of one expression. The join is a
  // LEFT join from `pg_attribute` on purpose: a column whose default was dropped
  // has no `pg_attrdef` row at all, and that absence is a mismatch, not a
  // missing column.
  const defaults = await scratch.query(`
    SELECT
      c.relname AS table_name,
      a.attname AS column_name,
      pg_get_expr(ad.adbin, ad.adrelid) AS default_expression
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND a.attnum > 0
      AND NOT a.attisdropped
  `);
  const defaultMismatches = mismatchedSnapshotDefaults(snapshot, defaults.rows);
  if (defaultMismatches.length) {
    throw new Error(
      `Migrations disagree with the Drizzle schema on column defaults:\n${defaultMismatches.join("\n")}`,
    );
  }

  // Foreign keys: shape, not name — PostgreSQL's generated names disagree with
  // Drizzle's for most of them.
  const foreignKeys = await scratch.query(`
    SELECT
      c.conname AS constraint_name,
      cf.relname AS table_from,
      ct.relname AS table_to,
      c.confdeltype AS on_delete_code,
      c.confupdtype AS on_update_code,
      (
        SELECT array_agg(a.attname::text ORDER BY u.ord)
        FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = u.attnum
      ) AS columns_from
    FROM pg_constraint c
    JOIN pg_class cf ON cf.oid = c.conrelid
    JOIN pg_class ct ON ct.oid = c.confrelid
    JOIN pg_namespace n ON n.oid = cf.relnamespace
    WHERE c.contype = 'f'
      AND n.nspname = 'public'
  `);
  const foreignKeyRows = foreignKeys.rows.map((row) => ({
    ...row,
    on_delete: referentialAction(row.on_delete_code),
    on_update: referentialAction(row.on_update_code),
  }));
  const foreignKeyMismatches = mismatchedSnapshotForeignKeys(
    snapshot,
    foreignKeyRows,
  );
  if (foreignKeyMismatches.length) {
    throw new Error(
      `Migrations disagree with the Drizzle schema on foreign keys:\n${foreignKeyMismatches.join("\n")}`,
    );
  }

  // Indexes. Unique constraints are passed alongside because a unique index
  // declared in Drizzle may exist in SQL as a table `UNIQUE` constraint or as the
  // table's primary key — both are backed by a unique index of the constraint's
  // name, which is not the name Drizzle chose.
  const indexes = await scratch.query(`
    SELECT
      t.relname AS table_name,
      i.relname AS index_name,
      ix.indisunique AS is_unique,
      am.amname AS method,
      (
        SELECT array_agg(a.attname::text ORDER BY u.ord)
        FROM unnest(ix.indkey) WITH ORDINALITY AS u(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = u.attnum
      ) AS columns
    FROM pg_index ix
    JOIN pg_class i ON i.oid = ix.indexrelid
    JOIN pg_class t ON t.oid = ix.indrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    JOIN pg_am am ON am.oid = i.relam
    WHERE n.nspname = 'public'
      AND NOT ix.indisprimary
  `);
  const uniqueConstraints = await scratch.query(`
    SELECT
      c.conname AS constraint_name,
      cf.relname AS table_name,
      (
        SELECT array_agg(a.attname::text ORDER BY u.ord)
        FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = u.attnum
      ) AS columns
    FROM pg_constraint c
    JOIN pg_class cf ON cf.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = cf.relnamespace
    WHERE c.contype IN ('u', 'p')
      AND n.nspname = 'public'
  `);
  const indexMismatches = missingSnapshotIndexes(
    snapshot,
    indexes.rows,
    uniqueConstraints.rows,
  );
  if (indexMismatches.length) {
    throw new Error(
      `Migrations disagree with the Drizzle schema on indexes:\n${indexMismatches.join("\n")}`,
    );
  }

  // CHECK constraints, by the columns they still constrain.
  const checks = await scratch.query(`
    SELECT
      cf.relname AS table_name,
      c.conname AS constraint_name,
      pg_get_constraintdef(c.oid) AS definition
    FROM pg_constraint c
    JOIN pg_class cf ON cf.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = cf.relnamespace
    WHERE c.contype = 'c'
      AND n.nspname = 'public'
  `);
  const checkGaps = missingSnapshotChecks(snapshot, checks.rows);
  if (checkGaps.length) {
    throw new Error(
      `Migrations disagree with the Drizzle schema on CHECK constraints:\n${checkGaps.join("\n")}`,
    );
  }

  // Row level security. Drizzle does not model it, so the gate enforces the
  // posture the migrations state rather than a per-table expectation.
  const rls = await scratch.query(`
    SELECT
      c.relname AS table_name,
      c.relrowsecurity AS rls_enabled,
      EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid) AS has_policy,
      (
        has_table_privilege('anon', c.oid, 'SELECT')
        OR has_table_privilege('anon', c.oid, 'INSERT')
        OR has_table_privilege('anon', c.oid, 'UPDATE')
        OR has_table_privilege('anon', c.oid, 'DELETE')
        OR has_table_privilege('authenticated', c.oid, 'SELECT')
        OR has_table_privilege('authenticated', c.oid, 'INSERT')
        OR has_table_privilege('authenticated', c.oid, 'UPDATE')
        OR has_table_privilege('authenticated', c.oid, 'DELETE')
      ) AS client_grants
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
  `);
  const gaps = rlsGaps(rls.rows);
  if (gaps.length) {
    throw new Error(
      `Migrations leave public tables without row level security:\n${gaps.join("\n")}`,
    );
  }

  const applied = await scratch.query(
    "SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'",
  );
  const compared = columns.rows.length;
  console.log(
    `Applied ${migrations.length} migrations cleanly (${applied.rows[0].n} public tables); ` +
      `compared ${compared} columns (presence, nullability, type, defaults), ` +
      `${foreignKeyRows.length} foreign keys, ${indexes.rows.length} indexes, ` +
      `${checks.rows.length} CHECK constraints and row level security.`,
  );
} finally {
  if (scratch) await scratch.end().catch(() => {});
  await admin
    .query(`DROP DATABASE IF EXISTS "${scratchDb}" WITH (FORCE)`)
    .catch((error) => {
      console.error(
        `Warning: could not drop scratch database ${scratchDb}: ${error.message}`,
      );
    });
  await admin.end();
}
