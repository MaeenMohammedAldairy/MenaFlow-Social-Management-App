/**
 * Automated backup→restore drill for scripts/db-backup.mjs (F3).
 *
 * A backup that has never been restored is a belief, not a backup. This test
 * turns the manual restore drill into an executable one:
 *
 *   1. build a scratch SOURCE database with the real migration chain applied,
 *      plus a marker table with known content;
 *   2. run `node scripts/db-backup.mjs backup` against it (real pg_dump);
 *   3. run `verify` on the produced file (real pg_restore --list);
 *   4. restore into a scratch TARGET database (real pg_restore);
 *   5. prove the round trip: the table lists of source and target match
 *      exactly and the marker row survived with its exact value.
 *
 * The test SKIPS (not fails) when the PostgreSQL tools or a reachable test
 * database are not present — it is meant to run in the pg suite, and the same
 * steps are the manual drill documented in docs/PRODUCTION_DEPLOYMENT.md.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import {
  ensureVanillaPgShims,
  readMigrationFiles,
  resolvePgTestTarget,
} from "../artifacts/api-server/src/lib/test-support/pg-test-harness.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const SCRIPT = path.join(REPO_ROOT, "scripts", "db-backup.mjs");
const MARKER_TABLE = "mena_backup_drill_marker";
const MARKER_VALUE = 20261221;

function resolveTool(name) {
  const override = process.env[name]?.trim();
  const command = override || name.toLowerCase();
  try {
    execFileSync(command, ["--version"], { stdio: "ignore" });
    return command;
  } catch {
    return null;
  }
}

/**
 * Normalizes resolvePgTestTarget's shapes ({host,database} for a socket dir,
 * {connectionString}, {pglitePath}) into the fields this drill needs. PGLite
 * targets are not supported by pg_dump and skip the drill.
 */
function normalizeTarget(raw) {
  if (!raw) return null;
  if (raw.pglitePath) return null;
  if (raw.connectionString) {
    const url = new URL(raw.connectionString);
    return {
      host: url.hostname || "localhost",
      port: Number(url.port || 5432),
      password: decodeURIComponent(url.password) || undefined,
      user: decodeURIComponent(url.username || "postgres") || "postgres",
    };
  }
  return {
    host: raw.host,
    port: Number(raw.port || 5432),
    user: raw.user || "postgres",
  };
}

/**
 * A libpq URI for child tools (pg_dump/pg_restore/psql). When the test target
 * is a unix-socket directory (the repo's pg suite default), pass it as the
 * libpq `host` query parameter — libpq treats a directory as a socket path.
 */
function toolDatabaseUrl(target, database) {
  const user = target.user || "postgres";
  const port = target.port || 5432;
  if (target.host && target.host.startsWith("/")) {
    return `postgresql://${user}@localhost:${port}/${database}?host=${encodeURIComponent(target.host)}`;
  }
  return `postgresql://${user}@${target.host || "localhost"}:${port}/${database}`;
}

async function connect(target, database) {
  // `pg` is a pnpm-linked dependency of artifacts/api-server; resolve it from
  // that package's context so scripts/ tests need no dependency of their own.
  const apiRequire = createRequire(
    path.join(REPO_ROOT, "artifacts", "api-server", "package.json"),
  );
  const pg = apiRequire("pg");
  const client = new pg.Client({
    host: target.host,
    port: target.port,
    user: target.user,
    password: target.password,
    database,
  });
  await client.connect();
  return client;
}

/** Applies the real migration chain verbatim into the database's `public`
 * schema (the shape production actually has), with the vanilla-PG shims the
 * harness documents (roles, storage.buckets, pgcrypto). */
async function applyMigrationsToPublic(client) {
  await ensureVanillaPgShims(client);
  for (const { name, sql } of readMigrationFiles()) {
    try {
      await client.query(sql);
    } catch (error) {
      throw new Error(
        `Migration ${name} failed in drill database: ${error.message}`,
        { cause: error },
      );
    }
  }
}

