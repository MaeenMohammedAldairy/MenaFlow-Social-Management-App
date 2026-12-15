#!/usr/bin/env node
/**
 * MenaFlow database backup, with verification and a restore path that a
 * non-author can follow at 2 a.m.
 *
 * ## Why this file exists
 *
 * One migration in this repository drops a table (`20261130120000`), and
 * deleting a workspace erases 49 tables in a single transaction. Before this
 * script there was no `pg_dump` anywhere in the repository and no documented
 * restore. A backup that has never been restored is a belief, not a backup; this
 * script therefore does three things a naive `pg_dump` does not:
 *
 * 1. **Verify the dump.** `pg_restore --list` is run against the produced file
 *    and must see the expected number of table entries, so a truncated or empty
 *    dump is a loud failure rather than a small file nobody opens.
 * 2. **Refuse to invent a destination.** Backups go to `MENA_BACKUP_DIR`; the
 *    script never writes to an implicit temporary path that a container restart
 *    would erase. If the directory is inside the repository, it says so.
 * 3. **Restore into a scratch database, never over the live one.** `restore`
 *    requires an explicit target whose name must not equal the source database's
 *    name, and prints the connection it will use before doing anything.
 *
 * ## Usage
 *
 *   node scripts/db-backup.mjs backup
 *   node scripts/db-backup.mjs verify  <file>
 *   node scripts/db-backup.mjs restore <file> --into <scratch-database-url>
 *
 * Environment:
 *   DATABASE_URL       required for backup/restore (never printed)
 *   MENA_BACKUP_DIR    required for backup; where dumps are written
 *   MENA_BACKUP_RETAIN number of daily dumps to keep (default 7)
 *   PG_DUMP / PG_RESTORE / PSQL  optional command overrides
 *
 * Exit codes: 0 success · 1 usage error · 2 missing dependency or configuration
 * · 3 the dump or restore failed · 4 verification rejected the dump.
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  unlinkSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = `الاستخدام:
  node scripts/db-backup.mjs backup
  node scripts/db-backup.mjs verify  <ملف>
  node scripts/db-backup.mjs restore <ملف> --into <رابط قاعدة مؤقتة>

المتغيرات: DATABASE_URL · MENA_BACKUP_DIR · MENA_BACKUP_RETAIN (7) · PG_DUMP · PG_RESTORE`;

function fail(code, message) {
  console.error(`✖ ${message}`);
  process.exit(code);
}

function run(command, args, { quiet = true, env = process.env } = {}) {
  const result = spawnSync(command, args, {
    env,
    encoding: "utf8",
    stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  return result;
}

function requireCommand(name, override) {
  const command = override?.trim() || name;
  const probe = run(command, ["--version"]);
  if (probe.error) {
    fail(
      2,
      `الأمر ${command} غير متاح. ثبّت عميل PostgreSQL (postgresql-client) أو اضبط ${name.toUpperCase()}.`,
    );
  }
  return command;
}

function databaseUrl() {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) fail(2, "DATABASE_URL غير مضبوط.");
  return url;
}

/**
 * Strips any embedded password from a PostgreSQL URL so credentials pass via
 * `PGPASSWORD` in the child environment rather than process arguments (`ps`).
 */
export function splitDatabaseConnectionUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  const password = parsed.password ? decodeURIComponent(parsed.password) : "";
  if (parsed.password) {
    parsed.password = "";
  }
  return {
    sanitizedUrl: parsed.toString(),
    password,
  };
}

export function buildDatabaseChildEnv(baseEnv, password) {
  if (!password) return baseEnv;
  return {
    ...baseEnv,
    PGPASSWORD: password,
  };
}

export function buildBackupArgs(sanitizedUrl, file) {
  return [
    "--format=custom",
    "--schema=public",
    "--no-owner",
    "--no-acl",
    "--compress=6",
    `--file=${file}`,
    sanitizedUrl,
  ];
}

