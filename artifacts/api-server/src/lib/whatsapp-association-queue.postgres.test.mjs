/** Real PostgreSQL integration: WhatsApp association queue & claim migrations. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import pg from "pg";
import {
  ensureVanillaPgShims,
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";

test(
  "association migrations: oldest first, exclusive claims, retries and terminal failures",
  pgTestOptions(),
  async (t) => {
    const schema = `menaflow_test_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    t.after(async () => {
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.end();
    });

    await ensureVanillaPgShims(admin);
    await admin.query(`CREATE SCHEMA "${schema}"`);

    const client = new pg.Client(
      pgConnectionOptions({ options: `-c search_path=${schema},public` }),
    );
    await client.connect();
    t.after(() => client.end());

    await client.query(`
      CREATE TABLE "${schema}".mena_whatsapp_messages(
        id text primary key,
        workspace_id text,
        instance_name text,
        group_id text,
        message_status text,
        source text,
        message_timestamp timestamptz,
        created_at timestamptz
      );
      INSERT INTO "${schema}".mena_whatsapp_messages
      SELECT i::text, 'w', 'i', 'g', 'received',
             CASE WHEN i = 0 THEN 'archive' ELSE 'import' END,
             to_timestamp(i), now()
      FROM generate_series(0, 715) i;
    `);

    for (const suffix of [
      "230708_whatsapp_association_queue",
      "230723_whatsapp_association_claim",
    ]) {
      const sql = readFileSync(
        new URL(
          `../../../../supabase/migrations/20261215${suffix}.sql`,
          import.meta.url,
        ),
        "utf8",
      ).replaceAll("public.", `"${schema}".`);
      await client.query(sql);
    }

    const start = performance.now();
    for (let k = 0; k < 13; k += 1) {
      const rows = (
        await client.query(
          `SELECT * FROM "${schema}".claim_whatsapp_associations('w', 'i', 'g', gen_random_uuid())`,
        )
      ).rows;
      assert.deepEqual(
        rows.map((x) => +x.id),
        Array.from(
          { length: Math.max(0, Math.min(60, 715 - k * 60)) },
          (_, i) => k * 60 + i + 1,
        ),
      );
    }
    t.diagnostic(`13 claims: ${Math.round(performance.now() - start)} ms`);

    const q = `"${schema}".mena_whatsapp_association_queue`;
    await client.query(`
      UPDATE ${q} SET attempts = 5, lease_until = now() - interval '1 second' WHERE message_id = '1';
      SELECT * FROM "${schema}".claim_whatsapp_associations('w', 'i', 'g', gen_random_uuid());
      SELECT "${schema}".defer_whatsapp_associations(claim_token, true) FROM ${q} WHERE message_id = '61';
      UPDATE ${q} SET attempts = 5 WHERE message_id = '121';
      SELECT "${schema}".defer_whatsapp_associations(claim_token, false) FROM ${q} WHERE message_id = '121';
    `);
    assert.deepEqual(
      (
        await client.query(
          `SELECT status, available_at > now() AS due FROM ${q} WHERE message_id IN ('1', '61', '121', '122') ORDER BY message_id::int`,
        )
      ).rows,
      [
        { status: "failed", due: null },
        { status: "waiting", due: true },
        { status: "failed", due: null },
        { status: "failed", due: true },
      ],
    );

    await client.query(`
      INSERT INTO "${schema}".mena_whatsapp_messages VALUES
        ('late', 'w', 'i', 'g', 'received', 'import', to_timestamp(0), now()),
        ('foreign', 'w', 'other', 'g', 'received', 'import', to_timestamp(0), now());
    `);
    assert.deepEqual(
      (
        await client.query(
          `SELECT * FROM "${schema}".claim_whatsapp_associations('w', 'i', 'g', gen_random_uuid())`,
        )
      ).rows,
      [{ id: "late" }],
    );
  },
);
