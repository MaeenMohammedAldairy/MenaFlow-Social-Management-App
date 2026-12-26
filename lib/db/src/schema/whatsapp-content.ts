import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { menaWhatsAppGroups, menaWhatsAppMessages, menaWhatsAppMessageMedia } from "./social.ts";
import { workspaces } from "./workspaces.ts";
import { sql } from "drizzle-orm";

export type WhatsAppContentAssociationDecisionValue = "accepted" | "rejected" | "dismissed";
export type WhatsAppSenderRole = "supplier" | "buyer" | "unknown";
export type WhatsAppSenderTrust = "trusted" | "normal" | "muted";
export type WhatsAppLinkCandidateStatus = "pending" | "accepted" | "dismissed" | "superseded";

export const menaWhatsAppContentAssociations = pgTable(
  "mena_whatsapp_content_associations",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "restrict" }),
    instanceName: text("instance_name").notNull(),
    groupId: text("group_id").notNull(),
    leftMessageId: text("left_message_id")
      .notNull()
      .references(() => menaWhatsAppMessages.id, { onDelete: "restrict" }),
    rightMessageId: text("right_message_id")
      .notNull()
      .references(() => menaWhatsAppMessages.id, { onDelete: "restrict" }),
    decision: text("decision")
      .$type<"accepted" | "rejected" | "dismissed">()
      .notNull(),
    contentBundleId: text("content_bundle_id"),
    decidedBy: text("decided_by").notNull(),
    /**
     * Why this decision was made, as the deciding code saw it: the rule, the
     * confidence, the matched words and codes, the coverage, the notes.
     *
     * The candidate table already carried this while a pair was pending, but a
     * pending row is consumed when the pair is decided — so an accepted edge
     * kept only "accepted" and lost the evidence behind it. That made an
     * automatic link unauditable: answering "why is this photo on this ad?"
     * meant re-deriving the score by hand from fingerprints and text.
     */
    evidence: jsonb("evidence").$type<Record<string, unknown> | null>(),
    /** The confidence the deciding code reported, kept next to its evidence. */
    confidence: real("confidence"),
    /** The rule that produced the edge (`vision`, `proximity`, `reply`, …). */
    rule: text("rule"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mena_whatsapp_content_associations_pair_key").on(
      table.workspaceId,
      table.instanceName,
      table.groupId,
      table.leftMessageId,
      table.rightMessageId,
    ),
    index("mena_whatsapp_content_associations_bundle_idx").on(
      table.workspaceId,
      table.instanceName,
      table.groupId,
      table.contentBundleId,
    ),
    foreignKey({
      columns: [table.groupId, table.workspaceId, table.instanceName],
      foreignColumns: [
        menaWhatsAppGroups.id,
        menaWhatsAppGroups.workspaceId,
        menaWhatsAppGroups.instanceName,
      ],
      name: "mena_whatsapp_content_associations_group_fk",
    }).onDelete("restrict").onUpdate("cascade"),
    check(
      "mena_whatsapp_content_associations_pair_order_check",
      sql`${table.leftMessageId} < ${table.rightMessageId}`,
    ),
    check(
      "mena_whatsapp_content_associations_decision_check",
      sql`(${table.decision} = 'accepted' AND ${table.contentBundleId} IS NOT NULL) OR (${table.decision} IN ('rejected', 'dismissed') AND ${table.contentBundleId} IS NULL)`,
    ),
  ],
);

/**
 * Canonical sender registry per group: links a WhatsApp `@lid` to its phone
 * identity when both were observed together, and records whether the merchant
 * trusts this author as a supplier (or mutes a buyer/chatter).
 */