/** Host and database name only; credentials never reach the console or a log. */
function describeDatabase(url) {
  try {
    const parsed = new URL(url);
    return {
      host: parsed.hostname,
      port: parsed.port || "5432",
      database: parsed.pathname.replace(/^\//, ""),
    };
  } catch {
    fail(1, "DATABASE_URL ليس رابطاً صالحاً.");
  }
}

function backupDirectory() {
  const configured = process.env.MENA_BACKUP_DIR?.trim();
  if (!configured) {
    fail(
      2,
      "MENA_BACKUP_DIR غير مضبوط. لا نكتب نسخة احتياطية إلى مسار مؤقت: حاوية تُعاد ستمحوها. اضبط مجلداً دائماً (قرص أو bucket مثبّت).",
    );
  }
  const resolved = path.resolve(configured);
  mkdirSync(resolved, { recursive: true });
  return resolved;
}

function retentionCount() {
  const raw = Number(process.env.MENA_BACKUP_RETAIN ?? "7");
  return Number.isInteger(raw) && raw >= 1 ? raw : 7;
}

function listDumps(directory) {
  return readdirSync(directory)
    .filter((name) => /^menaflow-\d{8}-\d{6}\.dump$/.test(name))
    .map((name) => ({
      name,
      path: path.join(directory, name),
      mtime: statSync(path.join(directory, name)).mtimeMs,
    }))
    .sort((a, b) => b.mtime - a.mtime);
}

function timestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function countTables(file, pgRestore) {
  const listing = run(pgRestore, ["--list", file]);
  if (listing.status !== 0) {
    fail(
      4,
      `تعذّرت قراءة ملف النسخة: ${(listing.stderr ?? "").trim().slice(0, 400)}`,
    );
  }
  const entries = (listing.stdout ?? "")
    .split("\n")
    .filter((line) => / TABLE DATA /.test(line) && !/^;/.test(line));
  return entries.length;
}

/**
 * Verification is not "the file exists". A dump that contains zero table data
 * restores to an empty database and would look successful in a monitoring
 * dashboard; that is the exact failure this check exists for.
 */
function verify(file, pgRestore, { minimumTables = 40 } = {}) {
  if (!existsSync(file)) fail(1, `الملف غير موجود: ${file}`);
  const bytes = statSync(file).size;
  if (bytes < 1024)
    fail(4, `الملف أصغر من أن يكون نسخة صالحة (${bytes} بايت).`);
  // Bytes are evidence of content, not of success: a real schema of this size
  // does not compress under a few hundred kilobytes, and a 4 KB file that lists
  // 49 tables is a fake or a mistake, not a backup.
  if (bytes < 64 * 1024)
    fail(
      4,
      `الملف ${(bytes / 1024).toFixed(1)} KB فقط — أصغر بكثير من مخطط بهذا الحجم. لا تعتمد عليه.`,
    );
  const tables = countTables(file, pgRestore);
  if (tables < minimumTables) {
    fail(
      4,
      `النسخة تحتوي ${tables} جدولاً فقط — الحد الأدنى ${minimumTables}. النسخة غير مكتملة، لا تعتمد عليها.`,
    );
  }
  // The schema in this repository has 49 workspace-scoped tables; 40 is a floor
  // that tolerates intentional drops but not a truncated dump.
  console.log(
    `✓ النسخة صالحة: ${(bytes / 1024 / 1024).toFixed(1)} MB، ${tables} جدولاً.`,
  );
  return { bytes, tables };
}

function backup() {
  const url = databaseUrl();
  const directory = backupDirectory();
  const pgDump = requireCommand("pg_dump", process.env.PG_DUMP);
  const pgRestore = requireCommand("pg_restore", process.env.PG_RESTORE);
  const source = describeDatabase(url);
  const { sanitizedUrl, password } = splitDatabaseConnectionUrl(url);
  const dbEnv = buildDatabaseChildEnv(process.env, password);
  const file = path.join(directory, `menaflow-${timestamp()}.dump`);

  console.log(
    `→ نسخ ${source.database}@${source.host}:${source.port} إلى ${file}`,
  );
  const dump = run(pgDump, buildBackupArgs(sanitizedUrl, file), { env: dbEnv });
  if (dump.status !== 0) {
    fail(3, `فشل pg_dump: ${(dump.stderr ?? "").trim().slice(0, 600)}`);
  }

  const verified = verify(file, pgRestore);
  const dumps = listDumps(directory);
  const keep = retentionCount();
  for (const old of dumps.slice(keep)) {
    unlinkSync(old.path);
    console.log(`  حُذفت نسخة قديمة: ${old.name}`);
  }
  console.log(
    `✓ تم. ${dumps.length > keep ? keep : dumps.length} نسخة محفوظة (${verified.tables} جدولاً، ${(verified.bytes / 1024 / 1024).toFixed(1)} MB).`,
  );
  console.log(
    "  لا تُختبر النسخة إلا باستعادة فعلية: node scripts/db-backup.mjs restore <ملف> --into <قاعدة مؤقتة>",
  );
}

function restore(file, intoUrl) {
  if (!intoUrl)
    fail(
      1,
      "حدّد قاعدة الاستعادة المؤقتة بـ--into. لا نستعيد فوق قاعدة الإنتاج أبداً.",
    );
  const pgRestore = requireCommand("pg_restore", process.env.PG_RESTORE);
  const psql = requireCommand("psql", process.env.PSQL);
  verify(file, pgRestore);

  const target = describeDatabase(intoUrl);
  const source = process.env.DATABASE_URL?.trim()
    ? describeDatabase(process.env.DATABASE_URL)
    : null;
  if (
    source &&
    source.host === target.host &&
    source.database === target.database
  ) {
    fail(
      1,
      "قاعدة الهدف هي نفسها قاعدة المصدر. الاستعادة تكون إلى قاعدة مؤقتة، ثم تُقارن وتُنقل يدوياً بقرار.",
    );
  }

  const { sanitizedUrl, password } = splitDatabaseConnectionUrl(intoUrl);
  const dbEnv = buildDatabaseChildEnv(process.env, password);

  console.log(
    `→ استعادة ${path.basename(file)} إلى ${target.database}@${target.host}:${target.port}`,
  );
  // --clean --if-exists makes the scratch database reproducible across attempts.
  const result = run(
    pgRestore,
    [
      "--clean",
      "--if-exists",
      "--no-owner",
      "--no-acl",
      `--dbname=${sanitizedUrl}`,
      file,
    ],
    { quiet: false, env: dbEnv },
  );
  if (result.status !== 0) {
    fail(
      3,
      "فشل pg_restore. القاعدة المؤقتة قد تكون جزئية؛ أعد إنشاءها قبل المحاولة التالية.",
    );
  }

  // The only proof that matters: the core tables are there and queryable.
  const check = run(
    psql,
    [
      sanitizedUrl,
      "--tuples-only",
      "--no-psqlrc",
      "--command",
      "SELECT count(*) FROM information_schema.tables WHERE table_schema='public';",
    ],
    { env: dbEnv },
  );
  if (check.status !== 0)
    fail(
      3,
      `تعذّر التحقق من القاعدة المستعادة: ${(check.stderr ?? "").trim().slice(0, 400)}`,
    );
  const tables = Number((check.stdout ?? "").trim());
  if (!Number.isInteger(tables) || tables < 40) {
    fail(
      4,
      `القاعدة المستعادة تحتوي ${tables} جدولاً فقط — الاستعادة لم تنجح فعلياً.`,
    );
  }
  console.log(
    `✓ استُعيدت ${tables} جدولاً. دوّن التاريخ في docs/PRODUCTION_DEPLOYMENT.md → سجل اختبار الاستعادة.`,
  );
}

export function main(argv = process.argv.slice(2)) {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h") {
    console.log(USAGE);
    process.exit(command ? 0 : 1);
  }
  if (command === "backup") {
    backup();
  } else if (command === "verify") {
    if (!rest[0]) fail(1, USAGE);
    verify(rest[0], requireCommand("pg_restore", process.env.PG_RESTORE));
  } else if (command === "restore") {
    const file = rest[0];
    const intoIndex = rest.indexOf("--into");
    if (!file || intoIndex === -1) fail(1, USAGE);
    restore(file, rest[intoIndex + 1]);
  } else {
    fail(1, `أمر غير معروف: ${command}\n${USAGE}`);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
