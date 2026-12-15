import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock, test } from "node:test";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import {
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";

test(
  "trial warnings page without duplicates and ignore expired or distant trials",
  pgTestOptions({ timeout: 30000 }),
  async (t) => {
    const schemaName = `trial_warning_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    await admin.query(`CREATE SCHEMA "${schemaName}"`);
    const pool = new pg.Pool(
      pgConnectionOptions({ options: `-c search_path=${schemaName}` }),
    );
    t.after(async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA "${schemaName}" CASCADE`);
      await admin.end();
    });
    await pool.query(`CREATE TABLE mena_workspace_subscriptions (workspace_id text PRIMARY KEY, status text, trial_ends_at timestamptz);
    CREATE TABLE mena_push_notification_outbox (workspace_id text, event_type text, dedupe_key text, UNIQUE (workspace_id, event_type, dedupe_key));
    INSERT INTO mena_workspace_subscriptions SELECT 'w' || i, 'trialing', now() + interval '1 day' FROM generate_series(1, 101) i;
    INSERT INTO mena_workspace_subscriptions VALUES ('expired', 'trialing', now() - interval '1 hour'), ('distant', 'trialing', now() + interval '3 days'), ('canceled', 'canceled', now() + interval '1 day');`);
    const schema = await import("@workspace/db/schema");
    let configured = false;
    let mode = "normal";
    const attempts = [];
    const dbMock = mock.module("@workspace/db", {
      namedExports: { ...schema, db: drizzle(pool) },
    });
    const pushMock = mock.module("./push-notifications.ts", {
      namedExports: {
        isPushDeliveryConfigured: () => configured,
        notifySubscriptionWarning: async (workspaceId, draft) => {
          attempts.push(workspaceId);
          if (mode === "no-insert" && workspaceId === "w1") return;
          if (mode === "throw" && workspaceId === "w1")
            throw new Error("simulated enqueue failure");
          await pool.query(
            "INSERT INTO mena_push_notification_outbox VALUES ($1, 'subscription_warning', $2) ON CONFLICT DO NOTHING",
            [workspaceId, `trial:${draft.trialEndEpoch}`],
          );
        },
      },
    });
    t.after(() => {
      dbMock.restore();
      pushMock.restore();
    });
    const { processTrialExpirationWarnings } =
      await import("./subscription-warning-worker.ts");
    await processTrialExpirationWarnings();
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM mena_push_notification_outbox",
        )
      ).rows[0].n,
      0,
    );
    configured = true;
    mode = "no-insert";
    await processTrialExpirationWarnings();
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM mena_push_notification_outbox",
        )
      ).rows[0].n,
      100,
    );
    assert.equal(attempts.length, 101);
    await pool.query("DELETE FROM mena_push_notification_outbox");
    attempts.length = 0;
    mode = "throw";
    await processTrialExpirationWarnings();
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM mena_push_notification_outbox",
        )
      ).rows[0].n,
      100,
    );
    assert.equal(attempts.length, 101);
    mode = "normal";
    await processTrialExpirationWarnings();
    await processTrialExpirationWarnings();
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM mena_push_notification_outbox",
        )
      ).rows[0].n,
      101,
    );
  },
);
