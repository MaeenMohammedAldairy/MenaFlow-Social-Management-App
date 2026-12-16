/** Real PostgreSQL integration: association worker claim pagination & context. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import pg from "pg";
import { getTableColumns } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import {
  boolean,
  integer,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import {
  ensureVanillaPgShims,
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";

function rewritePublicSchema(queryArg, schema) {
  if (typeof queryArg === "string") {
    return queryArg.replaceAll("public.", `"${schema}".`);
  }
  if (
    queryArg &&
    typeof queryArg === "object" &&
    typeof queryArg.text === "string"
  ) {
    return {
      ...queryArg,
      text: queryArg.text.replaceAll("public.", `"${schema}".`),
    };
  }
  return queryArg;
}

function scopeQueryable(target, schema) {
  const originalQuery = target.query.bind(target);
  target.query = (first, ...rest) =>
    originalQuery(rewritePublicSchema(first, schema), ...rest);
  return target;
}

test(
  "worker claims one page and includes adjacent historical context without completing it",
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

    await ensureVanillaPgShims(admin);
    await admin.query(`CREATE SCHEMA "${schema}"`);

    const pool = new pg.Pool(
      pgConnectionOptions({ options: `-c search_path=${schema},public` }),
    );
    const originalConnect = pool.connect.bind(pool);
    pool.connect = async (...args) => {
      const client = await originalConnect(...args);
      if (client && !client.__menaflowScoped) {
        client.__menaflowScoped = true;
        scopeQueryable(client, schema);
      }
      return client;
    };
    scopeQueryable(pool, schema);
    t.after(() => pool.end());

    await pool.query(`
      CREATE TABLE "${schema}".groups(
        id text,
        workspace_id text,
        instance_name text,
        parent_group_id text
      );
      CREATE TABLE "${schema}".selections(
        id text,
        workspace_id text,
        instance_name text,
        group_id text,
        selected boolean,
        link_automation text
      );
      CREATE TABLE "${schema}".mena_whatsapp_messages(
        id text primary key,
        workspace_id text,
        instance_name text,
        group_id text,
        source text,
        message_status text,
        message_timestamp timestamptz,
        created_at timestamptz,
        remote_message_id text,
        sender_id text,
        text_body text,
        caption text,
        media_available boolean,
        media_group_id text,
        media_group_source text,
        media_group_expected_count integer,
        reply_to_remote_id text,
        group_jid text
      );
      CREATE TABLE "${schema}".media(
        message_id text,
        workspace_id text,
        instance_name text,
        group_id text,
        download_status text,
        failure_reason text
      );
      INSERT INTO "${schema}".groups VALUES ('g', 'w', 'i', null);
      INSERT INTO "${schema}".selections VALUES ('s', 'w', 'i', 'g', true, 'auto');
      INSERT INTO "${schema}".mena_whatsapp_messages(
        id, workspace_id, instance_name, group_id, message_status, source,
        message_timestamp, created_at, sender_id
      )
      SELECT n::text, 'w', 'i', 'g', 'received', 'import',
             to_timestamp(n), now(), 'supplier'
      FROM generate_series(1, 61) n;
    `);

    for (const suffix of [
      "230708_whatsapp_association_queue",
      "230723_whatsapp_association_claim",
    ]) {
      const sql = readFileSync(
        new URL(
          `../../../../supabase/migrations/20261215${suffix}.sql`,
          import.meta.url,
        ),
        "utf8",
      ).replaceAll("public.", `"${schema}".`);
      await pool.query(sql);
    }

    const groups = pgTable("groups", {
      id: text("id"),
      workspaceId: text("workspace_id"),
      instanceName: text("instance_name"),
      parentGroupId: text("parent_group_id"),
    });
    const selections = pgTable("selections", {
      id: text("id"),
      workspaceId: text("workspace_id"),
      instanceName: text("instance_name"),
      groupId: text("group_id"),
      selected: boolean("selected"),
      linkAutomation: text("link_automation"),
    });
    const messages = pgTable("mena_whatsapp_messages", {
      id: text("id"),
      workspaceId: text("workspace_id"),
      instanceName: text("instance_name"),
      groupId: text("group_id"),
      source: text("source"),
      messageStatus: text("message_status"),
      messageTimestamp: timestamp("message_timestamp", { withTimezone: true }),
      createdAt: timestamp("created_at", { withTimezone: true }),
      remoteMessageId: text("remote_message_id"),
      senderId: text("sender_id"),
      textBody: text("text_body"),
      caption: text("caption"),
      mediaAvailable: boolean("media_available"),
      mediaGroupId: text("media_group_id"),
      mediaGroupSource: text("media_group_source"),
      mediaGroupExpectedCount: integer("media_group_expected_count"),
      replyToRemoteId: text("reply_to_remote_id"),
      groupJid: text("group_jid"),
    });

    const calls = [];
    const stub = (specifier, namedExports) => {
      t.mock.module(specifier, { namedExports });
    };
    stub("@workspace/db", {
      db: drizzle(pool),
      menaWhatsAppGroups: groups,
      menaWhatsAppGroupSelections: selections,
      menaWhatsAppMessages: messages,
    });
    stub("./whatsapp-sender-registry.ts", {
      getWhatsAppSenderAliasMap: async () => new Map(),
      getWhatsAppSenderPolicies: async () => new Map(),
    });
    stub("./whatsapp-content-associations.ts", {
      autoAcceptWhatsAppSuggestions: async (input) => {
        calls.push(input);
        return { acceptedCount: 0, messageIds: [] };
      },
    });
    stub("./whatsapp-association-context.ts", {
      SUGGESTION_CONTEXT_PROJECTION: getTableColumns(messages),
      summarizeWhatsAppMediaByMessage: async () => new Map(),
      loadExplicitReplyPeerRows: async () => [],
      toWhatsAppSuggestionMessage: (m) => ({
        ...m,
        messageTimestamp: m.messageTimestamp.toISOString(),
      }),
    });
    stub("./whatsapp-image-fingerprint.ts", {
      visionGroupingMode: () => "off",
    });
    stub("./logger.ts", {
      logger: {
        warn: ({ error }) => {
          throw error;
        },
        info() {},
      },
    });

    const prevQueue = process.env.WHATSAPP_ASSOCIATION_QUEUE;
    const prevLiveAfter = process.env.WHATSAPP_ASSOCIATION_LIVE_AFTER;
    t.after(() => {
      if (prevQueue === undefined)
        delete process.env.WHATSAPP_ASSOCIATION_QUEUE;
      else process.env.WHATSAPP_ASSOCIATION_QUEUE = prevQueue;
      if (prevLiveAfter === undefined) {
        delete process.env.WHATSAPP_ASSOCIATION_LIVE_AFTER;
      } else {
        process.env.WHATSAPP_ASSOCIATION_LIVE_AFTER = prevLiveAfter;
      }
    });
    process.env.WHATSAPP_ASSOCIATION_QUEUE = "true";
    process.env.WHATSAPP_ASSOCIATION_LIVE_AFTER = "2026-01-01T00:00:00Z";

    const { autoAcceptWhatsAppAssociationsForWorkspace: run } = await import(
      `./whatsapp-association-auto-accept.ts?t=${randomUUID()}`
    );

    await run("w");
    assert.equal(calls[0].linkAutomation, "suggest");
    assert.ok(calls[0].contextOnlyIds.has("61"));
    const completed = async () =>
      (
        await pool.query(
          `SELECT count(*)::int AS n FROM "${schema}".mena_whatsapp_association_queue WHERE status = 'completed'`,
        )
      ).rows[0].n;
    assert.equal(await completed(), 60);

    await run("w");
    assert.ok(calls[1].contextOnlyIds.has("60"));
    assert.equal(await completed(), 61);

    await run("w");
    assert.equal(calls.length, 2);
  },
);