export const menaWhatsAppSenders = pgTable(
  "mena_whatsapp_senders",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "restrict" }),
    instanceName: text("instance_name").notNull(),
    groupId: text("group_id").notNull(),
    /** Canonical identity: `phone:<digits>` or `lid:<id>`. */
    senderKey: text("sender_key").notNull(),
    phoneDigits: text("phone_digits"),
    lidId: text("lid_id"),
    displayName: text("display_name"),
    role: text("role")
      .$type<"supplier" | "buyer" | "unknown">()
      .notNull()
      .default("unknown"),
    trust: text("trust")
      .$type<"trusted" | "normal" | "muted">()
      .notNull()
      .default("normal"),
    productMessageCount: integer("product_message_count").notNull().default(0),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mena_whatsapp_senders_key").on(
      table.workspaceId,
      table.instanceName,
      table.groupId,
      table.senderKey,
    ),
    index("mena_whatsapp_senders_group_idx").on(
      table.workspaceId,
      table.instanceName,
      table.groupId,
    ),
    foreignKey({
      columns: [table.groupId, table.workspaceId, table.instanceName],
      foreignColumns: [
        menaWhatsAppGroups.id,
        menaWhatsAppGroups.workspaceId,
        menaWhatsAppGroups.instanceName,
      ],
      name: "mena_whatsapp_senders_group_fk",
    }).onDelete("restrict").onUpdate("cascade"),
    check(
      "mena_whatsapp_senders_role_check",
      sql`${table.role} IN ('supplier', 'buyer', 'unknown')`,
    ),
    check(
      "mena_whatsapp_senders_trust_check",
      sql`${table.trust} IN ('trusted', 'normal', 'muted')`,
    ),
  ],
);

/**
 * Persisted link-review candidates with their structured evidence.
 *
 * Candidate generation happens on the queue pass (never recomputed on every
 * page GET); `GET /social/whatsapp/link-reviews` is a dumb paginated read over
 * this table joined with message/media previews.
 */
export const menaWhatsAppLinkCandidates = pgTable(
  "mena_whatsapp_link_candidates",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "restrict" }),
    instanceName: text("instance_name").notNull(),
    groupId: text("group_id").notNull(),
    sourceMessageId: text("source_message_id")
      .notNull()
      .references(() => menaWhatsAppMessages.id, { onDelete: "cascade" }),
    candidateMessageId: text("candidate_message_id")
      .notNull()
      .references(() => menaWhatsAppMessages.id, { onDelete: "cascade" }),
    candidateGroupKey: text("candidate_group_key").notNull(),
    candidateMediaGroupId: text("candidate_media_group_id"),
    reason: text("reason").notNull(),
    rule: text("rule").notNull(),
    confidence: real("confidence").notNull().default(0),
    autoAcceptable: boolean("auto_acceptable").notNull().default(false),
    evidence: jsonb("evidence")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    status: text("status")
      .$type<"pending" | "accepted" | "dismissed" | "superseded">()
      .notNull()
      .default("pending"),
    engineVersion: text("engine_version").notNull().default("v2"),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mena_whatsapp_link_candidates_pair_key").on(
      table.workspaceId,
      table.instanceName,
      table.groupId,
      table.sourceMessageId,
      table.candidateGroupKey,
      table.engineVersion,
    ),
    index("mena_whatsapp_link_candidates_inbox_idx").on(
      table.workspaceId,
      table.status,
      table.updatedAt,
    ),
    index("mena_whatsapp_link_candidates_group_idx").on(
      table.workspaceId,
      table.instanceName,
      table.groupId,
      table.status,
    ),
    foreignKey({
      columns: [table.groupId, table.workspaceId, table.instanceName],
      foreignColumns: [
        menaWhatsAppGroups.id,
        menaWhatsAppGroups.workspaceId,
        menaWhatsAppGroups.instanceName,
      ],
      name: "mena_whatsapp_link_candidates_group_fk",
    }).onDelete("restrict").onUpdate("cascade"),
    check(
      "mena_whatsapp_link_candidates_status_check",
      sql`${table.status} IN ('pending', 'accepted', 'dismissed', 'superseded')`,
    ),
  ],
);

/**
 * Photo/message-level split of a content bundle (A7): a mixed-product album
 * photo unchecked by the merchant is detached from that bundle so it is read
 * and published as its own offer instead of being folded into the majority.
 */
