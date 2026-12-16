/** Real PostgreSQL integration: inbound delivery log unattributed visibility. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { boolean, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import {
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";

const menaInboundWebhookEvents = pgTable("mena_inbound_webhook_events", {
  id: text("id").primaryKey(),
  platform: text("platform"),
  event: text("event").notNull(),
  deliveryConfirmed: boolean("delivery_confirmed").notNull().default(false),
  workspaceId: text("workspace_id"),
  instanceName: text("instance_name"),
  accountId: text("account_id"),
  context: jsonb("context"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

test(
  "fetchInboundWebhookAttempts returns server-wide unattributed rows only when includeUnattributed is true",
  pgTestOptions(),
  async (t) => {
    if (!mock.module) {
      return t.skip("requires --experimental-test-module-mocks");
    }

    const schema = `menaflow_test_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    t.after(async () => {
      await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.end();
    });

    await admin.query(`CREATE SCHEMA "${schema}"`);
    await admin.query(
      `CREATE TABLE "${schema}".mena_workspaces (id text PRIMARY KEY)`,
    );
    const migration = readFileSync(
      new URL(
        "../../../../supabase/migrations/20261124010000_inbound_webhook_events.sql",
        import.meta.url,
      ),
      "utf8",
    )
      .replaceAll("public.", `"${schema}".`)
      .replace(/^\s*(?:REVOKE|GRANT)\b.*$/gim, "");
    await admin.query(migration);
    await admin.query(
      `INSERT INTO "${schema}".mena_workspaces (id) VALUES ('ws_1'), ('ws_2')`,
    );

    const pool = new pg.Pool(
      pgConnectionOptions({ options: `-c search_path=${schema},public` }),
    );
    t.after(() => pool.end());

    const now = new Date();
    await pool.query(
      `INSERT INTO "${schema}".mena_inbound_webhook_events
        (id, platform, event, delivery_confirmed, workspace_id, instance_name, account_id, created_at)
       VALUES
        ('iwe_own', 'facebook', 'META_WEBHOOK_ACCEPTED', true, 'ws_1', null, 'acct_1', $1),
        ('iwe_other', 'facebook', 'META_WEBHOOK_ACCEPTED', true, 'ws_2', null, 'acct_2', $1),
        ('iwe_wa_rej', 'whatsapp', 'WHATSAPP_WEBHOOK_REJECTED_SECRET', false, null, null, null, $1),
        ('iwe_meta_sig', null, 'META_WEBHOOK_REJECTED_SIGNATURE', false, null, null, null, $1)`,
      [now.toISOString()],
    );

    t.mock.module("@workspace/db", {
      namedExports: { db: drizzle(pool), menaInboundWebhookEvents },
    });
    t.mock.module("./logger.ts", {
      namedExports: {
        logger: { info() {}, warn() {}, error() {}, debug() {} },
      },
    });

    const { fetchInboundWebhookAttempts } = await import(
      `./inbound-delivery-log.ts?t=${randomUUID()}`
    );

    const withoutUnattributed = await fetchInboundWebhookAttempts(
      {
        workspaceId: "ws_1",
        platforms: ["facebook", "instagram"],
        includeUnattributed: false,
      },
      now,
    );
    assert.deepEqual(
      withoutUnattributed.map((r) => r.event),
      ["META_WEBHOOK_ACCEPTED"],
    );

    const withUnattributed = await fetchInboundWebhookAttempts(
      {
        workspaceId: "ws_1",
        platforms: ["facebook", "instagram"],
        includeUnattributed: true,
      },
      now,
    );
    assert.deepEqual(withUnattributed.map((r) => r.event).sort(), [
      "META_WEBHOOK_ACCEPTED",
      "META_WEBHOOK_REJECTED_SIGNATURE",
    ]);
  },
);
