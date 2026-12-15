import { mock } from "node:test";
import { getTableColumns } from "drizzle-orm";
import {
  pgTable,
  text,
  boolean,
  timestamp,
  integer,
} from "drizzle-orm/pg-core";

// Optional isolated SQL integration suite: install @electric-sql/pglite locally.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
test("worker claims one page and includes adjacent historical context without completing it", async (t) => {
  if (!mock.module) return t.skip("requires --experimental-test-module-mocks");
  const pkg = "@electric-sql/pglite";
  try {
    import.meta.resolve(pkg);
  } catch {
    return t.skip("PGlite not installed");
  }
  const { PGlite } = await import(pkg);
  const { drizzle } = await import("drizzle-orm/pglite");
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role;
CREATE TABLE groups(id text,workspace_id text,instance_name text,parent_group_id text);
      CREATE TABLE selections(id text,workspace_id text,instance_name text,group_id text,selected boolean,link_automation text);
      CREATE TABLE mena_whatsapp_messages(id text primary key,workspace_id text,instance_name text,group_id text,source text,message_status text,message_timestamp timestamptz,created_at timestamptz,remote_message_id text,sender_id text,text_body text,caption text,media_available boolean,media_group_id text,media_group_source text,media_group_expected_count integer,reply_to_remote_id text,group_jid text);
      CREATE TABLE media(message_id text,workspace_id text,instance_name text,group_id text,download_status text,failure_reason text);
insert into groups values ('g','w','i',null);insert into selections values ('s','w','i','g',true,'auto');
insert into mena_whatsapp_messages(id,workspace_id,instance_name,group_id,message_status,source,message_timestamp,created_at,sender_id) select n::text,'w','i','g','received','import',to_timestamp(n),now(),'supplier' from generate_series(1,61)n;`);
  for (const s of [
    "230708_whatsapp_association_queue",
    "230723_whatsapp_association_claim",
  ])
    await db.exec(
      readFileSync(
        new URL(
          "../../../../supabase/migrations/20261215" + s + ".sql",
          import.meta.url,
        ),
        "utf8",
      ),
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
  function stub(path, namedExports) {
    t.mock.module(path, { namedExports });
  }
  stub("@workspace/db", {
    db: drizzle(db),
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
  stub("./whatsapp-image-fingerprint.ts", { visionGroupingMode: () => "off" });
  stub("./logger.ts", {
    logger: {
      warn: ({ error }) => {
        throw error;
      },
      info() {},
    },
  });
  process.env.WHATSAPP_ASSOCIATION_QUEUE = "true";
  process.env.WHATSAPP_ASSOCIATION_LIVE_AFTER = "2026-01-01T00:00:00Z";
  const { autoAcceptWhatsAppAssociationsForWorkspace: run } =
    await import("./whatsapp-association-auto-accept.ts");
  await run("w");
  assert.equal(calls[0].linkAutomation, "suggest");
  assert.ok(calls[0].contextOnlyIds.has("61"));
  const completed = async () =>
    (
      await db.query(
        "select count(*)::int n from mena_whatsapp_association_queue where status='completed'",
      )
    ).rows[0].n;
  assert.equal(await completed(), 60);
  await run("w");
  assert.ok(calls[1].contextOnlyIds.has("60"));
  assert.equal(await completed(), 61);
  await run("w");
  assert.equal(calls.length, 2);
});
