// Isolated local PostgreSQL test; never accepts a remote connection string.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock, test } from "node:test";
import pg from "pg";
import {
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";
import { drizzle } from "drizzle-orm/node-postgres";
import { pgTable, text, integer, timestamp } from "drizzle-orm/pg-core";

test(
  "only one overlapping bundle claim may enter extraction",
  pgTestOptions({ timeout: 15000 }),
  async () => {
    const schema = `group_claim_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    await admin.query(`CREATE SCHEMA "${schema}"`);
    const pool = new pg.Pool(
      pgConnectionOptions({ options: `-c search_path=${schema}` }),
    );
    const messages = pgTable("mena_whatsapp_messages", {
      id: text("id"),
      workspaceId: text("workspace_id"),
    });
    const jobs = pgTable("mena_whatsapp_product_extraction_jobs", {
      id: text("id"),
      workspaceId: text("workspace_id"),
      messageId: text("message_id"),
      status: text("status"),
      stage: text("stage"),
      claimToken: text("claim_token"),
      requestGeneration: integer("request_generation"),
      attempts: integer("attempts"),
      lastError: text("last_error"),
      nextRunAt: timestamp("next_run_at", { withTimezone: true }),
      updatedAt: timestamp("updated_at", { withTimezone: true }),
    });
    const mocked = mock.module("@workspace/db", {
      namedExports: {
        db: drizzle(pool),
        menaWhatsAppMessages: messages,
        whatsappProductExtractionJobs: jobs,
      },
    });
    try {
      await pool.query(`
      CREATE TABLE mena_whatsapp_messages (id text, workspace_id text, PRIMARY KEY (workspace_id,id));
      CREATE TABLE mena_whatsapp_product_extraction_jobs (id text PRIMARY KEY, workspace_id text, message_id text, status text, stage text, claim_token text, request_generation integer, attempts integer, last_error text, next_run_at timestamptz, updated_at timestamptz);
      INSERT INTO mena_whatsapp_messages VALUES ('a', 'ws'), ('b', 'ws'), ('c', 'ws'), ('a', 'other');
      INSERT INTO mena_whatsapp_product_extraction_jobs VALUES
        ('ja', 'ws', 'a', 'processing', 'received', 'ta', 1, 1, NULL, now(), now()),
        ('jb', 'ws', 'b', 'processing', 'received', 'tb', 1, 1, NULL, now(), now()),
        ('jc', 'ws', 'c', 'processing', 'received', 'tc', 1, 1, NULL, now(), now()),
        ('foreign', 'other', 'a', 'processing', 'extraction', 'tf', 1, 1, NULL, now(), now());
    `);
      const { claimWhatsAppProductGroupExtraction } =
        await import("./whatsapp-product-group-claim.ts");
      const job = (id, token) => ({
        id,
        workspaceId: "ws",
        claimToken: token,
        requestGeneration: 1,
      });
      const result = await Promise.all([
        claimWhatsAppProductGroupExtraction(job("ja", "ta"), ["b", "a"]),
        claimWhatsAppProductGroupExtraction(job("jb", "tb"), ["a", "b"]),
      ]);
      assert.deepEqual([...result].sort(), ["acquired", "busy"]);
      const rows = (
        await pool.query(
          "SELECT id, status, stage, claim_token, attempts FROM mena_whatsapp_product_extraction_jobs WHERE id IN ('ja','jb') ORDER BY id",
        )
      ).rows;
      assert.equal(
        rows.filter(
          (row) => row.status === "processing" && row.stage === "extraction",
        ).length,
        1,
      );
      assert.equal(
        rows.filter(
          (row) =>
            row.status === "pending" &&
            row.claim_token === null &&
            row.attempts === 0,
        ).length,
        1,
      );
      const leader = rows.find((row) => row.status === "processing");
      const follower = rows.find((row) => row.status === "pending");
      await pool.query(
        "UPDATE mena_whatsapp_product_extraction_jobs SET status = 'complete', claim_token = NULL WHERE id = $1",
        [leader.id],
      );
      await pool.query(
        "UPDATE mena_whatsapp_product_extraction_jobs SET status = 'processing', stage = 'received', claim_token = 'retry', request_generation = 2 WHERE id = $1",
        [follower.id],
      );
      assert.equal(
        await claimWhatsAppProductGroupExtraction(job(follower.id, "retry"), [
          "a",
          "b",
        ]),
        "lost",
        "a newer generation cannot be claimed with an old generation",
      );
      assert.equal(
        await claimWhatsAppProductGroupExtraction(
          { ...job(follower.id, "retry"), requestGeneration: 2 },
          ["a", "b"],
        ),
        "acquired",
      );
      // A disjoint group proceeds, and a stale token cannot claim or overwrite.
      assert.equal(
        await claimWhatsAppProductGroupExtraction(job("jc", "wrong"), ["c"]),
        "lost",
      );
      assert.equal(
        await claimWhatsAppProductGroupExtraction(job("jc", "tc"), ["c"]),
        "acquired",
      );
      assert.equal(
        await claimWhatsAppProductGroupExtraction(job("ja", "ta"), [
          "a",
          "missing",
        ]),
        "lost",
      );
      assert.equal(
        (
          await pool.query(
            "SELECT stage FROM mena_whatsapp_product_extraction_jobs WHERE id = 'foreign'",
          )
        ).rows[0].stage,
        "extraction",
      );
    } finally {
      mocked.restore();
      await pool.end();
      await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      await admin.end();
    }
  },
);
