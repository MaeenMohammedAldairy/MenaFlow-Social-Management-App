/** Local-only integration: real PostgreSQL selection/pagination, mocked linking. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock, test } from "node:test";
import pg from "pg";
import {
  pgConnectionOptions,
  pgTestOptions,
} from "./test-support/pg-test-harness.mjs";
import { drizzle } from "drizzle-orm/node-postgres";
import {
  pgTable,
  text,
  boolean,
  timestamp,
  integer,
} from "drizzle-orm/pg-core";

test(
  "association scan pages selected communities' children with workspace and instance isolation",
  pgTestOptions(),
  async () => {
    const name = `menaflow_test_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client(pgConnectionOptions());
    await admin.connect();
    await admin.query(`CREATE SCHEMA "${name}"`);
    const pool = new pg.Pool(
      pgConnectionOptions({ options: `-c search_path=${name}` }),
    );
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
    const messages = pgTable("messages", {
      id: text("id"),
      workspaceId: text("workspace_id"),
      instanceName: text("instance_name"),
      groupId: text("group_id"),
      source: text("source"),
      messageType: text("message_type").notNull(),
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
      mediaGroupIndex: integer("media_group_index"),
      mediaDownloadStatus: text("media_download_status")
        .notNull()
        .default("not_required"),
      replyToRemoteId: text("reply_to_remote_id"),
      groupJid: text("group_jid"),
    });
    const media = pgTable("media", {
      messageId: text("message_id"),
      workspaceId: text("workspace_id"),
      instanceName: text("instance_name"),
      groupId: text("group_id"),
      downloadStatus: text("download_status"),
      failureReason: text("failure_reason"),
      // Content identity (Phase 2) reads the fingerprint + type per row.
      sha256: text("sha256"),
      mediaType: text("media_type"),
    });
    const visited = [],
      mocks = [];
    const prevVision = process.env.WHATSAPP_VISION_GROUPING_ENABLED;
    process.env.WHATSAPP_VISION_GROUPING_ENABLED = "false";
    try {
      await pool.query(`CREATE TABLE groups(id text,workspace_id text,instance_name text,parent_group_id text);
      CREATE TABLE selections(id text,workspace_id text,instance_name text,group_id text,selected boolean,link_automation text);
      CREATE TABLE messages(id text,workspace_id text,instance_name text,group_id text,source text,message_type text not null,message_status text,message_timestamp timestamptz,created_at timestamptz,remote_message_id text,sender_id text,text_body text,caption text,media_available boolean,media_group_id text,media_group_source text,media_group_expected_count integer,media_group_index integer,media_download_status text not null default 'not_required',reply_to_remote_id text,group_jid text);
      CREATE TABLE media(message_id text,workspace_id text,instance_name text,group_id text,download_status text,failure_reason text,sha256 text,media_type text);
      INSERT INTO groups VALUES ('parent','ws','inst',NULL), ('other','other','inst','parent'), ('wrong-inst','ws','other','parent');
      INSERT INTO groups SELECT 'child-'||lpad(n::text,3,'0'),'ws','inst','parent' FROM generate_series(1,45) n;
      INSERT INTO selections VALUES ('parent-s','ws','inst','parent',true,'auto'),('child-s','ws','inst','child-001',true,'auto');
      INSERT INTO messages(id,workspace_id,instance_name,group_id,message_type,message_status,message_timestamp,created_at)
        SELECT g.id||'-'||n,g.workspace_id,g.instance_name,g.id,'text','received',now(),now() FROM groups g CROSS JOIN generate_series(1,2) n;`);
      const realDbSchema = await import("@workspace/db/schema");
      mocks.push(
        mock.module("@workspace/db", {
          namedExports: {
            ...realDbSchema,
            db: drizzle(pool),
            menaWhatsAppGroups: groups,
            menaWhatsAppGroupSelections: selections,
            menaWhatsAppMessages: messages,
            menaWhatsAppMessageMedia: media,
          },
        }),
      );
      const realAssociations =
        await import("./whatsapp-content-associations.ts");
      mocks.push(
        mock.module("./whatsapp-content-associations.ts", {
          namedExports: {
            ...realAssociations,
            autoAcceptWhatsAppSuggestions: async ({ workspaceId, groupId }) => {
              visited.push(`${workspaceId}:${groupId}`);
              return { acceptedCount: 0, messageIds: [] };
            },
          },
        }),
      );
      mocks.push(
        mock.module("./logger.ts", {
          namedExports: {
            logger: {
              info() {},
              warn(error) {
                throw new Error(error.error?.stack ?? JSON.stringify(error));
              },
            },
          },
        }),
      );
      const { autoAcceptWhatsAppAssociationsForWorkspace } =
        await import("./whatsapp-association-auto-accept.ts");
      for (let i = 0; i < 3; i++)
        await autoAcceptWhatsAppAssociationsForWorkspace("ws");
      assert.equal(visited.length, 46); // 45 children plus the parent
      assert.equal(new Set(visited).size, 46);
      assert.ok(visited.includes("ws:child-001"));
      assert.ok(!visited.includes("ws:wrong-inst"));
      assert.ok(!visited.includes("ws:other"));
    } finally {
      if (prevVision === undefined)
        delete process.env.WHATSAPP_VISION_GROUPING_ENABLED;
      else process.env.WHATSAPP_VISION_GROUPING_ENABLED = prevVision;
      for (const item of mocks.reverse()) item.restore();
      await pool.end();
      await admin.query(`DROP SCHEMA "${name}" CASCADE`);
      await admin.end();
    }
  },
);
