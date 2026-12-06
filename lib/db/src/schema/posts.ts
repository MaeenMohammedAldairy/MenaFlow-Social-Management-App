import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { workspaces } from "./workspaces.ts";

export const posts = pgTable("mena_posts", {
  id: text("id").primaryKey(),
  ownerId: text("owner_id").notNull(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "restrict" }),
  title: text("title").notNull().default(""),
  body: text("body").notNull().default(""),
  channels: jsonb("channels").$type<string[]>().notNull().default([]),
  status: text("status").notNull().default("draft"),
  sourceType: text("source_type").notNull().default("manual"),
  sourceMessageId: text("source_message_id"),
  sourceGroupJid: text("source_group_jid"),
  sourceMessageDate: timestamp("source_message_date", { withTimezone: true }),
  sourceText: text("source_text"),
  mediaUrls: jsonb("media_urls").$type<string[]>().notNull().default([]),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  autoPublish: boolean("auto_publish").notNull().default(false),
  autoPublishChannels: jsonb("auto_publish_channels").$type<string[]>().notNull().default([]),
  publishResults: jsonb("publish_results").$type<Record<string, unknown>>().notNull().default({}),
  /** Due time for status='scheduled'; the worker publishes rows once it passes. */
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
}, (table) => [
  index("mena_posts_workspace_created_idx").on(table.workspaceId, table.createdAt),
  index("mena_posts_status_scheduled_at_idx").on(table.status, table.scheduledAt),
  uniqueIndex("mena_posts_workspace_id_key").on(table.workspaceId, table.id),
]);

export const menaContentSettings = pgTable("mena_content_settings", {
  ownerId: text("owner_id").primaryKey(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "restrict" }),
  autoPublishEnabled: boolean("auto_publish_enabled").notNull().default(false),
  autoPublishChannels: jsonb("auto_publish_channels").$type<string[]>().notNull().default([]),
  enabledAt: timestamp("enabled_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex("mena_content_settings_workspace_key").on(table.workspaceId)]);


export const menaPostActivityEvents = pgTable("mena_post_activity_events", {
  id: text("id").primaryKey(),
  ownerId: text("owner_id").notNull(),
  workspaceId: text("workspace_id").notNull().references(() => workspaces.id, { onDelete: "restrict" }),
  postId: text("post_id")
    .notNull()
    .references(() => posts.id, { onDelete: "cascade" }),
  accountId: text("account_id"),
  channel: text("channel").notNull(),
  eventType: text("event_type").notNull(),
  actorId: text("actor_id").notNull(),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
}, (table) => [
  index("mena_post_activity_account_channel_time_idx").on(
    table.ownerId,
    table.accountId,
    table.channel,
    table.occurredAt,
  ),
  index("mena_post_activity_post_time_idx").on(
    table.ownerId,
    table.postId,
    table.occurredAt,
  ),
  index("mena_post_activity_workspace_time_idx").on(
    table.workspaceId,
    table.occurredAt,
  ),
]);

/**
 * Engagement for one published post, on one channel, as the platform last
 * reported it.
 *
 * Stored rather than fetched live because a card list renders dozens of posts:
 * a Graph call per card would be slow, rate-limited, and useless the moment Meta
 * is unreachable. A row here is a *snapshot* — `fetched_at` is what the UI reads
 * to say how old the numbers are, and it is never shown as a live figure.
 *
 * One row per post+channel+account. `(workspace_id, post_id, channel,
 * account_id)` is unique so the refresh is an upsert and a repeated refresh
 * cannot double-count a post.
 *
 * Every metric is nullable: Facebook gives impressions and reach, Instagram
 * gives likes and saves, and a channel that does not report a metric must be
 * distinguishable from one that reported zero.
 */
export const menaPostMetrics = pgTable(
  "mena_post_metrics",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    postId: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    /** The platform's page/account id the post was published as. */
    accountId: text("account_id").notNull(),
    /** The platform's own post id, so a refresh can ask for this exact object. */
    platformPostId: text("platform_post_id"),
    impressions: integer("impressions"),
    reach: integer("reach"),
    likes: integer("likes"),
    comments: integer("comments"),
    shares: integer("shares"),
    saves: integer("saves"),
    clicks: integer("clicks"),
    /** Pulled from the platform; `fetched_at` is when. */
    fetchedAt: timestamp("fetched_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** Why the last refresh failed, when it did. Cleared on success. */
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mena_post_metrics_post_channel_key").on(
      table.postId,
      table.channel,
      table.accountId,
    ),
    index("mena_post_metrics_workspace_fetched_idx").on(
      table.workspaceId,
      table.fetchedAt,
    ),
  ],
);

export type DbPost = typeof posts.$inferSelect;
export type InsertPost = typeof posts.$inferInsert;
