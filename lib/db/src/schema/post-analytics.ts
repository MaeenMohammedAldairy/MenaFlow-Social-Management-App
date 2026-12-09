import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { posts } from "./posts.ts";
import { workspaces } from "./workspaces.ts";

/** One durable record per actual platform post/account, not per channel intent. */
export const menaPostPublications = pgTable(
  "mena_post_publications",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    postId: text("post_id").notNull(),
    channel: text("channel").$type<"facebook" | "instagram">().notNull(),
    accountId: text("account_id").notNull(),
    platformPostId: text("platform_post_id").notNull(),
    permalinkUrl: text("permalink_url"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    syncStatus: text("sync_status")
      .$type<"never" | "success" | "failed">()
      .notNull()
      .default("never"),
    syncError: text("sync_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "mena_post_publications_channel_check",
      sql`${table.channel} IN ('facebook', 'instagram')`,
    ),
    check(
      "mena_post_publications_sync_status_check",
      sql`${table.syncStatus} IN ('never', 'success', 'failed')`,
    ),
    foreignKey({
      name: "mena_post_publications_workspace_post_fk",
      columns: [table.workspaceId, table.postId],
      foreignColumns: [posts.workspaceId, posts.id],
    }).onDelete("cascade"),
    uniqueIndex("mena_post_publications_workspace_id_key").on(
      table.workspaceId,
      table.id,
    ),
    uniqueIndex("mena_post_publications_external_key").on(
      table.workspaceId,
      table.channel,
      table.accountId,
      table.platformPostId,
    ),
    index("mena_post_publications_workspace_post_idx").on(
      table.workspaceId,
      table.postId,
      table.channel,
    ),
    index("mena_post_publications_workspace_account_idx").on(
      table.workspaceId,
      table.accountId,
      table.channel,
    ),
  ],
);

export type MetricAvailability =
  "available" | "unsupported" | "unavailable" | "failed" | "not_collected";

/** Append-only, long-form metric history. `null` is never encoded as zero. */
export const menaPostMetricSnapshots = pgTable(
  "mena_post_metric_snapshots",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    publicationId: text("publication_id").notNull(),
    metricName: text("metric_name").notNull(),
    metricValue: integer("metric_value"),
    availability: text("availability").$type<MetricAvailability>().notNull(),
    collectedAt: timestamp("collected_at", { withTimezone: true }).notNull(),
    sourceAt: timestamp("source_at", { withTimezone: true }),
    sourceMetricName: text("source_metric_name"),
    sourceMetadata: jsonb("source_metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
  },
  (table) => [
    check(
      "mena_post_metric_snapshots_metric_name_check",
      sql`${table.metricName} IN ('impressions', 'video_views', 'reach', 'likes', 'comments', 'shares', 'saves', 'clicks')`,
    ),
    check(
      "mena_post_metric_snapshots_availability_check",
      sql`${table.availability} IN ('available', 'unsupported', 'unavailable', 'failed', 'not_collected')`,
    ),
    check(
      "mena_post_metric_snapshots_value_state_check",
      sql`(${table.availability} = 'available' AND ${table.metricValue} IS NOT NULL AND ${table.metricValue} >= 0) OR (${table.availability} <> 'available' AND ${table.metricValue} IS NULL)`,
    ),
    foreignKey({
      name: "mena_post_metric_snapshots_workspace_publication_fk",
      columns: [table.workspaceId, table.publicationId],
      foreignColumns: [
        menaPostPublications.workspaceId,
        menaPostPublications.id,
      ],
    }).onDelete("cascade"),
    uniqueIndex("mena_post_metric_snapshots_idempotency_key").on(
      table.publicationId,
      table.metricName,
      table.collectedAt,
    ),
    index("mena_post_metric_snapshots_workspace_time_idx").on(
      table.workspaceId,
      table.collectedAt,
    ),
    index("mena_post_metric_snapshots_publication_time_idx").on(
      table.publicationId,
      table.collectedAt,
      table.metricName,
    ),
  ],
);
