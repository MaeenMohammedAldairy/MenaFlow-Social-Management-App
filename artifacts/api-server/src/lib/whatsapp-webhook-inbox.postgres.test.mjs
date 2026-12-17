import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { mock, test } from "node:test";
import pg from "pg";
import {
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";
import { drizzle } from "drizzle-orm/node-postgres";

test(
  "durable inbox deduplicates, reclaims leases, moves exhausted deliveries to a replayable DLQ, and purges ciphertext",
  pgTestOptions({ timeout: 15_000 }),
  async (t) => {
    const schema = `webhook_inbox_${randomUUID().replaceAll("-", "")}`;
    const pool = new pg.Pool(
      pgConnectionOptions({ options: `-c search_path=${schema}` }),
    );
    const previousKey = process.env.ENCRYPTION_KEY;
    process.env.ENCRYPTION_KEY = "test-only-encryption-key-for-inbox";
    const realSchema = await import("@workspace/db/schema");
    let fail = true;
    const processed = [];
    const dbMock = mock.module("@workspace/db", {
      namedExports: { ...realSchema, db: drizzle(pool) },
    });
    const processorMock = mock.module("./whatsapp-sync.ts", {
      namedExports: {
        processAcceptedWhatsAppWebhookEvent: async (payload) => {
          if (fail) throw new Error("simulated worker error");
          processed.push(payload);
        },
      },
    });
    t.after(async () => {
      processorMock.restore();
      dbMock.restore();
      if (previousKey === undefined) delete process.env.ENCRYPTION_KEY;
      else process.env.ENCRYPTION_KEY = previousKey;
      try {
        await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      } finally {
        await pool.end();
      }
    });
    await pool.query(`CREATE SCHEMA ${schema}`);
    const migration = await readFile(
      new URL(
        "../../../../supabase/migrations/20261130000000_whatsapp_webhook_inbox.sql",
        import.meta.url,
      ),
      "utf8",
    );
    // Local PostgreSQL need not have Supabase roles. Lockdown is checked separately.
    await pool.query(
      migration
        .replaceAll(
          "public.mena_whatsapp_webhook_inbox",
          `${schema}.mena_whatsapp_webhook_inbox`,
        )
        .replace(/^REVOKE.*;$/gm, ""),
    );
    await pool.query(`
    ALTER TABLE mena_whatsapp_webhook_inbox
      ADD COLUMN instance_name text,
      ADD COLUMN dead_lettered_at timestamptz,
      ADD COLUMN last_error text;
    CREATE TABLE mena_whatsapp_connections (workspace_id text, instance_name text);
    INSERT INTO mena_whatsapp_connections VALUES ('ws', 'shop-1'), ('other-ws', 'other-shop');
  `);

    const {
      enqueueWhatsAppWebhookDelivery,
      listWhatsAppDeadLetterDeliveries,
      processWhatsAppWebhookInbox,
      purgeExpiredWhatsAppWebhookDeliveries,
      replayWhatsAppDeadLetterDeliveries,
    } = await import("./whatsapp-webhook-inbox.ts");
    const { WEBHOOK_INBOX_MAX_ATTEMPTS } =
      await import("./whatsapp-webhook-inbox-policy.ts");

    // Phase 1: dedupe + lease reclaim + settled ciphertext clearing.
    const body = {
      instance: "shop-1",
      event: "messages.upsert",
      data: { message: { conversation: "Watch 2500" } },
    };
    assert.deepEqual(
      (
        await Promise.all([
          enqueueWhatsAppWebhookDelivery(body),
          enqueueWhatsAppWebhookDelivery(body),
        ])
      ).sort(),
      [false, true],
    );
    const getDelivery = async () =>
      (await pool.query("SELECT * FROM mena_whatsapp_webhook_inbox")).rows[0];
    assert.ok(!(await getDelivery()).encrypted_payload.includes("Watch 2500"));
    await processWhatsAppWebhookInbox();
    const failed = await getDelivery();
    assert.equal(failed.attempts, 1);
    assert.equal(failed.claim_token, null);
    assert.ok(failed.encrypted_payload);
    assert.ok(failed.available_at > failed.created_at);

    await pool.query(
      "UPDATE mena_whatsapp_webhook_inbox SET claim_token = 'crashed', available_at = now() + interval '2 minutes'",
    );
    fail = false;
    await processWhatsAppWebhookInbox();
    assert.deepEqual(processed, []);
    await pool.query(
      "UPDATE mena_whatsapp_webhook_inbox SET available_at = now() - interval '1 second'",
    );
    await Promise.all([
      processWhatsAppWebhookInbox(),
      processWhatsAppWebhookInbox(),
    ]);
    assert.deepEqual(processed, [body]);
    const settled = await getDelivery();
    assert.equal(settled.attempts, 2);
    assert.equal(settled.claim_token, null);
    assert.equal(settled.encrypted_payload, null);
    assert.equal(await enqueueWhatsAppWebhookDelivery(body), false);
    await pool.query(
      "UPDATE mena_whatsapp_webhook_inbox SET created_at = now() - interval '8 days'",
    );
    await purgeExpiredWhatsAppWebhookDeliveries();
    assert.equal(await getDelivery(), undefined);

    // Phase 2: DLQ exhaustion -> metadata-only listing -> tenant-scoped batch replay -> success.
    processed.length = 0;
    fail = true;
    const dlqBody = {
      instance: "shop-1",
      event: "messages.upsert",
      data: { message: { conversation: "Order 23505" } },
    };
    assert.equal(await enqueueWhatsAppWebhookDelivery(dlqBody), true);
    for (let i = 0; i < WEBHOOK_INBOX_MAX_ATTEMPTS; i += 1) {
      await pool.query(
        "UPDATE mena_whatsapp_webhook_inbox SET available_at = now() - interval '1 second'",
      );
      await processWhatsAppWebhookInbox();
    }
    const dlq = await getDelivery();
    assert.equal(dlq.attempts, WEBHOOK_INBOX_MAX_ATTEMPTS);
    assert.ok(dlq.dead_lettered_at, "exhausted delivery moves to DLQ");
    assert.ok(dlq.encrypted_payload, "DLQ retains ciphertext for replay");
    assert.equal(dlq.encrypted_payload.includes("23505"), false);

    await processWhatsAppWebhookInbox();
    assert.equal(
      (await getDelivery()).attempts,
      WEBHOOK_INBOX_MAX_ATTEMPTS,
      "worker does not claim DLQ rows",
    );

    const listed = await listWhatsAppDeadLetterDeliveries("ws");
    assert.equal(listed.length, 1);
    assert.equal(listed[0].deliveryKey, dlq.delivery_key);
    assert.equal(listed[0].instanceName, "shop-1");
    assert.equal(
      JSON.stringify(listed).includes("23505"),
      false,
      "metadata-only listing never leaks PII",
    );
    assert.deepEqual(await listWhatsAppDeadLetterDeliveries("other-ws"), []);

    assert.deepEqual(
      await replayWhatsAppDeadLetterDeliveries("other-ws", {
        deliveryKeys: [dlq.delivery_key],
      }),
      { replayed: 0, skipped: 1 },
    );
    assert.deepEqual(
      await replayWhatsAppDeadLetterDeliveries("ws", {
        deliveryKeys: [dlq.delivery_key],
      }),
      { replayed: 1, skipped: 0 },
    );
    const requeued = await getDelivery();
    assert.equal(requeued.attempts, 0);
    assert.equal(requeued.dead_lettered_at, null);
    fail = false;
    await processWhatsAppWebhookInbox();
    assert.deepEqual(processed, [dlqBody]);
    assert.equal((await getDelivery()).encrypted_payload, null);

    // Phase 3: unreplayed DLQ ciphertext expires after retention window.
    const second = {
      instance: "shop-1",
      event: "messages.upsert",
      data: { message: { conversation: "Second secret 999" } },
    };
    fail = true;
    assert.equal(await enqueueWhatsAppWebhookDelivery(second), true);
    for (let i = 0; i < WEBHOOK_INBOX_MAX_ATTEMPTS; i += 1) {
      await pool.query(
        "UPDATE mena_whatsapp_webhook_inbox SET available_at = now() - interval '1 second' WHERE encrypted_payload IS NOT NULL",
      );
      await processWhatsAppWebhookInbox();
    }
    await pool.query(
      "UPDATE mena_whatsapp_webhook_inbox SET dead_lettered_at = now() - interval '15 days' WHERE dead_lettered_at IS NOT NULL",
    );
    await purgeExpiredWhatsAppWebhookDeliveries();
    const expiredDlq = (
      await pool.query(
        "SELECT encrypted_payload FROM mena_whatsapp_webhook_inbox WHERE dead_lettered_at IS NOT NULL",
      )
    ).rows[0];
    assert.equal(
      expiredDlq.encrypted_payload,
      null,
      "DLQ ciphertext is purged after retention window",
    );
  },
);

test(
  "schema-behind errors (42P10) notify processSchemaGate, defer without burning attempts or leaking payload, and fall through when schema is ready",
  pgTestOptions({ timeout: 15_000 }),
  async (t) => {
    const schema = `webhook_inbox_sg_${randomUUID().replaceAll("-", "")}`;
    const pool = new pg.Pool(
      pgConnectionOptions({ options: `-c search_path=${schema}` }),
    );
    const previousKey = process.env.ENCRYPTION_KEY;
    process.env.ENCRYPTION_KEY = "test-only-encryption-key-for-inbox";
    const realSchema = await import("@workspace/db/schema");
    const secretPayloadText = "TOP-SECRET-CUSTOMER-ORDER-88842";
    const secretErrorText = "secret-phone-967777123456";
    let gateReady = false;
    const notedErrors = [];
    let shouldRunCalls = 0;
    const logged = [];
    let processorCalls = 0;

    const dbMock = mock.module("@workspace/db", {
      namedExports: { ...realSchema, db: drizzle(pool) },
    });
    const loggerMock = mock.module("./logger.ts", {
      namedExports: {
        logger: {
          info: (...args) => logged.push({ level: "info", args }),
          warn: (...args) => logged.push({ level: "warn", args }),
          error: (...args) => logged.push({ level: "error", args }),
        },
      },
    });
    const gateMock = mock.module("./schema-readiness.ts", {
      namedExports: {
        SCHEMA_GATE_RECHECK_MS: 15_000,
        processSchemaGate: {
          noteError: (err) => {
            notedErrors.push(err);
            return err?.cause?.code === "42P10";
          },
          shouldRun: async () => {
            shouldRunCalls += 1;
            return gateReady;
          },
        },
      },
    });
    const processorMock = mock.module("./whatsapp-sync.ts", {
      namedExports: {
        processAcceptedWhatsAppWebhookEvent: async () => {
          processorCalls += 1;
          throw new Error(`Failed query containing ${secretErrorText}`, {
            cause: Object.assign(
              new Error(
                "no unique or exclusion constraint matching ON CONFLICT",
              ),
              { code: "42P10" },
            ),
          });
        },
      },
    });

    t.after(async () => {
      processorMock.restore();
      gateMock.restore();
      loggerMock.restore();
      dbMock.restore();
      if (previousKey === undefined) delete process.env.ENCRYPTION_KEY;
      else process.env.ENCRYPTION_KEY = previousKey;
      try {
        await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      } finally {
        await pool.end();
      }
    });

    await pool.query(`CREATE SCHEMA ${schema}`);
    const migration = await readFile(
      new URL(
        "../../../../supabase/migrations/20261130000000_whatsapp_webhook_inbox.sql",
        import.meta.url,
      ),
      "utf8",
    );
    await pool.query(
      migration
        .replaceAll(
          "public.mena_whatsapp_webhook_inbox",
          `${schema}.mena_whatsapp_webhook_inbox`,
        )
        .replace(/^REVOKE.*;$/gm, ""),
    );
    await pool.query(`
      ALTER TABLE mena_whatsapp_webhook_inbox
        ADD COLUMN instance_name text,
        ADD COLUMN dead_lettered_at timestamptz,
        ADD COLUMN last_error text;
    `);

    const { enqueueWhatsAppWebhookDelivery, processWhatsAppWebhookInbox } =
      await import("./whatsapp-webhook-inbox.ts?case=schema-gate");

    // Enqueue two deliveries to prove the loop stops draining after the first 42P10.
    await enqueueWhatsAppWebhookDelivery({
      instance: "shop-1",
      event: "messages.upsert",
      data: { key: { id: "m1" }, message: { conversation: secretPayloadText } },
    });
    await enqueueWhatsAppWebhookDelivery({
      instance: "shop-1",
      event: "messages.upsert",
      data: { key: { id: "m2" }, message: { conversation: secretPayloadText } },
    });

    // Case 1: schema is behind -> gate notified, 0 attempts burned, no DLQ, no duplicate warn, loop stops.
    gateReady = false;
    const countBehind = await processWhatsAppWebhookInbox();
    assert.equal(countBehind, 0);
    assert.equal(processorCalls, 1, "stops draining batch on schema-behind");
    assert.equal(notedErrors.length, 1);
    assert.equal(shouldRunCalls, 1);
    assert.equal(
      logged.length,
      0,
      "no duplicate warn log alongside schema gate",
    );

    const rowsBehind = (
      await pool.query(
        "SELECT attempts, claim_token, dead_lettered_at, last_error, available_at > now() + interval '5 seconds' AS deferred FROM mena_whatsapp_webhook_inbox ORDER BY created_at, delivery_key",
      )
    ).rows;
    assert.equal(rowsBehind.length, 2);
    assert.equal(rowsBehind[0].attempts, 0);
    assert.equal(rowsBehind[0].claim_token, null);
    assert.equal(rowsBehind[0].dead_lettered_at, null);
    assert.equal(rowsBehind[0].deferred, true);
    assert.equal(rowsBehind[1].attempts, 0);

    // Case 2: schema catalog reports ready (unrelated 42P10) -> falls through to normal retry path without leaking payload/error text.
    gateReady = true;
    await pool.query(
      "UPDATE mena_whatsapp_webhook_inbox SET available_at = now() - interval '1 second'",
    );
    const countReady = await processWhatsAppWebhookInbox();
    assert.equal(countReady, 2);
    const rowsReady = (
      await pool.query(
        "SELECT attempts, last_error FROM mena_whatsapp_webhook_inbox ORDER BY created_at, delivery_key",
      )
    ).rows;
    assert.deepEqual(
      rowsReady.map((r) => r.attempts),
      [1, 1],
    );
    const serializedLogs = JSON.stringify(logged);
    assert.equal(serializedLogs.includes(secretPayloadText), false);
    assert.equal(serializedLogs.includes(secretErrorText), false);
    assert.equal(serializedLogs.includes("42P10"), false);
  },
);
