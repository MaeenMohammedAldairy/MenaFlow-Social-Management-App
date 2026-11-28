/** Optional integration test against an isolated local PostgreSQL Unix socket.
 * Run with MENAFLOW_TEST_PG_SOCKET=/path/to/socket and Node's module mocks.
 * It creates and drops only a uniquely named schema in the local test server.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock, test } from "node:test";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { pgTable, text, integer, timestamp, boolean } from "drizzle-orm/pg-core";

const socket = process.env.MENAFLOW_TEST_PG_SOCKET;

test("reopen cannot reset a job concurrently claimed by another PostgreSQL session", { skip: !socket, timeout: 15_000 }, async () => {
  // Refuse a hostname/connection URL: this test must not be pointed at production.
  assert.ok(socket.startsWith("/"), "MENAFLOW_TEST_PG_SOCKET must be an absolute local socket directory");
  const schema = `menaflow_test_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Client({ host: socket, database: "postgres" });
  await admin.connect();
  const quoted = `"${schema}"`;
  await admin.query(`CREATE SCHEMA ${quoted}`);
  const pool = new pg.Pool({ host: socket, database: "postgres", application_name: schema, options: `-c search_path=${schema}` });
  const jobs = pgTable("mena_whatsapp_product_extraction_jobs", {
    id: text("id").primaryKey(), ownerId: text("owner_id"), workspaceId: text("workspace_id"),
    messageId: text("message_id"), status: text("status"), stage: text("stage"), attempts: integer("attempts"),
    rulesetVersion: text("ruleset_version"), requestGeneration: integer("request_generation"), claimToken: text("claim_token"), idempotencyKey: text("idempotency_key"), dedupeKey: text("dedupe_key"),
    lastError: text("last_error"), nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }), updatedAt: timestamp("updated_at", { withTimezone: true }),
  });
  const sources = pgTable("mena_product_extraction_sources", {
    workspaceId: text("workspace_id"), messageId: text("message_id"), suggestionId: text("suggestion_id"),
  });
  const suggestions = pgTable("mena_product_extraction_suggestions", {
    id: text("id"), workspaceId: text("workspace_id"), version: integer("version"), productId: text("product_id"),
  });
  const messages = pgTable("mena_whatsapp_messages", {
    id: text("id"), ownerId: text("owner_id"), workspaceId: text("workspace_id"),
    instanceName: text("instance_name"), groupId: text("group_id"), groupJid: text("group_jid"), messageStatus: text("message_status"),
  });
  const groups = pgTable("mena_whatsapp_groups", {
    id: text("id"), workspaceId: text("workspace_id"), instanceName: text("instance_name"), parentGroupId: text("parent_group_id"),
  });
  const selections = pgTable("mena_whatsapp_group_selections", {
    id: text("id"), workspaceId: text("workspace_id"), instanceName: text("instance_name"), groupId: text("group_id"), selected: boolean("selected"),
  });
  const associations = pgTable("mena_whatsapp_content_associations", {
    id: text("id"), ownerId: text("owner_id"), workspaceId: text("workspace_id"), instanceName: text("instance_name"), groupId: text("group_id"),
    leftMessageId: text("left_message_id"), rightMessageId: text("right_message_id"), decision: text("decision"), contentBundleId: text("content_bundle_id"),
    decidedBy: text("decided_by"), createdAt: timestamp("created_at", { withTimezone: true }), updatedAt: timestamp("updated_at", { withTimezone: true }),
  });
  const mockDb = mock.module("@workspace/db", { namedExports: {
    db: drizzle(pool), whatsappProductExtractionJobs: jobs, productExtractionSources: sources,
    productExtractionSuggestions: suggestions, menaWhatsAppMessages: messages,
    menaWhatsAppGroups: groups, menaWhatsAppGroupSelections: selections, menaWhatsAppContentAssociations: associations,
  } });
  const mockLogger = mock.module("./logger.ts", { namedExports: { logger: { info() {}, warn() {} } } });
  let claim;
  try {
    await pool.query(`
      CREATE TABLE mena_whatsapp_product_extraction_jobs (id text PRIMARY KEY, owner_id text, workspace_id text, message_id text, status text, stage text, attempts integer, ruleset_version text, request_generation integer NOT NULL DEFAULT 0, claim_token text, idempotency_key text, dedupe_key text, last_error text, next_run_at timestamptz, created_at timestamptz, updated_at timestamptz);
      CREATE TABLE mena_product_extraction_sources (workspace_id text, message_id text, suggestion_id text);
      CREATE TABLE mena_product_extraction_suggestions (id text, workspace_id text, version integer, product_id text);
      CREATE TABLE mena_whatsapp_messages (id text, owner_id text, workspace_id text, instance_name text, group_id text, group_jid text, message_status text);
      CREATE TABLE mena_whatsapp_groups (id text, workspace_id text, instance_name text, parent_group_id text);
      CREATE TABLE mena_whatsapp_group_selections (id text, workspace_id text, instance_name text, group_id text, selected boolean);
      CREATE TABLE mena_whatsapp_content_associations (id text, owner_id text, workspace_id text, instance_name text, group_id text, left_message_id text, right_message_id text, decision text, content_bundle_id text, decided_by text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      INSERT INTO mena_whatsapp_product_extraction_jobs (id, owner_id, workspace_id, message_id, status, stage, attempts, ruleset_version) VALUES ('job', 'owner', 'workspace', 'message', 'pending', 'received', 0, 'v1');
      INSERT INTO mena_whatsapp_messages (id, owner_id, workspace_id) VALUES ('message', 'owner', 'workspace');
    `);
    const { reopenWhatsAppProductExtractionGroup } = await import("./whatsapp-product-group-reopen.ts");
    claim = await pool.connect();
    await claim.query("BEGIN");
    await claim.query("UPDATE mena_whatsapp_product_extraction_jobs SET status = 'processing' WHERE id = 'job'");
    const reopening = reopenWhatsAppProductExtractionGroup({ workspaceId: "workspace", messageIds: ["message"], reason: "association_accepted" });
    // Wait until the second session really blocks on the uncommitted row lock.
    let waiting = false;
    for (let i = 0; i < 100; i++) {
      const result = await admin.query("SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock' AND query LIKE '%mena_whatsapp_product_extraction_jobs%') AS waiting", [schema]);
      if (result.rows[0].waiting) { waiting = true; break; }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(waiting, "reopen did not reach the locked update");
    await claim.query("COMMIT");
    const result = await reopening;
    assert.equal(result.reopened, 0);
    const row = await pool.query("SELECT status, ruleset_version, request_generation FROM mena_whatsapp_product_extraction_jobs WHERE id = 'job'");
    assert.deepEqual(row.rows[0], { status: "processing", ruleset_version: "v2", request_generation: 1 });

    // The same operation still reopens settled work, and cannot touch another
    // workspace even when the supplied message id matches.
    await pool.query("UPDATE mena_whatsapp_product_extraction_jobs SET status = 'complete' WHERE id = 'job'");
    await pool.query("INSERT INTO mena_whatsapp_product_extraction_jobs (id, workspace_id, message_id, status, ruleset_version) VALUES ('other', 'other-workspace', 'message', 'complete', 'v7')");
    const settled = await reopenWhatsAppProductExtractionGroup({ workspaceId: "workspace", messageIds: ["message"], reason: "association_accepted" });
    assert.equal(settled.reopened, 1);
    const both = await pool.query("SELECT id, status, ruleset_version FROM mena_whatsapp_product_extraction_jobs ORDER BY id");
    assert.deepEqual(both.rows, [
      { id: "job", status: "pending", ruleset_version: "v3" },
      { id: "other", status: "complete", ruleset_version: "v7" },
    ]);

    const { whatsappProductJobClaimCondition } = await import("./whatsapp-product-job-claim.ts");
    const orm = drizzle(pool);
    await pool.query("UPDATE mena_whatsapp_product_extraction_jobs SET status = 'processing', claim_token = 'old' WHERE id = 'job'");
    await claim.query("BEGIN");
    await claim.query("UPDATE mena_whatsapp_product_extraction_jobs SET claim_token = 'new' WHERE id = 'job'");
    const staleWrite = orm.update(jobs).set({ status: "complete" }).where(
      whatsappProductJobClaimCondition({ id: "job", workspaceId: "workspace", claimToken: "old" }),
    ).returning({ id: jobs.id }).then((result) => result);
    let staleWaiting = false;
    for (let i = 0; i < 100; i++) {
      const result = await admin.query("SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock' AND query LIKE '%mena_whatsapp_product_extraction_jobs%') AS waiting", [schema]);
      if (result.rows[0].waiting) { staleWaiting = true; break; }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(staleWaiting, "stale worker did not reach the locked update");
    await claim.query("COMMIT");
    assert.equal((await staleWrite).length, 0);
    const currentWrite = await orm.update(jobs).set({ status: "complete" }).where(
      whatsappProductJobClaimCondition({ id: "job", workspaceId: "workspace", claimToken: "new" }),
    ).returning({ id: jobs.id });
    assert.equal(currentWrite.length, 1);

    // An older suggestion with an extra source is not an exact reading of the
    // current group, even if all current members occur among its sources.
    await pool.query("INSERT INTO mena_product_extraction_suggestions VALUES ('suggestion', 'workspace', 2, NULL)");
    await pool.query("INSERT INTO mena_product_extraction_sources VALUES ('workspace', 'message', 'suggestion'), ('workspace', 'outside', 'suggestion')");
    const wider = await reopenWhatsAppProductExtractionGroup({ workspaceId: "workspace", messageIds: ["message"], reason: "association_accepted" });
    assert.equal(wider.reopened, 1);
    await pool.query("DELETE FROM mena_product_extraction_sources WHERE workspace_id = 'workspace' AND message_id = 'outside'");
    await pool.query("INSERT INTO mena_product_extraction_sources VALUES ('other-workspace', 'outside', 'suggestion')");
    const exact = await reopenWhatsAppProductExtractionGroup({ workspaceId: "workspace", messageIds: ["message"], reason: "association_accepted" });
    assert.equal(exact.reopened, 0);

    await pool.query(`
      INSERT INTO mena_whatsapp_groups VALUES ('group', 'workspace', 'instance', NULL);
      INSERT INTO mena_whatsapp_group_selections VALUES ('selected', 'workspace', 'instance', 'group', true);
      INSERT INTO mena_whatsapp_messages VALUES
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
    const { decideWhatsAppContentAssociation } = await import("./whatsapp-content-associations.ts");
    const decision = { workspaceId: "workspace", decidedBy: "owner", firstMessageId: "left", secondMessageId: "right", decision: "accepted" };
    await assert.rejects(decideWhatsAppContentAssociation(decision), (error) =>
      /simulated queue failure/.test(error.cause?.message ?? error.message),
    );
    const failedDecision = await pool.query("SELECT * FROM mena_whatsapp_content_associations WHERE left_message_id = 'left'");
    assert.equal(failedDecision.rowCount, 0, "a failed queue write must roll back the accepted edge");
    const rolledBackJob = await pool.query("SELECT request_generation, ruleset_version FROM mena_whatsapp_product_extraction_jobs WHERE id = 'a-job'");
    assert.deepEqual(rolledBackJob.rows[0], { request_generation: 0, ruleset_version: "v1" });
    await pool.query("DROP TRIGGER fail_association_job ON mena_whatsapp_product_extraction_jobs");
    await decideWhatsAppContentAssociation(decision);
    const afterDecision = await pool.query("SELECT status, request_generation, claim_token FROM mena_whatsapp_product_extraction_jobs WHERE id = 'association-job'");
    assert.deepEqual(afterDecision.rows[0], { status: "processing", request_generation: 1, claim_token: "active" });
    await decideWhatsAppContentAssociation(decision);
    const replay = await pool.query("SELECT request_generation FROM mena_whatsapp_product_extraction_jobs WHERE id = 'association-job'");
    assert.equal(replay.rows[0].request_generation, 1, "replayed decisions do not enqueue twice");

    await pool.query(`
      INSERT INTO mena_whatsapp_groups VALUES ('large-group', 'workspace', 'instance', NULL);
      INSERT INTO mena_whatsapp_group_selections VALUES ('large-selected', 'workspace', 'instance', 'large-group', true);
      INSERT INTO mena_whatsapp_messages VALUES
        ('anchor', 'owner', 'workspace', 'instance', 'large-group', 'large@g.us', 'received'),
        ('candidate', 'owner', 'workspace', 'instance', 'large-group', 'large@g.us', 'received');
      INSERT INTO mena_whatsapp_content_associations (id, owner_id, workspace_id, instance_name, group_id, left_message_id, right_message_id, decision, content_bundle_id, decided_by)
        SELECT 'large-' || i, 'owner', 'workspace', 'instance', 'large-group', 'anchor', 'extra-' || i, 'accepted', 'original-bundle', 'owner'
        FROM generate_series(1, 49) AS i;
    `);
    await assert.rejects(decideWhatsAppContentAssociation({
      workspaceId: "workspace", decidedBy: "owner", firstMessageId: "anchor", secondMessageId: "candidate", decision: "accepted",
    }), (error) => error.code === "ASSOCIATION_BUNDLE_TOO_LARGE");
    const largeEdges = await pool.query("SELECT count(*)::int AS count, count(*) FILTER (WHERE content_bundle_id <> 'original-bundle')::int AS changed FROM mena_whatsapp_content_associations WHERE group_id = 'large-group'");
    assert.deepEqual(largeEdges.rows[0], { count: 49, changed: 0 });
  } finally {
    if (claim) { await claim.query("ROLLBACK").catch(() => {}); claim.release(); }
    mockDb.restore(); mockLogger.restore();
    await pool.end();
    await admin.query(`DROP SCHEMA ${quoted} CASCADE`);
    await admin.end();
  }
});
