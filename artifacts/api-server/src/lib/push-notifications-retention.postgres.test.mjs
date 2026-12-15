import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock, test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { getTableConfig } from "drizzle-orm/pg-core";
import { build } from "esbuild";
import {
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";

test(
  "quota alerts outlive the billing period they belong to",
  pgTestOptions({ timeout: 20000 }),
  async () => {
    const schemaName = `push_retention_test_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    await admin.query(`CREATE SCHEMA "${schemaName}"`);
    const pool = new pg.Pool(
      pgConnectionOptions({ options: `-c search_path=${schemaName}` }),
    );
    const temp = await mkdtemp(
      path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        ".push-retention-pg-test-",
      ),
    );
    const mocks = [];
    try {
      const bundle = await build({
        entryPoints: [path.resolve("lib/db/src/schema/index.ts")],
        bundle: true,
        packages: "external",
        platform: "node",
        format: "esm",
        write: false,
        logLevel: "silent",
      });
      const schemaFile = path.join(temp, "schema.mjs");
      await writeFile(schemaFile, bundle.outputFiles[0].contents);
      const schema = await import(pathToFileURL(schemaFile).href);
      const config = getTableConfig(schema.pushNotificationOutbox);
      await pool.query(
        `CREATE TABLE "${config.name}" (${config.columns.map((c) => `"${c.name}" ${c.getSQLType()}`).join(", ")})`,
      );
      await pool.query(`
      INSERT INTO mena_push_notification_outbox (id, workspace_id, event_type, title, body, data, dedupe_key, status, attempts, next_run_at, recipient_count, created_at, updated_at)
      VALUES
        ('old-order', 'ws', 'new_order', 't', 'b', '{}', 'order-1', 'sent', 1, now(), 1, now() - interval '20 days', now()),
        ('old-quota', 'ws', 'quota_exhausted', 't', 'b', '{}', 'postsCreated:2026-11', 'sent', 1, now(), 1, now() - interval '20 days', now()),
        ('old-warning', 'ws', 'subscription_warning', 't', 'b', '{}', 'quota:postsCreated:2026-11', 'sent', 1, now(), 1, now() - interval '20 days', now()),
        ('old-queued', 'ws', 'new_order', 't', 'b', '{}', 'order-2', 'queued', 0, now(), 0, now() - interval '20 days', now())
    `);
      mocks.push(
        mock.module("@workspace/db", {
          namedExports: { ...schema, db: drizzle(pool), pool },
        }),
      );
      const { purgeSettledPushNotifications } =
        await import("./push-notifications.ts");

      // The ordinary window is 14 days, so the settled order alert goes. The
      // quota alert is 20 days old but its period is still running, and its
      // dedupe key carries that period: removing it would let the same exhausted
      // meter announce itself a second time before the month ends.
      assert.equal(await purgeSettledPushNotifications(14), 1);
      assert.deepEqual(
        (
          await pool.query(
            "SELECT id FROM mena_push_notification_outbox ORDER BY id",
          )
        ).rows.map((row) => row.id),
        ["old-queued", "old-quota", "old-warning"],
      );

      // Once the period is long over, the row is garbage like any other.
      await pool.query(
        `UPDATE mena_push_notification_outbox SET created_at = now() - interval '100 days' WHERE id IN ('old-quota', 'old-warning')`,
      );
      assert.equal(await purgeSettledPushNotifications(14), 2);
      assert.deepEqual(
        (
          await pool.query("SELECT id FROM mena_push_notification_outbox")
        ).rows.map((row) => row.id),
        ["old-queued"],
      );
    } finally {
      mocks.forEach((entry) => entry.restore());
      await pool.end();
      await admin.query(`DROP SCHEMA "${schemaName}" CASCADE`);
      await admin.end();
      await rm(temp, { recursive: true, force: true });
    }
  },
);
