/**
 * Full-migration PostgreSQL integration for the link-review pipeline:
 * - LID <-> phone sender alias persistence and cross-spelling system links
 * - queue-pass candidate persistence (`suggest`) and `manual` group opt-out
 * - buyer/muted sender policy veto on system links
 * - photo-level bundle split (A7) through `resolveProductGroup` and source media
 * - `auto_links_undone_within_24h` KPI on human undo of a recent auto-link
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock, test } from "node:test";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import {
  applyMigrationsToSchema,
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";

/**
 * Run one named behaviour of the pipeline.
 *
 * The steps share a schema and a pool because each depends on what the previous
 * one wrote — an alias learned in step 1 is what lets step 3 auto-link. That
 * ordering is the point of the test, but a bare sequence this long reports
 * «assertion failed at line 214» and says nothing about which behaviour broke.
 */
async function step(name, run) {
  try {
    await run();
  } catch (error) {
    error.message = `${name}: ${error.message}`;
    throw error;
  }
}

test(
  "link-review pipeline persists aliases, candidates, photo splits and 24h undo KPI",
  pgTestOptions({ timeout: 30_000 }),
  async () => {
    const schemaName = `link_review_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    await applyMigrationsToSchema(admin, schemaName);
    const pool = new pg.Pool(
      pgConnectionOptions({
        application_name: schemaName,
        options: `-c search_path=${schemaName}`,
      }),
    );
    const realDbSchema = await import("@workspace/db/schema");
    const mocks = [
      mock.module("@workspace/db", {
        namedExports: { ...realDbSchema, pool, db: drizzle(pool) },
      }),
      mock.module("./logger.ts", {
        namedExports: { logger: { info() {}, warn() {}, error() {} } },
      }),
    ];
    const prevVision = process.env.WHATSAPP_VISION_GROUPING_ENABLED;
    process.env.WHATSAPP_VISION_GROUPING_ENABLED = "false";
    try {
      await pool.query(`
      INSERT INTO mena_workspaces (id, name, created_by) VALUES ('ws', 'Link Review WS', 'owner');
      INSERT INTO mena_whatsapp_connections (owner_id, workspace_id, instance_name, phone_number)
        VALUES ('owner', 'ws', 'inst', '967700000000');
      INSERT INTO mena_whatsapp_groups (id, workspace_id, owner_id, instance_name, name, kind)
        VALUES ('g1', 'ws', 'owner', 'inst', 'Supplier Group', 'group'),
               ('g2', 'ws', 'owner', 'inst', 'Manual Group', 'group');
      INSERT INTO mena_whatsapp_group_selections
        (id, owner_id, workspace_id, instance_name, group_id, group_jid, group_name, selected, product_auto_extract, link_automation, can_publish, participant_role, announcement_only, verified_at)
        VALUES
        ('s1', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'Supplier Group', true, true, 'suggest', false, 'member', false, now()),
        ('s2', 'owner', 'ws', 'inst', 'g2', 'g2@g.us', 'Manual Group', true, true, 'manual', false, 'member', false, now());
    `);

      const {
        recordWhatsAppSenderObservation,
        listWhatsAppGroupSenders,
        getWhatsAppSenderAliasMap,
        updateWhatsAppSenderPolicy,
      } = await import("./whatsapp-sender-registry.ts");
      const {
        decideWhatsAppContentAssociation,
        undoWhatsAppContentAssociation,
        resetWhatsAppContentAssociation,
        autoAcceptWhatsAppSuggestions,
      } = await import("./whatsapp-content-associations.ts");
      const { loadAssociationContextRows } =
        await import("./whatsapp-association-context.ts");
      const { resolveProductGroup } =
        await import("./whatsapp-product-group.ts");
      const { setWhatsAppBundleMemberOverrides } =
        await import("./whatsapp-bundle-member-overrides.ts");
      const { resolveWhatsAppSourceMediaIds } =
        await import("./product-source-media.ts");
      const { listWhatsAppLinkReviews, getWhatsAppLinkReviewSummary } =
        await import("./whatsapp-link-review-queries.ts");
      const { sameWhatsAppSender } =
        await import("./whatsapp-message-sender.ts");

      let inbox;
      await step(
        "step 1: an alt phone on a later payload teaches the LID-to-phone alias",
        async () => {
          await pool.query(`
        INSERT INTO mena_whatsapp_messages
          (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_status, sender_id, text_body, message_timestamp, created_at)
          VALUES
          ('lid-text', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-lid', 'text', 'received', 'lid:184920173645', 'حذاء رياضي أديداس مقاس 42 السعر 15000', now() - interval '20 seconds', now() - interval '20 seconds'),
          ('phone-photo', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-photo', 'image', 'received', 'phone:967777187184', NULL, now() - interval '15 seconds', now() - interval '15 seconds');
        INSERT INTO mena_whatsapp_message_media
          (id, owner_id, workspace_id, instance_name, group_id, group_jid, message_id, media_index, media_type, storage_key, storage_path, download_status)
          VALUES ('m-photo', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'phone-photo', 0, 'image', 'k/m-photo', 'p/m-photo', 'stored');
      `);
          await recordWhatsAppSenderObservation({
            workspaceId: "ws",
            ownerId: "owner",
            instanceName: "inst",
            groupId: "g1",
            fromMe: false,
            participant: "184920173645@lid",
            participantAlt: "967777187184@s.whatsapp.net",
            displayName: "مورد الأحذية",
          });
          const senders = await listWhatsAppGroupSenders({
            workspaceId: "ws",
            instanceName: "inst",
            groupId: "g1",
          });
          assert.equal(senders.length, 1);
          assert.equal(
            senders[0].messageCount,
            2,
            "phone and LID messages counted once",
          );
          const aliases = await getWhatsAppSenderAliasMap("ws", "inst", "g1");
          assert.equal(aliases.get("lid:184920173645"), "phone:967777187184");
          assert.ok(
            sameWhatsAppSender(
              "lid:184920173645",
              "phone:967777187184",
              aliases,
            ),
          );
        },
      );
      await step(
        "step 2: suggest mode persists a candidate and never writes an edge",
        async () => {
          const lidAnchor = (
            await pool.query(
              'SELECT id, workspace_id AS "workspaceId", instance_name AS "instanceName", group_id AS "groupId", remote_message_id AS "remoteMessageId", reply_to_remote_id AS "replyToRemoteId", message_timestamp AS "messageTimestamp", created_at AS "createdAt" FROM mena_whatsapp_messages WHERE id = \'phone-photo\'',
            )
          ).rows[0];
          const context = await loadAssociationContextRows(
            lidAnchor,
            10 * 60 * 1000,
          );
          const lidRow = context.find((row) => row.id === "lid-text");
          const phoneRow = context.find((row) => row.id === "phone-photo");
          assert.equal(lidRow.senderId, "phone:967777187184");
          assert.equal(phoneRow.senderId, "phone:967777187184");

          const suggestPass = await autoAcceptWhatsAppSuggestions({
            workspaceId: "ws",
            instanceName: "inst",
            groupId: "g1",
            messages: context,
            linkAutomation: "suggest",
          });
          assert.equal(
            suggestPass.acceptedCount,
            0,
            "suggest mode never writes edges",
          );
          inbox = await listWhatsAppLinkReviews({
            workspaceId: "ws",
            status: "pending",
          });
          assert.equal(
            inbox.items.length,
            1,
            "review candidate persisted on queue pass",
          );
          assert.equal(inbox.summary.pendingCount, 1);
          assert.equal(inbox.items[0].groupSubject, "Supplier Group");
          assert.equal(inbox.items[0].candidateMessage.media.length, 1);
          assert.ok(
            inbox.items[0].evidence.rule,
            "structured evidence rule persisted",
          );

          // The expandable product description must not stop at the preview limit.
          const original = inbox.items[0].sourceMessage.text;
          const fullOffer = `${original}\n${"تفاصيل المقاسات والألوان. ".repeat(25)}\nالسعر: 15000 ريال`;
          await pool.query(
            "UPDATE mena_whatsapp_messages SET text_body=$1 WHERE id='lid-text'",
            [fullOffer],
          );
          const expanded = await listWhatsAppLinkReviews({
            workspaceId: "ws",
            status: "pending",
          });
          assert.equal(expanded.items[0].sourceMessage.text, fullOffer);
          await pool.query(
            "UPDATE mena_whatsapp_messages SET text_body=$1 WHERE id='lid-text'",
            [original],
          );

          const prior = process.env.WHATSAPP_AUTO_LINK_PERCENT;
          try {
            await pool.query(
              "UPDATE mena_whatsapp_group_selections SET link_automation='auto' WHERE group_id='g1'",
            );
            process.env.WHATSAPP_AUTO_LINK_PERCENT = "0";
            const gated = await autoAcceptWhatsAppSuggestions({
              workspaceId: "ws",
              instanceName: "inst",
              groupId: "g1",
              messages: context,
            });
            assert.equal(gated.acceptedCount, 0);
            await assert.rejects(
              decideWhatsAppContentAssociation({
                workspaceId: "ws",
                decidedBy: "whatsapp-vision-match",
                firstMessageId: "lid-text",
                secondMessageId: "phone-photo",
                decision: "accepted",
              }),
              /ASSOCIATION_DECISION_CONFLICT/,
            );
          } finally {
            if (prior === undefined)
              delete process.env.WHATSAPP_AUTO_LINK_PERCENT;
            else process.env.WHATSAPP_AUTO_LINK_PERCENT = prior;
            await pool.query(
              "UPDATE mena_whatsapp_group_selections SET link_automation='suggest' WHERE group_id='g1'",
            );
          }

          // Accepting from the inbox reconciles the candidate status.
          await decideWhatsAppContentAssociation({
            workspaceId: "ws",
            decidedBy: "owner",
            firstMessageId: "lid-text",
            secondMessageId: "phone-photo",
            decision: "accepted",
          });
          inbox = await listWhatsAppLinkReviews({
            workspaceId: "ws",
            status: "pending",
          });
          assert.equal(inbox.summary.pendingCount, 0);
          assert.equal(
            (
              await listWhatsAppLinkReviews({
                workspaceId: "ws",
                status: "accepted",
              })
            ).items.length,
            1,
          );
        },
      );
      await step(
        "step 3: a human undo of a recent auto-link is counted and dismissed",
        async () => {
          await pool.query(`
        INSERT INTO mena_whatsapp_messages
          (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_status, sender_id, text_body, message_timestamp, created_at)
          VALUES
          ('lid-text-2', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-lid-2', 'text', 'received', 'lid:184920173645', 'قميص قطن أبيض', now(), now()),
          ('phone-photo-2', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-photo-2', 'image', 'received', 'phone:967777187184', NULL, now(), now());
      `);
          // A stale worker cannot accept a fresh pair after an opt-out.
          await assert.rejects(
            decideWhatsAppContentAssociation({
              workspaceId: "ws",
              decidedBy: "whatsapp-auto-association",
              firstMessageId: "lid-text-2",
              secondMessageId: "phone-photo-2",
              decision: "accepted",
            }),
            { code: "ASSOCIATION_DECISION_CONFLICT" },
          );
          await pool.query(
            "UPDATE mena_whatsapp_group_selections SET link_automation='auto' WHERE group_id='g1'",
          );
          await decideWhatsAppContentAssociation({
            workspaceId: "ws",
            decidedBy: "whatsapp-auto-association",
            firstMessageId: "lid-text-2",
            secondMessageId: "phone-photo-2",
            decision: "accepted",
          });
          const undone = await undoWhatsAppContentAssociation({
            workspaceId: "ws",
            decidedBy: "owner",
            firstMessageId: "lid-text-2",
            secondMessageId: "phone-photo-2",
          });
          assert.equal(undone.undone, true);
          assert.equal(
            (
              await pool.query(
                "SELECT decision FROM mena_whatsapp_content_associations WHERE left_message_id = 'lid-text-2'",
              )
            ).rows[0].decision,
            "dismissed",
          );
          inbox = await listWhatsAppLinkReviews({ workspaceId: "ws" });
          assert.ok(inbox.summary.recentAutoLinkUndoPercent > 0);
          assert.equal(
            inbox.summary.autoLinksUndoneWithin24h,
            1,
            "KPI counts human undo of recent auto-link",
          );
        },
      );
      await step(
        "step 4: a buyer policy blocks the auto-link even for one person",
        async () => {
          await updateWhatsAppSenderPolicy({
            workspaceId: "ws",
            ownerId: "owner",
            instanceName: "inst",
            groupId: "g1",
            senderId: "184920173645@lid",
            role: "buyer",
          });
          await pool.query(`
        INSERT INTO mena_whatsapp_messages
          (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_status, sender_id, text_body, message_timestamp, created_at)
          VALUES
          ('buyer-text', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-b1', 'text', 'received', 'lid:184920173645', 'بكم هذا؟', now(), now()),
          ('buyer-photo', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-b2', 'image', 'received', 'phone:967777187184', NULL, now(), now());
      `);
          await assert.rejects(
            decideWhatsAppContentAssociation({
              workspaceId: "ws",
              decidedBy: "whatsapp-auto-association",
              firstMessageId: "buyer-text",
              secondMessageId: "buyer-photo",
              decision: "accepted",
            }),
            (error) => error.code === "CROSS_SENDER_AUTO_LINK_FORBIDDEN",
          );
          await updateWhatsAppSenderPolicy({
            workspaceId: "ws",
            ownerId: "owner",
            instanceName: "inst",
            groupId: "g1",
            senderId: "phone:967777187184",
            role: "supplier",
            trust: "trusted",
          });
        },
      );
      await step(
        "step 5: splitting one album photo detaches its bundle and its media",
        async () => {
          await pool.query(`
        INSERT INTO mena_whatsapp_messages
          (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_status, sender_id, text_body, media_available, media_group_id, media_group_source, message_timestamp, created_at)
          VALUES
          ('album-cap', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-cap', 'text', 'received', 'phone:967777187184', 'ساعة كاسيو أصلية', false, NULL, NULL, now(), now()),
          ('album-p1', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-p1', 'image', 'received', 'phone:967777187184', NULL, true, 'alb-1', 'protocol_association', now(), now()),
          ('album-p2', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-p2', 'image', 'received', 'phone:967777187184', NULL, true, 'alb-1', 'protocol_association', now(), now()),
          ('album-p3', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-p3', 'image', 'received', 'phone:967777187184', NULL, true, 'alb-1', 'protocol_association', now(), now());
        INSERT INTO mena_whatsapp_message_media
          (id, owner_id, workspace_id, instance_name, group_id, group_jid, message_id, media_index, media_type, storage_key, storage_path, download_status)
          VALUES
          ('med-p1', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'album-p1', 0, 'image', 'k/med-p1', 'p/med-p1', 'stored'),
          ('med-p2', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'album-p2', 0, 'image', 'k/med-p2', 'p/med-p2', 'stored'),
          ('med-p3', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'album-p3', 0, 'image', 'k/med-p3', 'p/med-p3', 'stored');
      `);
          await decideWhatsAppContentAssociation({
            workspaceId: "ws",
            decidedBy: "owner",
            firstMessageId: "album-cap",
            secondMessageId: "album-p1",
            decision: "accepted",
          });
          const beforeSplit = await resolveProductGroup("ws", "album-cap");
          assert.deepEqual(beforeSplit.memberIds, [
            "album-cap",
            "album-p1",
            "album-p2",
            "album-p3",
          ]);

          const split = await setWhatsAppBundleMemberOverrides({
            workspaceId: "ws",
            decidedBy: "owner",
            bundleId: beforeSplit.bundleId,
            updates: [{ messageId: "album-p3", included: false }],
          });
          assert.deepEqual(split.detachedMessageIds, ["album-p3"]);
          const kept = await resolveProductGroup("ws", "album-p1");
          assert.deepEqual(kept.memberIds, [
            "album-cap",
            "album-p1",
            "album-p2",
          ]);
          assert.equal(kept.conflict, false);
          const detached = await resolveProductGroup("ws", "album-p3");
          assert.deepEqual(detached.memberIds, ["album-p3"]);
          assert.equal(detached.bundleId, null);

          const keptMedia = await resolveWhatsAppSourceMediaIds({
            workspaceId: "ws",
            messageIds: kept.memberIds,
          });
          const detachedMedia = await resolveWhatsAppSourceMediaIds({
            workspaceId: "ws",
            messageIds: detached.memberIds,
          });
          assert.deepEqual(keptMedia, ["med-p1", "med-p2"]);
          assert.deepEqual(detachedMedia, ["med-p3"]);

          // Re-including restores the original bundle.
          await setWhatsAppBundleMemberOverrides({
            workspaceId: "ws",
            decidedBy: "owner",
            bundleId: beforeSplit.bundleId,
            updates: [{ messageId: "album-p3", included: true }],
          });
          assert.deepEqual(
            (await resolveProductGroup("ws", "album-p3")).memberIds,
            ["album-cap", "album-p1", "album-p2", "album-p3"],
          );
        },
      );
      await step(
        "persistent cover, primary ad, scoped transfer, rollback and return",
        async () => {
          const bundleId = (await resolveProductGroup("ws", "album-cap"))
            .bundleId;
          const save = (updates, moveToBundleId) =>
            setWhatsAppBundleMemberOverrides({
              workspaceId: "ws",
              decidedBy: "merchant",
              bundleId,
              updates,
              moveToBundleId,
            });
          const choose = (n) =>
            save([
              {
                messageId: `album-p${n}`,
                included: true,
                coverMediaId: `med-p${n}`,
              },
            ]);
          const jobs = async () =>
            (
              await pool.query(
                `select id,updated_at from mena_whatsapp_product_extraction_jobs where message_id like 'album-%' order by id`,
              )
            ).rows;
          const before = await jobs();
          await Promise.all([choose(1), choose(2)]);
          await choose(2);
          await save([
            { messageId: "album-cap", included: true, primaryAd: true },
          ]);
          assert.deepEqual(
            await jobs(),
            before,
            "presentation does not schedule AI",
          );
          await assert.rejects(
            save([
              { messageId: "album-p1", included: true, coverMediaId: "med-p2" },
            ]),
            /COVER_MEDIA_INVALID/,
          );
          await assert.rejects(
            save([{ messageId: "album-p1", included: true, primaryAd: true }]),
            /PRIMARY_AD_REQUIRES_TEXT/,
          );
          await pool.query(
            `UPDATE mena_whatsapp_content_associations SET decided_by='whatsapp-vision-match' WHERE content_bundle_id=$1`,
            [bundleId],
          );
          const autoReset = await resetWhatsAppContentAssociation({
            workspaceId: "ws",
            firstMessageId: "album-cap",
            secondMessageId: "album-p1",
            onlyAutomatic: true,
            decidedBy: "whatsapp-vision-match",
          });
          assert.equal(
            autoReset.reset,
            false,
            "later analysis cannot undo a curated group",
          );
          const stored = await resolveProductGroup("ws", "album-p3");
          assert.equal(stored.primaryAdId, "album-cap");
          assert.equal(stored.coverMediaId, "med-p2");
          assert.deepEqual(
            await resolveWhatsAppSourceMediaIds({
              workspaceId: "ws",
              messageIds: stored.memberIds,
            }),
            ["med-p2", "med-p1", "med-p3"],
          );
          await pool.query(`INSERT INTO mena_whatsapp_messages
        (id,owner_id,workspace_id,instance_name,group_id,group_jid,remote_message_id,message_type,message_status,sender_id,text_body,message_timestamp)
        SELECT 'dest-'||n,'owner','ws','inst','g1','g1@g.us','dest-'||n,'text','received','phone:967777187185','ساعة أخرى '||n,now() FROM generate_series(1,2) n`);
          await decideWhatsAppContentAssociation({
            workspaceId: "ws",
            decidedBy: "owner",
            firstMessageId: "dest-1",
            secondMessageId: "dest-2",
            decision: "accepted",
          });
          const dest = (await resolveProductGroup("ws", "dest-1")).bundleId;
          const move = [{ messageId: "album-p3", included: false }];
          // Each refusal now carries the code of the rule that refused it,
          // so the editor can name the fix instead of one generic failure.
          await assert.rejects(save(move, dest), /MOVE_SENDER_MISMATCH/);
          await pool.query(
            `UPDATE mena_whatsapp_messages SET sender_id='phone:967777187184' WHERE id in ('dest-1','dest-2')`,
          );
          await assert.rejects(
            save([...move, { messageId: "album-cap", included: false }], dest),
            /MOVE_WITH_TEXT_NOT_ALLOWED/,
          );
          assert.deepEqual(
            await resolveProductGroup("ws", "album-p3"),
            stored,
            "failed transfer rolled back",
          );
          await pool.query(`INSERT INTO mena_whatsapp_content_associations (id,owner_id,workspace_id,instance_name,group_id,left_message_id,right_message_id,decision,decided_by)
        VALUES ('transfer-veto','owner','ws','inst','g1','album-p3','dest-1','rejected','owner')`);
          await assert.rejects(save(move, dest), /MOVE_BLOCKED_BY_REJECTION/);
          await pool.query(
            "DELETE FROM mena_whatsapp_content_associations WHERE id='transfer-veto'",
          );
          await save(move, dest);
          const moved = await resolveProductGroup("ws", "album-p3");
          assert.equal(moved.bundleId, dest);
          assert.deepEqual(moved.transferredIds, ["album-p3"]);
          await assert.rejects(
            undoWhatsAppContentAssociation({
              workspaceId: "ws",
              firstMessageId: "dest-1",
              secondMessageId: "dest-2",
              decidedBy: "owner",
            }),
            /ASSOCIATION_DECISION_CONFLICT/,
          );
          assert.deepEqual(moved.memberIds, ["album-p3", "dest-1", "dest-2"]);
          assert.deepEqual(await resolveProductGroup("ws", "dest-1"), moved);
          const left = await resolveProductGroup("ws", "album-cap");
          assert.deepEqual(left.memberIds, [
            "album-cap",
            "album-p1",
            "album-p2",
          ]);
          assert.equal(left.coverMediaId, "med-p2");
          assert.deepEqual(left.excludedAlbumCounts, { "alb-1": 1 });
          await assert.rejects(
            save([{ messageId: "album-p3", included: true }]),
            /INVALID_CHOICE/,
          );
          await save([{ messageId: "album-p3", included: true }], dest);
          assert.deepEqual(await resolveProductGroup("ws", "album-p3"), stored);
          assert.deepEqual(
            (await resolveProductGroup("ws", "dest-2")).memberIds,
            ["dest-1", "dest-2"],
          );
        },
      );
      await step(
        "step 6: a manual group is skipped by the workspace queue pass",
        async () => {
          await pool.query(`
        INSERT INTO mena_whatsapp_messages
          (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_status, sender_id, text_body, message_timestamp, created_at)
          VALUES
          ('man-text', 'owner', 'ws', 'inst', 'g2', 'g2@g.us', 'r-mt', 'text', 'received', 'phone:967777187184', 'حقيبة جلد', now(), now()),
          ('man-photo', 'owner', 'ws', 'inst', 'g2', 'g2@g.us', 'r-mp', 'image', 'received', 'phone:967777187184', NULL, now(), now());
      `);
          const { autoAcceptWhatsAppAssociationsForWorkspace } =
            await import("./whatsapp-association-auto-accept.ts");
          await autoAcceptWhatsAppAssociationsForWorkspace("ws", {
            skipVisionModelCalls: true,
          });
          assert.equal(
            (
              await pool.query(
                "SELECT count(*)::int AS n FROM mena_whatsapp_content_associations WHERE group_id = 'g2'",
              )
            ).rows[0].n,
            0,
          );
          assert.equal(
            (
              await pool.query(
                "SELECT count(*)::int AS n FROM mena_whatsapp_link_candidates WHERE group_id = 'g2'",
              )
            ).rows[0].n,
            0,
            "manual group persists neither edges nor candidates",
          );
        },
      );
      await step(
        "a late description replaces a pending loose-photo chain, even on replay",
        async () => {
          const { autoAcceptWhatsAppAssociationsForWorkspace: run } =
            await import("./whatsapp-association-auto-accept.ts");
          await pool.query(`
        INSERT INTO mena_whatsapp_messages
          (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_status, sender_id, media_available, message_timestamp)
          SELECT 'burst-'||n, 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'burst-r-'||n, 'image', 'received', 'phone:967777000003', true, now() - (8-n)*interval '1 second'
          FROM generate_series(1,5) n;
        INSERT INTO mena_whatsapp_message_media
          (id, owner_id, workspace_id, instance_name, group_id, group_jid, message_id, media_index, media_type, storage_key, storage_path, download_status)
          SELECT 'media-'||id, 'owner', 'ws', 'inst', 'g1', 'g1@g.us', id, 0, 'image', id, id, 'stored'
          FROM mena_whatsapp_messages WHERE id LIKE 'burst-%';
      `);
          const pending = async () =>
            (
              await pool.query(`SELECT source_message_id FROM mena_whatsapp_link_candidates
        WHERE status='pending' AND source_message_id LIKE 'burst-%'`)
            ).rows.map((row) => row.source_message_id);
          await run("ws");
          assert.deepEqual(await pending(), Array(4).fill("burst-1"));
          await pool.query(`INSERT INTO mena_whatsapp_messages
        (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_status, sender_id, text_body, message_timestamp)
        VALUES ('burst-name','owner','ws','inst','g1','g1@g.us','burst-text','text','received','phone:967777000003','زينة رمضان هلال ونجوم 4000 ريال',now())`);
          await run("ws");
          await run("ws");
          assert.deepEqual(await pending(), Array(5).fill("burst-name"));
        },
      );
      await step(
        "partial coverage blocks both engines; late mixed models reopen only machine links",
        async () => {
          process.env.WHATSAPP_VISION_GROUPING_ENABLED = "true";
          const { autoAcceptWhatsAppAssociationsForWorkspace: run } =
            await import("./whatsapp-association-auto-accept.ts");
          const pass = () => run("ws", { skipVisionModelCalls: true });
          await pool.query(`
        INSERT INTO mena_whatsapp_messages
          (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_status, sender_id, text_body, media_available, media_group_id, media_group_source, message_timestamp)
          VALUES ('v-ad','owner','ws','inst','g1','g1@g.us','r-v-ad','text','received','phone:967777000004','فرامة لحم SOKANY SK-7020 بسعر 4000 ريال',false,NULL,NULL,now()-interval '20 seconds'),
                 ('v-a','owner','ws','inst','g1','g1@g.us','r-v-a','image','received','phone:967777000004',NULL,true,'v-alb','protocol_association',now()),
                 ('v-b','owner','ws','inst','g1','g1@g.us','r-v-b','image','received','phone:967777000004',NULL,true,'v-alb','protocol_association',now());
        INSERT INTO mena_whatsapp_message_media
          (id, owner_id, workspace_id, instance_name, group_id, group_jid, message_id, media_index, media_type, storage_provider, storage_key, storage_path, download_status)
          SELECT 'media-'||id, 'owner', 'ws', 'inst', 'g1', 'g1@g.us', id, 0, 'image','supabase',id,id,'stored'
          FROM mena_whatsapp_messages WHERE id IN ('v-a','v-b');
      `);
          const read = (id, model) =>
            pool.query(
              `INSERT INTO mena_whatsapp_image_fingerprints
        (id,owner_id,workspace_id,media_id,message_id,image_sha256,prompt_version,fingerprint,provider,model)
        VALUES ($1,'owner','ws','media-'||$1,$1,$1,'whatsapp-image-fingerprint-v1',$2,'test','test')`,
              [
                id,
                {
                  brand: "SOKANY",
                  model,
                  visibleText: model,
                  category: "فرامة لحم",
                  isProduct: true,
                },
              ],
            );
          const edges = async () =>
            (
              await pool.query(
                `SELECT decided_by FROM mena_whatsapp_content_associations WHERE left_message_id='v-ad' OR right_message_id='v-ad'`,
              )
            ).rows;
          const review = async () =>
            (
              await pool.query(
                `SELECT evidence FROM mena_whatsapp_link_candidates WHERE source_message_id='v-ad' AND status='pending'`,
              )
            ).rows[0]?.evidence;
          await read("v-a", "SK-7020");
          await pass();
          assert.deepEqual(await edges(), []);
          assert.equal((await review())?.note, "incomplete_album");
          assert.equal((await review()).analyzedImages, 1);
          const accept = (decidedBy) =>
            decideWhatsAppContentAssociation({
              workspaceId: "ws",
              firstMessageId: "v-ad",
              secondMessageId: "v-a",
              decision: "accepted",
              decidedBy,
            });
          await accept("whatsapp-vision-match"); // simulate an edge from the earlier engine
          await read("v-b", "DSP-450");
          await pass();
          assert.deepEqual(await edges(), []);
          assert.equal((await review())?.note, "mixed_album");
          await accept("owner");
          await pass();
          assert.deepEqual(await edges(), [{ decided_by: "owner" }]);
        },
      );
      await step(
        "a 20-photo album exposes every thumbnail without model calls, then resumes safely",
        async () => {
          const { autoAcceptWhatsAppAssociationsForWorkspace: run } =
            await import("./whatsapp-association-auto-accept.ts");
          const pass = () => run("ws", { skipVisionModelCalls: true });
          await pool.query(`
        INSERT INTO mena_whatsapp_messages
          (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_status, sender_id, text_body, message_timestamp)
          VALUES ('large-ad','owner','ws','inst','g1','g1@g.us','r-large-ad','text','received','phone:967777000005','فرامة لحم SOKANY SK-7020 بسعر 4000 YER',now()-interval '30 seconds');
        INSERT INTO mena_whatsapp_messages
          (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_status, sender_id, media_available, media_group_id, media_group_source, message_timestamp)
          SELECT 'large-'||n,'owner','ws','inst','g1','g1@g.us','r-large-'||n,'image','received','phone:967777000005',true,'large-album','protocol_association',now() - (20-n)*interval '1 second' FROM generate_series(1,20) n;
        INSERT INTO mena_whatsapp_message_media
          (id, owner_id, workspace_id, instance_name, group_id, group_jid, message_id, media_index, media_type, storage_provider, storage_key, storage_path, download_status)
          SELECT 'media-'||id, 'owner', 'ws', 'inst', 'g1', 'g1@g.us', id, 0, 'image','supabase',id,id,'stored'
          FROM mena_whatsapp_messages WHERE media_group_id='large-album';
      `);
          await pass();
          const pending = async () =>
            (
              await listWhatsAppLinkReviews({
                workspaceId: "ws",
                status: "pending",
                limit: 100,
              })
            ).items.find(
              (item) =>
                item.sourceMessage.id === "large-ad" &&
                item.evidence.candidateMediaGroupId === "large-album",
            );
          const first = await pending();
          assert.equal(first?.candidateMessage.media.length, 20);
          assert.equal(first.evidence.expectedImages, 20);
          assert.equal(first.evidence.analyzedImages, 0);
          const { replay } =
            await import("../../scripts/whatsapp-grouping-shadow.mjs");
          const dryRun = async () => {
            const client = await pool.connect();
            try {
              return await replay(client, "ws");
            } finally {
              client.release();
            }
          };
          const initial = await dryRun();
          const key = (
            await pool.query(
              "select md5(id) as key from mena_whatsapp_link_candidates where source_message_id='large-ad' and candidate_media_group_id='large-album'",
            )
          ).rows[0].key;
          assert.equal(
            initial.find((i) => i.key === key)?.result,
            "incomplete_album",
          );
          const stamp = async () =>
            (
              await pool.query(
                "SELECT updated_at::text FROM mena_whatsapp_link_candidates WHERE source_message_id='large-ad' AND candidate_media_group_id='large-album'",
              )
            ).rows[0].updated_at;
          const previous = await stamp();
          await pass();
          assert.equal(
            await stamp(),
            previous,
            "no-op retry preserves review cursor",
          );
          await pool.query(
            `INSERT INTO mena_whatsapp_image_fingerprints
        (id,owner_id,workspace_id,media_id,message_id,image_sha256,prompt_version,fingerprint,provider,model)
        SELECT id,'owner','ws','media-'||id,id,id,'whatsapp-image-fingerprint-v1', $1,'test','test' FROM mena_whatsapp_messages WHERE media_group_id='large-album'`,
            [
              {
                brand: "SOKANY",
                model: "SK-7020",
                visibleText: "SK-7020",
                category: "فرامة لحم",
                isProduct: true,
              },
            ],
          );
          await pool.query(`INSERT INTO mena_whatsapp_messages
          (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_status, sender_id, text_body, message_timestamp)
          SELECT 'large-price','owner','ws','inst','g1','g1@g.us','r-large-price','text','received','phone:967777000005','السعر 5000 ريال',message_timestamp+interval '1 second' FROM mena_whatsapp_messages WHERE id='large-ad'`);
          await pass();
          assert.equal((await pending())?.evidence.note, "price_conflict");
          assert.equal(
            (await dryRun()).find((i) => i.key === key)?.result,
            "price_conflict",
          );
          await pool.query(
            "UPDATE mena_whatsapp_messages SET text_body='السعر 4000 ريال' WHERE id='large-price'",
          );
          await pool.query(
            "UPDATE mena_whatsapp_messages SET media_group_expected_count=21 WHERE id='large-1'",
          );
          await pass();
          assert.equal(
            (await pending())?.evidence.note,
            "incomplete_album",
            "20 cached readings cannot fill an absent 21st attachment",
          );
          assert.equal(
            (await dryRun()).find((i) => i.key === key)?.result,
            "incomplete_album",
          );
          await pool.query(
            "UPDATE mena_whatsapp_messages SET media_group_expected_count=20 WHERE id='large-1'",
          );
          await pool.query(
            "UPDATE mena_whatsapp_group_selections SET link_automation='manual' WHERE group_id='g1'",
          );
          assert.equal(
            (await dryRun()).find((i) => i.key === key)?.result,
            "protected",
          );
          await pool.query(
            "UPDATE mena_whatsapp_group_selections SET link_automation='auto' WHERE group_id='g1'",
          );
          const shadowResult = (await dryRun()).find((i) => i.key === key);
          assert.equal(shadowResult.result, "auto");
          assert.equal(shadowResult.previous, "incomplete_album");
          assert.equal(
            (await pending()).evidence.note,
            "incomplete_album",
            "replay did not touch stored state",
          );
          await pass();
          assert.equal(
            (await resolveProductGroup("ws", "large-ad")).memberIds.length,
            21,
          );
          assert.equal(await pending(), undefined);
          const accepted = (
            await pool.query(
              "SELECT evidence,auto_acceptable,status FROM mena_whatsapp_link_candidates WHERE source_message_id='large-ad' AND candidate_media_group_id='large-album'",
            )
          ).rows[0];
          assert.equal(accepted.status, "accepted");
          assert.equal(accepted.auto_acceptable, true);
          assert.equal(accepted.evidence.note, undefined);
          const { processing } = (
            await listWhatsAppLinkReviews({
              workspaceId: "ws",
              groupId: "g1",
              status: "pending",
            })
          ).summary;
          assert.ok(
            processing.analyzed >= 20 &&
              processing.analyzed <= processing.stored,
          );
          assert.ok(processing.p95Seconds >= 0);
          await pool.query(`UPDATE mena_whatsapp_messages SET created_at=now()-interval '5 minutes' WHERE media_group_id='large-album';
        UPDATE mena_whatsapp_message_media SET last_attempt_at=(SELECT created_at + interval '10 seconds' FROM mena_whatsapp_messages WHERE id=message_id) WHERE message_id LIKE 'large-%';
        UPDATE mena_whatsapp_image_fingerprints SET updated_at=(SELECT created_at + interval '100 seconds' FROM mena_whatsapp_messages WHERE id=message_id),
          fingerprint=fingerprint || CASE WHEN message_id='large-1' THEN '{"origin":"cache"}'::jsonb ELSE '{"origin":"provider","batchId":"one","batchSize":19}'::jsonb END WHERE message_id LIKE 'large-%'`);
          await pool.query(`insert into mena_whatsapp_messages
        (id,owner_id,workspace_id,instance_name,group_id,group_jid,remote_message_id,message_type,message_status,
          media_available,media_download_status,source_media_payload,created_at)
        select 'wait-'||n,'owner','ws','inst','g1','g1@g.us','wait-'||n,'imageMessage','received',true,
          case when n=1 then 'pending' else 'not_required' end,'[{}]'::jsonb,now()-interval '3 minutes'
        from generate_series(1,2) n`);
          const { processing: all, sources } =
            await getWhatsAppLinkReviewSummary("ws", undefined, true);
          assert.equal(sources.length, 1);
          assert.equal(sources[0].units, 1);
          assert.equal(sources[0].reused, 1);
          assert.match(sources[0].supplier, /^[a-f0-9]{10}$/);
          assert.deepEqual(
            (await getWhatsAppLinkReviewSummary("empty", undefined, true))
              .sources,
            [],
          );
          assert.equal(
            (await getWhatsAppLinkReviewSummary("ws", "g1")).sources,
            undefined,
          );
          assert.equal(
            all.awaitingTracking,
            1,
            "dormant media are not queued downloads",
          );
          assert.ok(all.oldestUntrackedSeconds >= 180);
          assert.ok(all.trackingP95Seconds >= 0);
          await pool.query(
            "delete from mena_whatsapp_messages where id in ('wait-1','wait-2')",
          );
          assert.equal(all.attemptP95Seconds, 10);
          assert.equal(all.afterAttemptP95Seconds, 90);
          assert.equal(all.fresh, 19);
          assert.equal(all.reused, 1);
          assert.equal(all.batches, 1);
          const empty = (
            await getWhatsAppLinkReviewSummary("empty", undefined, true)
          ).processing;
          assert.equal(empty.batches, 0);
          assert.equal(empty.attemptP95Seconds, null);
        },
      );
      await step(
        "inbox priority, cursor ties and the weak suggestion count agree",
        async () => {
          await pool.query(`UPDATE mena_whatsapp_link_candidates SET status='superseded' WHERE status='pending';
        INSERT INTO mena_whatsapp_link_candidates (id,owner_id,workspace_id,instance_name,group_id,source_message_id,candidate_message_id,candidate_group_key,reason,rule,confidence,evidence,updated_at)
          SELECT 'review-'||n,'owner','ws','inst','g1','burst-name','burst-'||n,'message:burst-'||n,'WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR','proximity',
            CASE WHEN n=1 THEN 0.3 ELSE 0.4 END,jsonb_build_object('gapMs',CASE WHEN n=4 THEN 130000 ELSE 5000 END),now()+interval '0.0001 seconds'
          FROM generate_series(1,4) n ON CONFLICT (workspace_id,instance_name,group_id,source_message_id,candidate_group_key,engine_version)
          DO UPDATE SET status='pending',confidence=excluded.confidence, rule=excluded.rule,evidence=excluded.evidence,updated_at=excluded.updated_at`);
          const seen = new Set();
          let cursor;
          for (const expected of [0.4, 0.4, 0.3]) {
            const page = await listWhatsAppLinkReviews({
              workspaceId: "ws",
              groupId: "g1",
              limit: 1,
              cursor,
            });
            assert.equal(page.summary.pendingCount, 3);
            assert.equal(page.items.length, 1);
            assert.equal(page.items[0].confidence, expected);
            seen.add(page.items[0].id);
            cursor = page.nextCursor;
          }
          assert.equal(seen.size, 3);
          assert.equal(cursor, null);
        },
      );
      await step(
        "evaluation sample hides predictions until human labels are complete",
        async () => {
          const { readFile } = await import("node:fs/promises");
          const query = await readFile(
            new URL(
              "../../../../scripts/whatsapp-grouping-evaluation.sql",
              import.meta.url,
            ),
            "utf8",
          );
          const { rows } = await pool.query(
            query.replace("NULL::text, 500", "'ws'::text, 12"),
          );
          assert.ok(rows.length > 0 && rows.length <= 24);
          assert.ok(
            rows.every(
              (row) =>
                row.estimated_precision === null &&
                row.estimated_recall === null &&
                !("predicted" in row),
            ),
          );
          const key = rows[0].sample_key;
          assert.ok(rows.every((r) => r.sample_key === key && !r.ready));
          const labeled = query
            .replace("NULL::text, 500", "'ws'::text, 12")
            .replace(
              "expected(sample_key) AS (VALUES (NULL::text))",
              `expected(sample_key) AS (VALUES ('${key}'))`,
            )
            .replace(
              "(NULL::text, NULL::boolean)",
              rows.map((r) => `('${r.case_key}',true)`).join(","),
            );
          assert.ok(
            (await pool.query(labeled)).rows.every((r) => !r.ready),
            "tiny samples are not a benchmark",
          );
          // Lower the floor only for this miniature fixture, not the report.
          const fixture = labeled.replace("n>=500", "n>=1");
          assert.ok((await pool.query(fixture)).rows.every((r) => r.ready));
          assert.ok(
            (await pool.query(fixture.replace(key, "stale"))).rows.every(
              (r) => !r.ready,
            ),
          );
          assert.ok(
            (
              await pool.query(
                fixture.replace(
                  `('${rows[0].case_key}',true)`,
                  `('${rows[0].case_key}',true),('${rows[0].case_key}',false)`,
                ),
              )
            ).rows.every((r) => !r.ready),
          );
        },
      );
      await step(
        "the transaction checks a non-endpoint sibling, reuses SHA and protects queued product posts",
        async () => {
          await pool.query(`
        UPDATE mena_whatsapp_message_media SET sha256=repeat('a',64) WHERE message_id IN ('v-b','phone-photo');
        UPDATE mena_whatsapp_image_fingerprints SET image_sha256=repeat('a',64),prompt_version='whatsapp-image-fingerprint-v1',
          fingerprint='{"category":"خيمة تخييم","isProduct":true}' WHERE message_id='v-b';
        UPDATE mena_whatsapp_messages SET text_body='فرن كهربائي بسعر 4000 ريال' WHERE id='lid-text';
        INSERT INTO mena_products(id,owner_id,workspace_id,name) VALUES('listing','owner','ws','oven');
        INSERT INTO mena_product_extraction_suggestions(id,owner_id,workspace_id,source_key,group_key,extracted_data,ai_model,status,product_id)
          VALUES('suggestion','owner','ws','s','g','{}','test','draft_created','listing');
        INSERT INTO mena_product_extraction_sources(workspace_id,suggestion_id,message_id)
          VALUES('ws','suggestion','lid-text'),('ws','suggestion','phone-photo');
      `);
          const { publicationSourceConflict, storedPhotoEvidence } =
            await import("./whatsapp-bundle-quality.ts");
          const { db } = await import("@workspace/db");
          assert.deepEqual(
            (await storedPhotoEvidence(db, "ws", ["phone-photo"])).get(
              "phone-photo",
            ),
            [{ category: "خيمة تخييم", model: null }],
          );
          assert.equal(
            await publicationSourceConflict("ws", "listing", new Date()),
            true,
          );
          assert.equal(
            await publicationSourceConflict("other", "listing", null),
            false,
          );
          await pool.query(`UPDATE mena_whatsapp_messages SET text_body='فرن كهربائي بسعر 4000 ريال' WHERE id='v-ad';
        DELETE FROM mena_whatsapp_content_associations WHERE left_message_id='v-ad' OR right_message_id='v-ad'`);
          await assert.rejects(
            decideWhatsAppContentAssociation({
              workspaceId: "ws",
              firstMessageId: "v-ad",
              secondMessageId: "v-a",
              decision: "accepted",
              decidedBy: "whatsapp-auto-association",
            }),
            { code: "ASSOCIATION_DECISION_CONFLICT" },
          );
          assert.deepEqual(
            (await resolveProductGroup("ws", "v-ad")).memberIds,
            ["v-ad"],
          );
        },
      );
      await step(
        "two wardrobe albums need independent model evidence tied to the same anchor",
        async () => {
          const { bundleConflict } =
            await import("./whatsapp-bundle-quality.ts");
          const members = ["ad", "first", "second"].map((id, i) => ({
            id,
            mediaGroupId: i ? id : null,
            textBody: i ? null : "دولاب ملابس موديل SK-7020",
            caption: null,
            createdAt: new Date(),
            messageTimestamp: null,
          }));
          const photos = new Map([
            ["first", [{ category: "دولاب", model: "SK-7020" }]],
            ["second", [{ category: "دولاب", model: null }]],
          ]);
          assert.equal(
            bundleConflict(members, photos, true),
            "separate_offers",
          );
          photos.get("second")[0].model = "SK-7020";
          assert.equal(bundleConflict(members, photos, true), null);
          photos.get("second")[0].model = "SK-7021";
          assert.equal(bundleConflict(members, photos, true), "model_conflict");
        },
      );
      await step(
        "concurrent vision reservations respect the day limit and plan refunds",
        async () => {
          const prev = process.env.AI_VISION_GROUPING_DAILY_CALLS;
          try {
            process.env.AI_VISION_GROUPING_DAILY_CALLS = "2";
            await pool.query(
              `INSERT INTO mena_workspace_subscriptions(id,workspace_id,plan_id,status) VALUES('sub','ws','growth','active') ON CONFLICT(workspace_id) DO UPDATE SET plan_id='growth',status='active'`,
            );
            const { consumeSubscriptionUsage, releaseSubscriptionUsage } =
              await import("./subscriptions.ts");
            const reserve = () =>
              consumeSubscriptionUsage("ws", "aiGenerations", {
                purpose: "vision_grouping",
              });
            const results = await Promise.all([
              reserve(),
              reserve(),
              reserve(),
              reserve(),
            ]);
            assert.equal(results.filter((r) => r.allowed).length, 2);
            await releaseSubscriptionUsage(
              "ws",
              "aiGenerations",
              results[0].periodKey,
              "vision_grouping",
            );
            assert.equal((await reserve()).allowed, false);
            const { rows } = await pool.query(
              "SELECT ai_vision_grouping FROM mena_workspace_subscription_usage WHERE workspace_id=$1 AND period_key=$2",
              ["ws", results[0].periodKey],
            );
            assert.equal(rows[0].ai_vision_grouping, 1);
          } finally {
            if (prev === undefined)
              delete process.env.AI_VISION_GROUPING_DAILY_CALLS;
            else process.env.AI_VISION_GROUPING_DAILY_CALLS = prev;
          }
        },
      );
    } finally {
      if (prevVision === undefined)
        delete process.env.WHATSAPP_VISION_GROUPING_ENABLED;
      else process.env.WHATSAPP_VISION_GROUPING_ENABLED = prevVision;
      for (const item of mocks.reverse()) item.restore();
      await pool.end();
      await admin.query(`DROP SCHEMA "${schemaName}" CASCADE`);
      await admin.end();
    }
  },
);
