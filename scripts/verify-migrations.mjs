/**
 * Applies every `supabase/migrations/*.sql` file verbatim, in filename order,
 * against a fresh disposable scratch PostgreSQL database created from template0
 * and compare its public columns against the latest Drizzle snapshot. It does
 * not check types, defaults or constraints. The scratch database is dropped on
 * exit — so CI's migration gate never mutates the database that
 * the integration test step uses next.
 *
 * Usage:
 *   MENAFLOW_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/menaflow_test \
 *     node scripts/verify-migrations.mjs
 */
import { createRequire } from "node:module";
import path from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import { missingSnapshotColumns } from "./schema-migration-parity.mjs";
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
const rawUrl = process.env.MENAFLOW_TEST_DATABASE_URL || process.env.WHATSAPP_TEST_DATABASE_URL;

function optionsForDatabase(database) {
  if (socket) {
    if (!socket.startsWith("/")) {
      throw new Error("MENAFLOW_TEST_PG_SOCKET must be an absolute local socket directory");
    }
    return { host: socket, database };
  }
  if (!rawUrl) {
    throw new Error("Set MENAFLOW_TEST_DATABASE_URL or MENAFLOW_TEST_PG_SOCKET.");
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
      throw new Error(`Migration ${name} failed: ${error.message}`, { cause: error });
    }
  }
  const snapshotDir = path.resolve(here, "../lib/db/schema-snapshot/meta");
  const latestSnapshot = readdirSync(snapshotDir).filter((name) => /^\d+_snapshot\.json$/.test(name)).sort().at(-1);
  if (!latestSnapshot) throw new Error("No Drizzle schema snapshot found");
  const snapshot = JSON.parse(readFileSync(path.join(snapshotDir, latestSnapshot), "utf8"));
  const columns = await scratch.query("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'");
  const missing = missingSnapshotColumns(snapshot, columns.rows);
  if (missing.length) throw new Error(`Migrations are missing Drizzle schema columns:\n${missing.join("\n")}`);
  const applied = await scratch.query(
    "SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'",
  );
  console.log(`Applied ${migrations.length} migrations cleanly (${applied.rows[0].n} public tables).`);
} finally {
  if (scratch) await scratch.end().catch(() => {});
  await admin.query(`DROP DATABASE IF EXISTS "${scratchDb}" WITH (FORCE)`).catch((error) => {
    console.error(`Warning: could not drop scratch database ${scratchDb}: ${error.message}`);
  });
  await admin.end();
}
