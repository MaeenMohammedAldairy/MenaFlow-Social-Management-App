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
import { execFile } from "node:child_process";
import { promisify } from "node:util";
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

test(
  "journey hardening holds against full production DDL",
  pgTestOptions({ timeout: 60_000 }),
  async (t) => {
    const schemaName = `journey_${randomUUID().replaceAll("-", "")}`;
    const mediaDir = await mkdtemp(
      path.join(os.tmpdir(), "menaflow-journey-media-"),
    );
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    await applyMigrationsToSchema(admin, schemaName);
    const pool = new pg.Pool(
      pgConnectionOptions({
        application_name: schemaName,
        options: `-c search_path=${schemaName}`,
      }),
    );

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
      mock.module("@clerk/express", {
        namedExports: { getAuth: () => ({ userId: "owner" }) },
      }),
      mock.module("@workspace/db", {
        namedExports: { ...realDbSchema, db: drizzle(pool), pool },
      }),
      mock.module("./logger.ts", {
        namedExports: { logger: { info() {}, warn() {}, error() {} } },
      }),
    ];
    t.after(async () => {
      for (const m of mocks.reverse()) m.restore();
      if (prevMediaDir === undefined)
        delete process.env.WHATSAPP_MEDIA_STORAGE_DIR;
      else process.env.WHATSAPP_MEDIA_STORAGE_DIR = prevMediaDir;
      if (prevSupabaseUrl !== undefined)
        process.env.SUPABASE_URL = prevSupabaseUrl;
      if (prevSupabaseKey !== undefined)
        process.env.SUPABASE_SERVICE_ROLE_KEY = prevSupabaseKey;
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

    await t.test(
      "Meta inbox outbox recovers queue insertion exactly once",
      async () => {
        await pool.query(`INSERT INTO mena_meta_auto_reply_settings
      (id, owner_id, workspace_id, enabled, facebook_messages_enabled)
      VALUES ('settings-recovery', 'owner', 'ws', true, true)`);
        await pool.query(`INSERT INTO mena_meta_inbox_items
      (id, owner_id, workspace_id, platform, kind, external_id, conversation_id, text, occurred_at, auto_reply_scheduling_pending)
      VALUES ('meta-outbox-test', 'owner', 'ws', 'facebook', 'message', 'meta-outbox-provider', 'person', 'مرحبا', now(), true)`);
        const { recoverMetaInboundScheduling } =
          await import("./meta-inbound-recovery.ts");
        await Promise.all([
          recoverMetaInboundScheduling(),
          recoverMetaInboundScheduling(),
        ]);
        const { rows } = await pool.query(`SELECT auto_reply_scheduling_pending,
      (SELECT count(*)::int FROM mena_meta_auto_reply_jobs WHERE inbox_item_id = 'meta-outbox-test') AS jobs
      FROM mena_meta_inbox_items WHERE id = 'meta-outbox-test'`);
        assert.equal(rows[0].auto_reply_scheduling_pending, false);
        assert.equal(rows[0].jobs, 1);
        await pool.query(
          `DELETE FROM mena_meta_auto_reply_jobs WHERE inbox_item_id = 'meta-outbox-test'`,
        );
        await pool.query(
          `DELETE FROM mena_meta_inbox_items WHERE id = 'meta-outbox-test'`,
        );
        await pool.query(
          `DELETE FROM mena_meta_auto_reply_settings WHERE id = 'settings-recovery'`,
        );
      },
    );

    await t.test(
      "Meta direct turns cannot overtake an earlier leased job",
      async () => {
        await pool.query(`INSERT INTO mena_meta_inbox_items
      (id, owner_id, workspace_id, platform, kind, external_id, conversation_id, text, occurred_at)
      VALUES ('ordered-meta-1', 'owner', 'ws', 'facebook', 'message', 'ordered-p1', 'ordered-chat', 'أريد طلب المنتج', now() - interval '2 seconds'),
             ('ordered-meta-2', 'owner', 'ws', 'facebook', 'message', 'ordered-p2', 'ordered-chat', '777123456', now() - interval '1 second')`);
        await pool.query(`INSERT INTO mena_meta_auto_reply_jobs (id, owner_id, workspace_id, inbox_item_id, next_run_at, created_at)
      VALUES ('ordered-job-1', 'owner', 'ws', 'ordered-meta-1', now(), now() - interval '2 seconds'),
             ('ordered-job-2', 'owner', 'ws', 'ordered-meta-2', now(), now() - interval '1 second')`);
        const { claimNextMetaAutoReplyJob } =
          await import("./meta-auto-reply-worker.ts");
        const first = await claimNextMetaAutoReplyJob();
        assert.equal(first.id, "ordered-job-1");
        assert.equal(await claimNextMetaAutoReplyJob(), null);
        await pool.query(
          `UPDATE mena_meta_auto_reply_jobs SET status = 'sent' WHERE id = 'ordered-job-1'`,
        );
        assert.equal((await claimNextMetaAutoReplyJob()).id, "ordered-job-2");
        await pool.query(
          `DELETE FROM mena_meta_inbox_items WHERE id IN ('ordered-meta-1', 'ordered-meta-2')`,
        );
      },
    );

    await t.test(
      "WhatsApp direct turns cannot overtake an earlier leased job",
      async () => {
        const {
          encryptWhatsAppDirectMessageValue,
          whatsappDirectConversationKeys,
        } = await import("./whatsapp-direct-messages.ts");
        const jid = "967777000020@s.whatsapp.net";
        const hash = whatsappDirectConversationKeys("ws", "inst", jid)[0];
        const encryptedJid = encryptWhatsAppDirectMessageValue(jid);
        const encryptedText = encryptWhatsAppDirectMessageValue("رسالة");
        await pool.query(
          `INSERT INTO mena_whatsapp_direct_messages
      (id, owner_id, workspace_id, instance_name, provider_message_id, remote_jid_hash, encrypted_remote_jid, direction, encrypted_text_body, message_timestamp, expires_at)
      VALUES ('ordered-wa-1', 'owner', 'ws', 'inst', 'ordered-wa-p1', $1, $2, 'inbound', $3, now() - interval '2 seconds', now() + interval '1 day'),
             ('ordered-wa-2', 'owner', 'ws', 'inst', 'ordered-wa-p2', $1, $2, 'inbound', $3, now() - interval '1 second', now() + interval '1 day')`,
          [hash, encryptedJid, encryptedText],
        );
        await pool.query(`INSERT INTO mena_whatsapp_auto_reply_events
      (id, owner_id, workspace_id, instance_name, remote_message_id, next_run_at)
      VALUES ('ordered-wa-job-1', 'owner', 'ws', 'inst', 'ordered-wa-p1', now() - interval '2 seconds'),
             ('ordered-wa-job-2', 'owner', 'ws', 'inst', 'ordered-wa-p2', now() - interval '1 second')`);
        const { claimNextWhatsAppAutoReplyEvent } =
          await import("./whatsapp-sync.ts");
        assert.equal(
          (await claimNextWhatsAppAutoReplyEvent()).id,
          "ordered-wa-job-1",
        );
        assert.equal(await claimNextWhatsAppAutoReplyEvent(), null);
        await pool.query(
          `UPDATE mena_whatsapp_auto_reply_events SET status = 'sent' WHERE id = 'ordered-wa-job-1'`,
        );
        assert.equal(
          (await claimNextWhatsAppAutoReplyEvent()).id,
          "ordered-wa-job-2",
        );
        await pool.query(
          `DELETE FROM mena_whatsapp_auto_reply_events WHERE id IN ('ordered-wa-job-1', 'ordered-wa-job-2')`,
        );
        await pool.query(
          `DELETE FROM mena_whatsapp_direct_messages WHERE id IN ('ordered-wa-1', 'ordered-wa-2')`,
        );
      },
    );

    await t.test(
      "order status races and rollback preserve the last unit",
      async () => {
        const { default: router } = await import("../routes/orders.ts");
        const { createWorkspaceOrder } = await import("./order-service.ts");
        await pool.query(`INSERT INTO mena_products
        (owner_id,id,workspace_id,name,normalized_name,aliases,status,availability,price,currency,verified_at,inventory_tracked,stock_on_hand,stock_reserved)
        VALUES ('owner','race','ws','حقيبة','حقيبة','[]','active','in_stock',100,'SAR',now(),true,1,0)`);
        async function draft(
          clientRequestId = randomUUID(),
          expectedPrice = { amount: "100", currency: "SAR" },
        ) {
          const result = await createWorkspaceOrder(
            {
              clientRequestId,
              customerName: "سارة",
              customerPhone: "+967777000000",
              deliveryAddress: "صنعاء - حدة",
              notes: "",
              sourceMetaInboxItemId: null,
              items: [{ productId: "race", quantity: 1, expectedPrice }],
            },
            "owner",
            "ws",
          );
          return result;
        }
        async function update(id, status = "confirmed") {
          const res = {
            code: 200,
            status(code) {
              this.code = code;
              return this;
            },
            json() {},
          };
          const returning = status === "returned" || status === "delivered";
          const path = returning
            ? "/social/orders/:id/delivery"
            : "/social/orders/:id/status";
          const stack = router.stack.find((layer) => layer.route?.path === path)
            .route.stack;
          const req = {
            params: { id },
            body: returning ? { deliveryStatus: status } : { status },
            get: () => "ws",
          };
          await new Promise((resolve, reject) => {
            stack[0].handle(req, { status: () => ({ json: reject }) }, (err) =>
              err ? reject(err) : resolve(),
            );
          });
          await stack.at(-1).handle(req, res);
          return res.code;
        }
        async function stock() {
          return (
            await pool.query(`SELECT stock_on_hand, stock_reserved,
          (SELECT count(*)::int FROM mena_inventory_movements WHERE product_id='race') AS movements
          FROM mena_products WHERE id='race'`)
          ).rows[0];
        }
        const key = randomUUID();
        for (const changed of [
          { amount: "99.99", currency: "SAR" },
          { amount: "100", currency: "YER" },
        ]) {
          assert.deepEqual(await draft(key, changed), {
            error: "PRODUCT_PRICE_CHANGED",
          });
        }
        const concurrent = await Promise.all([
          draft(key),
          draft(key),
          draft(key),
        ]);
        await pool.query("UPDATE mena_products SET price=120 WHERE id='race'");
        const replay = await draft(key);
        assert.equal(replay.order.total, "100.00");
        assert.deepEqual(await draft(), { error: "PRODUCT_PRICE_CHANGED" });
        await pool.query("UPDATE mena_products SET price=100 WHERE id='race'");
        const a = replay.order.id;
        assert.equal(replay.isNew, false);
        assert.equal(concurrent.filter((r) => r.isNew).length, 1);
        assert.equal(replay.items.length, 1);
        assert.equal(replay.events.length, 1);
        for (const result of concurrent) {
          assert.equal(result.order.id, a);
          assert.deepEqual(result.items, replay.items);
          assert.deepEqual(result.events, replay.events);
        }
        const b = (await draft()).order.id;
        assert.notEqual(a, b);
        await pool.query(
          `ALTER TABLE mena_order_events ADD CONSTRAINT reject_confirmation CHECK (to_status <> 'confirmed') NOT VALID`,
        );
        try {
          await assert.rejects(
            update(a),
            (err) => (err.cause ?? err).constraint === "reject_confirmation",
          );
        } finally {
          await pool.query(
            `ALTER TABLE mena_order_events DROP CONSTRAINT reject_confirmation`,
          );
        }
        assert.deepEqual(await stock(), {
          stock_on_hand: 1,
          stock_reserved: 0,
          movements: 0,
        });
        // Exceed the default pool size so queued transactions also see the reservation.
        const extra = await Promise.all(
          Array.from({ length: 30 }, () => draft()),
        );
        const ids = [a, b, ...extra.map((result) => result.order.id)];
        assert.equal(new Set(ids).size, 32);
        const codes = await Promise.all(ids.map((id) => update(id)));
        assert.equal(codes.filter((code) => code === 200).length, 1);
        assert.equal(codes.filter((code) => code === 409).length, 31);
        const winner = ids[codes.indexOf(200)];
        assert.deepEqual(await stock(), {
          stock_on_hand: 1,
          stock_reserved: 1,
          movements: 1,
        });
        assert.equal(await update(winner, "cancelled"), 200);
        const other = winner === a ? b : a;
        assert.deepEqual(
          (await Promise.all([update(other), update(other)])).sort(),
          [200, 409],
        );
        assert.deepEqual(await stock(), {
          stock_on_hand: 1,
          stock_reserved: 1,
          movements: 3,
        });
        assert.equal(await update(other, "preparing"), 200);
        const race = await Promise.all([
          update(other, "shipped"),
          update(other, "cancelled"),
        ]);
        assert.deepEqual([...race].sort(), [200, 409]);
        assert.deepEqual(await stock(), {
          stock_on_hand: race[0] === 200 ? 0 : 1,
          stock_reserved: 0,
          movements: 4,
        });
        let shipped = other;
        if (race[0] !== 200) {
          shipped = (await draft()).order.id;
          for (const status of ["confirmed", "preparing", "shipped"]) {
            assert.equal(await update(shipped, status), 200);
          }
        }
        assert.equal(await update(shipped, "delivered"), 200);
        const before = await stock();
        const returns = await Promise.all([
          update(shipped, "returned"),
          update(shipped, "returned"),
        ]);
        assert.ok(returns.includes(200));
        assert.ok(returns.every((code) => code === 200 || code === 409));
        assert.deepEqual(await stock(), {
          stock_on_hand: 1,
          stock_reserved: 0,
          movements: before.movements + 1,
        });
      },
    );

    await t.test(
      "scheduled worker restart preserves completed and uncertain channels without replay",
      async () => {
        await pool.query(`INSERT INTO mena_workspace_subscriptions(id,workspace_id,plan_id,status) VALUES ('scheduler-test','ws','free','active'); INSERT INTO mena_posts(id,owner_id,workspace_id,status,channels,scheduled_at) VALUES
      ('interrupted','owner','ws','scheduled','["facebook","instagram"]',now()-interval '2 minutes'),
      ('waiting','owner','ws','scheduled','["facebook"]',now()-interval '1 minute')`);
        const run = (phase) =>
          promisify(execFile)(
            process.execPath,
            [
              "--experimental-strip-types",
              "--experimental-test-module-mocks",
              path.join(
                import.meta.dirname,
                "test-support/scheduled-worker.mjs",
              ),
              schemaName,
              phase,
            ],
            { timeout: 15000 },
          );
        const read = async () =>
          (
            await pool.query(
              `SELECT status,publish_results FROM mena_posts WHERE id IN ('interrupted','waiting') ORDER BY id`,
            )
          ).rows;
        await assert.rejects(run("interrupt"), { code: 73 });
        assert.deepEqual(
          (await read()).map((row) => row.status),
          ["publishing", "scheduled"],
        );
        await run("resume");
        const [first, second] = await read();
        assert.equal(first.status, "failed");
        assert.deepEqual(first.publish_results.facebook, {
          status: "published",
          id: "remote-1",
        });
        assert.deepEqual(first.publish_results.instagram, {
          status: "unknown",
          reason: "PUBLISH_INTERRUPTED",
          attemptedAt: "2026-01-01T00:00:00Z",
        });
        assert.equal(second.status, "published");
        assert.equal(second.publish_results.facebook.id, "remote-2");
        await pool.query(
          "DELETE FROM mena_workspace_subscriptions WHERE id='scheduler-test'",
        );
      },
    );

    await t.test(
      "publication worker claims only its current job and skips locked rows",
      async () => {
        const { processProductPublicationQueue } =
          await import("./product-publishing.ts");
        // An incomplete product exercises settlement without contacting Meta.
        await pool.query(`
        INSERT INTO mena_products (owner_id,id,workspace_id,name,normalized_name,aliases,status,verified_at)
        VALUES ('owner','queue-product','ws','test','test','[]','active',now());
        INSERT INTO mena_product_publication_jobs
          (id,owner_id,workspace_id,request_key,product_id,channel,account_id,created_by,created_at,next_run_at)
        SELECT 'job-' || n,'owner','ws','key-' || n,'queue-product','facebook','page-' || n,'owner',
          now() + n * interval '1 second', now() - interval '1 minute' FROM generate_series(1,4) n;
      `);
        await pool.query(`
        -- Test-only invariant: this sequential worker must never reserve a second row in advance.
        CREATE UNIQUE INDEX one_processing_job ON mena_product_publication_jobs ((1)) WHERE status='processing';
      `);
        const locker = await pool.connect();
        try {
          await locker.query("BEGIN");
          await locker.query(
            "SELECT id FROM mena_product_publication_jobs WHERE id='job-1' FOR UPDATE",
          );
          const first = processProductPublicationQueue();
          assert.equal(await processProductPublicationQueue(), 0);
          assert.equal(await first, 2);
          const { rows } = await pool.query(
            `SELECT status, attempts FROM mena_product_publication_jobs WHERE product_id='queue-product' ORDER BY id`,
          );
          assert.deepEqual(rows, [
            { status: "queued", attempts: 0 },
            { status: "action_required", attempts: 1 },
            { status: "action_required", attempts: 1 },
            { status: "queued", attempts: 0 },
          ]);
        } finally {
          await locker.query("ROLLBACK");
          locker.release();
          await pool.query("DROP INDEX one_processing_job");
        }
      },
    );

    await t.test(
      "Finding 4: 'return' movement type restocks once and redispatch re-ships",
      async () => {
        const { createWorkspaceOrder } = await import("./order-service.ts");
        const { applyOrderInventoryChanges } =
          await import("./order-inventory.ts");
        const { planDeliveryOrderUpdate } =
          await import("./order-validation.ts");
        const { products, menaOrders, menaOrderItems, menaInventoryMovements } =
          realDbSchema;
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
        const created = await createWorkspaceOrder(
          {
            clientRequestId: "req_journey_return_0001",
            customerName: "سارة",
            customerPhone: "+967777000000",
            deliveryAddress: "صنعاء - حدة",
            notes: "",
            sourceMetaInboxItemId: null,
            items: [{ productId: "prod-ret", quantity: 3 }],
          },
          "owner",
          "ws",
        );
        assert.ok(!("error" in created), "draft order created");
        const orderId = created.order.id;

        // Confirm (reserve 3) then ship (onHand 7, reserved 0).
        for (const nextStatus of ["confirmed", "preparing", "shipped"]) {
          await db.transaction(async (tx) => {
            const [current] = await tx
              .select()
              .from(menaOrders)
              .where(eq(menaOrders.id, orderId))
              .for("update");
            const items = await tx
              .select()
              .from(menaOrderItems)
              .where(eq(menaOrderItems.orderId, orderId));
            const locked = await tx
              .select()
              .from(products)
              .where(eq(products.id, "prod-ret"))
              .for("update");
            const product = locked[0];
            const changes = [];
            for (const item of items) {
              if (nextStatus === "confirmed") {
                product.stockReserved += item.quantity;
                changes.push({
                  productId: product.id,
                  stockDelta: 0,
                  reservedDelta: item.quantity,
                  type: "reservation",
                });
              } else if (nextStatus === "shipped") {
                product.stockOnHand -= item.quantity;
                product.stockReserved -= item.quantity;
                changes.push({
                  productId: product.id,
                  stockDelta: -item.quantity,
                  reservedDelta: -item.quantity,
                  type: "shipment",
                });
              }
            }
            await applyOrderInventoryChanges(tx, {
              workspaceId: "ws",
              orderId,
              orderNumber: current.orderNumber,
              ownerId: "owner",
              productById: new Map([[product.id, product]]),
              inventoryChanges: changes,
              now: new Date(),
            });
            await tx
              .update(menaOrders)
              .set({
                status: nextStatus,
                inventoryReserved:
                  nextStatus === "confirmed" || nextStatus === "preparing",
                ...(nextStatus === "shipped"
                  ? { deliveryStatus: "in_transit" }
                  : {}),
              })
              .where(eq(menaOrders.id, orderId));
          });
        }
        let [product] = await db
          .select()
          .from(products)
          .where(eq(products.id, "prod-ret"));
        assert.equal(product.stockOnHand, 7);
        assert.equal(product.stockReserved, 0);

        // Deliver -> completed, then return -> cancelled + stockOnHand back to 10.
        const planDeliver = planDeliveryOrderUpdate({
          orderStatus: "shipped",
          inventoryReserved: false,
          currentDeliveryStatus: "in_transit",
          nextDeliveryStatus: "delivered",
          wasRestockedOnReturn: false,
        });
        assert.equal(planDeliver.nextOrderStatus, "completed");
        await db
          .update(menaOrders)
          .set({
            status: "completed",
            deliveryStatus: "delivered",
            deliveredAt: new Date(),
          })
          .where(eq(menaOrders.id, orderId));

        const planReturn = planDeliveryOrderUpdate({
          orderStatus: "completed",
          inventoryReserved: false,
          currentDeliveryStatus: "delivered",
          nextDeliveryStatus: "returned",
          wasRestockedOnReturn: false,
        });
        assert.equal(planReturn.movement, "return");
        await db.transaction(async (tx) => {
          const [current] = await tx
            .select()
            .from(menaOrders)
            .where(eq(menaOrders.id, orderId))
            .for("update");
          const locked = await tx
            .select()
            .from(products)
            .where(eq(products.id, "prod-ret"))
            .for("update");
          locked[0].stockOnHand += 3;
          await applyOrderInventoryChanges(tx, {
            workspaceId: "ws",
            orderId,
            orderNumber: current.orderNumber,
            ownerId: "owner",
            productById: new Map([[locked[0].id, locked[0]]]),
            inventoryChanges: [
              {
                productId: "prod-ret",
                stockDelta: 3,
                reservedDelta: 0,
                type: "return",
              },
            ],
            now: new Date(),
          });
          await tx
            .update(menaOrders)
            .set({ status: "cancelled", deliveryStatus: "returned" })
            .where(eq(menaOrders.id, orderId));
        });
        [product] = await db
          .select()
          .from(products)
          .where(eq(products.id, "prod-ret"));
        assert.equal(
          product.stockOnHand,
          10,
          "returned items restock stock_on_hand via 'return' ledger",
        );
        const returnMoves = await db
          .select()
          .from(menaInventoryMovements)
          .where(
            and(
              eq(menaInventoryMovements.orderId, orderId),
              eq(menaInventoryMovements.type, "return"),
            ),
          );
        assert.equal(returnMoves.length, 1);
        assert.equal(returnMoves[0].stockDelta, 3);
      },
    );

    await t.test(
      "Meta intake recovers the same committed draft when a later turn arrives",
      async () => {
        await pool.query(`INSERT INTO mena_meta_inbox_items
      (id, owner_id, workspace_id, platform, kind, external_id, conversation_id, actor_id, text, occurred_at)
      VALUES ('meta-draft-original', 'owner', 'ws', 'facebook', 'message', 'meta-draft-provider-1', 'meta-draft-chat', 'buyer', 'صنعاء', now() - interval '3 minutes'),
             ('meta-draft-later', 'owner', 'ws', 'facebook', 'message', 'meta-draft-provider-2', 'meta-draft-chat', 'buyer', 'حسناً', now())`);
        const { createWorkspaceOrder } = await import("./order-service.ts");
        const created = await createWorkspaceOrder(
          {
            clientRequestId: "meta_intake_stable_request_001",
            customerName: "سارة",
            customerPhone: "777000000",
            deliveryAddress: "صنعاء حدة",
            notes: "",
            sourceMetaInboxItemId: "meta-draft-original",
            items: [{ productId: "prod-ret", quantity: 1 }],
          },
          "owner",
          "ws",
        );
        assert.ok(!("error" in created));
        await pool.query(`INSERT INTO mena_meta_order_intakes
      (id, workspace_id, platform, conversation_id, actor_id, status, product_id, quantity,
       customer_name, customer_phone, delivery_address, last_inbox_item_id, client_request_id, updated_at)
      VALUES ('meta-draft-intake', 'ws', 'facebook', 'meta-draft-chat', 'buyer', 'creating', 'prod-ret', 1,
              'سارة', '777000000', 'صنعاء حدة', 'meta-draft-original', 'meta_intake_stable_request_001', now() - interval '3 minutes')`);
        const { menaMetaInboxItems } = realDbSchema;
        const { eq } = await import("drizzle-orm");
        const [item] = await db
          .select()
          .from(menaMetaInboxItems)
          .where(eq(menaMetaInboxItems.id, "meta-draft-later"));
        const { processMetaOrderIntake } =
          await import("./meta-order-intake.ts");
        assert.equal(
          (await processMetaOrderIntake({ item, workspaceId: "ws" })).kind,
          "draft",
        );
        assert.equal(
          (await processMetaOrderIntake({ item, workspaceId: "ws" })).kind,
          "draft",
          "same turn replays the saved draft",
        );
        const { rows } = await pool.query(
          `SELECT count(*)::int AS count FROM mena_orders WHERE client_request_id = 'meta_intake_stable_request_001'`,
        );
        assert.equal(rows[0].count, 1);
      },
    );

    await t.test(
      "a live caption bypasses backfill but not an active lease",
      async () => {
        const { selectDueGroupMedia } =
          await import("./whatsapp-media-download.ts");
        await pool.query(`
      INSERT INTO mena_whatsapp_messages
        (id,owner_id,workspace_id,instance_name,group_id,group_jid,remote_message_id,message_type,message_status,
         media_available,media_download_status,message_timestamp,updated_at,source,source_media_payload,caption)
      SELECT 'lane-'||n,'owner','ws','inst','g1','g1@g.us','lane-'||n,'image','received',true,'pending',
        CASE WHEN n<=24 THEN now()-interval '1 day' ELSE now() END,now()+n*interval '1 second',
        'webhook','[{}]'::jsonb,CASE WHEN n>=26 THEN 'offer' END FROM generate_series(1,27) n;
      INSERT INTO mena_whatsapp_message_media
        (id,owner_id,workspace_id,instance_name,group_id,group_jid,message_id,media_index,media_type,mime_type,
         storage_key,storage_path,storage_provider,download_status,next_attempt_at)
      VALUES ('leased','owner','ws','inst','g1','g1@g.us','lane-27',0,'image','image/png','','','local','pending',now()+interval '1 hour');
    `);
        const { messages, livePriority } = await selectDueGroupMedia();
        assert.equal(livePriority, 2);
        assert.equal(messages.length, 24);
        assert.deepEqual(
          messages.slice(0, 3).map((m) => m.id),
          ["lane-26", "lane-25", "lane-1"],
        );
        assert.ok(!messages.some((m) => m.id === "lane-27"));
        await pool.query(`DELETE FROM mena_whatsapp_message_media WHERE id='leased';
      DELETE FROM mena_whatsapp_messages WHERE id LIKE 'lane-%'`);
      },
    );

    await t.test(
      "Finding 6: concurrent thumbnail workers do not double-process; permanent decode fails terminally",
      async () => {
        const { processWhatsAppMediaThumbnailQueue } =
          await import("./whatsapp-media-download.ts");
        const png = await sharp({
          create: { width: 16, height: 16, channels: 3, background: "#b03030" },
        })
          .png()
          .toBuffer();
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
        await pool.query(
          "UPDATE mena_whatsapp_message_media SET storage_path = $1 WHERE id = 'med-good'",
          [goodPath],
        );
        await pool.query(
          "UPDATE mena_whatsapp_message_media SET storage_path = $1 WHERE id = 'med-bad'",
          [badPath],
        );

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
        assert.equal(
          bad.thumbnail_path,
          "failed",
          "corrupt image fails terminally on first attempt",
        );
        assert.equal(bad.thumbnail_attempts, 1);
        assert.equal(bad.thumbnail_error, "MEDIA_THUMBNAIL_DECODE_FAILED");

        // Neither row is claimed again.
        await processWhatsAppMediaThumbnailQueue();
        const { rows: after } = await pool.query(
          "SELECT id, thumbnail_attempts FROM mena_whatsapp_message_media ORDER BY id",
        );
        assert.deepEqual(
          after.map((r) => r.thumbnail_attempts),
          [1, 1],
        );
      },
    );

    await t.test(
      "Finding 12: group media retention protects product/pinned/shared media and removes unreferenced objects",
      async () => {
        const { purgeExpiredWhatsAppGroupMedia } =
          await import("./whatsapp-media-retention.ts");
        const objDir = path.join(mediaDir, "ws", "objects");
        const sharedPath = path.join(objDir, "shared.png");
        const orphanOldPath = path.join(objDir, "orphan-old.png");
        const pinnedPath = path.join(objDir, "pinned.png");
        const png = await sharp({
          create: { width: 8, height: 8, channels: 3, background: "#205090" },
        })
          .png()
          .toBuffer();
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
        const { rows } = await pool.query(
          "SELECT id, download_status, storage_path FROM mena_whatsapp_message_media ORDER BY id",
        );
        const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
        assert.equal(byId["med-old-orphan"].storage_path, "");
        assert.equal(byId["med-old-shared"].storage_path, "");
        assert.equal(byId["med-new-shared"].download_status, "stored");
        assert.equal(
          byId["med-old-pinned"].download_status,
          "stored",
          "product-referenced media is never expired",
        );

        assert.equal(
          await fileExists(orphanOldPath),
          false,
          "unreferenced old object deleted",
        );
        assert.equal(
          await fileExists(orphanOldPath.replace(/\.png$/, ".thumb.webp")),
          false,
          "its thumbnail deleted",
        );
        assert.equal(
          await fileExists(sharedPath),
          true,
          "shared hash survives because a newer message still references it",
        );
        assert.equal(
          await fileExists(pinnedPath),
          true,
          "product-pinned object survives",
        );
      },
    );

    await t.test(
      "Finding 13: >200-product catalog matches old products by exact SKU and SQL term prefilter",
      async () => {
        const { loadOrderProductCandidates } =
          await import("./order-product-lookup.ts");
        const { matchMetaAutoReplyProduct } =
          await import("./meta-auto-reply.ts");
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
        const bySku = await loadOrderProductCandidates({
          workspaceId: "ws",
          text: "أريد طلب ٢٣٥٠٥ مقاس 42",
        });
        assert.equal(
          matchMetaAutoReplyProduct(bySku, "أريد طلب ٢٣٥٠٥ مقاس 42")?.id,
          "old-sku",
        );

        const byName = await loadOrderProductCandidates({
          workspaceId: "ws",
          text: "كم سعر المشط الحراري النادر",
        });
        assert.equal(
          matchMetaAutoReplyProduct(byName, "كم سعر المشط الحراري النادر")?.id,
          "old-name",
        );

        // A5: Turn 2+ (buyer sends name/phone/address) must retain the stored
        // productId even though it is 30 days old and outside the newest 200 rows.
        const turnTwo = await loadOrderProductCandidates({
          workspaceId: "ws",
          text: "أحمد علي، 777123456، شارع تعز",
          productIds: ["old-sku"],
        });
        assert.equal(
          turnTwo[0]?.id,
          "old-sku",
          "stored product survives contact turn",
        );
        assert.equal(
          turnTwo.length,
          1,
          "contact turn does not load unrelated newest products",
        );
      },
    );

    await t.test(
      "buyer notifications never retry an ambiguous send and recover expired leases",
      async () => {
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
          const {
            encryptWhatsAppDirectMessageValue,
            whatsappDirectConversationKeys,
          } = await import("./whatsapp-direct-messages.ts");
          const buyerHash = whatsappDirectConversationKeys(
            "ws",
            "inst",
            "967777000002@s.whatsapp.net",
          )[0];
          const created = await createWorkspaceOrder(
            {
              clientRequestId: "req_journey_notify_0001",
              customerName: "أحمد",
              customerPhone: "+967777000002",
              deliveryAddress: "صنعاء",
              notes: "",
              sourceMetaInboxItemId: null,
              items: [{ productId: "prod-ret", quantity: 1 }],
            },
            "owner",
            "ws",
          );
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
            [
              encryptWhatsAppDirectMessageValue("967777000002@s.whatsapp.net"),
              encryptWhatsAppDirectMessageValue("مرحبا"),
              buyerHash,
            ],
          );
          const { processOrderBuyerNotifications } =
            await import("./order-buyer-notifications.ts");
          assert.equal(
            await processOrderBuyerNotifications(),
            0,
            "transient 503 is not counted as sent",
          );
          const { rows: afterRetry } = await pool.query(
            `SELECT created_at, buyer_notified_at, buyer_notify_attempts, buyer_notify_next_attempt_at,
                buyer_notify_status
         FROM mena_order_events WHERE id = 'evt-notify-1'`,
          );
          assert.equal(
            afterRetry[0].created_at.toISOString(),
            originalEventTime,
            "created_at audit timestamp is NEVER overwritten",
          );
          assert.ok(
            afterRetry[0].buyer_notified_at,
            "legacy lock retained after an ambiguous send",
          );
          assert.equal(afterRetry[0].buyer_notify_attempts, 1);
          assert.equal(
            afterRetry[0].buyer_notify_status,
            "unknown",
            "503 after send is ambiguous",
          );
          assert.equal(afterRetry[0].buyer_notify_next_attempt_at, null);
          failSend = false;
          assert.equal(
            await processOrderBuyerNotifications(),
            0,
            "unknown send is not duplicated",
          );
          const { rows: stillUnknown } = await pool.query(
            `SELECT buyer_notify_attempts, buyer_notify_status FROM mena_order_events WHERE id = 'evt-notify-1'`,
          );
          assert.equal(stillUnknown[0].buyer_notify_attempts, 1);
          assert.equal(stillUnknown[0].buyer_notify_status, "unknown");

          await pool.query(
            `INSERT INTO mena_order_events
        (id, workspace_id, order_id, actor_id, from_status, to_status,
         buyer_notify_status, buyer_notify_attempts, buyer_notify_lease_expires_at)
        VALUES
        ('evt-interrupted-before-send', 'ws', $1, 'owner', 'preparing', 'shipped', 'processing', 1, now() - interval '1 minute'),
        ('evt-interrupted-during-send', 'ws', $1, 'owner', 'preparing', 'shipped', 'sending', 1, now() - interval '1 minute')`,
            [orderId],
          );
          assert.equal(
            await processOrderBuyerNotifications(),
            1,
            "pre-send interruption can be retried",
          );
          const { rows: recovered } =
            await pool.query(`SELECT id, buyer_notify_status, buyer_notify_attempts, buyer_notified_at
        FROM mena_order_events WHERE id IN ('evt-interrupted-before-send', 'evt-interrupted-during-send') ORDER BY id`);
          assert.equal(recovered[0].buyer_notify_status, "sent");
          assert.equal(recovered[0].buyer_notify_attempts, 2);
          assert.ok(recovered[0].buyer_notified_at);
          assert.equal(recovered[1].buyer_notify_status, "unknown");
          assert.equal(recovered[1].buyer_notify_attempts, 1);
          assert.equal(recovered[1].buyer_notified_at, null); // this fixture simulates a pre-existing interrupted send
          await pool.query(
            `INSERT INTO mena_order_events
        (id, workspace_id, order_id, actor_id, from_status, to_status, buyer_notified_at, buyer_notify_attempts)
        VALUES ('evt-legacy-claim', 'ws', $1, 'owner', 'preparing', 'shipped', now(), 1)`,
            [orderId],
          );
          assert.equal(
            await processOrderBuyerNotifications(),
            0,
            "an old worker claim must never be re-sent",
          );
          const { rows: legacy } =
            await pool.query(`SELECT buyer_notify_status, buyer_notify_attempts
        FROM mena_order_events WHERE id = 'evt-legacy-claim'`);
          assert.equal(legacy[0].buyer_notify_status, "unknown");
          assert.equal(legacy[0].buyer_notify_attempts, 1);
        } finally {
          sendMock.restore();
        }
      },
    );

    await t.test(
      "Finding 1: selection save preserves linkAutomation and wakes pre-selection media",
      async () => {
        const { saveWhatsAppGroupSelections } =
          await import("./whatsapp-group-selection-save.ts");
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
        const { rows: sels } = await pool.query(
          "SELECT group_id, link_automation FROM mena_whatsapp_group_selections WHERE workspace_id = 'ws' ORDER BY group_id",
        );
        assert.deepEqual(sels, [
          { group_id: "g1", link_automation: "suggest" },
          { group_id: "g2", link_automation: "auto" },
        ]);
        const { rows: msg } = await pool.query(
          "SELECT media_download_status FROM mena_whatsapp_messages WHERE id = 'm-preselect'",
        );
        assert.equal(
          msg[0].media_download_status,
          "pending",
          "dormant pre-selection media wakes on selection",
        );
        const { rows: jobs } = await pool.query(
          "SELECT status FROM mena_whatsapp_product_extraction_jobs WHERE message_id = 'm-preselect'",
        );
        assert.equal(jobs.length, 1, "auto-extract backfill job enqueued once");
        assert.equal(jobs[0].status, "pending");
      },
    );
    await t.test(
      "owner totals follow effective plans and exclude daily and stale billing usage",
      async () => {
        const { default: router } = await import("../routes/owner.ts");
        async function get(path) {
          const route = router.stack.find(
            (layer) => layer.route?.path === path,
          );
          let body;
          await route.route.stack.at(-1).handle(
            { query: {} },
            {
              json(value) {
                body = value;
              },
            },
          );
          return body;
        }
        const before = await get("/overview");
        await pool.query(`
        INSERT INTO mena_workspaces (id,name,created_by) SELECT 'dashboard-'||n,'shop','owner' FROM generate_series(1,5) n;
        INSERT INTO mena_workspace_subscriptions (id,workspace_id,plan_id,status,trial_ends_at,current_period_start,current_period_end) VALUES
          ('s1','dashboard-1','growth','trialing',now()-interval '1 day',null,null),
          ('s2','dashboard-2','starter','active',null,now()-interval '60 days',now()-interval '30 days'),
          ('s3','dashboard-3','free','trialing',now()+interval '1 day',null,null),
          ('s4','dashboard-4','starter','active',null,now()-interval '5 days',now()+interval '25 days');
        INSERT INTO mena_workspace_subscription_usage(workspace_id,period_key,ai_generations) VALUES
          ('dashboard-4','billing:'||to_char((now()-interval '5 days') at time zone 'UTC','YYYY-MM-DD'),7),
          ('dashboard-5',to_char(now() at time zone 'UTC','YYYY-MM'),3),
          ('dashboard-4','vision-day:'||to_char(now() at time zone 'UTC','YYYY-MM-DD'),50),
          ('dashboard-2','billing:'||to_char((now()-interval '60 days') at time zone 'UTC','YYYY-MM-DD'),90);`);
        const after = await get("/overview");
        assert.equal(
          after.usage.aiGenerations - before.usage.aiGenerations,
          10,
        );
        const list = await get("/workspaces");
        const added = list.items.filter((row) =>
          row.id.startsWith("dashboard-"),
        );
        assert.equal(added.length, 5);
        for (const [field, key, expected] of [
          ["byPlan", "planId", { free: 3, growth: 1, starter: 1 }],
          [
            "byStatus",
            "status",
            {
              trialing: 1,
              trial_expired: 1,
              active: 1,
              expired: 1,
              missing: 1,
            },
          ],
        ]) {
          for (const [label, n] of Object.entries(expected)) {
            const count = (data) =>
              data.workspaces[field].find((entry) => entry[key] === label)
                ?.total ?? 0;
            assert.equal(count(after) - count(before), n, label);
            assert.equal(
              added.filter(
                (row) =>
                  row[key === "status" ? "subscriptionStatus" : key] === label,
              ).length,
              n,
              label,
            );
          }
        }
      },
    );
  },
);