async function publicTables(client) {
  const result = await client.query(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      ORDER BY table_name`,
  );
  return result.rows.map((row) => row.table_name);
}

function runScript(args, env) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

test("backup → verify → restore round trip preserves schema and content", async (t) => {
  function skipOrFail(reason) {
    if (process.env.MENAFLOW_REQUIRE_BACKUP_DRILL === "true")
      assert.fail(reason);
    t.skip(reason);
  }
  const pgDump = resolveTool("PG_DUMP");
  const pgRestore = resolveTool("PG_RESTORE");
  const psql = resolveTool("PSQL");
  const missing = [
    !pgDump && "pg_dump",
    !pgRestore && "pg_restore",
    !psql && "psql",
  ].filter(Boolean);
  if (missing.length > 0) {
    skipOrFail(
      `PostgreSQL client tools missing: ${missing.join(", ")} (set PG_DUMP/PG_RESTORE/PSQL)`,
    );
    return;
  }

  let target;
  try {
    target = normalizeTarget(resolvePgTestTarget());
  } catch (error) {
    skipOrFail(`no PostgreSQL test target: ${error.message}`);
    return;
  }
  if (!target) {
    skipOrFail(
      "no PostgreSQL test target (set MENAFLOW_TEST_DATABASE_URL or MENAFLOW_TEST_PG_SOCKET)",
    );
    return;
  }

  const suffix = `${process.pid}_${Date.now().toString(36)}`;
  const sourceDb = `menaflow_drill_src_${suffix}`;
  const targetDb = `menaflow_drill_dst_${suffix}`;
  const backupDir = mkdtempSync(path.join(tmpdir(), "menaflow-backup-drill-"));
  const toolEnv = {
    ...(target.password ? { PGPASSWORD: target.password } : {}),
    PG_DUMP: pgDump,
    PG_RESTORE: pgRestore,
    PSQL: psql,
    MENA_BACKUP_DIR: backupDir,
    MENA_ALLOW_LOCAL_DB: "true",
    LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH || "",
  };

  let admin;
  let source;
  let restored;
  try {
    admin = await connect(target, "postgres");
  } catch (error) {
    rmSync(backupDir, { recursive: true, force: true });
    skipOrFail(
      `cannot reach PostgreSQL at ${target.host}:${target.port}: ${error.message}`,
    );
    return;
  }

  try {
    await admin.query(`CREATE DATABASE "${sourceDb}"`);
    await admin.query(`CREATE DATABASE "${targetDb}"`);

    source = await connect(target, sourceDb);
    await applyMigrationsToPublic(source);
    await source.query(
      `CREATE TABLE public.${MARKER_TABLE} (label text PRIMARY KEY, value bigint NOT NULL)`,
    );
    await source.query(
      `INSERT INTO public.${MARKER_TABLE} (label, value) VALUES ('roundtrip', ${MARKER_VALUE})`,
    );
    const sourceTablesBefore = await publicTables(source);
    assert.ok(
      sourceTablesBefore.length >= 55,
      `drill database must hold the real schema (got ${sourceTablesBefore.length} tables)`,
    );

    // Prepare the TARGET the way a Supabase scratch database is prepared:
    // the `extensions` schema holding pg_trgm (production's trigram indexes
    // use `extensions.gin_trgm_ops`) and pgcrypto. A `--schema=public` dump
    // does not carry extension DDL, and `pg_restore --clean` recreates the
    // `public` schema — so no extension may live in `public` on the target.
    // This step is documented in docs/PRODUCTION_DEPLOYMENT.md.
    restored = await connect(target, targetDb);
    await restored.query(`CREATE SCHEMA IF NOT EXISTS extensions`);
    await restored.query(
      `CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA extensions`,
    );
    await restored.query(
      `CREATE EXTENSION IF NOT EXISTS pgcrypto SCHEMA extensions`,
    );

    // 1. Backup — the real command, the real pg_dump.
    const backup = runScript(["backup"], {
      ...toolEnv,
      DATABASE_URL: toolDatabaseUrl(target, sourceDb),
    });
    assert.equal(
      backup.status,
      0,
      `backup failed: ${backup.stderr || backup.stdout}`,
    );

    const dumpFiles = readdirSync(backupDir).filter((name) =>
      name.endsWith(".dump"),
    );
    assert.equal(
      dumpFiles.length,
      1,
      `backup must produce exactly one .dump file (got: ${dumpFiles.join(", ") || "none"})`,
    );
    const dumpFile = path.join(backupDir, dumpFiles[0]);

    // 2. Verify — pg_restore --list with the table-entry floor.
    const verify = runScript(["verify", dumpFile], toolEnv);
    assert.equal(
      verify.status,
      0,
      `verify failed: ${verify.stderr || verify.stdout}`,
    );

    // 3. Restore into the scratch TARGET database. DATABASE_URL is set to a
    // third distinct name so the same-database guard cannot trip.
    const restore = runScript(
      ["restore", dumpFile, "--into", toolDatabaseUrl(target, targetDb)],
      {
        ...toolEnv,
        DATABASE_URL: toolDatabaseUrl(target, sourceDb),
      },
    );
    assert.equal(
      restore.status,
      0,
      `restore failed: ${restore.stderr || restore.stdout}`,
    );

    // 4. The proof: identical table lists + the marker row survived exactly.
    const sourceTables = await publicTables(source);
    const restoredTables = await publicTables(restored);
    assert.deepEqual(
      restoredTables,
      sourceTables,
      "restored database table list must match the source exactly",
    );

    const marker = await restored.query(
      `SELECT value FROM public.${MARKER_TABLE} WHERE label = 'roundtrip'`,
    );
    assert.equal(marker.rows.length, 1, "marker row must survive the restore");
    assert.equal(Number(marker.rows[0].value), MARKER_VALUE);

    // 5. The source must be untouched by the whole drill.
    const sourceMarker = await source.query(
      `SELECT value FROM public.${MARKER_TABLE} WHERE label = 'roundtrip'`,
    );
    assert.equal(Number(sourceMarker.rows[0].value), MARKER_VALUE);
  } finally {
    for (const client of [restored, source]) {
      if (client) await client.end().catch(() => {});
    }
    if (admin) {
      for (const db of [targetDb, sourceDb]) {
        await admin
          .query(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`)
          .catch(() => {});
      }
      await admin.end().catch(() => {});
    }
    rmSync(backupDir, { recursive: true, force: true });
  }
});
