/**
 * Real PostgreSQL 16.9 concurrency & lifecycle integration tests for Stage 3
 * Batch 1 (`L1` / `P3-H3`, `P3-M5`, `P3-H4`, `R-M2-2`, `R-M2-4`).
 *
 * Applies the full `supabase/migrations/*.sql` chain into an isolated schema
 * and runs the real production `whatsapp-message-deletion.ts`,
 * `whatsapp-media-download.ts`, and `whatsapp-sync.ts` modules against a live
 * `pg.Pool`. Only external I/O boundaries (Evolution API, media object storage,
 * bundle requeue spy, and unrelated auto-reply/push helpers) are stubbed.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { build } from "esbuild";
import pg from "pg";
import {
  applyMigrationsToSchema,
  ensureVanillaPgShims,
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../../..");
// 1x1 valid JPEG bytes (minimal valid header/EOI for sharp/MIME inspection if ever read).
const TINY_JPEG_BASE64 =
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function bundleProductionModules(tempDir) {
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

  const schemaExportLines = Object.keys(schema)
    .filter((k) => k !== "default" && k !== "db" && k !== "pool")
    .map((k) => `export const ${k} = g.schema[${JSON.stringify(k)}];`)
    .join("\n");

  const stubs = new Map([
    [
      "@workspace/db",
      `
      const g = globalThis.__waLifecyclePg;
      export const db = g.db;
      export const pool = g.pool;
      ${schemaExportLines}
      `,
    ],
    [
      "whatsapp-evolution",
      `
      export class EvolutionApiError extends Error {
        constructor(message, status = 500, code = "EVOLUTION_ERROR") {
          super(message);
          this.status = status;
          this.code = code;
        }
      }
      export const evolutionRequest = (...args) => globalThis.__waLifecyclePg.evolutionRequest(...args);
      `,
    ],
    [
      "whatsapp-media-storage",
      `
      export const resolveWhatsAppMediaStorageRoot = () => "/tmp/wa-lifecycle-unused";
      export const thumbnailObjectPath = (p) => p + ".thumb.jpg";
      export const hasMediaObject = (p, provider) => globalThis.__waLifecyclePg.hasMediaObject(p, provider);
      export const readMediaObject = async () => Buffer.alloc(0);
      export const storeMediaObject = (opts) => globalThis.__waLifecyclePg.storeMediaObject(opts);
      export const createMediaThumbnail = async (opts) => ({
        storageKey: opts.objectPath + ".thumb.jpg",
        storagePath: opts.objectPath + ".thumb.jpg",
        storageProvider: "local",
      });
      `,
    ],
    [
      "whatsapp-product-extraction",
      `
      export const requeueWhatsAppProductBundle = async (workspaceId, messageId) => {
        globalThis.__waLifecyclePg.requeues.push({ workspaceId, messageId });
        return 1;
      };
      `,
    ],
    [
      "whatsapp-direct-media-store",
      `export const storeWhatsAppDirectMediaForMessage = async () => {};`,
    ],
    [
      "whatsapp-order-intake",
      `export const processWhatsAppOrderIntake = async () => {};`,
    ],
    [
      "whatsapp-auto-reply",
      `
      export const generateWhatsAppAutoReplyDecision = async () => null;
      export const sendWhatsAppAutoReply = async () => {};
      `,
    ],
    [
      "meta-auto-reply",
      `
      export const metaPostSearchText = () => "";
      export const retryMetaAutoReplyGeneration = async () => {};
      `,
    ],
    [
      "auto-reply-catalog",
      `
      export const resolveAutoReplyCatalogContext = async () => ({});
      export const toWhatsAppAutoReplyProductContext = () => [];
      `,
    ],
    [
      "push-notifications",
      `
      export const notifyAutoReplyDraft = async () => {};
      export const notifyCustomerMessage = async () => {};
      `,
    ],
    [
      "logger",
      `
      const push = (level) => (meta, msg) => {
        globalThis.__waLifecyclePg.logs.push({ level, meta, msg });
      };
      export const logger = {
        info: push("info"),
        warn: push("warn"),
        error: push("error"),
        debug: push("debug"),
        child: () => logger,
      };
      `,
    ],
  ]);

  const entryFile = path.join(tempDir, "entry.ts");
  await writeFile(
    entryFile,
    `
    export { markWhatsAppGroupMessagesDeleted } from ${JSON.stringify(path.join(HERE, "whatsapp-message-deletion.ts"))};
    export { retryWhatsAppMediaDownload } from ${JSON.stringify(path.join(HERE, "whatsapp-media-download.ts"))};
    export { processAcceptedWhatsAppWebhookEvent, syncGroupHistory } from ${JSON.stringify(path.join(HERE, "whatsapp-sync.ts"))};
    `,
  );

  const workerBundle = await build({
    entryPoints: [entryFile],
    bundle: true,
    packages: "external",
    platform: "node",
    format: "esm",
    write: false,
    logLevel: "silent",
    plugins: [
      {
        name: "lifecycle-pg-stubs",
        setup(b) {
          b.onResolve({ filter: /.*/ }, (args) => {
            if (args.path === "@workspace/db") {
              return { path: "@workspace/db", namespace: "stub" };
            }
            const clean = args.path.replace(/\.(ts|mjs|js)$/, "");
            const base = path.basename(clean);
            if (stubs.has(base) && args.path.startsWith(".")) {
              return { path: base, namespace: "stub" };
            }
            return null;
          });
          b.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
            contents: stubs.get(args.path),
            loader: "js",
            resolveDir: HERE,
          }));
        },
      },
    ],
  });
  const workerFile = path.join(tempDir, "worker.mjs");
  await writeFile(workerFile, workerBundle.outputFiles[0].contents);
  globalThis.__waLifecyclePg.schema = schema;
  const worker = await import(pathToFileURL(workerFile).href);
  return { schema, worker };
}

