/**
 * B6b end-to-end against an isolated local PostgreSQL Unix socket: a dead job
 * is REVIVED IN PLACE through the approved reprocess path — `requestGeneration`
 * bumps, `dead_letter_at` clears, the job returns to `pending` — and nothing
 * else moves. The dry-run steps (load + plan) write nothing at all.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock, test } from "node:test";
import pg from "pg";
import {
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";
import { drizzle } from "drizzle-orm/node-postgres";
import {
  pgTable,
  text,
  integer,
  timestamp,
  boolean,
  jsonb,
} from "drizzle-orm/pg-core";

test(
  "a dead job revives in place through the reprocess path and the dry-run writes nothing",
  pgTestOptions({ timeout: 20_000 }),
  async () => {
    const schema = `menaflow_test_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    const quoted = `"${schema}"`;
    await admin.query(`CREATE SCHEMA ${quoted}`);
    const pool = new pg.Pool(
      pgConnectionOptions({
        application_name: schema,
        options: `-c search_path=${schema}`,
      }),
    );
    const column = (name) => text(name);
    const jobs = pgTable("mena_whatsapp_product_extraction_jobs", {
      id: column("id").primaryKey(),
      ownerId: column("owner_id"),
      workspaceId: column("workspace_id"),
      messageId: column("message_id"),
      status: column("status"),
      stage: column("stage"),
      attempts: integer("attempts"),
      rulesetVersion: column("ruleset_version"),
      requestGeneration: integer("request_generation"),
      claimToken: column("claim_token"),
      idempotencyKey: column("idempotency_key"),
      dedupeKey: column("dedupe_key"),
      lastError: column("last_error"),
      reasonCode: column("reason_code"),
      nextRunAt: timestamp("next_run_at", { withTimezone: true }),
      createdAt: timestamp("created_at", { withTimezone: true }),
      updatedAt: timestamp("updated_at", { withTimezone: true }),
      deadLetterAt: timestamp("dead_letter_at", { withTimezone: true }),
    });
    const sources = pgTable("mena_product_extraction_sources", {
      workspaceId: text("workspace_id"),
      messageId: text("message_id"),
      suggestionId: text("suggestion_id"),
    });
    const suggestions = pgTable("mena_product_extraction_suggestions", {
      id: text("id"),
      workspaceId: text("workspace_id"),
      version: integer("version"),
      productId: text("product_id"),
      extractedData: jsonb("extracted_data"),
    });
    const messages = pgTable("mena_whatsapp_messages", {
      id: text("id"),
      ownerId: text("owner_id"),
      workspaceId: text("workspace_id"),
      instanceName: text("instance_name"),
      groupId: text("group_id"),
      groupJid: text("group_jid"),
      messageStatus: text("message_status"),
      senderId: text("sender_id"),
      source: text("source"),
      textBody: text("text_body"),
      caption: text("caption"),
      messageTimestamp: timestamp("message_timestamp", { withTimezone: true }),
      createdAt: timestamp("created_at", { withTimezone: true }),
      mediaGroupId: text("media_group_id"),
      mediaGroupSource: text("media_group_source"),
    });
    const groups = pgTable("mena_whatsapp_groups", {
      id: text("id"),
      workspaceId: text("workspace_id"),
      instanceName: text("instance_name"),
      parentGroupId: text("parent_group_id"),
    });
    const selections = pgTable("mena_whatsapp_group_selections", {
      id: text("id"),
      workspaceId: text("workspace_id"),
      instanceName: text("instance_name"),
      groupId: text("group_id"),
      selected: boolean("selected"),
      productAutoExtract: boolean("product_auto_extract"),
      linkAutomation: text("link_automation"),
    });
    const associations = pgTable("mena_whatsapp_content_associations", {
      id: text("id"),
      ownerId: text("owner_id"),
      workspaceId: text("workspace_id"),
      instanceName: text("instance_name"),
      groupId: text("group_id"),
      leftMessageId: text("left_message_id"),
      rightMessageId: text("right_message_id"),
      decision: text("decision"),
      contentBundleId: text("content_bundle_id"),
      decidedBy: text("decided_by"),
      createdAt: timestamp("created_at", { withTimezone: true }),
      updatedAt: timestamp("updated_at", { withTimezone: true }),
    });
    const overrides = pgTable("mena_whatsapp_bundle_member_overrides", {
      id: text("id"),
      workspaceId: text("workspace_id"),
    });
    const mockDb = mock.module("@workspace/db", {
      namedExports: {
        db: drizzle(pool),
        whatsappProductExtractionJobs: jobs,
        productExtractionSources: sources,
        productExtractionSuggestions: suggestions,
        menaWhatsAppMessages: messages,
        menaWhatsAppGroups: groups,
        menaWhatsAppGroupSelections: selections,
        menaWhatsAppContentAssociations: associations,
        menaWhatsAppBundleMemberOverrides: overrides,
      },
    });
    const mockMediaReset = mock.module("./whatsapp-media-reset.ts", {
      namedExports: { resetFailedWhatsAppMedia: async () => 0 },
    });
    try {
      await pool.query(`
        CREATE TABLE mena_whatsapp_product_extraction_jobs (id text PRIMARY KEY, owner_id text, workspace_id text, message_id text, status text, stage text, attempts integer, ruleset_version text, request_generation integer NOT NULL DEFAULT 0, claim_token text, idempotency_key text, dedupe_key text, last_error text, reason_code text, next_run_at timestamptz, created_at timestamptz, updated_at timestamptz, dead_letter_at timestamptz);
        CREATE TABLE mena_product_extraction_sources (workspace_id text, message_id text, suggestion_id text);
        CREATE TABLE mena_product_extraction_suggestions (id text, workspace_id text, version integer, product_id text, extracted_data jsonb);
        CREATE TABLE mena_whatsapp_messages (id text, owner_id text, workspace_id text, instance_name text, group_id text, group_jid text, message_status text, sender_id text, media_group_id text, media_group_source text, source text, text_body text, caption text, message_timestamp timestamptz, created_at timestamptz default now());
        CREATE TABLE mena_whatsapp_groups (id text, workspace_id text, instance_name text, parent_group_id text);
        CREATE TABLE mena_whatsapp_group_selections (id text, workspace_id text, instance_name text, group_id text, selected boolean, product_auto_extract boolean DEFAULT true, link_automation text DEFAULT 'auto');
        CREATE TABLE mena_whatsapp_bundle_member_overrides (id text,workspace_id text,bundle_id text,message_id text,included boolean,cover_media_id text,primary_ad boolean,moved_to_bundle_id text);
        CREATE TABLE mena_whatsapp_content_associations (id text, owner_id text, workspace_id text, instance_name text, group_id text, left_message_id text, right_message_id text, decision text, content_bundle_id text, decided_by text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
        INSERT INTO mena_whatsapp_product_extraction_jobs (id, owner_id, workspace_id, message_id, status, stage, attempts, ruleset_version, request_generation, last_error, reason_code, dead_letter_at, created_at, updated_at)
        VALUES ('dead-1', 'owner', 'workspace', 'message-1', 'failed', 'extracted', 3, 'v1', 0, 'PRODUCT_TEXT_REQUIRED', 'PRODUCT_TEXT_REQUIRED', now() - interval '2 days', now() - interval '3 days', now() - interval '2 days'),
               ('dead-2', 'owner', 'workspace', 'message-2', 'failed', 'extracted', 3, 'v1', 0, 'PRODUCT_TEXT_REQUIRED', 'PRODUCT_TEXT_REQUIRED', now() - interval '2 days', now() - interval '3 days', now() - interval '2 days');
        INSERT INTO mena_whatsapp_messages (id, owner_id, workspace_id) VALUES ('message-1', 'owner', 'workspace'), ('message-2', 'owner', 'workspace');
      `);

      const {
        loadDeadJobRevivalCandidates,
        planDeadJobRevival,
        reviveDeadJobBatch,
      } = await import("./whatsapp-dead-job-revival.ts?run=b6bpg");

      // Dry-run first: the plan is printable and writes nothing.
      const before = await pool.query(
        "SELECT id, status, request_generation, dead_letter_at FROM mena_whatsapp_product_extraction_jobs ORDER BY id",
      );
      const candidates = await loadDeadJobRevivalCandidates();
      const plan = planDeadJobRevival(candidates);
      assert.equal(candidates.length, 2);
      assert.deepEqual(plan.batches, [
        { workspaceId: "workspace", messageIds: ["message-1", "message-2"] },
      ]);
      const afterDryRun = await pool.query(
        "SELECT id, status, request_generation, dead_letter_at FROM mena_whatsapp_product_extraction_jobs ORDER BY id",
      );
      assert.deepEqual(afterDryRun.rows, before.rows, "dry-run writes nothing");

      // Apply: the same rows are revived in place — never deleted, never
      // rewritten behind the approved path.
      const run = await reviveDeadJobBatch(plan.batches[0]);
      assert.equal(run.requested, 2);
      assert.equal(
        run.results.reduce((n, result) => n + (result.reopened ?? 0), 0),
        2,
        "both dead jobs reopened",
      );
      const revived = await pool.query(
        "SELECT id, status, request_generation, dead_letter_at, attempts FROM mena_whatsapp_product_extraction_jobs ORDER BY id",
      );
      assert.equal(revived.rows.length, 2, "rows are revived, not deleted");
      for (const row of revived.rows) {
        assert.equal(row.status, "pending");
        assert.equal(row.request_generation, 1, "the request generation bumps");
        assert.equal(row.dead_letter_at, null, "the dead-letter stamp clears");
        assert.equal(row.attempts, 0);
      }
    } finally {
      mockDb.restore();
      mockMediaReset.restore();
      await pool.end();
      await admin.query(`DROP SCHEMA ${quoted} CASCADE`);
      await admin.end();
    }
  },
);