export const menaWhatsAppBundleMemberOverrides = pgTable(
  "mena_whatsapp_bundle_member_overrides",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "restrict" }),
    bundleId: text("bundle_id").notNull(),
    messageId: text("message_id")
      .notNull()
      .references(() => menaWhatsAppMessages.id, { onDelete: "cascade" }),
    included: boolean("included").notNull(),
    coverMediaId: text("cover_media_id").references(() => menaWhatsAppMessageMedia.id, { onDelete: "set null" }),
    primaryAd: boolean("primary_ad").notNull().default(false),
    movedToBundleId: text("moved_to_bundle_id"),
    decidedBy: text("decided_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check("wa_member_choice_state", sql`(${table.included} AND ${table.movedToBundleId} IS NULL) OR
      (NOT ${table.included} AND NOT ${table.primaryAd} AND ${table.coverMediaId} IS NULL AND ${table.movedToBundleId} IS DISTINCT FROM ${table.bundleId})`),
    uniqueIndex("wa_member_one_cover").on(table.workspaceId,table.bundleId).where(sql`${table.coverMediaId} IS NOT NULL`),
    uniqueIndex("wa_member_one_ad").on(table.workspaceId,table.bundleId).where(sql`${table.primaryAd}`),
    uniqueIndex("wa_member_one_move").on(table.workspaceId,table.messageId).where(sql`${table.movedToBundleId} IS NOT NULL`),
    index("wa_member_cover_fk").on(table.coverMediaId),
    uniqueIndex("mena_whatsapp_bundle_member_overrides_key").on(
      table.workspaceId,
      table.bundleId,
      table.messageId,
    ),
    index("mena_whatsapp_bundle_member_overrides_message_idx").on(
      table.workspaceId,
      table.messageId,
    ),
  ],
);

/**
 * Server-only work queue for WhatsApp content association (originally added in
 * `20261215230708_whatsapp_association_queue.sql` and indexed further in
 * `20261215230723_whatsapp_association_claim.sql`).
 */
export const menaWhatsAppAssociationQueue = pgTable(
  "mena_whatsapp_association_queue",
  {
    messageId: text("message_id")
      .primaryKey()
      .references(() => menaWhatsAppMessages.id, {
        onUpdate: "cascade",
        onDelete: "cascade",
      }),
    status: text("status")
      .$type<"pending" | "processing" | "waiting" | "failed" | "completed">()
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    availableAt: timestamp("available_at", { withTimezone: true }).defaultNow(),
    claimToken: uuid("claim_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    index("mena_wa_assoc_due")
      .on(table.availableAt, table.messageId)
      .where(
        sql`${table.status} IN ('pending','waiting','failed') AND ${table.availableAt} IS NOT NULL`,
      ),
    index("mena_wa_assoc_expired")
      .on(table.leaseUntil)
      .where(sql`${table.status} = 'processing'`),
    index("mena_wa_assoc_token")
      .on(table.claimToken)
      .where(sql`${table.status} = 'processing'`),
    check(
      "mena_whatsapp_association_queue_status_check",
      sql`${table.status} IN ('pending','processing','waiting','failed','completed')`,
    ),
    check(
      "mena_whatsapp_association_queue_attempts_check",
      sql`${table.attempts} >= 0`,
    ),
    check(
      "mena_whatsapp_association_queue_claim_token_check",
      sql`(${table.status} = 'processing') = (${table.claimToken} IS NOT NULL)`,
    ),
    check(
      "mena_whatsapp_association_queue_lease_until_check",
      sql`(${table.status} = 'processing') = (${table.leaseUntil} IS NOT NULL)`,
    ),
    check(
      "mena_whatsapp_association_queue_completed_at_check",
      sql`(${table.status} = 'completed') = (${table.completedAt} IS NOT NULL)`,
    ),
    check(
      "mena_whatsapp_association_queue_available_at_check",
      sql`${table.status} NOT IN ('pending','waiting') OR ${table.availableAt} IS NOT NULL`,
    ),
  ],
);
