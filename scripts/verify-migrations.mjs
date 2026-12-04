/**
 * Applies every `supabase/migrations/*.sql` file verbatim, in filename order,
 * against a fresh disposable PostgreSQL database (CI service container or local).
 * Fails if any migration errors out.
 *
 * Usage:
 *   MENAFLOW_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/menaflow_test \
 *     node scripts/verify-migrations.mjs
 */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ensureVanillaPgShims,
  readMigrationFiles,
} from "../artifacts/api-server/src/lib/test-support/pg-test-harness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const connectionString =
  process.env.MENAFLOW_TEST_DATABASE_URL ??
  (process.env.MENAFLOW_TEST_PG_SOCKET ? undefined : null);
if (connectionString === null) {
  throw new Error("Set MENAFLOW_TEST_DATABASE_URL or MENAFLOW_TEST_PG_SOCKET.");
}

const require = createRequire(
  path.resolve(here, "../artifacts/api-server/package.json"),
);
const pg = require("pg");
const client = new pg.Client(
  process.env.MENAFLOW_TEST_PG_SOCKET
    ? { host: process.env.MENAFLOW_TEST_PG_SOCKET, database: "postgres" }
    : { connectionString },
);
await client.connect();
try {
  const tableCount = await client.query(
    "SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'",
  );
  if (tableCount.rows[0].n > 0) {
    throw new Error("Refusing to run verify-migrations against a non-empty public schema.");
  }
  await ensureVanillaPgShims(client);
  const migrations = readMigrationFiles();
  for (const { name, sql } of migrations) {
    try {
      await client.query(sql);
    } catch (error) {
      throw new Error(`Migration ${name} failed: ${error.message}`, { cause: error });
    }
  }
  const applied = await client.query(
    "SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'",
  );
  console.log(`Applied ${migrations.length} migrations cleanly (${applied.rows[0].n} public tables).`);
} finally {
  await client.end();
}
