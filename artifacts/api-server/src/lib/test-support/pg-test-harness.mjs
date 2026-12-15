import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);

/**
 * Shared connection resolution for PostgreSQL integration tests.
 *
 * Supports `MENAFLOW_TEST_DATABASE_URL` (CI service container / remote disposable
 * database) and `MENAFLOW_TEST_PG_SOCKET` (local Unix socket). When
 * `MENAFLOW_REQUIRE_PG=true` (set in CI), a missing target throws at module load
 * instead of silently marking integration tests as skipped.
 */
export function resolvePgTestTarget(env = process.env) {
  const url = env.MENAFLOW_TEST_DATABASE_URL || env.WHATSAPP_TEST_DATABASE_URL;
  const socket = env.MENAFLOW_TEST_PG_SOCKET;
  const pglitePath = env.WHATSAPP_TEST_PGLITE_PATH;
  if (!url && !socket && !pglitePath) {
    if (env.MENAFLOW_REQUIRE_PG === "true") {
      throw new Error(
        "MENAFLOW_REQUIRE_PG=true but no PostgreSQL target is configured " +
          "(set MENAFLOW_TEST_DATABASE_URL or MENAFLOW_TEST_PG_SOCKET).",
      );
    }
    return null;
  }
  if (socket) {
    assert.ok(
      socket.startsWith("/"),
      "MENAFLOW_TEST_PG_SOCKET must be an absolute local socket directory",
    );
    return {
      host: socket,
      database: env.MENAFLOW_TEST_PG_DATABASE || "postgres",
    };
  }
  if (url) return { connectionString: url };
  return { pglitePath };
}

export function pgTestOptions(extra = {}, env = process.env) {
  const target = resolvePgTestTarget(env);
  return {
    ...extra,
    skip: target
      ? false
      : "set MENAFLOW_TEST_DATABASE_URL or MENAFLOW_TEST_PG_SOCKET to run PostgreSQL integration tests",
  };
}

export function pgConnectionOptions(extra = {}, env = process.env) {
  const target = resolvePgTestTarget(env);
  assert.ok(
    target && !target.pglitePath,
    "PostgreSQL server target is not configured",
  );
  return { ...target, ...extra };
}

export function readMigrationFiles() {
  const dir = path.join(REPO_ROOT, "supabase", "migrations");
  return readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => ({ name, sql: readFileSync(path.join(dir, name), "utf8") }));
}

/**
 * Minimal Supabase-side objects referenced by migrations so the migration chain
 * applies verbatim on vanilla PostgreSQL: the `anon`/`authenticated` roles used
 * by lockdown REVOKEs and the `storage.buckets` row for `whatsapp-media`.
 *
 * `pgcrypto` is preinstalled on Supabase (Supabase projects get it in the
 * `extensions` schema and a search_path that finds it), and one migration
 * relies on its `digest()` for a one-time data backfill. A vanilla scratch
 * database has no such ambient extension, so install it here rather than edit
 * an already-applied migration.
 */
export async function ensureVanillaPgShims(client) {
  await client.query(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role') THEN
        CREATE ROLE service_role NOLOGIN;
      END IF;
    END $$;
    CREATE SCHEMA IF NOT EXISTS storage;
    CREATE TABLE IF NOT EXISTS storage.buckets (
      id text PRIMARY KEY,
      name text NOT NULL,
      public boolean NOT NULL DEFAULT false
    );
  `);
}

/**
 * Replays the full `supabase/migrations/*.sql` chain into an isolated schema so
 * route/unit tests exercise real production DDL and triggers instead of partial
 * hand-built tables. Drops the schema in the caller's cleanup.
 */
export async function applyMigrationsToSchema(client, schemaName) {
  assert.match(
    schemaName,
    /^[a-z][a-z0-9_]*$/,
    "schema name must be a safe identifier",
  );
  // The chain calls digest() (pgcrypto — preinstalled on Supabase) in one
  // grandfathering migration, and the test database is vanilla PostgreSQL.
  // Install the extension here (public, kept on the search_path below)
  // rather than rewrite an already-applied migration. Tolerate a concurrent
  // suite winning the CREATE race: both end up with the extension present.
  try {
    await client.query(`CREATE EXTENSION IF NOT EXISTS pgcrypto`);
  } catch (error) {
    if (!/already exists|duplicate/i.test(String(error?.message))) throw error;
  }
  await client.query(`CREATE SCHEMA "${schemaName}"`);
  await client.query(
    `CREATE TABLE "${schemaName}".storage_buckets (id text PRIMARY KEY, name text NOT NULL, public boolean NOT NULL DEFAULT false)`,
  );
  const originalSearchPath = (await client.query("SHOW search_path")).rows[0]
    .search_path;
  try {
    // Migrations call extension helpers (e.g. digest() from the pgcrypto
    // shim installed into public) unqualified, and Supabase resolves those
    // through the ambient search_path — so keep public visible here too.
    // Unqualified DDL still lands in the isolated schema: it stays the first
    // entry in the path.
    await client.query(`SET search_path TO "${schemaName}", public`);
    for (const { name, sql } of readMigrationFiles()) {
      const scoped = sql
        .replaceAll("storage.buckets", `"${schemaName}".storage_buckets`)
        .replace(
          /\bREVOKE\s+ALL\s+[\s\S]*?FROM\s+(?:anon\s*,\s*authenticated|authenticated\s*,\s*anon)\s*;/gi,
          "",
        )
        .replaceAll('"public".', `"${schemaName}".`)
        .replaceAll("public.", `"${schemaName}".`);
      try {
        await client.query(scoped);
      } catch (error) {
        throw new Error(
          `Migration ${name} failed in schema ${schemaName}: ${error.message}`,
          {
            cause: error,
          },
        );
      }
    }
  } finally {
    await client.query(`SET search_path TO ${originalSearchPath}`);
  }
}
