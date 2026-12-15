import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import pg from "pg";
import {
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";

test(
  "generation migration preserves existing extraction jobs and initializes new ones",
  pgTestOptions(),
  async () => {
    const schema = `menaflow_migration_${randomUUID().replaceAll("-", "")}`;
    const quoted = `"${schema}"`;
    const client = new pg.Client(pgConnectionOptions());
    await client.connect();
    try {
      await client.query(`CREATE SCHEMA ${quoted}`);
      await client.query(`CREATE TABLE ${quoted}.mena_whatsapp_product_extraction_jobs (
      id text PRIMARY KEY, status text NOT NULL, ruleset_version text NOT NULL
    )`);
      await client.query(
        `INSERT INTO ${quoted}.mena_whatsapp_product_extraction_jobs VALUES ('existing', 'processing', 'v4')`,
      );
      const migration = await readFile(
        new URL(
          "../../../../supabase/migrations/20261128000000_product_extraction_job_generation.sql",
          import.meta.url,
        ),
        "utf8",
      );
      // The production migration names public explicitly; rewrite only the schema
      // qualifier to exercise the same SQL in a disposable isolated test schema.
      await client.query(
        migration.replaceAll(
          "public.mena_whatsapp_product_extraction_jobs",
          `${quoted}.mena_whatsapp_product_extraction_jobs`,
        ),
      );
      await client.query(
        `INSERT INTO ${quoted}.mena_whatsapp_product_extraction_jobs (id, status, ruleset_version) VALUES ('new', 'pending', 'v1')`,
      );
      const result = await client.query(
        `SELECT id, status, ruleset_version, request_generation, claim_token FROM ${quoted}.mena_whatsapp_product_extraction_jobs ORDER BY id`,
      );
      assert.deepEqual(result.rows, [
        {
          id: "existing",
          status: "processing",
          ruleset_version: "v4",
          request_generation: 0,
          claim_token: null,
        },
        {
          id: "new",
          status: "pending",
          ruleset_version: "v1",
          request_generation: 0,
          claim_token: null,
        },
      ]);
      await assert.rejects(
        client.query(
          `UPDATE ${quoted}.mena_whatsapp_product_extraction_jobs SET request_generation = NULL WHERE id = 'existing'`,
        ),
        { code: "23502" },
      );
    } finally {
      await client.query(`DROP SCHEMA IF EXISTS ${quoted} CASCADE`);
      await client.end();
    }
  },
);
