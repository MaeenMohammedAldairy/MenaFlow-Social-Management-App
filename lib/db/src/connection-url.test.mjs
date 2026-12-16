import assert from "node:assert/strict";
import test from "node:test";
import { parseDatabaseUrl } from "./connection-url.ts";

const HOST = "aws-0-ap-south-1.pooler.supabase.com";
const USER = "postgres.exampleprojectref";
const PASSWORD = ".4c8*p.xJRd?Kpg";

test("a plain connection string parses", () => {
  const url = parseDatabaseUrl(
    `postgresql://${USER}:secret@${HOST}:5432/postgres`,
  );
  assert.equal(url.hostname, HOST);
  assert.equal(url.port, "5432");
  assert.equal(url.username, USER);
});

test("a percent-encoded password parses and decodes back to itself", () => {
  // The shape that fixed the 2026-11-23 Render crash: the same password, encoded.
  const url = parseDatabaseUrl(
    `postgresql://${USER}:${encodeURIComponent(PASSWORD)}@${HOST}:5432/postgres`,
  );
  assert.equal(url.hostname, HOST);
  assert.equal(decodeURIComponent(url.password), PASSWORD);
});

test("an un-encoded '?' in the password is refused with guidance", () => {
  // Exactly the string shape that crashed startup: the '?' ends the authority,
  // so the host never parses and `new URL` throws.
  let error;
  try {
    parseDatabaseUrl(`postgresql://${USER}:${PASSWORD}@${HOST}:5432/postgres`);
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, "كان يجب أن ترفض السلسلة");
  assert.match(error.message, /percent-encoded/i);
  assert.match(error.message, /DATABASE_URL/);
});

test("the refusal never echoes the credential", () => {
  // The whole reason this helper exists: Node's ERR_INVALID_URL prints `input`,
  // which put the password in the deployment log. The replacement must not.
  let error;
  try {
    parseDatabaseUrl(`postgresql://${USER}:${PASSWORD}@${HOST}:5432/postgres`);
  } catch (caught) {
    error = caught;
  }
  assert.ok(error);
  assert.ok(!error.message.includes(PASSWORD), "رسالة الخطأ تسرّب كلمة المرور");
});

test("an un-encoded '#' in the password is refused too", () => {
  assert.throws(
    () => parseDatabaseUrl(`postgresql://${USER}:a#b@${HOST}:5432/postgres`),
    /percent-encoded/i,
  );
});

test("an empty value is refused rather than constructing a pool-less URL", () => {
  assert.throws(() => parseDatabaseUrl(""), /DATABASE_URL/);
});

test("an empty or missing URL fails with provisioning guidance instead of URL parse noise", async () => {
  const { assertAllowedDatabaseUrl, isSupabaseHost } =
    await import("./connection-url.ts");
  assert.throws(() => parseDatabaseUrl(""), /provision a database/);
  assert.throws(() => parseDatabaseUrl("   "), /provision a database/);
  assert.equal(isSupabaseHost("db.project.supabase.co"), true);
  assert.equal(isSupabaseHost("aws-0-me.pooler.supabase.com"), true);
  assert.equal(isSupabaseHost("supabase.co.attacker.example"), false);
  assert.equal(isSupabaseHost("notsupabase.co"), false);

  const local = new URL(
    "postgresql://postgres:postgres@127.0.0.1:5432/postgres",
  );
  assert.throws(
    () => assertAllowedDatabaseUrl(local, { NODE_ENV: "development" }),
    /MENA_ALLOW_LOCAL_DB/,
  );
  assert.doesNotThrow(() =>
    assertAllowedDatabaseUrl(local, { NODE_ENV: "test" }),
  );
  assert.doesNotThrow(() =>
    assertAllowedDatabaseUrl(local, {
      NODE_ENV: "development",
      MENA_ALLOW_LOCAL_DB: "true",
    }),
  );
  assert.throws(
    () =>
      assertAllowedDatabaseUrl(local, {
        NODE_ENV: "production",
        MENA_ALLOW_LOCAL_DB: "true",
      }),
    /must not be enabled in production/,
  );
  assert.throws(
    () => parseDatabaseUrl("http://example.com/postgres"),
    /postgres:\/\/ or postgresql:\/\//,
  );
  const transactionPooler = new URL(
    `postgresql://${USER}:secret@${HOST}:6543/postgres`,
  );
  assert.throws(
    () =>
      assertAllowedDatabaseUrl(transactionPooler, { NODE_ENV: "production" }),
    /port 6543/,
  );
  const sessionPooler = new URL(
    `postgresql://${USER}:secret@${HOST}:5432/postgres`,
  );
  assert.doesNotThrow(() =>
    assertAllowedDatabaseUrl(sessionPooler, { NODE_ENV: "production" }),
  );
});

test("@workspace/db is native-ESM importable and reports a missing DATABASE_URL cleanly without __dirname", async () => {
  const { execFileSync } = await import("node:child_process");
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        ["--input-type=module", "-e", "await import('./lib/db/src/index.ts')"],
        { env, stdio: "pipe" },
      ),
    (error) => {
      const stderr = String(error.stderr);
      assert.match(stderr, /DATABASE_URL must be set/);
      assert.doesNotMatch(
        stderr,
        /__dirname|ERR_UNSUPPORTED_DIR_IMPORT|ERR_MODULE_NOT_FOUND/,
      );
      return true;
    },
  );
  // With NODE_ENV=test and a local URL, module evaluation succeeds without connecting.
  const out = execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      "const m = await import('./lib/db/src/index.ts'); await m.pool.end(); process.stdout.write(typeof m.db)",
    ],
    {
      env: {
        ...env,
        NODE_ENV: "test",
        DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:1/postgres",
      },
      encoding: "utf8",
    },
  );
  assert.equal(out, "object");
});