function sampleImageSourcePayload(remoteId = "MSG-IMG-1") {
  return [
    {
      mediaIndex: 0,
      mediaType: "image",
      mimeType: "image/jpeg",
      fileName: "product.jpg",
      sizeBytes: 120,
      sourceMessage: {
        key: { id: remoteId, remoteJid: "120363000000000001@g.us" },
        message: {
          imageMessage: {
            mimetype: "image/jpeg",
            caption: "Original caption",
            fileLength: "120",
          },
        },
      },
    },
  ];
}

test(
  "L1 PostgreSQL 16.9: concurrent delete, stale UPSERT, album parent guard, reverse-order REVOKE, and media-download anti-revival",
  pgTestOptions({ timeout: 60000 }),
  async (t) => {
    const schemaName = `wa_l1_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
    const tempDir = await mkdtemp(path.join(HERE, ".wa-lifecycle-pg-test-"));
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    let pool;
    let locker;

    try {
      await ensureVanillaPgShims(admin);
      await applyMigrationsToSchema(admin, schemaName);

      pool = new pg.Pool(
        pgConnectionOptions({
          max: 8,
          options: `-c search_path=${schemaName},public`,
        }),
      );
      locker = new pg.Client(
        pgConnectionOptions({
          options: `-c search_path=${schemaName},public`,
        }),
      );
      await locker.connect();

      const state = {
        db: drizzle(pool),
        pool,
        schema: null,
        requeues: [],
        logs: [],
        storedFiles: new Set(),
        evolutionRequest: async () => ({ base64: TINY_JPEG_BASE64 }),
        hasMediaObject: async (p) => state.storedFiles.has(p),
        storeMediaObject: async ({ objectPath }) => {
          state.storedFiles.add(objectPath);
          return {
            storageKey: objectPath,
            storagePath: objectPath,
            storageProvider: "local",
          };
        },
      };
      globalThis.__waLifecyclePg = state;
      const { schema, worker } = await bundleProductionModules(tempDir);
      state.schema = schema;
      const db = state.db;

      const ownerId = `owner-${randomUUID()}`;
      const workspaceId = `ws-${randomUUID()}`;
      const instanceName = "inst-l1";
      const groupId = `grp-${randomUUID()}`;
      const groupJid = "120363000000000001@g.us";

      await db.insert(schema.workspaces).values({
        id: workspaceId,
        name: "L1 Test Workspace",
        createdBy: ownerId,
      });
      await db.insert(schema.menaWhatsAppConnections).values({
        ownerId,
        workspaceId,
        instanceName,
        status: "connected",
        autoSyncEnabled: true,
        syncMessagesEnabled: true,
        syncImagesEnabled: true,
        syncVideosEnabled: false,
      });
      await db.insert(schema.menaWhatsAppGroups).values({
        id: groupId,
        ownerId,
        workspaceId,
        instanceName,
        kind: "group",
        name: "Merchants L1",
      });
      await db.insert(schema.menaWhatsAppGroupJids).values({
        workspaceId,
        instanceName,
        groupJid,
        groupId,
        kind: "group",
      });
      await db.insert(schema.menaWhatsAppGroupSelections).values({
        id: `sel-${randomUUID()}`,
        ownerId,
        workspaceId,
        instanceName,
        groupId,
        groupJid,
        groupName: "Merchants L1",
        selected: true,
        productAutoExtract: true,
        canPublish: false,
        participantRole: "member",
        announcementOnly: false,
        verifiedAt: new Date(),
      });

      const resetSpies = () => {
        state.requeues.length = 0;
        state.logs.length = 0;
      };

      const fetchMessage = async (id) =>
        (
          await pool.query(
            "SELECT * FROM mena_whatsapp_messages WHERE id = $1",
            [id],
          )
        ).rows[0];
      const fetchMedia = async (messageId) =>
        (
          await pool.query(
            "SELECT * FROM mena_whatsapp_message_media WHERE message_id = $1 ORDER BY media_index",
            [messageId],
          )
        ).rows;
      const countExtractionJobs = async (messageId) =>
        Number(
          (
            await pool.query(
              "SELECT count(*)::int AS c FROM mena_whatsapp_product_extraction_jobs WHERE message_id = $1",
              [messageId],
            )
          ).rows[0].c,
        );

      await t.test(
        "1. concurrent deletes transition & requeue once, and stale UPSERT cannot revive or overwrite deleted text/album/metadata",
        async () => {
          resetSpies();
          const msgId = `msg-del-${randomUUID()}`;
          const remoteId = `REM-DEL-${randomUUID().slice(0, 8)}`;
          const originalTs = new Date("2026-12-10T10:00:00.000Z");

          await db.insert(schema.menaWhatsAppMessages).values({
            id: msgId,
            ownerId,
            workspaceId,
            instanceName,
            groupId,
            groupJid,
            remoteMessageId: remoteId,
            senderId: "967700000001@s.whatsapp.net",
            senderName: "Original Seller",
            fromMe: false,
            messageType: "image",
            textBody: "Original text",
            caption: "Original caption",
            mediaAvailable: true,
            mediaGroupId: "album-original",
            mediaGroupIsAlbum: true,
            mediaGroupSource: "protocol_association",
            mediaGroupExpectedCount: 3,
            mediaGroupIndex: 1,
            mediaDownloadStatus: "pending",
            sourceMediaPayload: sampleImageSourcePayload(remoteId),
            messageStatus: "received",
            source: "webhook",
            messageTimestamp: originalTs,
          });
          await db.insert(schema.menaWhatsAppMessageMedia).values({
            id: `med-${randomUUID()}`,
            ownerId,
            workspaceId,
            instanceName,
            groupId,
            groupJid,
            messageId: msgId,
            mediaIndex: 0,
            mediaType: "image",
            mimeType: "image/jpeg",
            storageKey: "",
            storagePath: "",
            downloadStatus: "pending",
            downloadAttempts: 0,
          });

          // Fire two concurrent deletes across real PostgreSQL sessions.
          const [d1, d2] = await Promise.all([
            worker.markWhatsAppGroupMessagesDeleted({
              workspaceId,
              instanceName,
              groupId,
              groupJid,
              remoteMessageIds: [remoteId],
              source: "webhook_delete",
            }),
            worker.markWhatsAppGroupMessagesDeleted({
              workspaceId,
              instanceName,
              groupId,
              groupJid,
              remoteMessageIds: [remoteId],
              source: "webhook_delete",
            }),
          ]);

          assert.equal(
            d1.markedDeletedIds.length + d2.markedDeletedIds.length,
            1,
          );
          assert.equal(
            d1.alreadyDeletedIds.length + d2.alreadyDeletedIds.length,
            1,
          );
          assert.equal(d1.requeuedCount + d2.requeuedCount, 1);
          assert.equal(state.requeues.length, 1);

          const afterDelete = await fetchMessage(msgId);
          assert.equal(afterDelete.message_status, "deleted");
          assert.equal(afterDelete.media_available, false);
          assert.equal(afterDelete.media_download_status, "not_required");
          assert.equal(afterDelete.source_media_payload, null);
          const mediaAfterDelete = await fetchMedia(msgId);
          assert.equal(mediaAfterDelete.length, 1);
          assert.equal(mediaAfterDelete[0].download_status, "not_required");

          // Replay a stale webhook UPSERT with modified text, caption, sender, album, and media.
          await worker.processAcceptedWhatsAppWebhookEvent({
            event: "messages.upsert",
            instance: instanceName,
            data: {
              key: {
                id: remoteId,
                remoteJid: groupJid,
                participant: "967799999999@s.whatsapp.net",
                fromMe: true,
              },
              pushName: "Hijack Seller",
              messageTimestamp: Math.floor(
                new Date("2026-12-12T12:00:00.000Z").getTime() / 1000,
              ),
              message: {
                imageMessage: {
                  mimetype: "image/jpeg",
                  caption: "Hijacked caption 999 SAR",
                  fileLength: "250",
                },
                messageContextInfo: {
                  messageAssociation: {
                    associationType: "MEDIA_ALBUM",
                    parentMessageKey: { id: "HIJACK-PARENT" },
                  },
                },
              },
            },
          });

          const afterReplay = await fetchMessage(msgId);
          assert.equal(afterReplay.message_status, "deleted");
          assert.equal(afterReplay.media_available, false);
          assert.equal(afterReplay.media_download_status, "not_required");
          assert.equal(afterReplay.source_media_payload, null);
          assert.equal(afterReplay.text_body, "Original text");
          assert.equal(afterReplay.caption, "Original caption");
          assert.equal(afterReplay.sender_id, "967700000001@s.whatsapp.net");
          assert.equal(afterReplay.sender_name, "Original Seller");
          assert.equal(afterReplay.from_me, false);
          assert.equal(afterReplay.media_group_id, "album-original");
          assert.equal(afterReplay.media_group_source, "protocol_association");
          assert.equal(afterReplay.media_group_expected_count, 3);
          assert.equal(afterReplay.media_group_index, 1);
          assert.equal(
            new Date(afterReplay.updated_at).toISOString(),
            new Date(afterDelete.updated_at).toISOString(),
          );
          assert.equal(await countExtractionJobs(msgId), 0);
        },
      );

      await t.test(
        "2. P3-M5: child album photo arriving later does not update a deleted parent message",
        async () => {
          resetSpies();
          const parentId = `msg-parent-${randomUUID()}`;
          const parentRemoteId = `REM-PARENT-${randomUUID().slice(0, 8)}`;
          const childRemoteId = `REM-CHILD-${randomUUID().slice(0, 8)}`;

          await db.insert(schema.menaWhatsAppMessages).values({
            id: parentId,
            ownerId,
            workspaceId,
            instanceName,
            groupId,
            groupJid,
            remoteMessageId: parentRemoteId,
            messageType: "album",
            mediaAvailable: false,
            mediaGroupId: null,
            mediaGroupIsAlbum: false,
            mediaGroupSource: null,
            mediaDownloadStatus: "not_required",
            messageStatus: "deleted",
            source: "webhook",
            messageTimestamp: new Date("2026-12-10T11:00:00.000Z"),
          });
          const beforeParent = await fetchMessage(parentId);

          await worker.processAcceptedWhatsAppWebhookEvent({
            event: "messages.upsert",
            instance: instanceName,
            data: {
              key: {
                id: childRemoteId,
                remoteJid: groupJid,
                participant: "967700000002@s.whatsapp.net",
                fromMe: false,
              },
              messageTimestamp: Math.floor(
                new Date("2026-12-10T11:00:02.000Z").getTime() / 1000,
              ),
              message: {
                imageMessage: {
                  mimetype: "image/jpeg",
                  caption: "Child photo",
                  fileLength: "120",
                },
                messageContextInfo: {
                  messageAssociation: {
                    associationType: "MEDIA_ALBUM",
                    parentMessageKey: { id: parentRemoteId },
                  },
                },
              },
            },
          });

          const afterParent = await fetchMessage(parentId);
          assert.equal(afterParent.message_status, "deleted");
          assert.equal(afterParent.media_group_id, null);
          assert.equal(afterParent.media_group_is_album, false);
          assert.equal(afterParent.media_group_source, null);
          assert.equal(
            new Date(afterParent.updated_at).toISOString(),
            new Date(beforeParent.updated_at).toISOString(),
          );
        },
      );

      await t.test(
        "3. P3-H4: reverse-order REVOKE in syncGroupHistory persists deleted without extraction job, and unmatched REVOKE creates no ghost row",
        async () => {
          resetSpies();
          const revokedRemoteId = `REM-HIST-REV-${randomUUID().slice(0, 8)}`;
          const missingRemoteId = `REM-MISSING-${randomUUID().slice(0, 8)}`;
          const ts = Math.floor(
            new Date("2026-12-15T09:00:00.000Z").getTime() / 1000,
          );

          state.evolutionRequest = async () => ({
            messages: {
              records: [
                {
                  key: {
                    id: `PROTO-${randomUUID().slice(0, 6)}`,
                    remoteJid: groupJid,
                  },
                  messageTimestamp: ts + 5,
                  message: {
                    protocolMessage: {
                      type: 0,
                      key: { id: revokedRemoteId, remoteJid: groupJid },
                    },
                  },
                },
                {
                  key: {
                    id: revokedRemoteId,
                    remoteJid: groupJid,
                    participant: "967700000003@s.whatsapp.net",
                  },
                  messageTimestamp: ts,
                  message: {
                    imageMessage: {
                      mimetype: "image/jpeg",
                      caption: "Should stay deleted",
                      fileLength: "120",
                    },
                  },
                },
                {
                  key: {
                    id: `PROTO-M-${randomUUID().slice(0, 6)}`,
                    remoteJid: groupJid,
                  },
                  messageTimestamp: ts + 6,
                  message: {
                    protocolMessage: {
                      type: 0,
                      key: { id: missingRemoteId, remoteJid: groupJid },
                    },
                  },
                },
              ],
            },
          });

          const stats = await worker.syncGroupHistory(
            workspaceId,
            instanceName,
            groupJid,
            "Merchants L1",
            groupId,
            true,
            false,
            50,
          );
          assert.equal(stats.status, "complete");

          const revokedRows = (
            await pool.query(
              "SELECT * FROM mena_whatsapp_messages WHERE remote_message_id = $1",
              [revokedRemoteId],
            )
          ).rows;
          assert.equal(revokedRows.length, 1);
          assert.equal(revokedRows[0].message_status, "deleted");
          assert.equal(revokedRows[0].media_available, false);
          assert.equal(revokedRows[0].media_download_status, "not_required");
          assert.equal(revokedRows[0].source_media_payload, null);
          assert.equal(await countExtractionJobs(revokedRows[0].id), 0);

          const missingRows = (
            await pool.query(
              "SELECT * FROM mena_whatsapp_messages WHERE remote_message_id = $1",
              [missingRemoteId],
            )
          ).rows;
          assert.equal(missingRows.length, 0);
          assert.ok(
            state.logs.some(
              (l) =>
                l.msg === "WHATSAPP_DELETE_TARGET_NOT_FOUND" &&
                l.meta?.unmatchedRemoteMessageIds?.includes(missingRemoteId),
            ),
          );
        },
      );

      await t.test(
        "4. P3-H3: delete mid-download blocks storeMedia claimFence & final message update from reviving media or requeuing",
        async () => {
          resetSpies();
          const msgId = `msg-race-${randomUUID()}`;
          const remoteId = `REM-RACE-${randomUUID().slice(0, 8)}`;
          const payload = sampleImageSourcePayload(remoteId);

          await db.insert(schema.menaWhatsAppMessages).values({
            id: msgId,
            ownerId,
            workspaceId,
            instanceName,
            groupId,
            groupJid,
            remoteMessageId: remoteId,
            messageType: "image",
            mediaAvailable: true,
            mediaDownloadStatus: "pending",
            sourceMediaPayload: payload,
            messageStatus: "received",
            source: "webhook",
            messageTimestamp: new Date(),
          });

          const downloadStarted = deferred();
          const releaseDownload = deferred();
          state.evolutionRequest = async () => {
            downloadStarted.resolve();
            await releaseDownload.promise;
            return { base64: TINY_JPEG_BASE64 };
          };

          const downloadPromise = worker.retryWhatsAppMediaDownload({
            id: msgId,
            ownerId,
            workspaceId,
            instanceName,
            groupId,
            groupJid,
          });

          // Wait until `storeMedia` has claimed attempt 1 and is blocked fetching bytes.
          await downloadStarted.promise;
          const claimedMedia = await fetchMedia(msgId);
          assert.equal(claimedMedia.length, 1);
          assert.equal(claimedMedia[0].download_status, "pending");
          assert.equal(claimedMedia[0].download_attempts, 1);

          // Delete the message while the download is in flight.
          const del = await worker.markWhatsAppGroupMessagesDeleted({
            workspaceId,
            instanceName,
            groupId,
            groupJid,
            remoteMessageIds: [remoteId],
            source: "webhook_delete",
          });
          assert.deepEqual(del.markedDeletedIds, [msgId]);
          const requeuesAfterDelete = state.requeues.length;

          // Release the in-flight download response; the fence must reject both writes.
          releaseDownload.resolve();
          const completed = await downloadPromise;
          assert.equal(completed, false);
          assert.equal(state.requeues.length, requeuesAfterDelete);

          const finalMsg = await fetchMessage(msgId);
          assert.equal(finalMsg.message_status, "deleted");
          assert.equal(finalMsg.media_available, false);
          assert.equal(finalMsg.media_download_status, "not_required");
          assert.equal(finalMsg.source_media_payload, null);

          const finalMedia = await fetchMedia(msgId);
          assert.equal(finalMedia.length, 1);
          assert.equal(finalMedia[0].download_status, "not_required");
          assert.equal(finalMedia[0].storage_path, "");
        },
      );

      await t.test(
        "5. P3-H3: delete winning row lock before storeMedia INSERT leaves zero orphan pending media rows",
        async () => {
          resetSpies();
          const msgId = `msg-lock-${randomUUID()}`;
          const remoteId = `REM-LOCK-${randomUUID().slice(0, 8)}`;
          const payload = sampleImageSourcePayload(remoteId);
          let evolutionCalls = 0;

          await db.insert(schema.menaWhatsAppMessages).values({
            id: msgId,
            ownerId,
            workspaceId,
            instanceName,
            groupId,
            groupJid,
            remoteMessageId: remoteId,
            messageType: "image",
            mediaAvailable: true,
            mediaDownloadStatus: "pending",
            sourceMediaPayload: payload,
            messageStatus: "received",
            source: "webhook",
            messageTimestamp: new Date(),
          });

          // Open a competing transaction that locks and deletes the message row
          // right after `retryWhatsAppMediaDownload`'s initial SELECT finishes:
          // `locker` holds FOR NO KEY UPDATE on `msgId` before `retry` runs its
          // `FOR SHARE` inside `storeMedia`. Because MVCC still exposes `received`
          // to the initial plain SELECT, `retry` proceeds into `storeMedia` and
          // blocks on `FOR SHARE` until `locker` commits the delete!
          await locker.query("BEGIN");
          await locker.query(
            `UPDATE mena_whatsapp_messages
             SET message_status = 'deleted',
                 media_available = false,
                 media_download_status = 'not_required',
                 source_media_payload = NULL
             WHERE id = $1`,
            [msgId],
          );

          state.evolutionRequest = async () => {
            evolutionCalls += 1;
            return { base64: TINY_JPEG_BASE64 };
          };

          const retryPromise = worker.retryWhatsAppMediaDownload({
            id: msgId,
            ownerId,
            workspaceId,
            instanceName,
            groupId,
            groupJid,
          });

          // Poll pg_locks until retry's FOR SHARE is genuinely waiting on locker.
          const waitDeadline = Date.now() + 5000;
          let waiting = false;
          while (Date.now() < waitDeadline) {
            const { rows } = await pool.query(
              `SELECT count(*)::int AS c
               FROM pg_locks
               WHERE NOT granted AND mode = 'ShareLock'`,
            );
            if (rows[0].c > 0) {
              waiting = true;
              break;
            }
            await new Promise((r) => {
              setTimeout(r, 20);
            });
          }
          assert.equal(
            waiting,
            true,
            "expected storeMedia FOR SHARE to wait on uncommitted delete transaction",
          );

          await locker.query("COMMIT");
          const ok = await retryPromise;
          assert.equal(ok, false);
          assert.equal(evolutionCalls, 0);
          assert.equal((await fetchMedia(msgId)).length, 0);

          const finalMsg = await fetchMessage(msgId);
          assert.equal(finalMsg.message_status, "deleted");
          assert.equal(finalMsg.media_download_status, "not_required");
          assert.equal(finalMsg.media_available, false);
        },
      );

      await t.test(
        "6. P3-H3: concurrent delete before !connection / missing-payload / missing-stored-file guards never overwrites deleted status",
        async () => {
          resetSpies();
          const msgId = `msg-nopayload-${randomUUID()}`;
          const remoteId = `REM-NP-${randomUUID().slice(0, 8)}`;

          await db.insert(schema.menaWhatsAppMessages).values({
            id: msgId,
            ownerId,
            workspaceId,
            instanceName,
            groupId,
            groupJid,
            remoteMessageId: remoteId,
            messageType: "image",
            mediaAvailable: true,
            mediaDownloadStatus: "stored",
            sourceMediaPayload: null,
            messageStatus: "received",
            source: "webhook",
            messageTimestamp: new Date(),
          });
          await db.insert(schema.menaWhatsAppMessageMedia).values({
            id: `med-stored-${randomUUID()}`,
            ownerId,
            workspaceId,
            instanceName,
            groupId,
            groupJid,
            messageId: msgId,
            mediaIndex: 0,
            mediaType: "image",
            mimeType: "image/jpeg",
            storageKey: "ws/missing.jpg",
            storagePath: "ws/missing.jpg",
            storageProvider: "supabase",
            downloadStatus: "stored",
            downloadAttempts: 1,
          });

          // Block inside hasMediaObject (after initial SELECT sees `received`),
          // delete the message, then report the stored file missing (`false`).
          const checkStarted = deferred();
          const releaseCheck = deferred();
          state.hasMediaObject = async () => {
            checkStarted.resolve();
            await releaseCheck.promise;
            return false;
          };

          const retryPromise = worker.retryWhatsAppMediaDownload({
            id: msgId,
            ownerId,
            workspaceId,
            instanceName,
            groupId,
            groupJid,
          });

          await checkStarted.promise;
          await worker.markWhatsAppGroupMessagesDeleted({
            workspaceId,
            instanceName,
            groupId,
            groupJid,
            remoteMessageIds: [remoteId],
            source: "webhook_delete",
          });
          releaseCheck.resolve();

          const ok = await retryPromise;
          assert.equal(ok, false);

          const finalMsg = await fetchMessage(msgId);
          assert.equal(finalMsg.message_status, "deleted");
          assert.equal(finalMsg.media_download_status, "stored");
          assert.equal(finalMsg.media_download_error, null);

          const finalMedia = await fetchMedia(msgId);
          assert.equal(finalMedia.length, 1);
          assert.equal(finalMedia[0].download_status, "stored");
          assert.equal(finalMedia[0].failure_reason, null);
        },
      );

      await t.test(
        "7. P3-H3: concurrent delete before !sourceMediaPayload and !connection updates keeps deleted message clean",
        async () => {
          resetSpies();
          // (a) Missing sourceMediaPayload with concurrent delete while checking stored media.
          const npMsgId = `msg-np2-${randomUUID()}`;
          const npRemoteId = `REM-NP2-${randomUUID().slice(0, 8)}`;
          await db.insert(schema.menaWhatsAppMessages).values({
            id: npMsgId,
            ownerId,
            workspaceId,
            instanceName,
            groupId,
            groupJid,
            remoteMessageId: npRemoteId,
            messageType: "image",
            mediaAvailable: true,
            mediaDownloadStatus: "pending",
            sourceMediaPayload: null,
            messageStatus: "received",
            source: "webhook",
            messageTimestamp: new Date(),
          });
          await db.insert(schema.menaWhatsAppMessageMedia).values({
            id: `med-np2-${randomUUID()}`,
            ownerId,
            workspaceId,
            instanceName,
            groupId,
            groupJid,
            messageId: npMsgId,
            mediaIndex: 0,
            mediaType: "image",
            mimeType: "image/jpeg",
            storageKey: "ws/np2.jpg",
            storagePath: "ws/np2.jpg",
            storageProvider: "supabase",
            downloadStatus: "stored",
            downloadAttempts: 1,
          });
          const npStarted = deferred();
          const npRelease = deferred();
          state.hasMediaObject = async () => {
            npStarted.resolve();
            await npRelease.promise;
            return true;
          };
          const npPromise = worker.retryWhatsAppMediaDownload({
            id: npMsgId,
            ownerId,
            workspaceId,
            instanceName,
            groupId,
            groupJid,
          });
          await npStarted.promise;
          await worker.markWhatsAppGroupMessagesDeleted({
            workspaceId,
            instanceName,
            groupId,
            groupJid,
            remoteMessageIds: [npRemoteId],
            source: "webhook_delete",
          });
          npRelease.resolve();
          assert.equal(await npPromise, false);
          const npFinal = await fetchMessage(npMsgId);
          assert.equal(npFinal.message_status, "deleted");
          assert.equal(npFinal.media_download_status, "not_required");
          assert.equal(npFinal.media_download_error, null);

          // (b) Missing connection on a deleted-mid-flight message: a real-world
          // instance rename (ON UPDATE CASCADE) changes `instance_name` from
          // `instBefore` to `instAfter` while `retryWhatsAppMediaDownload` holds
          // the stale `persistedMessage.instanceName` in memory, so its subsequent
          // connection lookup returns `undefined` and hits the `!connection` guard.
          const instBefore = `inst-nc-a-${randomUUID().slice(0, 6)}`;
          const instAfter = `inst-nc-b-${randomUUID().slice(0, 6)}`;
          const ncWorkspaceId = `ws-nc-${randomUUID()}`;
          const ncOwnerId = `owner-nc-${randomUUID()}`;
          const ncGroupId = `grp-nc-${randomUUID()}`;
          const ncGroupJid = "120363000000000099@g.us";
          const ncMsgId = `msg-nc-${randomUUID()}`;
          const ncRemoteId = `REM-NC-${randomUUID().slice(0, 8)}`;
          await db.insert(schema.workspaces).values({
            id: ncWorkspaceId,
            name: "NC Workspace",
            createdBy: ncOwnerId,
          });
          await db.insert(schema.menaWhatsAppConnections).values({
            ownerId: ncOwnerId,
            workspaceId: ncWorkspaceId,
            instanceName: instBefore,
            status: "connected",
            autoSyncEnabled: true,
            syncMessagesEnabled: true,
            syncImagesEnabled: true,
            syncVideosEnabled: false,
          });
          await db.insert(schema.menaWhatsAppGroups).values({
            id: ncGroupId,
            ownerId: ncOwnerId,
            workspaceId: ncWorkspaceId,
            instanceName: instBefore,
            kind: "group",
            name: "NC Group",
          });
          await db.insert(schema.menaWhatsAppMessages).values({
            id: ncMsgId,
            ownerId: ncOwnerId,
            workspaceId: ncWorkspaceId,
            instanceName: instBefore,
            groupId: ncGroupId,
            groupJid: ncGroupJid,
            remoteMessageId: ncRemoteId,
            messageType: "image",
            mediaAvailable: true,
            mediaDownloadStatus: "pending",
            sourceMediaPayload: sampleImageSourcePayload(ncRemoteId),
            messageStatus: "received",
            source: "webhook",
            messageTimestamp: new Date(),
          });
          await db.insert(schema.menaWhatsAppMessageMedia).values({
            id: `med-nc-${randomUUID()}`,
            ownerId: ncOwnerId,
            workspaceId: ncWorkspaceId,
            instanceName: instBefore,
            groupId: ncGroupId,
            groupJid: ncGroupJid,
            messageId: ncMsgId,
            mediaIndex: 0,
            mediaType: "image",
            mimeType: "image/jpeg",
            storageKey: "ws/nc.jpg",
            storagePath: "ws/nc.jpg",
            storageProvider: "supabase",
            downloadStatus: "stored",
            downloadAttempts: 1,
          });
          const ncStarted = deferred();
          const ncRelease = deferred();
          state.hasMediaObject = async () => {
            ncStarted.resolve();
            await ncRelease.promise;
            return true;
          };
          const ncPromise = worker.retryWhatsAppMediaDownload({
            id: ncMsgId,
            ownerId: ncOwnerId,
            workspaceId: ncWorkspaceId,
            instanceName: instBefore,
            groupId: ncGroupId,
            groupJid: ncGroupJid,
          });
          await ncStarted.promise;
          await worker.markWhatsAppGroupMessagesDeleted({
            workspaceId: ncWorkspaceId,
            instanceName: instBefore,
            groupId: ncGroupId,
            groupJid: ncGroupJid,
            remoteMessageIds: [ncRemoteId],
            source: "webhook_delete",
          });
          await pool.query(
            "UPDATE mena_whatsapp_connections SET instance_name = $1 WHERE workspace_id = $2 AND instance_name = $3",
            [instAfter, ncWorkspaceId, instBefore],
          );
          ncRelease.resolve();
          assert.equal(await ncPromise, false);
          const ncFinal = await fetchMessage(ncMsgId);
          assert.equal(ncFinal.message_status, "deleted");
          assert.equal(ncFinal.media_download_status, "not_required");
          assert.equal(ncFinal.media_download_error, null);
        },
      );

      await t.test(
        "8. Regression check: non-deleted messages still update on UPSERT, link album parent, and download media to stored",
        async () => {
          resetSpies();
          state.hasMediaObject = async (p) => state.storedFiles.has(p);
          state.evolutionRequest = async () => ({ base64: TINY_JPEG_BASE64 });

          const parentRemoteId = `REM-OK-PARENT-${randomUUID().slice(0, 8)}`;
          const childRemoteId = `REM-OK-CHILD-${randomUUID().slice(0, 8)}`;
          const parentId = `msg-ok-parent-${randomUUID()}`;
          await db.insert(schema.menaWhatsAppMessages).values({
            id: parentId,
            ownerId,
            workspaceId,
            instanceName,
            groupId,
            groupJid,
            remoteMessageId: parentRemoteId,
            messageType: "album",
            mediaAvailable: false,
            mediaGroupId: null,
            mediaGroupIsAlbum: false,
            mediaGroupSource: null,
            mediaDownloadStatus: "not_required",
            messageStatus: "received",
            source: "webhook",
            messageTimestamp: new Date(),
          });

          await worker.processAcceptedWhatsAppWebhookEvent({
            event: "messages.upsert",
            instance: instanceName,
            data: {
              key: {
                id: childRemoteId,
                remoteJid: groupJid,
                participant: "967700000005@s.whatsapp.net",
                fromMe: false,
              },
              messageTimestamp: Math.floor(Date.now() / 1000),
              message: {
                imageMessage: {
                  mimetype: "image/jpeg",
                  caption: "Valid product v1",
                  fileLength: "120",
                },
                messageContextInfo: {
                  messageAssociation: {
                    associationType: "MEDIA_ALBUM",
                    parentMessageKey: { id: parentRemoteId },
                  },
                },
              },
            },
          });

          const linkedParent = await fetchMessage(parentId);
          assert.equal(linkedParent.media_group_is_album, true);
          assert.ok(linkedParent.media_group_id);

          const child = (
            await pool.query(
              "SELECT * FROM mena_whatsapp_messages WHERE remote_message_id = $1",
              [childRemoteId],
            )
          ).rows[0];
          assert.equal(child.caption, "Valid product v1");
          assert.equal(child.media_download_status, "pending");
          assert.equal(await countExtractionJobs(child.id), 1);

          // Replay updates caption on non-deleted row.
          await worker.processAcceptedWhatsAppWebhookEvent({
            event: "messages.upsert",
            instance: instanceName,
            data: {
              key: {
                id: childRemoteId,
                remoteJid: groupJid,
                participant: "967700000005@s.whatsapp.net",
                fromMe: false,
              },
              messageTimestamp: Math.floor(Date.now() / 1000),
              message: {
                imageMessage: {
                  mimetype: "image/jpeg",
                  caption: "Valid product v2",
                  fileLength: "120",
                },
              },
            },
          });
          assert.equal(
            (await fetchMessage(child.id)).caption,
            "Valid product v2",
          );

          const downloaded = await worker.retryWhatsAppMediaDownload({
            id: child.id,
            ownerId,
            workspaceId,
            instanceName,
            groupId,
            groupJid,
          });
          assert.equal(downloaded, true);
          const storedChild = await fetchMessage(child.id);
          assert.equal(storedChild.media_download_status, "stored");
          assert.equal(storedChild.source_media_payload, null);
          const storedMedia = await fetchMedia(child.id);
          assert.equal(storedMedia.length, 1);
          assert.equal(storedMedia[0].download_status, "stored");
        },
      );
    } finally {
      delete globalThis.__waLifecyclePg;
      if (locker) await locker.end().catch(() => {});
      if (pool) await pool.end().catch(() => {});
      await admin
        .query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
        .catch(() => {});
      await admin.end().catch(() => {});
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  },
);
