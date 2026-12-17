// Optional: local Unix-socket PostgreSQL only; never point this at production.
//
// D1 / B1a — M1 group trust tri-state (decision approved 2026-12-17):
//   1. A first-seen group JID auto-registers as `discovered` with an audited
//      trigger event — the webhook path never silently drops group events
//      (MF-AUD-01) and never unlocks extraction by accident.
//   2. Product extraction jobs require `verified`; a `discovered` group keeps
//      its messages (zero data loss) but creates zero jobs (S1).
//   3. Saving a group selection is the merchant's explicit verification act;
//      the deferred inventory is then processed by the existing backfill.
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
async function bundleWhatsAppSync() {
  const result = await build({
    entryPoints: [
      path.join(REPO_ROOT, "artifacts/api-server/src/lib/whatsapp-sync.ts"),
    ],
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
  const file = path.join(tempDir, "whatsapp-sync.mjs");
  await writeFile(file, result.outputFiles[0].text);
  return { file, tempDir };
}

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
  "B1a: first-seen group auto-registers as discovered, audited, idempotent — and only verified groups create extraction jobs",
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
      const { ensureWhatsAppGroupJidIdentity } =
        await import("./whatsapp-group-identity.ts");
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
      assert.equal(messages.rows.length, 1, "S1: the message is retained");
      assert.equal(messages.rows[0].group_id, ensured.groupId);
      assert.equal(messages.rows[0].message_status, "received");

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

      // The existing selection backfill is the deferred-inventory processor:
      // the pre-verification message now gets its extraction job.
      const backfillJobs = await pool.query(
        `SELECT id, status FROM mena_whatsapp_product_extraction_jobs ORDER BY created_at`,
      );
      assert.equal(
        backfillJobs.rows.length,
        1,
        "deferred inventory is processed",
      );
      assert.match(backfillJobs.rows[0].id, /^selection-backfill:/);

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
        2,
        "verified group: new message enqueues and backfill job stays",
      );
      const messagesAfter = await pool.query(
        `SELECT count(*)::int AS n FROM mena_whatsapp_messages`,
      );
      assert.equal(messagesAfter.rows[0].n, 2, "zero data loss either way");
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
