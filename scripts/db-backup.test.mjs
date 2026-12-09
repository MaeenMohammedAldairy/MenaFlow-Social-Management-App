import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBackupArgs,
  buildDatabaseChildEnv,
  splitDatabaseConnectionUrl,
} from "./db-backup.mjs";

test("splitDatabaseConnectionUrl strips embedded password and decodes PGPASSWORD", () => {
  const { sanitizedUrl, password } = splitDatabaseConnectionUrl(
    "postgresql://postgres.proj:my%40secret%21@aws-0.pooler.supabase.com:6543/postgres?sslmode=require",
  );
  assert.equal(password, "my@secret!");
  assert.equal(
    sanitizedUrl,
    "postgresql://postgres.proj@aws-0.pooler.supabase.com:6543/postgres?sslmode=require",
  );
  assert.equal(sanitizedUrl.includes("my@secret"), false);
});

test("buildDatabaseChildEnv injects PGPASSWORD without mutating baseEnv", () => {
  const base = { PATH: "/usr/bin" };
  const withPassword = buildDatabaseChildEnv(base, "s3cr3t");
  assert.equal(withPassword.PGPASSWORD, "s3cr3t");
  assert.equal(base.PGPASSWORD, undefined);
  assert.equal(buildDatabaseChildEnv(base, ""), base);
});

test("buildBackupArgs pins public schema and never includes raw credentials on argv", () => {
  const { sanitizedUrl } = splitDatabaseConnectionUrl(
    "postgresql://user:super-secret@db.project.supabase.co:5432/postgres",
  );
  const args = buildBackupArgs(sanitizedUrl, "/backups/menaflow.dump");
  assert.ok(args.includes("--schema=public"));
  assert.ok(args.includes("--format=custom"));
  assert.equal(
    args.some((arg) => arg.includes("super-secret")),
    false,
  );
});
