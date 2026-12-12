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

test("link-review pipeline persists aliases, candidates, photo splits and 24h undo KPI", pgTestOptions({ timeout: 30_000 }), async () => {
  const schemaName = `link_review_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Client(pgConnectionOptions());
  await admin.connect();
  await applyMigrationsToSchema(admin, schemaName);
  const pool = new pg.Pool(pgConnectionOptions({
    application_name: schemaName,
    options: `-c search_path=${schemaName}`,
  }));
  const realDbSchema = await import("@workspace/db/schema");
  const mocks = [
    mock.module("@workspace/db", { namedExports: { ...realDbSchema, db: drizzle(pool) } }),
    mock.module("./logger.ts", { namedExports: { logger: { info() {}, warn() {}, error() {} } } }),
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
      autoAcceptWhatsAppSuggestions,
    } = await import("./whatsapp-content-associations.ts");
    const { loadAssociationContextRows } = await import("./whatsapp-association-context.ts");
    const { resolveProductGroup } = await import("./whatsapp-product-group.ts");
    const { setWhatsAppBundleMemberOverrides } = await import("./whatsapp-bundle-member-overrides.ts");
    const { resolveWhatsAppSourceMediaIds } = await import("./product-source-media.ts");
    const { listWhatsAppLinkReviews } = await import("./whatsapp-link-review-queries.ts");
    const { sameWhatsAppSender } = await import("./whatsapp-message-sender.ts");

    let inbox;
    await step("step 1: an alt phone on a later payload teaches the LID-to-phone alias", async () => {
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
      const senders = await listWhatsAppGroupSenders({ workspaceId: "ws", instanceName: "inst", groupId: "g1" });
      assert.equal(senders.length, 1);
      assert.equal(senders[0].messageCount, 2, "phone and LID messages counted once");
      const aliases = await getWhatsAppSenderAliasMap("ws", "inst", "g1");
      assert.equal(aliases.get("lid:184920173645"), "phone:967777187184");
      assert.ok(sameWhatsAppSender("lid:184920173645", "phone:967777187184", aliases));
    });
    await step("step 2: suggest mode persists a candidate and never writes an edge", async () => {
      const lidAnchor = (await pool.query("SELECT id, workspace_id AS \"workspaceId\", instance_name AS \"instanceName\", group_id AS \"groupId\", remote_message_id AS \"remoteMessageId\", reply_to_remote_id AS \"replyToRemoteId\", message_timestamp AS \"messageTimestamp\", created_at AS \"createdAt\" FROM mena_whatsapp_messages WHERE id = 'phone-photo'")).rows[0];
      const context = await loadAssociationContextRows(lidAnchor, 10 * 60 * 1000);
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
      assert.equal(suggestPass.acceptedCount, 0, "suggest mode never writes edges");
      inbox = await listWhatsAppLinkReviews({ workspaceId: "ws", status: "pending" });
      assert.equal(inbox.items.length, 1, "review candidate persisted on queue pass");
      assert.equal(inbox.summary.pendingCount, 1);
      assert.equal(inbox.items[0].groupSubject, "Supplier Group");
      assert.equal(inbox.items[0].candidateMessage.media.length, 1);
      assert.ok(inbox.items[0].evidence.rule, "structured evidence rule persisted");

      // The expandable product description must not stop at the preview limit.
      const original = inbox.items[0].sourceMessage.text;
      const fullOffer = `${original}\n${"تفاصيل المقاسات والألوان. ".repeat(25)}\nالسعر: 15000 ريال`;
      await pool.query("UPDATE mena_whatsapp_messages SET text_body=$1 WHERE id='lid-text'", [fullOffer]);
      const expanded = await listWhatsAppLinkReviews({ workspaceId: "ws", status: "pending" });
      assert.equal(expanded.items[0].sourceMessage.text, fullOffer);
      await pool.query("UPDATE mena_whatsapp_messages SET text_body=$1 WHERE id='lid-text'", [original]);

      // Accepting from the inbox reconciles the candidate status.
      await decideWhatsAppContentAssociation({
        workspaceId: "ws",
        decidedBy: "owner",
        firstMessageId: "lid-text",
        secondMessageId: "phone-photo",
        decision: "accepted",
      });
      inbox = await listWhatsAppLinkReviews({ workspaceId: "ws", status: "pending" });
      assert.equal(inbox.summary.pendingCount, 0);
      assert.equal(
        (await listWhatsAppLinkReviews({ workspaceId: "ws", status: "accepted" })).items.length,
        1,
      );
    });
    await step("step 3: a human undo of a recent auto-link is counted and dismissed", async () => {
      await pool.query(`
        INSERT INTO mena_whatsapp_messages
          (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_status, sender_id, text_body, message_timestamp, created_at)
          VALUES
          ('lid-text-2', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-lid-2', 'text', 'received', 'lid:184920173645', 'قميص قطن أبيض', now(), now()),
          ('phone-photo-2', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-photo-2', 'image', 'received', 'phone:967777187184', NULL, now(), now());
      `);
      // A stale worker cannot accept a fresh pair after an opt-out.
      await assert.rejects(decideWhatsAppContentAssociation({
        workspaceId: "ws", decidedBy: "whatsapp-auto-association",
        firstMessageId: "lid-text-2", secondMessageId: "phone-photo-2", decision: "accepted",
      }), { code: "ASSOCIATION_DECISION_CONFLICT" });
      await pool.query("UPDATE mena_whatsapp_group_selections SET link_automation='auto' WHERE group_id='g1'");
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
        (await pool.query("SELECT decision FROM mena_whatsapp_content_associations WHERE left_message_id = 'lid-text-2'")).rows[0].decision,
        "dismissed",
      );
      inbox = await listWhatsAppLinkReviews({ workspaceId: "ws" });
      assert.equal(inbox.summary.autoLinksUndoneWithin24h, 1, "KPI counts human undo of recent auto-link");
    });
    await step("step 4: a buyer policy blocks the auto-link even for one person", async () => {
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
    });
    await step("step 5: splitting one album photo detaches its bundle and its media", async () => {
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
      assert.deepEqual(beforeSplit.memberIds, ["album-cap", "album-p1", "album-p2", "album-p3"]);

      const split = await setWhatsAppBundleMemberOverrides({
        workspaceId: "ws",
        decidedBy: "owner",
        bundleId: beforeSplit.bundleId,
        updates: [{ messageId: "album-p3", included: false }],
      });
      assert.deepEqual(split.detachedMessageIds, ["album-p3"]);
      const kept = await resolveProductGroup("ws", "album-p1");
      assert.deepEqual(kept.memberIds, ["album-cap", "album-p1", "album-p2"]);
      assert.equal(kept.conflict, false);
      const detached = await resolveProductGroup("ws", "album-p3");
      assert.deepEqual(detached.memberIds, ["album-p3"]);
      assert.equal(detached.bundleId, null);

      const keptMedia = await resolveWhatsAppSourceMediaIds({ workspaceId: "ws", messageIds: kept.memberIds });
      const detachedMedia = await resolveWhatsAppSourceMediaIds({ workspaceId: "ws", messageIds: detached.memberIds });
      assert.deepEqual(keptMedia, ["med-p1", "med-p2"]);
      assert.deepEqual(detachedMedia, ["med-p3"]);

      // Re-including restores the original bundle.
      await setWhatsAppBundleMemberOverrides({
        workspaceId: "ws",
        decidedBy: "owner",
        bundleId: beforeSplit.bundleId,
        updates: [{ messageId: "album-p3", included: true }],
      });
      assert.deepEqual((await resolveProductGroup("ws", "album-p3")).memberIds, ["album-cap", "album-p1", "album-p2", "album-p3"]);
    });
    await step("step 6: a manual group is skipped by the workspace queue pass", async () => {
      await pool.query(`
        INSERT INTO mena_whatsapp_messages
          (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_status, sender_id, text_body, message_timestamp, created_at)
          VALUES
          ('man-text', 'owner', 'ws', 'inst', 'g2', 'g2@g.us', 'r-mt', 'text', 'received', 'phone:967777187184', 'حقيبة جلد', now(), now()),
          ('man-photo', 'owner', 'ws', 'inst', 'g2', 'g2@g.us', 'r-mp', 'image', 'received', 'phone:967777187184', NULL, now(), now());
      `);
      const { autoAcceptWhatsAppAssociationsForWorkspace } = await import("./whatsapp-association-auto-accept.ts");
      await autoAcceptWhatsAppAssociationsForWorkspace("ws", { skipVisionModelCalls: true });
      assert.equal(
        (await pool.query("SELECT count(*)::int AS n FROM mena_whatsapp_content_associations WHERE group_id = 'g2'")).rows[0].n,
        0,
      );
      assert.equal(
        (await pool.query("SELECT count(*)::int AS n FROM mena_whatsapp_link_candidates WHERE group_id = 'g2'")).rows[0].n,
        0,
        "manual group persists neither edges nor candidates",
      );
    });
    await step("a late description replaces a pending loose-photo chain, even on replay", async () => {
      const { autoAcceptWhatsAppAssociationsForWorkspace: run } = await import("./whatsapp-association-auto-accept.ts");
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
      const pending = async () => (await pool.query(`SELECT source_message_id FROM mena_whatsapp_link_candidates
        WHERE status='pending' AND source_message_id LIKE 'burst-%'`)).rows.map((row) => row.source_message_id);
      await run("ws");
      assert.deepEqual(await pending(), Array(4).fill("burst-1"));
      await pool.query(`INSERT INTO mena_whatsapp_messages
        (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_status, sender_id, text_body, message_timestamp)
        VALUES ('burst-name','owner','ws','inst','g1','g1@g.us','burst-text','text','received','phone:967777000003','زينة رمضان هلال ونجوم 4000 ريال',now())`);
      await run("ws");
      await run("ws");
      assert.deepEqual(await pending(), Array(5).fill("burst-name"));
    });
    await step("partial coverage blocks both engines; late mixed models reopen only machine links", async () => {
      process.env.WHATSAPP_VISION_GROUPING_ENABLED = "true";
      const { autoAcceptWhatsAppAssociationsForWorkspace: run } = await import("./whatsapp-association-auto-accept.ts");
      const pass = () => run('ws', {skipVisionModelCalls:true});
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
      const read = (id,model) => pool.query(`INSERT INTO mena_whatsapp_image_fingerprints
        (id,owner_id,workspace_id,media_id,message_id,image_sha256,prompt_version,fingerprint,provider,model)
        VALUES ($1,'owner','ws','media-'||$1,$1,$1,'test',$2,'test','test')`,[id,{brand:'SOKANY',model,visibleText:model,category:'فرامة لحم',isProduct:true}]);
      const edges = async () => (await pool.query(`SELECT decided_by FROM mena_whatsapp_content_associations WHERE left_message_id='v-ad' OR right_message_id='v-ad'`)).rows;
      const review = async () => (await pool.query(`SELECT evidence FROM mena_whatsapp_link_candidates WHERE source_message_id='v-ad' AND status='pending'`)).rows[0]?.evidence;
      await read('v-a','SK-7020');
      await pass();
      assert.deepEqual(await edges(),[]);
      assert.equal((await review())?.note,'incomplete_album');
      assert.equal((await review()).analyzedImages,1);
      const accept = decidedBy => decideWhatsAppContentAssociation({workspaceId:'ws',firstMessageId:'v-ad',secondMessageId:'v-a',decision:'accepted',decidedBy});
      await accept('whatsapp-vision-match'); // simulate an edge from the earlier engine
      await read('v-b','DSP-450');
      await pass();
      assert.deepEqual(await edges(),[]);
      assert.equal((await review())?.note,'mixed_album');
      await accept('owner');
      await pass();
      assert.deepEqual(await edges(),[{decided_by:'owner'}]);
    });
    await step("a 20-photo album exposes every thumbnail without model calls, then resumes safely", async () => {
      const { autoAcceptWhatsAppAssociationsForWorkspace: run } = await import("./whatsapp-association-auto-accept.ts");
      const pass = () => run('ws', {skipVisionModelCalls:true});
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
      const pending = async () => (await listWhatsAppLinkReviews({workspaceId:'ws', status:'pending',limit:100})).items.find(item=>item.sourceMessage.id==='large-ad' && item.evidence.candidateMediaGroupId==='large-album');
      const first = await pending();
      assert.equal(first?.candidateMessage.media.length,20);
      assert.equal(first.evidence.expectedImages,20);
      assert.equal(first.evidence.analyzedImages,0);
      await pool.query(`INSERT INTO mena_whatsapp_image_fingerprints
        (id,owner_id,workspace_id,media_id,message_id,image_sha256,prompt_version,fingerprint,provider,model)
        SELECT id,'owner','ws','media-'||id,id,id,'test', $1,'test','test' FROM mena_whatsapp_messages WHERE media_group_id='large-album'`,
        [{brand:'SOKANY',model:'SK-7020',visibleText:'SK-7020',category:'فرامة لحم',isProduct:true}]);
      await pool.query(`INSERT INTO mena_whatsapp_messages
          (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_status, sender_id, text_body, message_timestamp)
          SELECT 'large-price','owner','ws','inst','g1','g1@g.us','r-large-price','text','received','phone:967777000005','السعر 5000 ريال',message_timestamp+interval '1 second' FROM mena_whatsapp_messages WHERE id='large-ad'`);
      await pass();
      assert.equal((await pending())?.evidence.note,'price_conflict');
      await pool.query("UPDATE mena_whatsapp_messages SET text_body='السعر 4000 ريال' WHERE id='large-price'");
      await pass();
      assert.equal((await resolveProductGroup('ws','large-ad')).memberIds.length,21);
      assert.equal(await pending(),undefined);
    });
  } finally {
    if (prevVision === undefined) delete process.env.WHATSAPP_VISION_GROUPING_ENABLED;
    else process.env.WHATSAPP_VISION_GROUPING_ENABLED = prevVision;
    for (const item of mocks.reverse()) item.restore();
    await pool.end();
    await admin.query(`DROP SCHEMA "${schemaName}" CASCADE`);
    await admin.end();
  }
});
