/** Optional integration test against an isolated local PostgreSQL Unix socket.
 * Run with MENAFLOW_TEST_PG_SOCKET=/path/to/socket and Node's module mocks.
 * It creates and drops only a uniquely named schema in the local test server.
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
  "reopen cannot reset a job concurrently claimed by another PostgreSQL session",
  pgTestOptions({ timeout: 15_000 }),
  async () => {
    // Refuse a hostname/connection URL: this test must not be pointed at production.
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
    const jobs = pgTable("mena_whatsapp_product_extraction_jobs", {
      id: text("id").primaryKey(),
      ownerId: text("owner_id"),
      workspaceId: text("workspace_id"),
      messageId: text("message_id"),
      status: text("status"),
      stage: text("stage"),
      attempts: integer("attempts"),
      rulesetVersion: text("ruleset_version"),
      requestGeneration: integer("request_generation"),
      claimToken: text("claim_token"),
      idempotencyKey: text("idempotency_key"),
      dedupeKey: text("dedupe_key"),
      lastError: text("last_error"),
      reasonCode: text("reason_code"),
      nextRunAt: timestamp("next_run_at", { withTimezone: true }),
      createdAt: timestamp("created_at", { withTimezone: true }),
      updatedAt: timestamp("updated_at", { withTimezone: true }),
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
      },
    });
    const mockLogger = mock.module("./logger.ts", {
      namedExports: { logger: { info() {}, warn() {} } },
    });
    let claim;
    try {
      await pool.query(`
      CREATE TABLE mena_whatsapp_product_extraction_jobs (id text PRIMARY KEY, owner_id text, workspace_id text, message_id text, status text, stage text, attempts integer, ruleset_version text, request_generation integer NOT NULL DEFAULT 0, claim_token text, idempotency_key text, dedupe_key text, last_error text, reason_code text, next_run_at timestamptz, created_at timestamptz, updated_at timestamptz);
      CREATE TABLE mena_product_extraction_sources (workspace_id text, message_id text, suggestion_id text);
      CREATE TABLE mena_product_extraction_suggestions (id text, workspace_id text, version integer, product_id text, extracted_data jsonb);
      CREATE TABLE mena_whatsapp_messages (id text, owner_id text, workspace_id text, instance_name text, group_id text, group_jid text, message_status text, sender_id text, media_group_id text, media_group_source text, source text, text_body text, caption text, message_timestamp timestamptz, created_at timestamptz default now());
      CREATE TABLE mena_whatsapp_groups (id text, workspace_id text, instance_name text, parent_group_id text);
      CREATE TABLE mena_whatsapp_group_selections (id text, workspace_id text, instance_name text, group_id text, selected boolean, product_auto_extract boolean DEFAULT true, link_automation text DEFAULT 'auto');
      CREATE TABLE mena_whatsapp_bundle_member_overrides (id text,workspace_id text,bundle_id text,message_id text,included boolean,cover_media_id text,primary_ad boolean,moved_to_bundle_id text);
      CREATE TABLE mena_whatsapp_content_associations (id text, owner_id text, workspace_id text, instance_name text, group_id text, left_message_id text, right_message_id text, decision text, content_bundle_id text, decided_by text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      INSERT INTO mena_whatsapp_product_extraction_jobs (id, owner_id, workspace_id, message_id, status, stage, attempts, ruleset_version) VALUES ('job', 'owner', 'workspace', 'message', 'pending', 'received', 0, 'v1');
      INSERT INTO mena_whatsapp_messages (id, owner_id, workspace_id) VALUES ('message', 'owner', 'workspace');
    `);
      const { reopenWhatsAppProductExtractionGroup } =
        await import("./whatsapp-product-group-reopen.ts");
      claim = await pool.connect();
      await claim.query("BEGIN");
      await claim.query(
        "UPDATE mena_whatsapp_product_extraction_jobs SET status = 'processing' WHERE id = 'job'",
      );
      const reopening = reopenWhatsAppProductExtractionGroup({
        workspaceId: "workspace",
        messageIds: ["message"],
        reason: "association_accepted",
      });
      // Wait until the second session really blocks on the uncommitted row lock.
      let waiting = false;
      for (let i = 0; i < 100; i++) {
        const result = await admin.query(
          "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock' AND query LIKE '%mena_whatsapp_product_extraction_jobs%') AS waiting",
          [schema],
        );
        if (result.rows[0].waiting) {
          waiting = true;
          break;
        }
        await new Promise((resolve) => {
          setTimeout(resolve, 20);
        });
      }
      assert.ok(waiting, "reopen did not reach the locked update");
      await claim.query("COMMIT");
      const result = await reopening;
      assert.equal(result.reopened, 0);
      const row = await pool.query(
        "SELECT status, ruleset_version, request_generation FROM mena_whatsapp_product_extraction_jobs WHERE id = 'job'",
      );
      assert.deepEqual(row.rows[0], {
        status: "processing",
        ruleset_version: "v2",
        request_generation: 1,
      });

      // A repeated button press racing a claim is a no-op after the row lock,
      // rather than incrementing the generation of the now-running job.
      await pool.query(
        "UPDATE mena_whatsapp_product_extraction_jobs SET status = 'pending' WHERE id = 'job'",
      );
      await claim.query("BEGIN");
      await claim.query(
        "UPDATE mena_whatsapp_product_extraction_jobs SET status = 'processing', claim_token = 'button-claim' WHERE id = 'job'",
      );
      const repeat = reopenWhatsAppProductExtractionGroup({
        workspaceId: "workspace",
        messageIds: ["message"],
        reason: "manual_reprocess",
        skipActive: true,
      });
      let repeatWaiting = false;
      for (let i = 0; i < 100; i++) {
        const result = await admin.query(
          "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock' AND query LIKE '%mena_whatsapp_product_extraction_jobs%') AS waiting",
          [schema],
        );
        if (result.rows[0].waiting) {
          repeatWaiting = true;
          break;
        }
        await new Promise((resolve) => {
          setTimeout(resolve, 20);
        });
      }
      assert.ok(repeatWaiting);
      await claim.query("COMMIT");
      const repeated = await repeat;
      assert.equal(repeated.reopened + repeated.deferred + repeated.created, 0);
      const afterRepeat = await pool.query(
        "SELECT status, request_generation, claim_token FROM mena_whatsapp_product_extraction_jobs WHERE id = 'job'",
      );
      assert.deepEqual(afterRepeat.rows[0], {
        status: "processing",
        request_generation: 1,
        claim_token: "button-claim",
      });

      // The same operation still reopens settled work, and cannot touch another
      // workspace even when the supplied message id matches.
      await pool.query(
        "UPDATE mena_whatsapp_product_extraction_jobs SET status = 'complete' WHERE id = 'job'",
      );
      await pool.query(
        "INSERT INTO mena_whatsapp_product_extraction_jobs (id, workspace_id, message_id, status, ruleset_version) VALUES ('other', 'other-workspace', 'message', 'complete', 'v7')",
      );
      const settled = await reopenWhatsAppProductExtractionGroup({
        workspaceId: "workspace",
        messageIds: ["message"],
        reason: "association_accepted",
      });
      assert.equal(settled.reopened, 1);
      const both = await pool.query(
        "SELECT id, status, ruleset_version FROM mena_whatsapp_product_extraction_jobs ORDER BY id",
      );
      assert.deepEqual(both.rows, [
        { id: "job", status: "pending", ruleset_version: "v3" },
        { id: "other", status: "complete", ruleset_version: "v7" },
      ]);

      const { whatsappProductJobClaimCondition } =
        await import("./whatsapp-product-job-claim.ts");
      const orm = drizzle(pool);
      await pool.query(
        "UPDATE mena_whatsapp_product_extraction_jobs SET status = 'processing', claim_token = 'old' WHERE id = 'job'",
      );
      await claim.query("BEGIN");
      await claim.query(
        "UPDATE mena_whatsapp_product_extraction_jobs SET claim_token = 'new' WHERE id = 'job'",
      );
      const staleWrite = orm
        .update(jobs)
        .set({ status: "complete" })
        .where(
          whatsappProductJobClaimCondition({
            id: "job",
            workspaceId: "workspace",
            claimToken: "old",
          }),
        )
        .returning({ id: jobs.id })
        .then((result) => result);
      let staleWaiting = false;
      for (let i = 0; i < 100; i++) {
        const result = await admin.query(
          "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock' AND query LIKE '%mena_whatsapp_product_extraction_jobs%') AS waiting",
          [schema],
        );
        if (result.rows[0].waiting) {
          staleWaiting = true;
          break;
        }
        await new Promise((resolve) => {
          setTimeout(resolve, 20);
        });
      }
      assert.ok(staleWaiting, "stale worker did not reach the locked update");
      await claim.query("COMMIT");
      assert.equal((await staleWrite).length, 0);
      const currentWrite = await orm
        .update(jobs)
        .set({ status: "complete" })
        .where(
          whatsappProductJobClaimCondition({
            id: "job",
            workspaceId: "workspace",
            claimToken: "new",
          }),
        )
        .returning({ id: jobs.id });
      assert.equal(currentWrite.length, 1);

      // An older suggestion with an extra source is not an exact reading of the
      // current group, even if all current members occur among its sources.
      await pool.query(
        "INSERT INTO mena_product_extraction_suggestions (id, workspace_id, version, product_id) VALUES ('suggestion', 'workspace', 2, NULL)",
      );
      await pool.query(
        "INSERT INTO mena_product_extraction_sources VALUES ('workspace', 'message', 'suggestion'), ('workspace', 'outside', 'suggestion')",
      );
      const wider = await reopenWhatsAppProductExtractionGroup({
        workspaceId: "workspace",
        messageIds: ["message"],
        reason: "association_accepted",
      });
      assert.equal(wider.reopened, 1);
      await pool.query(
        "DELETE FROM mena_product_extraction_sources WHERE workspace_id = 'workspace' AND message_id = 'outside'",
      );
      await pool.query(
        "INSERT INTO mena_product_extraction_sources VALUES ('other-workspace', 'outside', 'suggestion')",
      );
      const exact = await reopenWhatsAppProductExtractionGroup({
        workspaceId: "workspace",
        messageIds: ["message"],
        reason: "association_accepted",
      });
      assert.equal(exact.reopened, 0);

      await pool.query(`
      INSERT INTO mena_whatsapp_groups VALUES ('group', 'workspace', 'instance', NULL);
      INSERT INTO mena_whatsapp_group_selections VALUES ('selected', 'workspace', 'instance', 'group', true, true);
      INSERT INTO mena_whatsapp_messages (id, owner_id, workspace_id, instance_name, group_id, group_jid, message_status) VALUES
        ('left', 'owner', 'workspace', 'instance', 'group', 'group@g.us', 'received'),
        ('right', 'owner', 'workspace', 'instance', 'group', 'group@g.us', 'received');
      INSERT INTO mena_whatsapp_product_extraction_jobs (id, owner_id, workspace_id, message_id, status, stage, attempts, ruleset_version, claim_token)
        VALUES ('association-job', 'owner', 'workspace', 'left', 'processing', 'extraction', 1, 'v1', 'active'),
          ('a-job', 'owner', 'workspace', 'right', 'processing', 'extraction', 1, 'v1', 'right-active');
      CREATE FUNCTION reject_association_job_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.id = 'association-job' THEN RAISE EXCEPTION 'simulated queue failure'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER fail_association_job BEFORE UPDATE ON mena_whatsapp_product_extraction_jobs
        FOR EACH ROW EXECUTE FUNCTION reject_association_job_update();
    `);
      const { decideWhatsAppContentAssociation } =
        await import("./whatsapp-content-associations.ts");
      const decision = {
        workspaceId: "workspace",
        decidedBy: "owner",
        firstMessageId: "left",
        secondMessageId: "right",
        decision: "accepted",
      };
      await assert.rejects(
        decideWhatsAppContentAssociation(decision),
        (error) =>
          /simulated queue failure/.test(error.cause?.message ?? error.message),
      );
      const failedDecision = await pool.query(
        "SELECT * FROM mena_whatsapp_content_associations WHERE left_message_id = 'left'",
      );
      assert.equal(
        failedDecision.rowCount,
        0,
        "a failed queue write must roll back the accepted edge",
      );
      const rolledBackJob = await pool.query(
        "SELECT request_generation, ruleset_version FROM mena_whatsapp_product_extraction_jobs WHERE id = 'a-job'",
      );
      assert.deepEqual(rolledBackJob.rows[0], {
        request_generation: 0,
        ruleset_version: "v1",
      });
      await pool.query(
        "DROP TRIGGER fail_association_job ON mena_whatsapp_product_extraction_jobs",
      );
      await decideWhatsAppContentAssociation(decision);
      const afterDecision = await pool.query(
        "SELECT status, request_generation, claim_token FROM mena_whatsapp_product_extraction_jobs WHERE id = 'association-job'",
      );
      assert.deepEqual(afterDecision.rows[0], {
        status: "processing",
        request_generation: 1,
        claim_token: "active",
      });
      await decideWhatsAppContentAssociation(decision);
      const replay = await pool.query(
        "SELECT request_generation FROM mena_whatsapp_product_extraction_jobs WHERE id = 'association-job'",
      );
      assert.equal(
        replay.rows[0].request_generation,
        1,
        "replayed decisions do not enqueue twice",
      );

      // Parent community selection controls its announcement child. In manual
      // mode a link alone must not spend AI; an outstanding request may resume.
      await pool.query(`
      INSERT INTO mena_whatsapp_groups VALUES ('parent', 'workspace', 'instance', NULL), ('child', 'workspace', 'instance', 'parent');
      INSERT INTO mena_whatsapp_group_selections VALUES ('parent-sel', 'workspace', 'instance', 'parent', true, false);
      INSERT INTO mena_whatsapp_messages (id, owner_id, workspace_id, instance_name, group_id, group_jid, message_status) VALUES
        ('m1', 'owner', 'workspace', 'instance', 'child', 'child@g.us', 'received'),
        ('m2', 'owner', 'workspace', 'instance', 'child', 'child@g.us', 'received'),
        ('m3', 'owner', 'workspace', 'instance', 'child', 'child@g.us', 'received'),
        ('m4', 'owner', 'workspace', 'instance', 'child', 'child@g.us', 'received');
    `);
      await decideWhatsAppContentAssociation({
        workspaceId: "workspace",
        decidedBy: "owner",
        firstMessageId: "m1",
        secondMessageId: "m2",
        decision: "accepted",
      });
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM mena_whatsapp_product_extraction_jobs WHERE message_id IN ('m1', 'm2')",
          )
        ).rows[0].n,
        0,
      );
      await pool.query(
        "INSERT INTO mena_whatsapp_product_extraction_jobs (id, owner_id, workspace_id, message_id, status, stage, attempts, ruleset_version) VALUES ('waiting', 'owner', 'workspace', 'm3', 'waiting_association', 'received', 0, 'v1')",
      );
      await decideWhatsAppContentAssociation({
        workspaceId: "workspace",
        decidedBy: "owner",
        firstMessageId: "m3",
        secondMessageId: "m4",
        decision: "accepted",
      });
      assert.equal(
        (
          await pool.query(
            "SELECT status FROM mena_whatsapp_product_extraction_jobs WHERE id = 'waiting'",
          )
        ).rows[0].status,
        "pending",
      );
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM mena_whatsapp_product_extraction_jobs WHERE message_id IN ('m3', 'm4')",
          )
        ).rows[0].n,
        2,
      );
      // If both parent and child are selected, any opted-in selection is enough,
      // as in the automatic queue's join. Never depend on unordered LIMIT 1.
      await pool.query(`
      UPDATE mena_whatsapp_group_selections SET product_auto_extract = true WHERE id = 'parent-sel';
      INSERT INTO mena_whatsapp_group_selections VALUES ('child-sel', 'workspace', 'instance', 'child', true, false);
      INSERT INTO mena_whatsapp_messages (id, owner_id, workspace_id, instance_name, group_id, group_jid, message_status) VALUES
        ('m5', 'owner', 'workspace', 'instance', 'child', 'child@g.us', 'received'),
        ('m6', 'owner', 'workspace', 'instance', 'child', 'child@g.us', 'received');
    `);
      await decideWhatsAppContentAssociation({
        workspaceId: "workspace",
        decidedBy: "owner",
        firstMessageId: "m5",
        secondMessageId: "m6",
        decision: "accepted",
      });
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM mena_whatsapp_product_extraction_jobs WHERE message_id IN ('m5', 'm6')",
          )
        ).rows[0].n,
        2,
      );

      // The only active request may be an album sibling, not a decision endpoint.
      // A failure while waking it must roll back both the edge and any jobs.
      await pool.query(`INSERT INTO mena_whatsapp_groups VALUES ('wake-group','workspace','instance',NULL);
      INSERT INTO mena_whatsapp_group_selections VALUES ('wake-sel','workspace','instance','wake-group',true,false);
      INSERT INTO mena_whatsapp_messages (id,owner_id,workspace_id,instance_name,group_id,group_jid,message_status,media_group_id,media_group_source) VALUES
        ('wake-text','owner','workspace','instance','wake-group','wake@g.us','received',NULL,NULL),
        ('wake-photo','owner','workspace','instance','wake-group','wake@g.us','received','wake-album','protocol_association'),
        ('wake-sibling','owner','workspace','instance','wake-group','wake@g.us','received','wake-album','protocol_association'),
        ('wake-unconfirmed','owner','workspace','instance','wake-group','wake@g.us','received','wake-album',NULL),
        ('wake-foreign','owner','other','instance','wake-group','wake@g.us','received','wake-album','protocol_association');
      INSERT INTO mena_whatsapp_product_extraction_jobs (id,owner_id,workspace_id,message_id,status,stage,attempts,ruleset_version,last_error) VALUES
        ('wake-job','owner','workspace','wake-sibling','waiting_association','association',0,'v1','WHATSAPP_CONTENT_ASSOCIATION_REQUIRES_REVIEW'),
        ('wake-unconfirmed-job','owner','workspace','wake-unconfirmed','waiting_association','association',0,'v1','WHATSAPP_CONTENT_ASSOCIATION_REQUIRES_REVIEW'),
        ('wake-foreign-job','owner','other','wake-foreign','waiting_association','association',0,'v1','WHATSAPP_CONTENT_ASSOCIATION_REQUIRES_REVIEW');
      CREATE FUNCTION fail_sibling_wakeup() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.id='wake-job' THEN RAISE EXCEPTION 'simulated sibling wake failure'; END IF; RETURN NEW;
      END $$;
      CREATE TRIGGER fail_sibling BEFORE UPDATE ON mena_whatsapp_product_extraction_jobs FOR EACH ROW EXECUTE FUNCTION fail_sibling_wakeup();`);
      const wakeDecision = {
        workspaceId: "workspace",
        decidedBy: "owner",
        firstMessageId: "wake-text",
        secondMessageId: "wake-photo",
        decision: "accepted",
      };
      await assert.rejects(
        decideWhatsAppContentAssociation(wakeDecision),
        (error) =>
          /simulated sibling wake failure/.test(
            error.cause?.message ?? error.message,
          ),
      );
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM mena_whatsapp_content_associations WHERE group_id='wake-group'",
          )
        ).rows[0].n,
        0,
      );
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM mena_whatsapp_product_extraction_jobs WHERE message_id IN ('wake-text','wake-photo')",
          )
        ).rows[0].n,
        0,
      );
      await pool.query(
        "DROP TRIGGER fail_sibling ON mena_whatsapp_product_extraction_jobs",
      );
      await decideWhatsAppContentAssociation(wakeDecision);
      assert.equal(
        (
          await pool.query(
            "SELECT status FROM mena_whatsapp_product_extraction_jobs WHERE id='wake-job'",
          )
        ).rows[0].status,
        "pending",
      );
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM mena_whatsapp_product_extraction_jobs WHERE message_id IN ('wake-text','wake-photo')",
          )
        ).rows[0].n,
        2,
      );
      assert.equal(
        (
          await pool.query(
            "SELECT status FROM mena_whatsapp_product_extraction_jobs WHERE id='wake-unconfirmed-job'",
          )
        ).rows[0].status,
        "waiting_association",
      );
      assert.equal(
        (
          await pool.query(
            "SELECT status FROM mena_whatsapp_product_extraction_jobs WHERE id='wake-foreign-job'",
          )
        ).rows[0].status,
        "waiting_association",
      );
      await pool.query(
        "UPDATE mena_whatsapp_product_extraction_jobs SET status='waiting_association', last_error='WHATSAPP_CONTENT_ASSOCIATION_REQUIRES_REVIEW' WHERE id='wake-job'",
      );
      await decideWhatsAppContentAssociation(wakeDecision);
      assert.equal(
        (
          await pool.query(
            "SELECT status FROM mena_whatsapp_product_extraction_jobs WHERE id='wake-job'",
          )
        ).rows[0].status,
        "pending",
      );

      // The workspace quota gate suppresses the bulk scheduler, not the
      // independent scheduling caused by accepting a link in automatic mode.
      // Do not suppress that decision-side work: doing so loses reanalysis of a
      // settled group because bulk queueing excludes already-covered messages.
      await pool.query(`INSERT INTO mena_whatsapp_messages (id, owner_id, workspace_id, instance_name, group_id, group_jid, message_status, sender_id) VALUES
      ('quota-left', 'owner', 'workspace', 'instance', 'child', 'child@g.us', 'received', 'seller'),
      ('quota-right', 'owner', 'workspace', 'instance', 'child', 'child@g.us', 'received', 'seller')`);
      const { runWhatsAppAutoQueueWorkspace } =
        await import("./whatsapp-autoqueue-workspace.ts");
      let bulkQueued = false;
      const paused = await runWhatsAppAutoQueueWorkspace("workspace", {
        link: async () =>
          decideWhatsAppContentAssociation({
            workspaceId: "workspace",
            decidedBy: "whatsapp-auto-association",
            firstMessageId: "quota-left",
            secondMessageId: "quota-right",
            decision: "accepted",
          }),
        isQuotaPaused: async () => true,
        queue: async () => {
          bulkQueued = true;
          return 99;
        },
      });
      assert.deepEqual(paused, { queued: 0, quotaPaused: true });
      assert.equal(bulkQueued, false);
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM mena_whatsapp_product_extraction_jobs WHERE message_id IN ('quota-left', 'quota-right') AND status='pending'",
          )
        ).rows[0].n,
        2,
      );

      // Rejecting a link resumes only pre-existing jobs waiting on association
      // review. It must not create jobs or revive failed/settled work in manual mode.
      await pool.query(`
      UPDATE mena_whatsapp_group_selections SET product_auto_extract = false WHERE id = 'parent-sel';
      INSERT INTO mena_whatsapp_messages (id, owner_id, workspace_id, instance_name, group_id, group_jid, message_status) VALUES
        ('reject-1', 'owner', 'workspace', 'instance', 'child', 'child@g.us', 'received'),
        ('reject-2', 'owner', 'workspace', 'instance', 'child', 'child@g.us', 'received'),
        ('reject-3', 'owner', 'workspace', 'instance', 'child', 'child@g.us', 'received'),
        ('reject-4', 'owner', 'workspace', 'instance', 'child', 'child@g.us', 'received'),
        ('reject-5', 'owner', 'workspace', 'instance', 'child', 'child@g.us', 'received'),
        ('reject-6', 'owner', 'workspace', 'instance', 'child', 'child@g.us', 'received'),
        ('reject-7', 'owner', 'workspace', 'instance', 'child', 'child@g.us', 'received'),
        ('reject-8', 'owner', 'workspace', 'instance', 'child', 'child@g.us', 'received');
      INSERT INTO mena_whatsapp_product_extraction_jobs
        (id, owner_id, workspace_id, message_id, status, stage, attempts, ruleset_version, request_generation, claim_token, last_error, reason_code, next_run_at)
      VALUES ('reject-wait', 'owner', 'workspace', 'reject-1', 'waiting_association', 'association', 2, 'v1', 3, NULL, 'WHATSAPP_CONTENT_ASSOCIATION_REQUIRES_REVIEW', 'WAITING_ASSOCIATION', now() + interval '1 hour'),
        ('reject-check', 'owner', 'workspace', 'reject-2', 'processing', 'received', 1, 'v1', 4, 'running', NULL, NULL, now()),
        ('reject-running-ai', 'owner', 'workspace', 'reject-3', 'processing', 'extraction', 1, 'v1', 2, 'ai-token', NULL, NULL, now()),
        ('reject-failed', 'owner', 'workspace', 'reject-4', 'failed', 'media', 5, 'v1', 0, NULL, 'failure', NULL, now()),
        ('reject-rollback', 'owner', 'workspace', 'reject-5', 'waiting_association', 'association', 0, 'v1', 0, NULL, 'WHATSAPP_CONTENT_ASSOCIATION_REQUIRES_REVIEW', 'WAITING_ASSOCIATION', now()),
        ('reject-other', 'owner', 'other-workspace', 'reject-1', 'waiting_association', 'association', 0, 'v1', 0, NULL, 'WHATSAPP_CONTENT_ASSOCIATION_REQUIRES_REVIEW', 'WAITING_ASSOCIATION', now()),
        ('reject-media', 'owner', 'workspace', 'reject-7', 'waiting_media', 'media', 2, 'v1', 0, NULL, 'WAITING_MEDIA', NULL, now()),
        ('reject-conflict', 'owner', 'workspace', 'reject-8', 'waiting_association', 'association', 2, 'v1', 0, NULL, 'WHATSAPP_BUNDLE_HISTORY_CONFLICT', 'WAITING_ASSOCIATION', now());
    `);
      const reject = {
        workspaceId: "workspace",
        decidedBy: "owner",
        firstMessageId: "reject-1",
        secondMessageId: "reject-2",
        decision: "rejected",
      };
      await decideWhatsAppContentAssociation(reject);
      const rejectedJobs = (
        await pool.query(
          "SELECT id, status, stage, attempts, request_generation, claim_token, last_error, reason_code FROM mena_whatsapp_product_extraction_jobs WHERE id IN ('reject-wait', 'reject-check', 'reject-other') ORDER BY id",
        )
      ).rows;
      assert.deepEqual(rejectedJobs, [
        {
          id: "reject-check",
          status: "processing",
          stage: "received",
          attempts: 1,
          request_generation: 5,
          claim_token: "running",
          last_error: null,
          reason_code: null,
        },
        {
          id: "reject-other",
          status: "waiting_association",
          stage: "association",
          attempts: 0,
          request_generation: 0,
          claim_token: null,
          last_error: "WHATSAPP_CONTENT_ASSOCIATION_REQUIRES_REVIEW",
          reason_code: "WAITING_ASSOCIATION",
        },
        {
          id: "reject-wait",
          status: "pending",
          stage: "received",
          attempts: 2,
          request_generation: 3,
          claim_token: null,
          last_error: null,
          reason_code: null,
        },
      ]);
      const { and, eq } = await import("drizzle-orm");
      const staleParking = await orm
        .update(jobs)
        .set({ status: "waiting_association" })
        .where(
          and(
            whatsappProductJobClaimCondition({
              id: "reject-check",
              workspaceId: "workspace",
              claimToken: "running",
            }),
            eq(jobs.requestGeneration, 4),
          ),
        )
        .returning({ id: jobs.id });
      assert.deepEqual(
        staleParking,
        [],
        "a worker holding the pre-decision generation cannot park its job",
      );
      await decideWhatsAppContentAssociation(reject);
      assert.equal(
        (
          await pool.query(
            "SELECT request_generation FROM mena_whatsapp_product_extraction_jobs WHERE id = 'reject-check'",
          )
        ).rows[0].request_generation,
        5,
      );
      await pool.query(
        "UPDATE mena_whatsapp_product_extraction_jobs SET status = 'waiting_association', last_error = 'WHATSAPP_CONTENT_ASSOCIATION_REQUIRES_REVIEW' WHERE id = 'reject-wait'",
      );
      await decideWhatsAppContentAssociation(reject);
      assert.equal(
        (
          await pool.query(
            "SELECT status FROM mena_whatsapp_product_extraction_jobs WHERE id = 'reject-wait'",
          )
        ).rows[0].status,
        "pending",
        "replay repairs a legacy waiting job",
      );

      await decideWhatsAppContentAssociation({
        workspaceId: "workspace",
        decidedBy: "owner",
        firstMessageId: "reject-3",
        secondMessageId: "reject-4",
        decision: "rejected",
      });
      const unaffected = (
        await pool.query(
          "SELECT id, status, request_generation FROM mena_whatsapp_product_extraction_jobs WHERE id IN ('reject-running-ai', 'reject-failed') ORDER BY id",
        )
      ).rows;
      assert.deepEqual(unaffected, [
        { id: "reject-failed", status: "failed", request_generation: 0 },
        {
          id: "reject-running-ai",
          status: "processing",
          request_generation: 2,
        },
      ]);

      await decideWhatsAppContentAssociation({
        workspaceId: "workspace",
        decidedBy: "owner",
        firstMessageId: "reject-7",
        secondMessageId: "reject-8",
        decision: "rejected",
      });
      const otherWaits = (
        await pool.query(
          "SELECT id, status, last_error FROM mena_whatsapp_product_extraction_jobs WHERE id IN ('reject-media', 'reject-conflict') ORDER BY id",
        )
      ).rows;
      assert.deepEqual(otherWaits, [
        {
          id: "reject-conflict",
          status: "waiting_association",
          last_error: "WHATSAPP_BUNDLE_HISTORY_CONFLICT",
        },
        {
          id: "reject-media",
          status: "waiting_media",
          last_error: "WAITING_MEDIA",
        },
      ]);

      await pool.query(`CREATE FUNCTION fail_rejection_wakeup() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.id = 'reject-rollback' THEN RAISE EXCEPTION 'simulated rejection wake failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER fail_rejection_wakeup BEFORE UPDATE ON mena_whatsapp_product_extraction_jobs FOR EACH ROW EXECUTE FUNCTION fail_rejection_wakeup()`);
      await assert.rejects(
        decideWhatsAppContentAssociation({
          workspaceId: "workspace",
          decidedBy: "owner",
          firstMessageId: "reject-5",
          secondMessageId: "reject-6",
          decision: "rejected",
        }),
        (error) =>
          /simulated rejection wake failure/.test(
            error.cause?.message ?? error.message,
          ),
      );
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM mena_whatsapp_content_associations WHERE left_message_id = 'reject-5'",
          )
        ).rows[0].n,
        0,
        "the rejection and wakeup roll back together",
      );
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM mena_whatsapp_product_extraction_jobs WHERE message_id = 'reject-6'",
          )
        ).rows[0].n,
        0,
      );
      await pool.query(
        "DROP TRIGGER fail_rejection_wakeup ON mena_whatsapp_product_extraction_jobs",
      );

      await pool.query(`
      INSERT INTO mena_whatsapp_groups VALUES ('large-group', 'workspace', 'instance', NULL);
      INSERT INTO mena_whatsapp_group_selections VALUES ('large-selected', 'workspace', 'instance', 'large-group', true, true);
      INSERT INTO mena_whatsapp_messages (id, owner_id, workspace_id, instance_name, group_id, group_jid, message_status) VALUES
        ('anchor', 'owner', 'workspace', 'instance', 'large-group', 'large@g.us', 'received'),
        ('candidate', 'owner', 'workspace', 'instance', 'large-group', 'large@g.us', 'received');
      INSERT INTO mena_whatsapp_content_associations (id, owner_id, workspace_id, instance_name, group_id, left_message_id, right_message_id, decision, content_bundle_id, decided_by)
        SELECT 'large-' || i, 'owner', 'workspace', 'instance', 'large-group', 'anchor', 'extra-' || i, 'accepted', 'original-bundle', 'owner'
        FROM generate_series(1, 49) AS i;
    `);
      await assert.rejects(
        decideWhatsAppContentAssociation({
          workspaceId: "workspace",
          decidedBy: "owner",
          firstMessageId: "anchor",
          secondMessageId: "candidate",
          decision: "accepted",
        }),
        (error) => error.code === "ASSOCIATION_BUNDLE_TOO_LARGE",
      );
      const largeEdges = await pool.query(
        "SELECT count(*)::int AS count, count(*) FILTER (WHERE content_bundle_id <> 'original-bundle')::int AS changed FROM mena_whatsapp_content_associations WHERE group_id = 'large-group'",
      );
      assert.deepEqual(largeEdges.rows[0], { count: 49, changed: 0 });

      // Human undo is a true reversible correction: it deletes the edge back to
      // undecided (no permanent rejection poison), splits the old bundle ids,
      // reopens both resulting groups, and allows re-linking later.
      await pool.query(`
      INSERT INTO mena_whatsapp_groups VALUES ('undo-group', 'workspace', 'instance', NULL);
      INSERT INTO mena_whatsapp_group_selections VALUES ('undo-selected', 'workspace', 'instance', 'undo-group', true, true);
      INSERT INTO mena_whatsapp_messages (id, owner_id, workspace_id, instance_name, group_id, group_jid, message_status, sender_id) VALUES
        ('undo-a', 'owner', 'workspace', 'instance', 'undo-group', 'undo@g.us', 'received', 'seller'),
        ('undo-b', 'owner', 'workspace', 'instance', 'undo-group', 'undo@g.us', 'received', 'seller'),
        ('undo-c', 'owner', 'workspace', 'instance', 'undo-group', 'undo@g.us', 'received', 'seller'),
        ('undo-d', 'owner', 'workspace', 'instance', 'undo-group', 'undo@g.us', 'received', 'seller');
    `);
      await decideWhatsAppContentAssociation({
        workspaceId: "workspace",
        decidedBy: "owner",
        firstMessageId: "undo-a",
        secondMessageId: "undo-b",
        decision: "accepted",
      });
      await decideWhatsAppContentAssociation({
        workspaceId: "workspace",
        decidedBy: "owner",
        firstMessageId: "undo-c",
        secondMessageId: "undo-d",
        decision: "accepted",
      });
      await decideWhatsAppContentAssociation({
        workspaceId: "workspace",
        decidedBy: "owner",
        firstMessageId: "undo-b",
        secondMessageId: "undo-c",
        decision: "accepted",
      });
      const mergedUndoEdges = await pool.query(
        "SELECT DISTINCT content_bundle_id FROM mena_whatsapp_content_associations WHERE group_id = 'undo-group' AND decision = 'accepted'",
      );
      assert.equal(mergedUndoEdges.rowCount, 1);

      const {
        undoWhatsAppContentAssociation,
        resetWhatsAppContentAssociation,
        decideWhatsAppContentAssociationsBatch,
        whatsappProductBundleId,
      } = await import("./whatsapp-content-associations.ts");
      const undoScope = {
        workspaceId: "workspace",
        instanceName: "instance",
        groupId: "undo-group",
      };
      const undone = await undoWhatsAppContentAssociation({
        workspaceId: "workspace",
        decidedBy: "owner",
        firstMessageId: "undo-c",
        secondMessageId: "undo-b",
      });
      assert.deepEqual(undone, { undone: true, groupMembershipChanged: true });
      const splitUndoEdges = await pool.query(
        "SELECT left_message_id, right_message_id, decision, content_bundle_id FROM mena_whatsapp_content_associations WHERE group_id = 'undo-group' ORDER BY left_message_id, right_message_id",
      );
      assert.deepEqual(splitUndoEdges.rows, [
        {
          left_message_id: "undo-a",
          right_message_id: "undo-b",
          decision: "accepted",
          content_bundle_id: whatsappProductBundleId(undoScope, [
            "undo-a",
            "undo-b",
          ]),
        },
        {
          left_message_id: "undo-c",
          right_message_id: "undo-d",
          decision: "accepted",
          content_bundle_id: whatsappProductBundleId(undoScope, [
            "undo-c",
            "undo-d",
          ]),
        },
      ]);
      const undoJobs = await pool.query(
        "SELECT status, ruleset_version FROM mena_whatsapp_product_extraction_jobs WHERE message_id LIKE 'undo-%' ORDER BY message_id",
      );
      assert.equal(undoJobs.rowCount, 4);
      assert.ok(
        undoJobs.rows.every(
          (job) => job.status === "pending" && job.ruleset_version === "v4",
        ),
      );
      assert.deepEqual(
        await resetWhatsAppContentAssociation({
          workspaceId: "workspace",
          decidedBy: "owner",
          firstMessageId: "undo-b",
          secondMessageId: "undo-c",
        }),
        { reset: false, groupMembershipChanged: false },
        "reset is idempotent on an undecided pair",
      );
      // Re-linking after a human undo succeeds because nothing was poisoned.
      await decideWhatsAppContentAssociation({
        workspaceId: "workspace",
        decidedBy: "owner",
        firstMessageId: "undo-b",
        secondMessageId: "undo-c",
        decision: "accepted",
      });

      // A system auto-link undone by the merchant becomes `dismissed` (not a hard
      // component block), which a human can explicitly override or reset.
      await decideWhatsAppContentAssociation({
        workspaceId: "workspace",
        decidedBy: "whatsapp-auto-association",
        firstMessageId: "undo-b",
        secondMessageId: "undo-c",
        decision: "accepted",
      });
      await pool.query(
        "INSERT INTO mena_whatsapp_messages (id, owner_id, workspace_id, instance_name, group_id, group_jid, message_status, sender_id) VALUES ('undo-e', 'owner', 'workspace', 'instance', 'undo-group', 'undo@g.us', 'received', 'seller')",
      );
      await decideWhatsAppContentAssociation({
        workspaceId: "workspace",
        decidedBy: "whatsapp-auto-association",
        firstMessageId: "undo-d",
        secondMessageId: "undo-e",
        decision: "accepted",
      });
      await undoWhatsAppContentAssociation({
        workspaceId: "workspace",
        decidedBy: "owner",
        firstMessageId: "undo-d",
        secondMessageId: "undo-e",
      });
      assert.equal(
        (
          await pool.query(
            "SELECT decision FROM mena_whatsapp_content_associations WHERE left_message_id = 'undo-d' AND right_message_id = 'undo-e'",
          )
        ).rows[0].decision,
        "dismissed",
      );
      await decideWhatsAppContentAssociation({
        workspaceId: "workspace",
        decidedBy: "owner",
        firstMessageId: "undo-d",
        secondMessageId: "undo-e",
        decision: "accepted",
      });
      await resetWhatsAppContentAssociation({
        workspaceId: "workspace",
        decidedBy: "owner",
        firstMessageId: "undo-d",
        secondMessageId: "undo-e",
      });
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM mena_whatsapp_content_associations WHERE left_message_id = 'undo-d' AND right_message_id = 'undo-e'",
          )
        ).rows[0].n,
        0,
      );

      // Cross-sender auto-link is refused even at the DB boundary, while an
      // explicit human decision remains allowed, and batch isolates item errors.
      await pool.query(
        "INSERT INTO mena_whatsapp_messages (id, owner_id, workspace_id, instance_name, group_id, group_jid, message_status, sender_id) VALUES ('buyer-msg', 'owner', 'workspace', 'instance', 'undo-group', 'undo@g.us', 'received', 'buyer')",
      );
      await assert.rejects(
        decideWhatsAppContentAssociation({
          workspaceId: "workspace",
          decidedBy: "whatsapp-vision-match",
          firstMessageId: "undo-a",
          secondMessageId: "buyer-msg",
          decision: "accepted",
        }),
        (error) => error.code === "CROSS_SENDER_AUTO_LINK_FORBIDDEN",
      );
      const batch = await decideWhatsAppContentAssociationsBatch({
        workspaceId: "workspace",
        decidedBy: "whatsapp-auto-association",
        decisions: [
          {
            firstMessageId: "undo-a",
            secondMessageId: "buyer-msg",
            decision: "accepted",
          },
          {
            firstMessageId: "undo-d",
            secondMessageId: "undo-e",
            decision: "accepted",
          },
        ],
      });
      assert.deepEqual(batch[0], {
        ok: false,
        code: "CROSS_SENDER_AUTO_LINK_FORBIDDEN",
      });
      assert.equal(
        batch[1].ok,
        true,
        "one refused item does not roll back valid batch items",
      );

      // A background relink cannot turn archive opt-out into a paid job. An
      // explicit review still works when another member is waiting for consent.
      await pool.query(`INSERT INTO mena_whatsapp_messages (id,owner_id,workspace_id,source) VALUES ('archived','owner','workspace','archive');
      UPDATE mena_whatsapp_product_extraction_jobs SET status='waiting_association', last_error='ARCHIVE_REQUIRES_MANUAL_REVIEW' WHERE id='job'`);
      const archiveGroup = {
        workspaceId: "workspace",
        messageIds: ["archived"],
      };
      assert.equal(
        (
          await reopenWhatsAppProductExtractionGroup({
            ...archiveGroup,
            reason: "media_arrived",
          })
        ).created,
        0,
      );
      const consent = await reopenWhatsAppProductExtractionGroup({
        ...archiveGroup,
        messageIds: ["archived", "message"],
        reason: "manual_reprocess",
        skipActive: true,
      });
      assert.equal(consent.created, 1);
      assert.equal(consent.reopened, 1);
    } finally {
      if (claim) {
        await claim.query("ROLLBACK").catch(() => {});
        claim.release();
      }
      mockDb.restore();
      mockLogger.restore();
      await pool.end();
      await admin.query(`DROP SCHEMA ${quoted} CASCADE`);
      await admin.end();
    }
  },
);

test(
  "S11: a manual re-open of a product-backed group pays for a fresh reading — silent reasons stay frozen",
  pgTestOptions({ timeout: 15_000 }),
  async () => {
    // Reproduces «إعادة فتح الألبوم 0/234» from the photo-silence audit: the
    // product freeze removed every member of a product-backed group, so an
    // explicit merchant press returned `reopened: 0` — 234 re-opens produced
    // zero fresh readings. The freeze guards against SILENT re-cuts only; a
    // manual press is not silent, and the extraction side answers it as a NEW
    // suggestion version for review without rewriting the product row.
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
    const jobs = pgTable("mena_whatsapp_product_extraction_jobs", {
      id: text("id").primaryKey(),
      ownerId: text("owner_id"),
      workspaceId: text("workspace_id"),
      messageId: text("message_id"),
      status: text("status"),
      stage: text("stage"),
      attempts: integer("attempts"),
      rulesetVersion: text("ruleset_version"),
      requestGeneration: integer("request_generation"),
      claimToken: text("claim_token"),
      idempotencyKey: text("idempotency_key"),
      dedupeKey: text("dedupe_key"),
      lastError: text("last_error"),
      reasonCode: text("reason_code"),
      deadLetterAt: timestamp("dead_letter_at", { withTimezone: true }),
      nextRunAt: timestamp("next_run_at", { withTimezone: true }),
      createdAt: timestamp("created_at", { withTimezone: true }),
      updatedAt: timestamp("updated_at", { withTimezone: true }),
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
      source: text("source"),
    });
    const mockDb = mock.module("@workspace/db", {
      namedExports: {
        db: drizzle(pool),
        whatsappProductExtractionJobs: jobs,
        productExtractionSources: sources,
        productExtractionSuggestions: suggestions,
        menaWhatsAppMessages: messages,
        menaWhatsAppGroups: {},
        menaWhatsAppGroupSelections: {},
        menaWhatsAppContentAssociations: {},
      },
    });
    const mockLogger = mock.module("./logger.ts", {
      namedExports: { logger: { info() {}, warn() {} } },
    });
    try {
      await pool.query(`
      CREATE TABLE mena_whatsapp_product_extraction_jobs (id text PRIMARY KEY, owner_id text, workspace_id text, message_id text, status text, stage text, attempts integer, ruleset_version text, request_generation integer NOT NULL DEFAULT 0, claim_token text, idempotency_key text, dedupe_key text, last_error text, reason_code text, dead_letter_at timestamptz, next_run_at timestamptz, created_at timestamptz, updated_at timestamptz);
      CREATE TABLE mena_product_extraction_sources (workspace_id text, message_id text, suggestion_id text);
      CREATE TABLE mena_product_extraction_suggestions (id text, workspace_id text, version integer, product_id text, extracted_data jsonb);
      CREATE TABLE mena_whatsapp_messages (id text, owner_id text, workspace_id text, source text);
      INSERT INTO mena_whatsapp_messages (id, owner_id, workspace_id, source) VALUES
        ('m-caption', 'owner', 'workspace', 'webhook'),
        ('m-photo', 'owner', 'workspace', 'webhook');
      -- The group's first reading created a product draft — the freeze's target.
      INSERT INTO mena_product_extraction_suggestions (id, workspace_id, version, product_id, extracted_data)
        VALUES ('sug-1', 'workspace', 1, 'prod-1', '{"analyzed_message_ids":["m-caption","m-photo"]}');
      INSERT INTO mena_product_extraction_sources (workspace_id, message_id, suggestion_id) VALUES
        ('workspace', 'm-caption', 'sug-1'),
        ('workspace', 'm-photo', 'sug-1');
      INSERT INTO mena_whatsapp_product_extraction_jobs (id, owner_id, workspace_id, message_id, status, stage, attempts, ruleset_version, request_generation)
        VALUES ('job-1', 'owner', 'workspace', 'm-caption', 'complete', 'persistence', 1, 'v1', 0),
               ('job-2', 'owner', 'workspace', 'm-photo', 'complete', 'persistence', 1, 'v1', 0);
    `);
      // Cache-busted: the shared module instance would carry test 1's pool.
      const { reopenWhatsAppProductExtractionGroup } =
        await import("./whatsapp-product-group-reopen.ts?run=s11");

      // A SILENT reason keeps the freeze: a product-backed group is not
      // re-cut quietly. (The protection this fix must not weaken.)
      const silent = await reopenWhatsAppProductExtractionGroup({
        workspaceId: "workspace",
        messageIds: ["m-caption", "m-photo"],
        reason: "association_accepted",
        skipActive: true,
      });
      assert.equal(silent.reopened, 0, "silent reasons must stay frozen");
      assert.equal(silent.deferred, 0);

      // The merchant's explicit press re-opens the whole group at the next
      // ruleset version — this returned 0 for all 234 live re-opens before.
      const manual = await reopenWhatsAppProductExtractionGroup({
        workspaceId: "workspace",
        messageIds: ["m-caption", "m-photo"],
        reason: "manual_reprocess",
        skipActive: true,
      });
      assert.equal(
        manual.reopened,
        2,
        "manual re-open must reopen every member",
      );
      assert.equal(manual.created, 0);
      assert.equal(manual.rulesetVersion, "v2");
      const rows = await pool.query(
        `SELECT status, ruleset_version, request_generation FROM mena_whatsapp_product_extraction_jobs ORDER BY id`,
      );
      assert.deepEqual(rows.rows, [
        {
          status: "pending",
          ruleset_version: "v2",
          request_generation: 1,
        },
        {
          status: "pending",
          ruleset_version: "v2",
          request_generation: 1,
        },
      ]);
    } finally {
      mockDb.restore();
      mockLogger.restore();
      await pool.end();
      await admin.query(`DROP SCHEMA ${quoted} CASCADE`);
      await admin.end();
    }
  },
);
