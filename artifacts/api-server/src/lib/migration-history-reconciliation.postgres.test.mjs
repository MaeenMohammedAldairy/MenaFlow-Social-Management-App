import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import pg from "pg";
import {
  pgConnectionOptions,
  pgTestOptions,
  ensureVanillaPgShims,
} from "./test-support/pg-test-harness.mjs";

test(
  "reconstructed migration history reproduces policy and hash effects",
  pgTestOptions({ timeout: 15000 }),
  async () => {
    const schema = `migration_history_${randomUUID().replaceAll("-", "")}`;
    const client = new pg.Client(pgConnectionOptions());
    await client.connect();
    try {
      await ensureVanillaPgShims(client);
      await client.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}";
      CREATE TABLE mena_meta_auto_reply_settings (enabled boolean, language text, tone text, instructions text);
      CREATE TABLE mena_sample (id text);
      ALTER TABLE mena_sample ENABLE ROW LEVEL SECURITY;
      INSERT INTO mena_meta_auto_reply_settings VALUES (true, 'ar', 'formal', '  hello  '), (false, 'ar', 'formal', 'hello');`);
      const policy = await readFile(
        new URL(
          "../../../../supabase/migrations/20261207010000_deny_by_default_client_role_policies.sql",
          import.meta.url,
        ),
        "utf8",
      );
      await client.query(policy);
      const found = await client.query(
        "SELECT count(*)::int AS n FROM pg_policies WHERE schemaname=$1 AND tablename='mena_sample' AND policyname='deny_all_client_roles'",
        [schema],
      );
      assert.equal(found.rows[0].n, 1);
      const migration = await readFile(
        new URL(
          "../../../../supabase/migrations/20261207231249_meta_auto_reply_tested_hash.sql",
          import.meta.url,
        ),
        "utf8",
      );
      await client.query(migration.replaceAll("public.", `"${schema}".`));
      const rows = (
        await client.query(
          "SELECT enabled, auto_reply_tested_hash FROM mena_meta_auto_reply_settings ORDER BY enabled DESC",
        )
      ).rows;
      const expected = createHash("sha256")
        .update('{"language":"ar","tone":"formal","instructions":"hello"}')
        .digest("hex");
      assert.equal(rows[0].auto_reply_tested_hash, expected);
      assert.equal(rows[1].auto_reply_tested_hash, null);
    } finally {
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await client.end();
    }
  },
);
