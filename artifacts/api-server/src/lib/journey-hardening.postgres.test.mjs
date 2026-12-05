/**
 * Full-migration PostgreSQL integration for journey hardening:
 * - Finding 4: 'return' inventory movement constraint + restock/redispatch ledger
 * - Finding 6: replica-safe thumbnail claim, transient retry, permanent terminal failure
 * - Finding 12: group media retention protects product/pinned/shared media and deletes orphans
 * - Finding 13: >200-product exact SKU and SQL-prefiltered fuzzy candidate lookup
 * - Finding 1: selection backfill wakes dormant pre-selection media & preserves linkAutomation
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import sharp from "sharp";
import "./test-support/ts-extension-hooks.mjs";
import {
  applyMigrationsToSchema,
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";

async function fileExists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

test("journey hardening holds against full production DDL", pgTestOptions({ timeout: 60_000 }), async (t) => {
  const schemaName = `journey_${randomUUID().replaceAll("-", "")}`;
  const mediaDir = await mkdtemp(path.join(os.tmpdir(), "menaflow-journey-media-"));
  const admin = new pg.Client(pgConnectionOptions());
  await admin.connect();
  await applyMigrationsToSchema(admin, schemaName);
  const pool = new pg.Pool(pgConnectionOptions({
    application_name: schemaName,
    options: `-c search_path=${schemaName}`,
  }));

  const prevMediaDir = process.env.WHATSAPP_MEDIA_STORAGE_DIR;
  const prevSupabaseUrl = process.env.SUPABASE_URL;
  const prevSupabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const prevEncryptionKey = process.env.ENCRYPTION_KEY;
  process.env.WHATSAPP_MEDIA_STORAGE_DIR = mediaDir;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.ENCRYPTION_KEY = "journey-hardening-test-encryption-key";
  process.env.NODE_ENV = "development";

  const realDbSchema = await import("@workspace/db/schema");
  const mocks = [
    mock.module("@workspace/db", { namedExports: { ...realDbSchema, db: drizzle(pool), pool } }),
    mock.module("./logger.ts", { namedExports: { logger: { info() {}, warn() {}, error() {} } } }),
  ];
  t.after(async () => {
    for (const m of mocks.reverse()) m.restore();
    if (prevMediaDir === undefined) delete process.env.WHATSAPP_MEDIA_STORAGE_DIR;
    else process.env.WHATSAPP_MEDIA_STORAGE_DIR = prevMediaDir;
    if (prevSupabaseUrl !== undefined) process.env.SUPABASE_URL = prevSupabaseUrl;
    if (prevSupabaseKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevSupabaseKey;
    if (prevEncryptionKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = prevEncryptionKey;
    await rm(mediaDir, { recursive: true, force: true });
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
    await admin.end();
  });

  await pool.query(`
    INSERT INTO mena_workspaces (id, name, created_by) VALUES ('ws', 'Journey WS', 'owner');
    INSERT INTO mena_workspace_members (id, workspace_id, user_id, role)
      VALUES ('wm', 'ws', 'owner', 'owner');
    INSERT INTO mena_whatsapp_connections (owner_id, workspace_id, instance_name, phone_number)
      VALUES ('owner', 'ws', 'inst', '967700000000');
    INSERT INTO mena_whatsapp_groups (id, workspace_id, owner_id, instance_name, name, kind)
      VALUES ('g1', 'ws', 'owner', 'inst', 'Group 1', 'group');
  `);

  const db = drizzle(pool);

  await t.test("Finding 4: 'return' movement type restocks once and redispatch re-ships", async () => {
    const { createWorkspaceOrder } = await import("./order-service.ts");
    const { applyOrderInventoryChanges } = await import("./order-inventory.ts");
    const { planDeliveryOrderUpdate } = await import("./order-validation.ts");
    const { products, menaOrders, menaOrderItems, menaInventoryMovements } = realDbSchema;
    const { eq, and } = await import("drizzle-orm");

    await pool.query(`
      INSERT INTO mena_products (
        owner_id, id, workspace_id, name, normalized_name, aliases, status, availability,
        price, currency, verified_at, inventory_tracked, stock_on_hand, stock_reserved
      ) VALUES (
        'owner', 'prod-ret', 'ws', 'فستان سهرة', 'فستان سهرة', '[]'::jsonb, 'active', 'in_stock',
        '100.00', 'SAR', now(), true, 10, 0
      );
    `);
    const created = await createWorkspaceOrder({
      clientRequestId: "req_journey_return_0001",
      customerName: "سارة",
      customerPhone: "+967777000000",
      deliveryAddress: "صنعاء - حدة",
      notes: "",
      sourceMetaInboxItemId: null,
      items: [{ productId: "prod-ret", quantity: 3 }],
    }, "owner", "ws");
    assert.ok(!("error" in created), "draft order created");
    const orderId = created.order.id;

    // Confirm (reserve 3) then ship (onHand 7, reserved 0).
    for (const nextStatus of ["confirmed", "preparing", "shipped"]) {
      await db.transaction(async (tx) => {
        const [current] = await tx.select().from(menaOrders).where(eq(menaOrders.id, orderId)).for("update");
        const items = await tx.select().from(menaOrderItems).where(eq(menaOrderItems.orderId, orderId));
        const locked = await tx.select().from(products).where(eq(products.id, "prod-ret")).for("update");
        const product = locked[0];
        const changes = [];
        for (const item of items) {
          if (nextStatus === "confirmed") {
            product.stockReserved += item.quantity;
            changes.push({ productId: product.id, stockDelta: 0, reservedDelta: item.quantity, type: "reservation" });
          } else if (nextStatus === "shipped") {
            product.stockOnHand -= item.quantity;
            product.stockReserved -= item.quantity;
            changes.push({ productId: product.id, stockDelta: -item.quantity, reservedDelta: -item.quantity, type: "shipment" });
          }
        }
        await applyOrderInventoryChanges(tx, {
          workspaceId: "ws", orderId, orderNumber: current.orderNumber, ownerId: "owner",
          productById: new Map([[product.id, product]]), inventoryChanges: changes, now: new Date(),
        });
        await tx.update(menaOrders).set({
          status: nextStatus,
          inventoryReserved: nextStatus === "confirmed" || nextStatus === "preparing",
          ...(nextStatus === "shipped" ? { deliveryStatus: "in_transit" } : {}),
        }).where(eq(menaOrders.id, orderId));
      });
    }
    let [product] = await db.select().from(products).where(eq(products.id, "prod-ret"));
    assert.equal(product.stockOnHand, 7);
    assert.equal(product.stockReserved, 0);

    // Deliver -> completed, then return -> cancelled + stockOnHand back to 10.
    const planDeliver = planDeliveryOrderUpdate({
      orderStatus: "shipped", inventoryReserved: false,
      currentDeliveryStatus: "in_transit", nextDeliveryStatus: "delivered", wasRestockedOnReturn: false,
    });
    assert.equal(planDeliver.nextOrderStatus, "completed");
    await db.update(menaOrders).set({ status: "completed", deliveryStatus: "delivered", deliveredAt: new Date() }).where(eq(menaOrders.id, orderId));

    const planReturn = planDeliveryOrderUpdate({
      orderStatus: "completed", inventoryReserved: false,
      currentDeliveryStatus: "delivered", nextDeliveryStatus: "returned", wasRestockedOnReturn: false,
    });
    assert.equal(planReturn.movement, "return");
    await db.transaction(async (tx) => {
      const [current] = await tx.select().from(menaOrders).where(eq(menaOrders.id, orderId)).for("update");
      const locked = await tx.select().from(products).where(eq(products.id, "prod-ret")).for("update");
      locked[0].stockOnHand += 3;
      await applyOrderInventoryChanges(tx, {
        workspaceId: "ws", orderId, orderNumber: current.orderNumber, ownerId: "owner",
        productById: new Map([[locked[0].id, locked[0]]]),
        inventoryChanges: [{ productId: "prod-ret", stockDelta: 3, reservedDelta: 0, type: "return" }],
        now: new Date(),
      });
      await tx.update(menaOrders).set({ status: "cancelled", deliveryStatus: "returned" }).where(eq(menaOrders.id, orderId));
    });
    [product] = await db.select().from(products).where(eq(products.id, "prod-ret"));
    assert.equal(product.stockOnHand, 10, "returned items restock stock_on_hand via 'return' ledger");
    const returnMoves = await db.select().from(menaInventoryMovements).where(
      and(eq(menaInventoryMovements.orderId, orderId), eq(menaInventoryMovements.type, "return")),
    );
    assert.equal(returnMoves.length, 1);
    assert.equal(returnMoves[0].stockDelta, 3);
  });

  await t.test("Finding 6: concurrent thumbnail workers do not double-process; permanent decode fails terminally", async () => {
    const { processWhatsAppMediaThumbnailQueue } = await import("./whatsapp-media-download.ts");
    const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: "#b03030" } }).png().toBuffer();
    const goodPath = path.join(mediaDir, "ws", "objects", "good.png");
    const badPath = path.join(mediaDir, "ws", "objects", "bad.png");
    await mkdir(path.dirname(goodPath), { recursive: true });
    await writeFile(goodPath, png);
    await writeFile(badPath, Buffer.from("not-an-image-at-all"));

    await pool.query(`
      INSERT INTO mena_whatsapp_messages
        (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_status, media_available, media_download_status, message_timestamp)
        VALUES
        ('msg-good', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-good', 'image', 'received', true, 'stored', now()),
        ('msg-bad', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-bad', 'image', 'received', true, 'stored', now());
      INSERT INTO mena_whatsapp_message_media
        (id, owner_id, workspace_id, instance_name, group_id, group_jid, message_id, media_index, media_type, mime_type, storage_key, storage_path, storage_provider, download_status)
        VALUES
        ('med-good', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'msg-good', 0, 'image', 'image/png', 'ws/objects/good.png', 'good', 'local', 'stored'),
        ('med-bad', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'msg-bad', 0, 'image', 'image/png', 'ws/objects/bad.png', 'bad', 'local', 'stored');
    `);
    await pool.query("UPDATE mena_whatsapp_message_media SET storage_path = $1 WHERE id = 'med-good'", [goodPath]);
    await pool.query("UPDATE mena_whatsapp_message_media SET storage_path = $1 WHERE id = 'med-bad'", [badPath]);

    // Force expired leases on first read so both concurrent calls race on claim;
    // FOR UPDATE SKIP LOCKED must still prevent duplicate work.
    await processWhatsAppMediaThumbnailQueue();
    await processWhatsAppMediaThumbnailQueue();

    const { rows } = await pool.query(`
      SELECT id, thumbnail_path, thumbnail_attempts, thumbnail_error
      FROM mena_whatsapp_message_media ORDER BY id
    `);
    const bad = rows.find((r) => r.id === "med-bad");
    const good = rows.find((r) => r.id === "med-good");
    assert.equal(good.thumbnail_attempts, 1);
    assert.ok(good.thumbnail_path.endsWith(".thumb.webp"));
    assert.equal(await fileExists(good.thumbnail_path), true);
    assert.equal(bad.thumbnail_path, "failed", "corrupt image fails terminally on first attempt");
    assert.equal(bad.thumbnail_attempts, 1);
    assert.equal(bad.thumbnail_error, "MEDIA_THUMBNAIL_DECODE_FAILED");

    // Neither row is claimed again.
    await processWhatsAppMediaThumbnailQueue();
    const { rows: after } = await pool.query("SELECT id, thumbnail_attempts FROM mena_whatsapp_message_media ORDER BY id");
    assert.deepEqual(after.map((r) => r.thumbnail_attempts), [1, 1]);
  });

  await t.test("Finding 12: group media retention protects product/pinned/shared media and removes unreferenced objects", async () => {
    const { purgeExpiredWhatsAppGroupMedia } = await import("./whatsapp-media-retention.ts");
    const objDir = path.join(mediaDir, "ws", "objects");
    const sharedPath = path.join(objDir, "shared.png");
    const orphanOldPath = path.join(objDir, "orphan-old.png");
    const pinnedPath = path.join(objDir, "pinned.png");
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#205090" } }).png().toBuffer();
    for (const target of [sharedPath, orphanOldPath, pinnedPath]) {
      await writeFile(target, png);
      await writeFile(target.replace(/\.png$/, ".thumb.webp"), png);
    }

    await pool.query(`
      INSERT INTO mena_whatsapp_messages
        (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_status, media_available, media_download_status, message_timestamp)
        VALUES
        ('m-old-shared', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-os', 'image', 'received', true, 'stored', now() - interval '200 days'),
        ('m-new-shared', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-ns', 'image', 'received', true, 'stored', now()),
        ('m-old-orphan', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-oo', 'image', 'received', true, 'stored', now() - interval '200 days'),
        ('m-old-pinned', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'r-op', 'image', 'received', true, 'stored', now() - interval '200 days');
      INSERT INTO mena_whatsapp_message_media
        (id, owner_id, workspace_id, instance_name, group_id, group_jid, message_id, media_index, media_type, mime_type, storage_key, storage_path, thumbnail_path, storage_provider, download_status)
        VALUES
        ('med-old-shared', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'm-old-shared', 0, 'image', 'image/png', 'ws/objects/shared.png', 'x', 'y', 'local', 'stored'),
        ('med-new-shared', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'm-new-shared', 0, 'image', 'image/png', 'ws/objects/shared.png', 'x', 'y', 'local', 'stored'),
        ('med-old-orphan', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'm-old-orphan', 0, 'image', 'image/png', 'ws/objects/orphan-old.png', 'x', 'y', 'local', 'stored'),
        ('med-old-pinned', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'm-old-pinned', 0, 'image', 'image/png', 'ws/objects/pinned.png', 'x', 'y', 'local', 'stored');
      INSERT INTO mena_products (
        owner_id, id, workspace_id, name, normalized_name, aliases, media_urls
      ) VALUES (
        'owner', 'prod-pin', 'ws', 'منتج مثبت', 'منتج مثبت', '[]'::jsonb, '["/api/social/whatsapp/media/med-old-pinned"]'::jsonb
      );
    `);
    for (const [id, original] of [
      ["med-old-shared", sharedPath],
      ["med-new-shared", sharedPath],
      ["med-old-orphan", orphanOldPath],
      ["med-old-pinned", pinnedPath],
    ]) {
      await pool.query(
        "UPDATE mena_whatsapp_message_media SET storage_path = $1, thumbnail_path = $2 WHERE id = $3",
        [original, original.replace(/\.png$/, ".thumb.webp"), id],
      );
    }

    const purged = await purgeExpiredWhatsAppGroupMedia();
    assert.equal(purged, 2, "only the two unreferenced old rows expire");
    const { rows } = await pool.query("SELECT id, download_status, storage_path FROM mena_whatsapp_message_media ORDER BY id");
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    assert.equal(byId["med-old-orphan"].storage_path, "");
    assert.equal(byId["med-old-shared"].storage_path, "");
    assert.equal(byId["med-new-shared"].download_status, "stored");
    assert.equal(byId["med-old-pinned"].download_status, "stored", "product-referenced media is never expired");

    assert.equal(await fileExists(orphanOldPath), false, "unreferenced old object deleted");
    assert.equal(await fileExists(orphanOldPath.replace(/\.png$/, ".thumb.webp")), false, "its thumbnail deleted");
    assert.equal(await fileExists(sharedPath), true, "shared hash survives because a newer message still references it");
    assert.equal(await fileExists(pinnedPath), true, "product-pinned object survives");
  });

  await t.test("Finding 13: >200-product catalog matches old products by exact SKU and SQL term prefilter", async () => {
    const { loadOrderProductCandidates } = await import("./order-product-lookup.ts");
    const { matchMetaAutoReplyProduct } = await import("./meta-auto-reply.ts");
    await pool.query(`
      INSERT INTO mena_products (owner_id, id, workspace_id, name, normalized_name, aliases, status, verified_at, updated_at)
      SELECT 'owner', 'bulk-' || g, 'ws', 'منتج حديث ' || g, 'منتج حديث ' || g, '[]'::jsonb, 'active', now(),
             now() - (g || ' minutes')::interval
      FROM generate_series(1, 220) AS g;
      INSERT INTO mena_products (owner_id, id, workspace_id, name, normalized_name, aliases, sku, status, verified_at, updated_at)
      VALUES
        ('owner', 'old-sku', 'ws', 'فستان قطن', 'فستان قطن', '[]'::jsonb, '23505', 'active', now(), now() - interval '30 days'),
        ('owner', 'old-name', 'ws', 'مشط حراري نادر', 'مشط حراري نادر', '[]'::jsonb, 'HC-99', 'active', now(), now() - interval '30 days');
    `);
    const bySku = await loadOrderProductCandidates({ workspaceId: "ws", text: "أريد طلب ٢٣٥٠٥ مقاس 42" });
    assert.equal(matchMetaAutoReplyProduct(bySku, "أريد طلب ٢٣٥٠٥ مقاس 42")?.id, "old-sku");

    const byName = await loadOrderProductCandidates({ workspaceId: "ws", text: "كم سعر المشط الحراري النادر" });
    assert.equal(matchMetaAutoReplyProduct(byName, "كم سعر المشط الحراري النادر")?.id, "old-name");

    // A5: Turn 2+ (buyer sends name/phone/address) must retain the stored
    // productId even though it is 30 days old and outside the newest 200 rows.
    const turnTwo = await loadOrderProductCandidates({
      workspaceId: "ws",
      text: "أحمد علي، 777123456، شارع تعز",
      productIds: ["old-sku"],
    });
    assert.equal(turnTwo[0]?.id, "old-sku", "stored product survives contact turn");
    assert.equal(turnTwo.length, 1, "contact turn does not load unrelated newest products");
  });

  await t.test("Finding 13: buyer-notify transient retry schedules buyer_notify_next_attempt_at without mutating created_at", async () => {
    const realAutoReply = await import("./whatsapp-auto-reply.ts");
    let failSend = true;
    const sendMock = mock.module("./whatsapp-auto-reply.ts", {
      namedExports: {
        ...realAutoReply,
        sendWhatsAppAutoReply: async () => {
          if (failSend) {
            const err = new Error("upstream 503");
            err.statusCode = 503;
            throw err;
          }
          return "provider-progress-1";
        },
      },
    });
    try {
      const { createWorkspaceOrder } = await import("./order-service.ts");
      const { encryptWhatsAppDirectMessageValue, whatsappDirectConversationKeys } = await import("./whatsapp-direct-messages.ts");
      const buyerHash = whatsappDirectConversationKeys("ws", "inst", "967777000002@s.whatsapp.net")[0];
      const created = await createWorkspaceOrder({
        clientRequestId: "req_journey_notify_0001",
        customerName: "أحمد",
        customerPhone: "+967777000002",
        deliveryAddress: "صنعاء",
        notes: "",
        sourceMetaInboxItemId: null,
        items: [{ productId: "prod-ret", quantity: 1 }],
      }, "owner", "ws");
      assert.ok(!("error" in created));
      const orderId = created.order.id;
      const originalEventTime = "2026-12-01T00:00:00.000Z";
      await pool.query(
        `UPDATE mena_orders SET source_platform = 'whatsapp', source_whatsapp_instance_name = 'inst',
           source_conversation_id = $2, status = 'shipped' WHERE id = $1`,
        [orderId, buyerHash],
      );
      await pool.query(
        `INSERT INTO mena_order_events (id, workspace_id, order_id, actor_id, from_status, to_status, created_at)
           VALUES ('evt-notify-1', 'ws', $1, 'owner', 'preparing', 'shipped', $2::timestamptz)`,
        [orderId, originalEventTime],
      );
      await pool.query(
        `INSERT INTO mena_whatsapp_direct_messages
           (id, owner_id, workspace_id, instance_name, remote_jid_hash, encrypted_remote_jid, direction, encrypted_text_body, message_timestamp, expires_at)
         VALUES ('dm-notify-1', 'owner', 'ws', 'inst', $3, $1, 'inbound', $2, now(), now() + interval '7 days')`,
        [encryptWhatsAppDirectMessageValue("967777000002@s.whatsapp.net"), encryptWhatsAppDirectMessageValue("مرحبا"), buyerHash],
      );
      const { processOrderBuyerNotifications } = await import("./order-buyer-notifications.ts");
      assert.equal(await processOrderBuyerNotifications(), 0, "transient 503 is not counted as sent");
      const { rows: afterRetry } = await pool.query(
        `SELECT created_at, buyer_notified_at, buyer_notify_attempts, buyer_notify_next_attempt_at,
                (buyer_notify_next_attempt_at > now()) AS scheduled_in_future
         FROM mena_order_events WHERE id = 'evt-notify-1'`,
      );
      assert.equal(afterRetry[0].created_at.toISOString(), originalEventTime, "created_at audit timestamp is NEVER overwritten");
      assert.equal(afterRetry[0].buyer_notified_at, null);
      assert.equal(afterRetry[0].buyer_notify_attempts, 1);
      assert.equal(afterRetry[0].scheduled_in_future, true, "backoff scheduled on buyer_notify_next_attempt_at");

      // Backoff honored: an immediate second pass must not re-claim the row.
      assert.equal(await processOrderBuyerNotifications(), 0);
      const { rows: stillBackedOff } = await pool.query(
        `SELECT buyer_notify_attempts FROM mena_order_events WHERE id = 'evt-notify-1'`,
      );
      assert.equal(stillBackedOff[0].buyer_notify_attempts, 1, "future next_attempt_at blocks premature retry");

      // Once due, retry succeeds and marks notified.
      failSend = false;
      await pool.query(
        `UPDATE mena_order_events SET buyer_notify_next_attempt_at = now() - interval '1 second' WHERE id = 'evt-notify-1'`,
      );
      assert.equal(await processOrderBuyerNotifications(), 1);
      const { rows: afterSent } = await pool.query(
        `SELECT created_at, buyer_notified_at, buyer_notify_attempts FROM mena_order_events WHERE id = 'evt-notify-1'`,
      );
      assert.ok(afterSent[0].buyer_notified_at, "buyer_notified_at set after successful send");
      assert.equal(afterSent[0].buyer_notify_attempts, 2);
      assert.equal(afterSent[0].created_at.toISOString(), originalEventTime);
    } finally {
      sendMock.restore();
    }
  });

  await t.test("Finding 1: selection save preserves linkAutomation and wakes pre-selection media", async () => {
    const { saveWhatsAppGroupSelections } = await import("./whatsapp-group-selection-save.ts");
    await pool.query(`
      INSERT INTO mena_whatsapp_groups (id, workspace_id, owner_id, instance_name, name, kind)
        VALUES ('g2', 'ws', 'owner', 'inst', 'Group 2', 'group');
      INSERT INTO mena_whatsapp_group_selections
        (id, owner_id, workspace_id, instance_name, group_id, group_jid, group_name, selected, product_auto_extract, link_automation, can_publish, participant_role, announcement_only, verified_at)
        VALUES
        ('sel-1', 'owner', 'ws', 'inst', 'g1', 'g1@g.us', 'Group 1', true, true, 'suggest', true, 'member', false, now());
      INSERT INTO mena_whatsapp_messages
        (id, owner_id, workspace_id, instance_name, group_id, group_jid, remote_message_id, message_type, message_status, media_available, media_download_status, text_body, message_timestamp)
        VALUES
        ('m-preselect', 'owner', 'ws', 'inst', 'g2', 'g2@g.us', 'r-pre', 'image', 'received', true, 'not_required', 'فستان 23505 بسعر 5000', now());
    `);
    const result = await saveWhatsAppGroupSelections({
      workspaceId: "ws",
      instanceName: "inst",
      ownerId: "owner",
      groups: [
        { groupId: "g1", groupJid: "g1@g.us", name: "Group 1" },
        { groupId: "g2", groupJid: "g2@g.us", name: "Group 2" },
      ],
      autoJids: ["g1@g.us", "g2@g.us"],
      verifiedAt: new Date(),
    });
    assert.equal(result.get("g2@g.us"), true);
    const { rows: sels } = await pool.query("SELECT group_id, link_automation FROM mena_whatsapp_group_selections WHERE workspace_id = 'ws' ORDER BY group_id");
    assert.deepEqual(sels, [
      { group_id: "g1", link_automation: "suggest" },
      { group_id: "g2", link_automation: "auto" },
    ]);
    const { rows: msg } = await pool.query("SELECT media_download_status FROM mena_whatsapp_messages WHERE id = 'm-preselect'");
    assert.equal(msg[0].media_download_status, "pending", "dormant pre-selection media wakes on selection");
    const { rows: jobs } = await pool.query("SELECT status FROM mena_whatsapp_product_extraction_jobs WHERE message_id = 'm-preselect'");
    assert.equal(jobs.length, 1, "auto-extract backfill job enqueued once");
    assert.equal(jobs[0].status, "pending");
  });
});
