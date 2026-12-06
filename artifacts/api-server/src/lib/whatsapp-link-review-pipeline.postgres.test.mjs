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

    // 1. Historical message stored under LID; later payload carries LID + alt phone.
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
    const aliases = await getWhatsAppSenderAliasMap("ws", "inst", "g1");
    assert.equal(aliases.get("lid:184920173645"), "phone:967777187184");
    assert.ok(sameWhatsAppSender("lid:184920173645", "phone:967777187184", aliases));

    // 2. Group g1 is in `suggest` mode: nothing auto-links, candidates persist
    //    on the queue pass, and historical LID text unifies with phone photo.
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
    let inbox = await listWhatsAppLinkReviews({ workspaceId: "ws", status: "pending" });
    assert.equal(inbox.items.length, 1, "review candidate persisted on queue pass");
    assert.equal(inbox.summary.pendingCount, 1);
    assert.equal(inbox.items[0].groupSubject, "Supplier Group");
    assert.equal(inbox.items[0].candidateMessage.media.length, 1);
    assert.ok(inbox.items[0].evidence.rule, "structured evidence rule persisted");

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

    // 3. System auto-link across LID/phone spellings succeeds via alias map,
    //    and human undo within 24h records the KPI and becomes `dismissed`.
    await pool.query(`
      INSERT INTO mena_whatsapp_messages
        (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_status, sender_id, text_body, message_timestamp, created_at)
        VALUES
        ('lid-text-2', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-lid-2', 'text', 'received', 'lid:184920173645', 'قميص قطن أبيض', now(), now()),
        ('phone-photo-2', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-photo-2', 'image', 'received', 'phone:967777187184', NULL, now(), now());
    `);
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

    // 4. Buyer policy blocks system auto-link even for the same person.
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

    // 5. A7: mixed-product 3-photo album linked to one caption; unchecking the
    //    third photo splits it into its own group for extraction AND media.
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

    // 6. `manual` group is skipped entirely by the workspace queue pass.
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
  } finally {
    if (prevVision === undefined) delete process.env.WHATSAPP_VISION_GROUPING_ENABLED;
    else process.env.WHATSAPP_VISION_GROUPING_ENABLED = prevVision;
    for (const item of mocks.reverse()) item.restore();
    await pool.end();
    await admin.query(`DROP SCHEMA "${schemaName}" CASCADE`);
    await admin.end();
  }
});
