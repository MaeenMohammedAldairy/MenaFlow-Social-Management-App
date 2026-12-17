/**
 * Real PostgreSQL 16.9 integration tests for Stage 3 Batch 2 (`H4`):
 *   - H4-a / P3-H2: workspace-scoped unique indexes under shared Evolution instance
 *   - H4-b / P3-M2: composite message/media FK (tenant-scoped, ON UPDATE CASCADE,
 *     ON DELETE RESTRICT) and status/bounds CHECK constraints
 *   - H4-c / P3-M3: widened DM deletion CHECK constraints with no leftover
 *     narrow legacy inline constraint
 *   - H4-d / P3-M1: 18-code reason_code parity between Drizzle schema,
 *     applied migrations, and EXTRACTION_REASON_CODES, plus association queue table
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { build } from "esbuild";
import pg from "pg";
import { EXTRACTION_REASON_CODES } from "./product-extraction-reasons.ts";
import { effectiveCheckValues } from "./test-support/migration-checks.mjs";
import {
  applyMigrationsToSchema,
  ensureVanillaPgShims,
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../../..");

async function bundleHelpers(tempDir) {
  const schemaBundle = await build({
    entryPoints: [path.join(REPO_ROOT, "lib/db/src/schema/index.ts")],
    bundle: true,
    packages: "external",
    platform: "node",
    format: "esm",
    write: false,
    logLevel: "silent",
  });
  const schemaFile = path.join(tempDir, "schema.mjs");
  await writeFile(schemaFile, schemaBundle.outputFiles[0].contents);
  const schema = await import(pathToFileURL(schemaFile).href);
  globalThis.__waH4Pg.schema = schema;

  const schemaExportLines = Object.keys(schema)
    .filter((k) => k !== "default" && k !== "db" && k !== "pool")
    .map((k) => `export const ${k} = g.schema[${JSON.stringify(k)}];`)
    .join("\n");

  const entryFile = path.join(tempDir, "entry.ts");
  await writeFile(
    entryFile,
    `export { ensureSyncState } from ${JSON.stringify(path.join(HERE, "whatsapp-sync-state.ts"))};`,
  );
  const modBundle = await build({
    entryPoints: [entryFile],
    bundle: true,
    packages: "external",
    platform: "node",
    format: "esm",
    write: false,
    logLevel: "silent",
    plugins: [
      {
        name: "h4-pg-db-stub",
        setup(b) {
          b.onResolve({ filter: /^@workspace\/db$/ }, () => ({
            path: "@workspace/db",
            namespace: "stub",
          }));
          b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: `
              const g = globalThis.__waH4Pg;
              export const db = g.db;
              export const pool = g.pool;
              ${schemaExportLines}
            `,
            loader: "js",
            resolveDir: HERE,
          }));
        },
      },
    ],
  });
  const modFile = path.join(tempDir, "mod.mjs");
  await writeFile(modFile, modBundle.outputFiles[0].contents);
  const mod = await import(pathToFileURL(modFile).href);
  return { schema, mod };
}

test("H4-d / P3-M1: Drizzle products.ts reason_code CHECK matches migrations and EXTRACTION_REASON_CODES (18 codes)", () => {
  const productsSrc = readFileSync(
    path.join(REPO_ROOT, "lib/db/src/schema/products.ts"),
    "utf8",
  );
  const match = productsSrc.match(
    /"mena_whatsapp_product_extraction_job_reason_check",\s*sql`[^`]*IN \(([^)]+)\)`/,
  );
  assert.ok(
    match,
    "expected reason_code CHECK in lib/db/src/schema/products.ts",
  );
  const drizzleCodes = [...match[1].matchAll(/'([A-Z0-9_]+)'/g)]
    .map((m) => m[1])
    .sort();
  const { values: migrationCodes } = effectiveCheckValues(
    "mena_whatsapp_product_extraction_job_reason_check",
  );
  const appCodes = [...EXTRACTION_REASON_CODES].sort();

  assert.equal(drizzleCodes.length, 18);
  assert.deepEqual(drizzleCodes, [...migrationCodes].sort());
  assert.deepEqual(drizzleCodes, appCodes);
});

test(
  "H4 PostgreSQL 16.9: shared-instance uniqueness, message/media FK & CHECKs, DM delete CHECKs, and association queue parity",
  pgTestOptions({ timeout: 60000 }),
  async (t) => {
    const schemaName = `wa_h4_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
    const tempDir = await mkdtemp(path.join(HERE, ".wa-h4-pg-test-"));
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    let pool;

    try {
      await ensureVanillaPgShims(admin);
      await applyMigrationsToSchema(admin, schemaName);

      pool = new pg.Pool(
        pgConnectionOptions({
          max: 4,
          options: `-c search_path=${schemaName},public`,
        }),
      );
      globalThis.__waH4Pg = { db: drizzle(pool), pool, schema: null };
      const { schema, mod } = await bundleHelpers(tempDir);
      const db = globalThis.__waH4Pg.db;

      // Single owner sharing one Evolution instance across two workspaces.
      const sharedOwner = `owner-shared-${randomUUID()}`;
      const sharedInstance = `inst-shared-${randomUUID().slice(0, 6)}`;
      const sharedGroupJid = "120363000000009999@g.us";
      const ws1 = `ws-1-${randomUUID()}`;
      const ws2 = `ws-2-${randomUUID()}`;
      const grp1 = `grp-1-${randomUUID()}`;
      const grp2 = `grp-2-${randomUUID()}`;

      for (const [ws, grp, name] of [
        [ws1, grp1, "WS One"],
        [ws2, grp2, "WS Two"],
      ]) {
        await db
          .insert(schema.workspaces)
          .values({ id: ws, name, createdBy: sharedOwner });
        await db.insert(schema.menaWhatsAppConnections).values({
          ownerId: sharedOwner,
          workspaceId: ws,
          instanceName: sharedInstance,
          status: "connected",
          autoSyncEnabled: true,
        });
        await db.insert(schema.menaWhatsAppGroups).values({
          id: grp,
          ownerId: sharedOwner,
          workspaceId: ws,
          instanceName: sharedInstance,
          kind: "group",
          name: `Group ${name}`,
        });
      }

      const msg1 = `msg-1-${randomUUID()}`;
      const msg2 = `msg-2-${randomUUID()}`;

      await t.test(
        "1. H4-a / P3-H2 (Expand): old and new unique indexes coexist, migrations are idempotent, old+new ON CONFLICT work, and same-owner cross-workspace remains blocked until Contract",
        async () => {
          const allTenIndexes = [
            // Five legacy owner-scoped indexes (kept during Expand)
            "mena_whatsapp_sync_states_owner_instance_group_key",
            "mena_whatsapp_messages_owner_instance_group_remote_id_key",
            "mena_whatsapp_messages_owner_instance_group_id_remote_id_key",
            "mena_whatsapp_message_media_unique_key",
            "mena_whatsapp_message_media_group_id_unique_key",
            // Five new workspace-scoped indexes (added by Expand)
            "mena_whatsapp_sync_states_workspace_instance_group_jid_key",
            "mena_whatsapp_messages_ws_instance_group_jid_remote_id_key",
            "mena_whatsapp_messages_ws_instance_group_id_remote_id_key",
            "mena_whatsapp_message_media_ws_inst_jid_msg_idx_type_key",
            "mena_whatsapp_message_media_ws_inst_gid_msg_idx_type_key",
          ];
          const idxRows = (
            await pool.query(
              `SELECT i.relname AS name, ix.indisunique, ix.indisvalid, ix.indisready, ix.indpred IS NULL AS non_partial
               FROM pg_index ix
               JOIN pg_class i ON i.oid = ix.indexrelid
               JOIN pg_class t ON t.oid = ix.indrelid
               JOIN pg_namespace n ON n.oid = t.relnamespace
               WHERE n.nspname = $1 AND i.relname = ANY($2::text[])`,
              [schemaName, allTenIndexes],
            )
          ).rows;
          assert.equal(
            idxRows.length,
            10,
            "all 5 legacy + 5 new indexes exist",
          );
          for (const row of idxRows) {
            assert.equal(row.indisunique, true, `${row.name} must be unique`);
            assert.equal(row.indisvalid, true, `${row.name} must be valid`);
            assert.equal(row.indisready, true, `${row.name} must be ready`);
            assert.equal(
              row.non_partial,
              true,
              `${row.name} must be non-partial`,
            );
          }

          // Re-running H4-a, H4-b, and H4-c migrations in the same schema must succeed cleanly.
          await admin.query(`SET search_path TO "${schemaName}", public`);
          for (const file of [
            "20261216000100_whatsapp_shared_instance_unique_indexes.sql",
            "20261216000200_whatsapp_message_media_constraints.sql",
            "20261216000300_whatsapp_direct_delete_status_checks.sql",
          ]) {
            const raw = readFileSync(
              path.join(REPO_ROOT, "supabase/migrations", file),
              "utf8",
            );
            await admin.query(
              raw
                .replaceAll('"public".', `"${schemaName}".`)
                .replaceAll("public.", `"${schemaName}".`),
            );
          }
          await admin.query("SET search_path TO public");

          // Verify sync_state creation on ws1 (actual ensureSyncState path).
          const s1 = await mod.ensureSyncState(
            ws1,
            sharedInstance,
            sharedGroupJid,
            grp1,
          );
          assert.equal(s1.workspaceId, ws1);

          // During Expand, same-owner second workspace on the same shared instance
          // & group_jid is still blocked by the legacy owner-scoped unique index.
          await assert.rejects(
            () =>
              mod.ensureSyncState(ws2, sharedInstance, sharedGroupJid, grp2),
            /WHATSAPP_SYNC_STATE_CREATE_FAILED/,
          );

          // Insert msg1 in ws1, then verify BOTH the legacy ON CONFLICT target
          // (owner_id, instance_name, group_id, remote_message_id) and the new
          // target (workspace_id, instance_name, group_id, remote_message_id —
          // matching whatsapp-sync.ts:590; note this runs the SQL directly rather
          // than calling persistImportedMessage) succeed without SQLSTATE 42P10.
          const sharedRemoteId = "REM-SHARED-001";
          await db.insert(schema.menaWhatsAppMessages).values({
            id: msg1,
            ownerId: sharedOwner,
            workspaceId: ws1,
            instanceName: sharedInstance,
            groupId: grp1,
            groupJid: sharedGroupJid,
            remoteMessageId: sharedRemoteId,
            messageType: "image",
            textBody: "ws1-v1",
            mediaDownloadStatus: "pending",
            messageStatus: "received",
          });

          // Legacy ON CONFLICT target (previous release).
          await db
            .insert(schema.menaWhatsAppMessages)
            .values({
              id: `msg-dup-old-${randomUUID()}`,
              ownerId: sharedOwner,
              workspaceId: ws1,
              instanceName: sharedInstance,
              groupId: grp1,
              groupJid: sharedGroupJid,
              remoteMessageId: sharedRemoteId,
              messageType: "image",
              textBody: "ws1-v-legacy",
              mediaDownloadStatus: "pending",
              messageStatus: "received",
            })
            .onConflictDoUpdate({
              target: [
                schema.menaWhatsAppMessages.ownerId,
                schema.menaWhatsAppMessages.instanceName,
                schema.menaWhatsAppMessages.groupId,
                schema.menaWhatsAppMessages.remoteMessageId,
              ],
              set: { textBody: "ws1-v-legacy" },
            });

          // New ON CONFLICT target (upcoming release).
          await db
            .insert(schema.menaWhatsAppMessages)
            .values({
              id: `msg-dup-new-${randomUUID()}`,
              ownerId: sharedOwner,
              workspaceId: ws1,
              instanceName: sharedInstance,
              groupId: grp1,
              groupJid: sharedGroupJid,
              remoteMessageId: sharedRemoteId,
              messageType: "image",
              textBody: "ws1-v2",
              mediaDownloadStatus: "pending",
              messageStatus: "received",
            })
            .onConflictDoUpdate({
              target: [
                schema.menaWhatsAppMessages.workspaceId,
                schema.menaWhatsAppMessages.instanceName,
                schema.menaWhatsAppMessages.groupId,
                schema.menaWhatsAppMessages.remoteMessageId,
              ],
              set: { textBody: "ws1-v2" },
            });

          const afterCoexist = (
            await pool.query(
              "SELECT text_body FROM mena_whatsapp_messages WHERE id = $1",
              [msg1],
            )
          ).rows[0];
          assert.equal(afterCoexist.text_body, "ws1-v2");

          // Same-owner cross-workspace insert with the same remote_message_id and
          // group_jid still fails with 23505 until Contract drops legacy indexes.
          await assert.rejects(
            () =>
              pool.query(
                `INSERT INTO mena_whatsapp_messages
                 (id, owner_id, workspace_id, instance_name, group_jid, group_id, remote_message_id, message_type)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, 'image')`,
                [
                  `msg-expand-blocked-${randomUUID()}`,
                  sharedOwner,
                  ws2,
                  sharedInstance,
                  sharedGroupJid,
                  grp2,
                  sharedRemoteId,
                ],
              ),
            (err) => err?.code === "23505",
          );

          // Simulate Contract inside this disposable test schema ONLY (no Contract
          // migration file exists yet) to verify full post-Contract coexistence.
          for (const legacyIdx of allTenIndexes.slice(0, 5)) {
            await pool.query(`DROP INDEX "${schemaName}"."${legacyIdx}"`);
          }

          const s2 = await mod.ensureSyncState(
            ws2,
            sharedInstance,
            sharedGroupJid,
            grp2,
          );
          assert.notEqual(s1.id, s2.id);
          assert.equal(s2.workspaceId, ws2);

          await db.insert(schema.menaWhatsAppMessages).values({
            id: msg2,
            ownerId: sharedOwner,
            workspaceId: ws2,
            instanceName: sharedInstance,
            groupId: grp2,
            groupJid: sharedGroupJid,
            remoteMessageId: sharedRemoteId,
            messageType: "image",
            textBody: "ws2-v1",
            mediaDownloadStatus: "pending",
            messageStatus: "received",
          });

          const rows = (
            await pool.query(
              "SELECT workspace_id, text_body FROM mena_whatsapp_messages WHERE remote_message_id = $1 ORDER BY workspace_id",
              [sharedRemoteId],
            )
          ).rows;
          assert.equal(rows.length, 2);
          const byWs = Object.fromEntries(
            rows.map((r) => [r.workspace_id, r.text_body]),
          );
          assert.equal(byWs[ws1], "ws1-v2");
          assert.equal(byWs[ws2], "ws2-v1");

          // Duplicate within the same workspace via JID key is still rejected.
          await assert.rejects(
            () =>
              pool.query(
                `INSERT INTO mena_whatsapp_messages
                 (id, owner_id, workspace_id, instance_name, group_jid, group_id, remote_message_id, message_type)
                 VALUES ($1, 'other-owner', $2, $3, $4, $5, $6, 'text')`,
                [
                  `msg-bad-${randomUUID()}`,
                  ws1,
                  sharedInstance,
                  sharedGroupJid,
                  grp1,
                  sharedRemoteId,
                ],
              ),
            (err) => err?.code === "23505",
          );

          // Media rows for both workspaces coexist; duplicate within ws1 is rejected.
          await db.insert(schema.menaWhatsAppMessageMedia).values({
            id: `med-1-${randomUUID()}`,
            ownerId: sharedOwner,
            workspaceId: ws1,
            instanceName: sharedInstance,
            groupId: grp1,
            groupJid: sharedGroupJid,
            messageId: msg1,
            mediaIndex: 0,
            mediaType: "image",
            storageKey: "",
            storagePath: "",
            downloadStatus: "pending",
          });
          await db.insert(schema.menaWhatsAppMessageMedia).values({
            id: `med-2-${randomUUID()}`,
            ownerId: sharedOwner,
            workspaceId: ws2,
            instanceName: sharedInstance,
            groupId: grp2,
            groupJid: sharedGroupJid,
            messageId: msg2,
            mediaIndex: 0,
            mediaType: "image",
            storageKey: "",
            storagePath: "",
            downloadStatus: "pending",
          });
          await assert.rejects(
            () =>
              pool.query(
                `INSERT INTO mena_whatsapp_message_media
                 (id, owner_id, workspace_id, instance_name, group_jid, group_id, message_id, media_index, media_type, storage_key, storage_path)
                 VALUES ($1, 'other-owner', $2, $3, $4, $5, $6, 0, 'image', '', '')`,
                [
                  `med-dup-${randomUUID()}`,
                  ws1,
                  sharedInstance,
                  sharedGroupJid,
                  grp1,
                  msg1,
                ],
              ),
            (err) => err?.code === "23505",
          );
        },
      );

      await t.test(
        "2. H4-b / P3-M2: message/media FK has supporting child index, blocks orphans/cross-workspace refs/raw parent delete, cascades instance rename across multiple messages & media, and CHECKs enforce values",
        async () => {
          const fkRow = (
            await pool.query(
              `SELECT c.convalidated, c.confdeltype, c.confupdtype
               FROM pg_constraint c
               JOIN pg_class t ON t.oid = c.conrelid
               JOIN pg_namespace n ON n.oid = t.relnamespace
               WHERE n.nspname = $1 AND t.relname = 'mena_whatsapp_message_media'
                 AND c.conname = 'mena_whatsapp_message_media_message_fk'`,
              [schemaName],
            )
          ).rows[0];
          assert.equal(
            fkRow?.convalidated,
            true,
            "composite FK must be validated",
          );
          assert.equal(fkRow?.confdeltype, "r", "ON DELETE RESTRICT");
          assert.equal(fkRow?.confupdtype, "c", "ON UPDATE CASCADE");

          const childIdx = (
            await pool.query(
              `SELECT ix.indisunique, ix.indisvalid, ix.indisready,
                      (SELECT array_agg(a.attname::text ORDER BY u.ord)
                       FROM unnest(ix.indkey::int2[]) WITH ORDINALITY AS u(attnum, ord)
                       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = u.attnum
                       WHERE u.ord <= ix.indnkeyatts) AS cols
               FROM pg_index ix
               JOIN pg_class i ON i.oid = ix.indexrelid
               JOIN pg_class t ON t.oid = ix.indrelid
               JOIN pg_namespace n ON n.oid = t.relnamespace
               WHERE n.nspname = $1 AND i.relname = 'mena_whatsapp_message_media_msg_ws_inst_idx'`,
              [schemaName],
            )
          ).rows[0];
          assert.equal(childIdx?.indisunique, false);
          assert.equal(childIdx?.indisvalid, true);
          assert.equal(childIdx?.indisready, true);
          assert.deepEqual(childIdx?.cols, [
            "message_id",
            "workspace_id",
            "instance_name",
          ]);
          // Orphan message_id -> 23503.
          await assert.rejects(
            () =>
              pool.query(
                `INSERT INTO mena_whatsapp_message_media
                 (id, owner_id, workspace_id, instance_name, group_jid, group_id, message_id, media_index, media_type, storage_key, storage_path)
                 VALUES ($1, $2, $3, $4, $5, $6, 'missing-msg-id', 0, 'image', '', '')`,
                [
                  `med-orphan-${randomUUID()}`,
                  sharedOwner,
                  ws1,
                  sharedInstance,
                  sharedGroupJid,
                  grp1,
                ],
              ),
            (err) => err?.code === "23503",
          );

          // Cross-workspace message_id (ws1 message referenced from ws2 media) -> 23503.
          await assert.rejects(
            () =>
              pool.query(
                `INSERT INTO mena_whatsapp_message_media
                 (id, owner_id, workspace_id, instance_name, group_jid, group_id, message_id, media_index, media_type, storage_key, storage_path)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, 1, 'image', '', '')`,
                [
                  `med-xws-${randomUUID()}`,
                  sharedOwner,
                  ws2,
                  sharedInstance,
                  sharedGroupJid,
                  grp2,
                  msg1,
                ],
              ),
            (err) => err?.code === "23503",
          );

          // Raw DELETE of message with attached media -> 23503 (ON DELETE RESTRICT).
          await assert.rejects(
            () =>
              pool.query("DELETE FROM mena_whatsapp_messages WHERE id = $1", [
                msg1,
              ]),
            (err) => err?.code === "23503",
          );

          // Invalid CHECK values -> 23514.
          await assert.rejects(
            () =>
              pool.query(
                "UPDATE mena_whatsapp_messages SET message_status = 'bogus' WHERE id = $1",
                [msg1],
              ),
            (err) => err?.code === "23514",
          );
          await assert.rejects(
            () =>
              pool.query(
                "UPDATE mena_whatsapp_messages SET media_download_status = 'bogus' WHERE id = $1",
                [msg1],
              ),
            (err) => err?.code === "23514",
          );
          await assert.rejects(
            () =>
              pool.query(
                "UPDATE mena_whatsapp_message_media SET download_status = 'bogus' WHERE message_id = $1",
                [msg1],
              ),
            (err) => err?.code === "23514",
          );
          await assert.rejects(
            () =>
              pool.query(
                "UPDATE mena_whatsapp_message_media SET media_index = -1 WHERE message_id = $1",
                [msg1],
              ),
            (err) => err?.code === "23514",
          );
          await assert.rejects(
            () =>
              pool.query(
                "UPDATE mena_whatsapp_message_media SET download_attempts = -1 WHERE message_id = $1",
                [msg1],
              ),
            (err) => err?.code === "23514",
          );

          // Add extra messages and multiple media rows on ws2 to verify diamond
          // ON UPDATE CASCADE handles multi-row / multi-message renames cleanly
          // without leaving ws1 untouched rows out of sync.
          const msg2Extra = `msg2-extra-${randomUUID()}`;
          const msg2NoMedia = `msg2-nomedia-${randomUUID()}`;
          await db.insert(schema.menaWhatsAppMessages).values([
            {
              id: msg2Extra,
              ownerId: sharedOwner,
              workspaceId: ws2,
              instanceName: sharedInstance,
              groupId: grp2,
              groupJid: sharedGroupJid,
              remoteMessageId: "REM-WS2-EXTRA",
              messageType: "image",
              mediaDownloadStatus: "pending",
              messageStatus: "received",
            },
            {
              id: msg2NoMedia,
              ownerId: sharedOwner,
              workspaceId: ws2,
              instanceName: sharedInstance,
              groupId: grp2,
              groupJid: sharedGroupJid,
              remoteMessageId: "REM-WS2-NOMEDIA",
              messageType: "text",
              mediaDownloadStatus: "not_required",
              messageStatus: "received",
            },
          ]);
          await db.insert(schema.menaWhatsAppMessageMedia).values([
            {
              id: `med2-b-${randomUUID()}`,
              ownerId: sharedOwner,
              workspaceId: ws2,
              instanceName: sharedInstance,
              groupId: grp2,
              groupJid: sharedGroupJid,
              messageId: msg2,
              mediaIndex: 1,
              mediaType: "image",
              storageKey: "",
              storagePath: "",
              downloadStatus: "pending",
            },
            {
              id: `med2-e0-${randomUUID()}`,
              ownerId: sharedOwner,
              workspaceId: ws2,
              instanceName: sharedInstance,
              groupId: grp2,
              groupJid: sharedGroupJid,
              messageId: msg2Extra,
              mediaIndex: 0,
              mediaType: "image",
              storageKey: "",
              storagePath: "",
              downloadStatus: "stored",
            },
            {
              id: `med2-e1-${randomUUID()}`,
              ownerId: sharedOwner,
              workspaceId: ws2,
              instanceName: sharedInstance,
              groupId: grp2,
              groupJid: sharedGroupJid,
              messageId: msg2Extra,
              mediaIndex: 1,
              mediaType: "video",
              storageKey: "",
              storagePath: "",
              downloadStatus: "failed",
            },
          ]);

          // Renaming instance_name on ws2 cascades cleanly through groups, all 3 messages, and all 4 media rows.
          const renamed = `inst-renamed-${randomUUID().slice(0, 6)}`;
          await pool.query(
            "UPDATE mena_whatsapp_connections SET instance_name = $1 WHERE workspace_id = $2",
            [renamed, ws2],
          );
          const ws2Msgs = (
            await pool.query(
              "SELECT id, instance_name FROM mena_whatsapp_messages WHERE workspace_id = $1",
              [ws2],
            )
          ).rows;
          assert.equal(ws2Msgs.length, 3);
          assert.ok(ws2Msgs.every((r) => r.instance_name === renamed));
          const ws2Media = (
            await pool.query(
              "SELECT id, instance_name FROM mena_whatsapp_message_media WHERE workspace_id = $1",
              [ws2],
            )
          ).rows;
          assert.equal(ws2Media.length, 4);
          assert.ok(ws2Media.every((r) => r.instance_name === renamed));
          // ws1 rows remain on the original sharedInstance.
          const ws1Media = (
            await pool.query(
              "SELECT instance_name FROM mena_whatsapp_message_media WHERE workspace_id = $1",
              [ws1],
            )
          ).rows;
          assert.ok(ws1Media.every((r) => r.instance_name === sharedInstance));
        },
      );

      await t.test(
        "3. H4-c / P3-M3: DM status CHECKs accept deleted / not_required and retain only one constraint per column",
        async () => {
          const jidHash = createHash("sha256")
            .update("peer@s.whatsapp.net")
            .digest("hex");
          const dmId = `dm-${randomUUID()}`;
          await db.insert(schema.menaWhatsAppDirectMessages).values({
            id: dmId,
            ownerId: sharedOwner,
            workspaceId: ws1,
            instanceName: sharedInstance,
            remoteJidHash: jidHash,
            encryptedRemoteJid: "enc:jid",
            direction: "inbound",
            status: "deleted",
            encryptedTextBody: "enc:body",
            messageTimestamp: new Date(),
            expiresAt: new Date(Date.now() + 86_400_000),
          });
          await db.insert(schema.menaWhatsAppDirectMessageMedia).values({
            id: `dmm-${randomUUID()}`,
            ownerId: sharedOwner,
            workspaceId: ws1,
            instanceName: sharedInstance,
            directMessageId: dmId,
            remoteJidHash: jidHash,
            mediaIndex: 0,
            mediaType: "image",
            storageKey: "",
            storagePath: "",
            downloadStatus: "not_required",
          });

          await assert.rejects(
            () =>
              pool.query(
                "UPDATE mena_whatsapp_direct_messages SET status = 'bogus' WHERE id = $1",
                [dmId],
              ),
            (err) => err?.code === "23514",
          );
          await assert.rejects(
            () =>
              pool.query(
                "UPDATE mena_whatsapp_direct_message_media SET download_status = 'bogus' WHERE direct_message_id = $1",
                [dmId],
              ),
            (err) => err?.code === "23514",
          );

          const dmStatusChecks = (
            await pool.query(
              `SELECT con.conname FROM pg_constraint con
               WHERE con.conrelid = $1::regclass AND con.contype = 'c'
                 AND con.conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = con.conrelid AND attname = 'status' AND NOT attisdropped)]`,
              [`"${schemaName}".mena_whatsapp_direct_messages`],
            )
          ).rows;
          assert.deepEqual(
            dmStatusChecks.map((r) => r.conname),
            ["mena_whatsapp_direct_messages_status_check"],
          );

          const dmmStatusChecks = (
            await pool.query(
              `SELECT con.conname FROM pg_constraint con
               WHERE con.conrelid = $1::regclass AND con.contype = 'c'
                 AND con.conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = con.conrelid AND attname = 'download_status' AND NOT attisdropped)]`,
              [`"${schemaName}".mena_whatsapp_direct_message_media`],
            )
          ).rows;
          assert.deepEqual(
            dmmStatusChecks.map((r) => r.conname),
            ["mena_whatsapp_direct_media_status_check"],
          );
        },
      );

      await t.test(
        "4. H4-d / P3-M1: menaWhatsAppAssociationQueue Drizzle definition round-trips cleanly against real table",
        async () => {
          await db.insert(schema.menaWhatsAppAssociationQueue).values({
            messageId: msg1,
            status: "pending",
            attempts: 0,
          });
          const row = (
            await pool.query(
              "SELECT message_id, status, attempts FROM mena_whatsapp_association_queue WHERE message_id = $1",
              [msg1],
            )
          ).rows[0];
          assert.equal(row.message_id, msg1);
          assert.equal(row.status, "pending");
          assert.equal(row.attempts, 0);
        },
      );
    } finally {
      delete globalThis.__waH4Pg;
      if (pool) await pool.end().catch(() => {});
      await admin
        .query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
        .catch(() => {});
      await admin.end().catch(() => {});
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  },
);
