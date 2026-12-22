// Optional: local Unix-socket PostgreSQL only; never point this at production.
//
// D1 / B1a — M1 group trust tri-state (decision approved 2026-12-17):
//   1. A first-seen group JID registers as `discovered` with an audited
//      trigger event when the directory reconciles or the identity helper
//      runs — never unlocking extraction by accident.
//   2. Live webhook ingestion is selection-gated: an unselected group's
//      messages are not persisted at all (S1). Product extraction jobs
//      additionally require `verified`.
//   3. Saving a group selection is the merchant's explicit verification act;
//      from then on live messages persist and extraction unlocks.
//   4. The grandfathering UPDATE in the migration is stable across re-runs.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { build } from "esbuild";
import {
  applyMigrationsToSchema,
  ensureVanillaPgShims,
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";
import * as schemaIndexNs from "../../../../lib/db/src/schema/index.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../../..");
const TRISTATE_MIGRATION = path.join(
  REPO_ROOT,
  "supabase/migrations/20261217120000_whatsapp_group_status_tristate.sql",
);

const GROUP_JID = "120363000000000001@g.us";

/**
 * Bundle the real webhook processor exactly the way production builds it
 * (esbuild, npm packages external). The extensionless relative imports inside
 * these modules are a bundler convention and do not resolve under bare
 * `node --test`, so the bundle is the faithful production-shaped subject under
 * test; `@workspace/db` stays external and is mocked to the isolated schema.
 */
async function bundleModule(entryRelative, outputName) {
  const result = await build({
    entryPoints: [path.join(REPO_ROOT, entryRelative)],
    bundle: true,
    packages: "external",
    platform: "node",
    format: "esm",
    write: false,
  });
  // Inside the repo tree so externalized npm imports (pino, drizzle-orm, ...)
  // resolve through the workspace node_modules; removed in the test's finally.
  const tempDir = await mkdtemp(
    path.join(REPO_ROOT, "artifacts/api-server/.test-bundle-"),
  );
  const file = path.join(tempDir, outputName);
  await writeFile(file, result.outputFiles[0].text);
  return { file, tempDir };
}

const bundleWhatsAppSync = () =>
  bundleModule(
    "artifacts/api-server/src/lib/whatsapp-sync.ts",
    "whatsapp-sync.mjs",
  );

