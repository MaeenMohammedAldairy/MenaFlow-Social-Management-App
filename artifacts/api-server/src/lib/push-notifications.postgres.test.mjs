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
  "push retries only failed recipients and does not retry an unknown send",
  pgTestOptions({ timeout: 20000 }),
  async () => {
    const schemaName = `push_test_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    await admin.query(`CREATE SCHEMA "${schemaName}"`);
    const pool = new pg.Pool(
      pgConnectionOptions({ options: `-c search_path=${schemaName}` }),
    );
    const temp = await mkdtemp(
      path.join(path.dirname(fileURLToPath(import.meta.url)), ".push-pg-test-"),
    );
    const previous = process.env.EXPO_PUSH_ACCESS_TOKEN;
    const mocks = [];
    const sends = [];
    let failSend = false;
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
      for (const key of [
        "pushNotificationTokens",
        "pushNotificationOutbox",
        "workspaceMembers",
      ]) {
        const config = getTableConfig(schema[key]);
        await pool.query(
          `CREATE TABLE "${config.name}" (${config.columns.map((c) => `"${c.name}" ${c.getSQLType()}`).join(", ")})`,
        );
      }
      await pool.query(`
      CREATE TABLE mena_push_receipts (ticket_id text PRIMARY KEY, notification_id text NOT NULL, token text NOT NULL);
      INSERT INTO mena_workspace_members (id, workspace_id, user_id) VALUES ('m','ws','user');
      INSERT INTO mena_push_notification_tokens (id, user_id, token, platform, enabled) VALUES ('1','user','one','ios',true), ('2','user','two','ios',true);
      INSERT INTO mena_push_notification_outbox (id, workspace_id, event_type, title, body, data, dedupe_key, status, attempts, next_run_at, recipient_count, created_at, updated_at)
      VALUES ('job','ws','new_order','title','body','{}','job','queued',0,now(),0,now(),now());
    `);
      const expo = await import("./expo-push-client.ts");
      mocks.push(
        mock.module("@workspace/db", {
          namedExports: {
            ...schema,
            db: drizzle(pool),
            pool: {
              query: (sql, values) =>
                pool.query(
                  sql.replace(
                    "public.mena_push_receipts",
                    `"${schemaName}".mena_push_receipts`,
                  ),
                  values,
                ),
            },
          },
        }),
      );
      mocks.push(
        mock.module("./expo-push-client.ts", {
          namedExports: {
            ...expo,
            sendPushBatch: async (messages) => {
              sends.push(messages.map((message) => message.to));
              if (failSend === "throw") throw new Error("send result unknown");
              if (failSend === "transport")
                return {
                  accepted: 0,
                  retryable: messages.map((message) => message.to),
                  deviceNotRegistered: [],
                  permanent: [],
                  requestError: "EXPO_REQUEST_FAILED:AbortError",
                };
              return sends.length === 1
                ? {
                    accepted: 1,
                    acceptedTickets: [{ id: "ticket-one", token: "one" }],
                    retryable: ["two"],
                    deviceNotRegistered: [],
                    permanent: [],
                  }
                : {
                    accepted: 1,
                    acceptedTickets: [{ id: "ticket-two", token: "two" }],
                    retryable: [],
                    deviceNotRegistered: [],
                    permanent: [],
                  };
            },
          },
        }),
      );
      process.env.EXPO_PUSH_ACCESS_TOKEN = "test-token";
      const { processPushNotificationQueue } =
        await import("./push-notifications.ts");
      assert.equal(await processPushNotificationQueue(), 1);
      let row = (
        await pool.query(
          "SELECT status, retry_tokens, recipient_count FROM mena_push_notification_outbox WHERE id='job'",
        )
      ).rows[0];
      assert.deepEqual(row, {
        status: "queued",
        retry_tokens: ["two"],
        recipient_count: 1,
      });
      assert.equal(
        await processPushNotificationQueue(),
        0,
        "retry must respect next_run_at",
      );
      await pool.query(
        "UPDATE mena_push_notification_outbox SET next_run_at = now() - interval '1 second' WHERE id='job'",
      );
      assert.equal(await processPushNotificationQueue(), 1);
      row = (
        await pool.query(
          "SELECT status, retry_tokens, recipient_count FROM mena_push_notification_outbox WHERE id='job'",
        )
      ).rows[0];
      assert.deepEqual(row, {
        status: "sent",
        retry_tokens: null,
        recipient_count: 2,
      });
      assert.deepEqual([...sends[0]].sort(), ["one", "two"]);
      assert.deepEqual(sends[1], ["two"]);
      assert.deepEqual(
        (
          await pool.query(
            "SELECT ticket_id, token FROM mena_push_receipts ORDER BY ticket_id",
          )
        ).rows,
        [
          { ticket_id: "ticket-one", token: "one" },
          { ticket_id: "ticket-two", token: "two" },
        ],
      );
      await pool.query(
        "UPDATE mena_push_notification_outbox SET status='queued', attempts=0, next_run_at=now() - interval '1 second' WHERE id='job'",
      );
      failSend = "throw";
      await processPushNotificationQueue();
      assert.equal(
        (
          await pool.query(
            "SELECT status FROM mena_push_notification_outbox WHERE id='job'",
          )
        ).rows[0].status,
        "unknown",
      );
      assert.equal(await processPushNotificationQueue(), 0);
      await pool.query(
        "UPDATE mena_push_notification_outbox SET status='queued', attempts=0, next_run_at=now() - interval '1 second' WHERE id='job'",
      );
      failSend = "transport";
      await processPushNotificationQueue();
      assert.equal(
        (
          await pool.query(
            "SELECT status FROM mena_push_notification_outbox WHERE id='job'",
          )
        ).rows[0].status,
        "unknown",
        "a timeout may have reached Expo",
      );
    } finally {
      mocks.forEach((entry) => entry.restore());
      if (previous === undefined) delete process.env.EXPO_PUSH_ACCESS_TOKEN;
      else process.env.EXPO_PUSH_ACCESS_TOKEN = previous;
      await pool.end();
      await admin.query(`DROP SCHEMA "${schemaName}" CASCADE`);
      await admin.end();
      await rm(temp, { recursive: true, force: true });
    }
  },
);
