import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import pg from "pg";
import {
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";

test(
  "auto-extract migration defaults existing and new selections to manual",
  pgTestOptions(),
  async () => {
    const namespace = `auto_extract_${randomUUID().replaceAll("-", "")}`;
    const client = new pg.Client(pgConnectionOptions());
    await client.connect();
    try {
      await client.query(`CREATE SCHEMA "${namespace}"`);
      await client.query(
        `CREATE TABLE "${namespace}".mena_whatsapp_group_selections (id text PRIMARY KEY, group_jid text NOT NULL)`,
      );
      await client.query(
        `INSERT INTO "${namespace}".mena_whatsapp_group_selections VALUES ('existing', 'group@wa')`,
      );
      const migration = await readFile(
        new URL(
          "../../../../supabase/migrations/20261128010000_whatsapp_group_product_auto_extract.sql",
          import.meta.url,
        ),
        "utf8",
      );
      // The actual migration targets public; this replacement keeps the test in
      // its disposable schema and is the only adaptation of the SQL under test.
      await client.query(migration.replaceAll("public.", `"${namespace}".`));
      await client.query(
        `INSERT INTO "${namespace}".mena_whatsapp_group_selections (id, group_jid) VALUES ('new', 'new@wa')`,
      );
      const result = await client.query(
        `SELECT id, group_jid, product_auto_extract FROM "${namespace}".mena_whatsapp_group_selections ORDER BY id`,
      );
      assert.deepEqual(result.rows, [
        { id: "existing", group_jid: "group@wa", product_auto_extract: false },
        { id: "new", group_jid: "new@wa", product_auto_extract: false },
      ]);
      await assert.rejects(
        client.query(
          `UPDATE "${namespace}".mena_whatsapp_group_selections SET product_auto_extract = NULL WHERE id = 'new'`,
        ),
        /not-null constraint/,
      );
      await client.query(
        `UPDATE "${namespace}".mena_whatsapp_group_selections SET product_auto_extract = true WHERE id = 'new'`,
      );
      assert.equal(
        (
          await client.query(
            `SELECT product_auto_extract FROM "${namespace}".mena_whatsapp_group_selections WHERE id = 'new'`,
          )
        ).rows[0].product_auto_extract,
        true,
      );
    } finally {
      await client.query(`DROP SCHEMA IF EXISTS "${namespace}" CASCADE`);
      await client.end();
    }
  },
);