async function setupIsolatedSchema() {
  const schemaName = `group_tristate_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Client(pgConnectionOptions());
  await admin.connect();
  await ensureVanillaPgShims(admin);
  await applyMigrationsToSchema(admin, schemaName);
  const pool = new pg.Pool(
    pgConnectionOptions({
      application_name: schemaName,
      options: `-c search_path=${schemaName}`,
    }),
  );
  await pool.query(
    `INSERT INTO mena_workspaces (id, name, created_by) VALUES ('ws', 'Group Status WS', 'owner')`,
  );
  await pool.query(
    `INSERT INTO mena_whatsapp_connections (owner_id, workspace_id, instance_name, phone_number)
     VALUES ('owner', 'ws', 'inst-1', '+10000000000')`,
  );
  return { admin, pool, schemaName };
}

test(
  "B1a: first-seen group registers as discovered, audited, idempotent — and only verified, selected groups ingest and create extraction jobs",
  pgTestOptions({ timeout: 60_000 }),
  async () => {
    const { admin, pool } = await setupIsolatedSchema();
    const mockDb = mock.module("@workspace/db", {
      namedExports: {
        ...schemaIndexNs,
        db: drizzle(pool),
        pool,
      },
    });
    const { file: syncBundleFile, tempDir: syncBundleDir } =
      await bundleWhatsAppSync();
    try {
      // Cache-busted so each test links its own module instance to ITS mocked
      // @workspace/db — an earlier instance would keep the previous test's pool.
      const { ensureWhatsAppGroupJidIdentity } =
        await import("./whatsapp-group-identity.ts?run=t1");
      const { saveWhatsAppGroupSelections } =
        await import("./whatsapp-group-selection-save.ts");
      const { processAcceptedWhatsAppWebhookEvent } = await import(
        pathToFileURL(syncBundleFile).href
      );

      // ---- 1. Auto-registration (MF-AUD-01 fix) -------------------------
      const ensured = await ensureWhatsAppGroupJidIdentity({
        workspaceId: "ws",
        ownerId: "owner",
        instanceName: "inst-1",
        groupJid: GROUP_JID,
      });
      assert.ok(ensured, "first-seen group must register");
      assert.equal(ensured.status, "discovered");

      const jids = await pool.query(
        `SELECT group_id, kind, status, status_changed_by, status_reason
         FROM mena_whatsapp_group_jids WHERE group_jid = $1`,
        [GROUP_JID],
      );
      assert.equal(jids.rows.length, 1);
      assert.equal(jids.rows[0].kind, "unknown");
      assert.equal(jids.rows[0].status, "discovered");
      assert.equal(jids.rows[0].status_changed_by, "system:webhook");
      assert.equal(jids.rows[0].status_reason, "first_seen");

      const events = await pool.query(
        `SELECT from_status, to_status, changed_by, reason
         FROM mena_whatsapp_group_status_events WHERE group_jid = $1`,
        [GROUP_JID],
      );
      assert.equal(
        events.rows.length,
        1,
        "registration is audited exactly once",
      );
      assert.equal(events.rows[0].from_status, null);
      assert.equal(events.rows[0].to_status, "discovered");
      assert.equal(events.rows[0].changed_by, "system:webhook");

      const again = await ensureWhatsAppGroupJidIdentity({
        workspaceId: "ws",
        ownerId: "owner",
        instanceName: "inst-1",
        groupJid: GROUP_JID,
      });
      assert.equal(
        again?.groupId,
        ensured.groupId,
        "second call is idempotent",
      );
      const eventsAfter = await pool.query(
        `SELECT count(*)::int AS n FROM mena_whatsapp_group_status_events`,
      );
      assert.equal(
        eventsAfter.rows[0].n,
        1,
        "idempotent call adds no audit noise",
      );

      // Direct chat JIDs must never auto-register as groups.
      const direct = await ensureWhatsAppGroupJidIdentity({
        workspaceId: "ws",
        ownerId: "owner",
        instanceName: "inst-1",
        groupJid: "15551234567@s.whatsapp.net",
      });
      assert.equal(direct, null, "direct JIDs do not register");
      const directRows = await pool.query(
        `SELECT count(*)::int AS n FROM mena_whatsapp_group_jids WHERE group_jid LIKE '%s.whatsapp.net'`,
      );
      assert.equal(directRows.rows[0].n, 0);

      // ---- 2. CHECK + default ------------------------------------------
      await pool.query(`
        INSERT INTO mena_whatsapp_groups (id, workspace_id, owner_id, instance_name, name, kind)
        VALUES ('g-default', 'ws', 'owner', 'inst-1', 'default', 'unknown'),
               ('g-banned', 'ws', 'owner', 'inst-1', 'banned', 'unknown')
      `);
      const defaulted = await pool.query(
        `INSERT INTO mena_whatsapp_group_jids (workspace_id, instance_name, group_jid, group_id)
         VALUES ('ws', 'inst-1', 'default-check@g.us', 'g-default') RETURNING status`,
      );
      assert.equal(
        defaulted.rows[0].status,
        "discovered",
        "default is discovered",
      );
      await assert.rejects(
        pool.query(
          `INSERT INTO mena_whatsapp_group_jids (workspace_id, instance_name, group_jid, group_id, status)
           VALUES ('ws', 'inst-1', 'bad-status@g.us', 'g-banned', 'banned')`,
        ),
        /mena_whatsapp_group_jids_status_check|violates check constraint/,
        "invalid status must be rejected",
      );

      // ---- 3. S1: webhook message for a discovered group ----------------
      await processAcceptedWhatsAppWebhookEvent({
        event: "messages.upsert",
        instance: "inst-1",
        data: {
          key: {
            remoteJid: GROUP_JID,
            fromMe: false,
            id: "MSG-1",
            participant: "966500000001@s.whatsapp.net",
          },
          messageTimestamp: Math.floor(Date.now() / 1000),
          message: { conversation: "منتج رائع بسعر ممتاز جدا" },
        },
      });

      const messages = await pool.query(
        `SELECT id, group_id, message_status FROM mena_whatsapp_messages`,
      );
      assert.equal(
        messages.rows.length,
        0,
        "S1: an unselected group's live message is not persisted",
      );

      const jobs = await pool.query(
        `SELECT count(*)::int AS n FROM mena_whatsapp_product_extraction_jobs`,
      );
      assert.equal(
        jobs.rows[0].n,
        0,
        "S1: a discovered group creates zero extraction jobs",
      );

      // ---- 4. Explicit verification via selection save ------------------
      await saveWhatsAppGroupSelections({
        workspaceId: "ws",
        instanceName: "inst-1",
        ownerId: "owner",
        groups: [
          {
            groupId: ensured.groupId,
            groupJid: GROUP_JID,
            name: "مجموعة الاختبار",
          },
        ],
        autoJids: [GROUP_JID],
        verifiedAt: new Date(),
      });

      const verified = await pool.query(
        `SELECT status, status_changed_by, status_reason
         FROM mena_whatsapp_group_jids WHERE group_jid = $1`,
        [GROUP_JID],
      );
      assert.equal(verified.rows[0].status, "verified");
      assert.equal(verified.rows[0].status_changed_by, "user:owner");
      assert.equal(verified.rows[0].status_reason, "selection_saved");

      const verifyEvent = await pool.query(
        `SELECT from_status, to_status, changed_by FROM mena_whatsapp_group_status_events
         WHERE group_jid = $1 AND to_status = 'verified'`,
        [GROUP_JID],
      );
      assert.equal(verifyEvent.rows.length, 1);
      assert.equal(verifyEvent.rows[0].from_status, "discovered");
      assert.equal(verifyEvent.rows[0].to_status, "verified");
      assert.equal(verifyEvent.rows[0].changed_by, "user:owner");

      // No deferred inventory can exist for the pre-selection message: live
      // ingestion was gated, so nothing was stored to backfill.
      const backfillJobs = await pool.query(
        `SELECT id, status FROM mena_whatsapp_product_extraction_jobs ORDER BY created_at`,
      );
      assert.equal(
        backfillJobs.rows.length,
        0,
        "no deferred inventory: pre-selection live messages were never stored",
      );

      // ---- 5. Enqueue gate opens for verified groups --------------------
      await processAcceptedWhatsAppWebhookEvent({
        event: "messages.upsert",
        instance: "inst-1",
        data: {
          key: {
            remoteJid: GROUP_JID,
            fromMe: false,
            id: "MSG-2",
            participant: "966500000001@s.whatsapp.net",
          },
          messageTimestamp: Math.floor(Date.now() / 1000),
          message: { conversation: "عرض خاص اليوم فقط" },
        },
      });
      const jobsAfter = await pool.query(
        `SELECT count(*)::int AS n FROM mena_whatsapp_product_extraction_jobs`,
      );
      assert.equal(
        jobsAfter.rows[0].n,
        1,
        "verified group: new message enqueues exactly one job",
      );
      const messagesAfter = await pool.query(
        `SELECT count(*)::int AS n FROM mena_whatsapp_messages`,
      );
      assert.equal(
        messagesAfter.rows[0].n,
        1,
        "only the post-selection message is stored",
      );
    } finally {
      mockDb.restore();
      await rm(syncBundleDir, { recursive: true, force: true });
      await pool.end();
      await admin.end();
    }
  },
);

test(
  "B1a: grandfathering is stable — pre-decision and selection-backed rows verify, fresh discovered rows never do",
  pgTestOptions({ timeout: 30_000 }),
  async () => {
    const { admin, pool, schemaName } = await setupIsolatedSchema();
    try {
      // Fixture rows as they could exist around the deploy window.
      await pool.query(`
        INSERT INTO mena_whatsapp_groups (id, workspace_id, owner_id, instance_name, name, kind)
        VALUES ('g-old', 'ws', 'owner', 'inst-1', 'قديمة', 'unknown'),
               ('g-new', 'ws', 'owner', 'inst-1', 'جديدة', 'unknown'),
               ('g-sel', 'ws', 'owner', 'inst-1', 'محددة', 'unknown');
        INSERT INTO mena_whatsapp_group_jids (workspace_id, instance_name, group_jid, group_id, status, created_at)
        VALUES ('ws', 'inst-1', 'old@g.us', 'g-old', 'discovered', TIMESTAMPTZ '2026-01-01 00:00:00+00'),
               ('ws', 'inst-1', 'new@g.us', 'g-new', 'discovered', now()),
               ('ws', 'inst-1', 'sel@g.us', 'g-sel', 'discovered', now());
        INSERT INTO mena_whatsapp_group_selections (id, owner_id, workspace_id, instance_name, group_id, group_jid, group_name, selected, product_auto_extract, can_publish, participant_role, announcement_only, verified_at, updated_at)
        VALUES ('sel-1', 'owner', 'ws', 'inst-1', 'g-sel', 'sel@g.us', 'محددة', true, true, true, 'unknown', true, now(), now());
      `);

      // Re-apply the migration verbatim — this is exactly what an accidental
      // re-run of `supabase db push` would execute. `public.` is rewritten to
      // the isolated schema the same way `applyMigrationsToSchema` does,
      // because this test's DDL lives outside the `public` schema.
      const migrationSql = readFileSync(TRISTATE_MIGRATION, "utf8").replaceAll(
        "public.",
        `"${schemaName}".`,
      );
      await pool.query(migrationSql);

      const rows = await pool.query(
        `SELECT group_jid, status FROM mena_whatsapp_group_jids ORDER BY group_jid`,
      );
      const byJid = Object.fromEntries(
        rows.rows.map((row) => [row.group_jid, row]),
      );
      assert.equal(
        byJid["old@g.us"].status,
        "verified",
        "pre-decision row grandfathered",
      );
      assert.equal(
        byJid["sel@g.us"].status,
        "verified",
        "selection-backed row grandfathered",
      );
      assert.equal(
        byJid["new@g.us"].status,
        "discovered",
        "fresh rows stay discovered",
      );
      const grandfather = await pool.query(
        `SELECT status_changed_by FROM mena_whatsapp_group_jids WHERE group_jid = 'old@g.us'`,
      );
      assert.equal(
        grandfather.rows[0].status_changed_by,
        "grandfather:2026-12-17",
      );

      const eventsAfterFirstRun = await pool.query(
        `SELECT count(*)::int AS n FROM mena_whatsapp_group_status_events`,
      );
      // 3 registration events (fixture inserts) + 2 grandfather transitions.
      assert.equal(
        eventsAfterFirstRun.rows[0].n,
        5,
        "each transition audited exactly once",
      );

      // Second re-run: no state change, no audit noise.
      await pool.query(migrationSql);
      const stable = await pool.query(
        `SELECT group_jid, status FROM mena_whatsapp_group_jids ORDER BY group_jid`,
      );
      assert.deepEqual(stable.rows, rows.rows, "re-run is a no-op on state");
      const eventCount = await pool.query(
        `SELECT count(*)::int AS n FROM mena_whatsapp_group_status_events`,
      );
      assert.equal(eventCount.rows[0].n, 5, "re-run adds no audit noise");
    } finally {
      await pool.end();
      await admin.end();
    }
  },
);

test(
  "B1b: explicit transitions are audited and actor-gated, and the claim gate holds S8 for discovered/rejected groups",
  pgTestOptions({ timeout: 60_000 }),
  async () => {
    const { admin, pool } = await setupIsolatedSchema();
    const mockDb = mock.module("@workspace/db", {
      namedExports: {
        ...schemaIndexNs,
        db: drizzle(pool),
        pool,
      },
    });
    const { file: syncBundleFile, tempDir: syncBundleDir } =
      await bundleWhatsAppSync();
    const { file: extractionBundleFile, tempDir: extractionBundleDir } =
      await bundleModule(
        "artifacts/api-server/src/lib/whatsapp-product-extraction.ts",
        "whatsapp-product-extraction.mjs",
      );
    try {
      // Cache-busted: a shared instance with test 1 would carry its closed pool.
      const { ensureWhatsAppGroupJidIdentity, setWhatsAppGroupStatus } =
        await import("./whatsapp-group-identity.ts?run=t3");
      const { processAcceptedWhatsAppWebhookEvent } = await import(
        pathToFileURL(syncBundleFile).href
      );
      const { claimNextWhatsAppProductExtractionJobs } = await import(
        pathToFileURL(extractionBundleFile).href
      );

      const deliver = (groupJid, remoteId) =>
        processAcceptedWhatsAppWebhookEvent({
          event: "messages.upsert",
          instance: "inst-1",
          data: {
            key: {
              remoteJid: groupJid,
              fromMe: false,
              id: remoteId,
              participant: "966500000001@s.whatsapp.net",
            },
            messageTimestamp: Math.floor(Date.now() / 1000),
            message: { conversation: "منتج جديد بسعر ممتاز" },
          },
        });

      // ---- 1. Transition lifecycle + actor gate --------------------------
      const GROUP_A = "120363000000000002@g.us";
      const a = await ensureWhatsAppGroupJidIdentity({
        workspaceId: "ws",
        ownerId: "owner",
        instanceName: "inst-1",
        groupJid: GROUP_A,
      });
      assert.equal(a.status, "discovered");

      const rejected = await setWhatsAppGroupStatus({
        workspaceId: "ws",
        instanceName: "inst-1",
        groupJid: GROUP_A,
        toStatus: "rejected",
        changedBy: "user:owner",
        reason: "not_my_group",
      });
      assert.deepEqual(rejected, {
        changed: true,
        fromStatus: "discovered",
        toStatus: "rejected",
      });

      const reopened = await setWhatsAppGroupStatus({
        workspaceId: "ws",
        instanceName: "inst-1",
        groupJid: GROUP_A,
        toStatus: "discovered",
        changedBy: "user:owner",
        reason: "reconsidered",
      });
      assert.equal(reopened.changed, true);
      assert.equal(reopened.fromStatus, "rejected");

      await assert.rejects(
        setWhatsAppGroupStatus({
          workspaceId: "ws",
          instanceName: "inst-1",
          groupJid: GROUP_A,
          toStatus: "verified",
          changedBy: "system:webhook",
        }),
        /WHATSAPP_GROUP_VERIFY_REQUIRES_USER_ACTOR/,
        "no path may verify a group without a user actor",
      );

      const verified = await setWhatsAppGroupStatus({
        workspaceId: "ws",
        instanceName: "inst-1",
        groupJid: GROUP_A,
        toStatus: "verified",
        changedBy: "user:owner",
      });
      assert.equal(verified.changed, true);

      const noop = await setWhatsAppGroupStatus({
        workspaceId: "ws",
        instanceName: "inst-1",
        groupJid: GROUP_A,
        toStatus: "verified",
        changedBy: "user:owner",
      });
      assert.equal(noop.changed, false, "same-state writes are no-ops");

      await assert.rejects(
        setWhatsAppGroupStatus({
          workspaceId: "ws",
          instanceName: "inst-1",
          groupJid: "999999999999999999@g.us",
          toStatus: "rejected",
          changedBy: "user:owner",
        }),
        /WHATSAPP_GROUP_JID_NOT_FOUND/,
      );

      const audit = await pool.query(
        `SELECT from_status, to_status, changed_by, reason
         FROM mena_whatsapp_group_status_events WHERE group_jid = $1
         ORDER BY created_at`,
        [GROUP_A],
      );
      assert.deepEqual(
        audit.rows.map((row) => row.to_status),
        ["discovered", "rejected", "discovered", "verified"],
        "registration + three transitions, each audited exactly once",
      );
      assert.equal(audit.rows[1].from_status, "discovered");
      assert.equal(audit.rows[1].reason, "not_my_group");

      // ---- 2. S8 claim gate: discovered never reaches the model ---------
      const GROUP_B = "120363000000000003@g.us";
      const b = await ensureWhatsAppGroupJidIdentity({
        workspaceId: "ws",
        ownerId: "owner",
        instanceName: "inst-1",
        groupJid: GROUP_B,
      });
      await deliver(GROUP_B, "MSG-B");
      const jobsB = await pool.query(
        `SELECT count(*)::int AS n FROM mena_whatsapp_product_extraction_jobs`,
      );
      assert.equal(jobsB.rows[0].n, 0, "S8: discovered enqueues nothing");
      const droppedB = await pool.query(
        `SELECT id FROM mena_whatsapp_messages WHERE remote_message_id = 'MSG-B'`,
      );
      assert.equal(
        droppedB.rows.length,
        0,
        "selection gate: a discovered, unselected group's live message is not persisted",
      );
      // A message row that predates the gate (or arrived via explicit
      // history sync) can still exist for a discovered group — the claim
      // gate below must hold its job regardless of how the row got there.
      await pool.query(
        `INSERT INTO mena_whatsapp_messages
           (id, owner_id, workspace_id, instance_name, group_id, group_jid,
            remote_message_id, message_type, message_status, media_available,
            media_download_status, text_body, message_timestamp)
         VALUES ('msg-b-historical', 'owner', 'ws', 'inst-1', $1, $2,
                 'MSG-B', 'conversation', 'received', false, 'not_required',
                 'منتج جديد بسعر ممتاز', now())`,
        [b.groupId, GROUP_B],
      );
      const messageB = await pool.query(
        `SELECT id FROM mena_whatsapp_messages WHERE remote_message_id = 'MSG-B'`,
      );
      // A job that predates the gate (or was enqueued before the group lost
      // its trust) must be held back at claim time.
      await pool.query(
        `INSERT INTO mena_whatsapp_product_extraction_jobs (
           id, owner_id, workspace_id, message_id, idempotency_key,
           status, stage, attempts, next_run_at, created_at, updated_at
         ) VALUES ('claim-b', 'owner', 'ws', $1, 'claim-b',
                   'pending', 'received', 0, now(), now(), now())`,
        [messageB.rows[0].id],
      );
      assert.deepEqual(
        await claimNextWhatsAppProductExtractionJobs(),
        [],
        "S8: a discovered group's job is never claimed",
      );
      const heldB = await pool.query(
        `SELECT status, attempts FROM mena_whatsapp_product_extraction_jobs WHERE id = 'claim-b'`,
      );
      assert.equal(heldB.rows[0].status, "pending");
      assert.equal(heldB.rows[0].attempts, 0, "held jobs do not burn attempts");

      await setWhatsAppGroupStatus({
        workspaceId: "ws",
        instanceName: "inst-1",
        groupJid: GROUP_B,
        toStatus: "verified",
        changedBy: "user:owner",
      });
      const claimedB = await claimNextWhatsAppProductExtractionJobs();
      assert.equal(claimedB.length, 1, "verification releases the held job");
      assert.equal(claimedB[0].id, "claim-b");
      assert.equal(claimedB[0].status, "processing");

      // ---- 3. S8 claim gate: rejection freezes already-enqueued work ----
      const GROUP_C = "120363000000000004@g.us";
      const c = await ensureWhatsAppGroupJidIdentity({
        workspaceId: "ws",
        ownerId: "owner",
        instanceName: "inst-1",
        groupJid: GROUP_C,
      });
      await setWhatsAppGroupStatus({
        workspaceId: "ws",
        instanceName: "inst-1",
        groupJid: GROUP_C,
        toStatus: "verified",
        changedBy: "user:owner",
      });
      // Live ingestion is selection-gated: verification alone no longer
      // admits traffic, so select the group the way the merchant would.
      await pool.query(
        `INSERT INTO mena_whatsapp_group_selections
           (id, owner_id, workspace_id, instance_name, group_id, group_jid,
            group_name, selected, product_auto_extract, link_automation,
            can_publish, participant_role, announcement_only, verified_at)
         VALUES ('sel-c', 'owner', 'ws', 'inst-1', $1, $2, 'Group C', true,
                 true, 'auto', true, 'member', false, now())`,
        [c.groupId, GROUP_C],
      );
      await deliver(GROUP_C, "MSG-C");
      const jobsC = await pool.query(
        `SELECT count(*)::int AS n FROM mena_whatsapp_product_extraction_jobs WHERE id LIKE 'selection-backfill:%' OR id LIKE 'claim-%' OR message_id = (SELECT id FROM mena_whatsapp_messages WHERE remote_message_id = 'MSG-C')`,
      );
      assert.ok(jobsC.rows[0].n >= 1, "verified group enqueues its work");

      await setWhatsAppGroupStatus({
        workspaceId: "ws",
        instanceName: "inst-1",
        groupJid: GROUP_C,
        toStatus: "rejected",
        changedBy: "user:owner",
        reason: "rejected_by_merchant",
      });
      assert.deepEqual(
        await claimNextWhatsAppProductExtractionJobs(),
        [],
        "S8: rejecting a group freezes its already-enqueued jobs",
      );

      await setWhatsAppGroupStatus({
        workspaceId: "ws",
        instanceName: "inst-1",
        groupJid: GROUP_C,
        toStatus: "discovered",
        changedBy: "user:owner",
      });
      assert.deepEqual(
        await claimNextWhatsAppProductExtractionJobs(),
        [],
        "S8: re-open to discovered keeps the freeze (only verified releases)",
      );
    } finally {
      mockDb.restore();
      await rm(syncBundleDir, { recursive: true, force: true });
      await rm(extractionBundleDir, { recursive: true, force: true });
      await pool.end();
      await admin.end();
    }
  },
);

test(
  "B1b: rejection and re-open freeze work — they never touch a product card",
  pgTestOptions({ timeout: 180_000 }),
  async () => {
    // S8 completes with this promise: the 234 cards the photo-silence audit
    // counted are the merchant's review queue. A group's trust transition is
    // about FUTURE work — a rejection must not delete, mark, or rewrite a
    // single suggestion or product row. «لا نقص مخزون وهمي»: a transition also
    // never asserts stock. If this test ever fails, the freeze became a
    // destructive path and the cards are gone.
    const { admin, pool, schemaName } = await setupIsolatedSchema(
      `mena_tristate_t4_${Date.now().toString(36)}`,
    );
    const mockDb = mock.module("@workspace/db", {
      namedExports: {
        ...schemaIndexNs,
        db: drizzle(pool),
        pool,
      },
    });
    try {
      const {
        ensureWhatsAppGroupJidIdentity,
        setWhatsAppGroupStatus,
        loadWhatsAppGroupTrustStatuses,
      } = await import("./whatsapp-group-identity.ts?run=t4");
      await ensureWhatsAppGroupJidIdentity({
        workspaceId: "ws",
        ownerId: "owner",
        instanceName: "inst-1",
        groupJid: "120363999000000001@g.us",
      });
      // The card rows a photo-silence group leaves behind: one suggestion and
      // the product draft it created. (The harness already seeded workspace
      // 'ws' + connection 'inst-1'.)
      await admin.query(
        `INSERT INTO ${schemaName}.mena_products
           (id, owner_id, workspace_id, name, availability, status, updated_reason)
         VALUES
           ('prod-1', 'owner', 'ws', 'دواليب تخزين', 'unknown', 'draft', 'extraction'),
           ('prod-2', 'owner', 'ws', 'طاولات', 'in_stock', 'active', 'manual')`,
      );
      await admin.query(
        `INSERT INTO ${schemaName}.mena_product_extraction_suggestions
           (id, owner_id, workspace_id, source_key, group_key, extracted_data, status, ai_model)
         VALUES
           ('sug-1', 'owner', 'ws', 'sk-1', 'gk-1', '{"name":"دواليب تخزين"}', 'draft_created',
            'gpt-test'),
           ('sug-2', 'owner', 'ws', 'sk-2', 'gk-2', '{"name":"طاولات"}', 'review',
            'gpt-test')`,
      );
      const cardsSnapshot = async () =>
        (
          await admin.query(
            `SELECT row_to_json(p) AS product
             FROM ${schemaName}.mena_products p
             UNION ALL
             SELECT row_to_json(s)
             FROM ${schemaName}.mena_product_extraction_suggestions s`,
          )
        ).rows.map((row) => JSON.stringify(row.product));
      const before = await cardsSnapshot();

      await setWhatsAppGroupStatus({
        workspaceId: "ws",
        ownerId: "owner",
        instanceName: "inst-1",
        groupJid: "120363999000000001@g.us",
        toStatus: "rejected",
        reason: "spam",
        changedBy: "owner",
      });
      assert.deepEqual(
        await cardsSnapshot(),
        before,
        "rejecting a group must not touch suggestion or product rows",
      );

      await setWhatsAppGroupStatus({
        workspaceId: "ws",
        ownerId: "owner",
        instanceName: "inst-1",
        groupJid: "120363999000000001@g.us",
        toStatus: "discovered",
        changedBy: "owner",
      });
      await setWhatsAppGroupStatus({
        workspaceId: "ws",
        ownerId: "owner",
        instanceName: "inst-1",
        groupJid: "120363999000000001@g.us",
        toStatus: "verified",
        changedBy: "user:owner",
      });
      assert.deepEqual(
        await cardsSnapshot(),
        before,
        "re-open and re-verify must not touch suggestion or product rows either",
      );

      // The transitions themselves are audited — the freeze is silent for cards
      // and loud for the trust log.
      const events = await admin.query(
        `SELECT from_status, to_status
         FROM ${schemaName}.mena_whatsapp_group_status_events
         ORDER BY created_at, id`,
      );
      assert.deepEqual(
        events.rows.map((row) => `${row.from_status}->${row.to_status}`),
        [
          "null->discovered",
          "discovered->rejected",
          "rejected->discovered",
          "discovered->verified",
        ],
      );

      // دليل الواجهة: the read side the merchant's directory rows carry — the
      // tri-state with who moved it last.
      const trust = await loadWhatsAppGroupTrustStatuses({
        workspaceId: "ws",
        instanceName: "inst-1",
        groupJids: ["120363999000000001@g.us", "120363999000000002@g.us"],
      });
      const row = trust.get("120363999000000001@g.us");
      assert.equal(row?.status, "verified");
      assert.equal(row?.statusChangedBy, "user:owner");
      assert.ok(
        row?.statusChangedAt && !Number.isNaN(Date.parse(row.statusChangedAt)),
        "statusChangedAt must be an ISO timestamp the UI can render",
      );
      assert.equal(trust.has("120363999000000002@g.us"), false);
    } finally {
      mockDb.restore();
      await pool.end();
      await admin.end();
    }
  },
);
