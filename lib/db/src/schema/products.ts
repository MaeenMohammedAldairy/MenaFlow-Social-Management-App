import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  boolean,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  integer,
} from "drizzle-orm/pg-core";
import { posts } from "./posts.ts";
import { menaWhatsAppGroups, menaWhatsAppMessages } from "./social.ts";
import { workspaces } from "./workspaces.ts";

/**
 * One structured fact about a product — a feature, a specification or an
 * accessory — kept with the words that prove it. `verified: false` means the
 * value is a lead the merchant must confirm, never catalog truth.
 */
export type ProductFactRecord = {
  value: string;
  sourceId: string | null;
  quote: string | null;
  start: number | null;
  end: number | null;
  verified: boolean;
};

export type ProductPriceStatus =
  "confirmed" | "unquoted" | "ambiguous" | "missing";

/**
 * Why an extraction job ended, mirrored from
 * `api-server/src/lib/product-extraction-reasons.ts`. Kept as a literal here so
 * the schema stays free of a cross-package import; the runtime module is the one
 * that validates and names these.
 */
export type ProductExtractionReasonCode =
  | "RECORDED"
  | "SKIPPED_MESSAGE_UNRECEIVABLE"
  | "SKIPPED_ALREADY_COVERED"
  | "FAILED_ASSOCIATED_MESSAGE_UNAVAILABLE"
  | "SKIPPED_ALBUM_MEDIA_ORPHANED"
  | "WAITING_MEDIA"
  | "FAILED_MEDIA_UNRECOVERABLE"
  | "SKIPPED_MEDIA_EXPIRED"
  | "RECORDED_MEDIA_PARTIAL"
  | "RECORDED_ASSOCIATION_PENDING"
  | "RECORDED_ALBUM_COMPLETE"
  | "RECORDED_ALBUM_SEALED_PARTIAL"
  | "RECORDED_ALBUM_MEMBER_DELETED"
  | "RECORDED_ALBUM_MEDIA_UNKNOWN"
  | "WAITING_ASSOCIATION"
  | "REEXTRACTED_GROUP_GROWN"
  | "NEEDS_TEXT"
  | "FAILED_MODEL_RESPONSE"
  | "PAUSED_AI_QUOTA"
  | "FAILED_PERSISTENCE";

export type ProductSupplierRole = "supplier" | "buyer" | "unknown";
export type ProductSupplierTrust = "trusted" | "normal" | "muted";
export type ProductSupplierOfferStatus = "active" | "superseded" | "expired";
export type ProductExtractionIntent =
  "offer" | "inquiry" | "complaint" | "chat" | "unknown";
export type ProductMatchSignal =
  | "exact_sku"
  | "exact_name"
  | "alias_match"
  | "category_match"
  | "supplier_match"
  | "price_match"
  | "fuzzy_match";

/**
 * A supplier is a workspace-level identity, not one sender row inside one
 * group. Group memberships below retain the concrete WhatsApp sender key
 * (including its phone/LID twin) that proved this supplier was present.
 */
export const menaProductSuppliers = pgTable(
  "mena_product_suppliers",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    identityKey: text("identity_key").notNull(),
    phoneDigits: text("phone_digits"),
    lidId: text("lid_id"),
    displayName: text("display_name"),
    role: text("role")
      .$type<ProductSupplierRole>()
      .notNull()
      .default("unknown"),
    trust: text("trust")
      .$type<ProductSupplierTrust>()
      .notNull()
      .default("normal"),
    preferredPriceLabel: text("preferred_price_label"),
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
    uniqueIndex("mena_product_suppliers_workspace_id_key").on(
      table.workspaceId,
      table.id,
    ),
    uniqueIndex("mena_product_suppliers_workspace_identity_key").on(
      table.workspaceId,
      table.identityKey,
    ),
    index("mena_product_suppliers_workspace_phone_idx").on(
      table.workspaceId,
      table.phoneDigits,
    ),
    index("mena_product_suppliers_workspace_lid_idx").on(
      table.workspaceId,
      table.lidId,
    ),
    check(
      "mena_product_suppliers_role_check",
      sql`${table.role} IN ('supplier', 'buyer', 'unknown')`,
    ),
    check(
      "mena_product_suppliers_trust_check",
      sql`${table.trust} IN ('trusted', 'normal', 'muted')`,
    ),
  ],
);

export const menaProductSupplierGroupMemberships = pgTable(
  "mena_product_supplier_group_memberships",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    supplierId: text("supplier_id").notNull(),
    instanceName: text("instance_name").notNull(),
    groupId: text("group_id").notNull(),
    senderKey: text("sender_key").notNull(),
    senderId: text("sender_id"),
    phoneDigits: text("phone_digits"),
    lidId: text("lid_id"),
    displayName: text("display_name"),
    role: text("role")
      .$type<ProductSupplierRole>()
      .notNull()
      .default("unknown"),
    trust: text("trust")
      .$type<ProductSupplierTrust>()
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
    uniqueIndex("mena_product_supplier_memberships_workspace_id_key").on(
      table.workspaceId,
      table.id,
    ),
    uniqueIndex("mena_product_supplier_memberships_identity_key").on(
      table.workspaceId,
      table.supplierId,
      table.instanceName,
      table.groupId,
      table.senderKey,
    ),
    index("mena_product_supplier_memberships_group_idx").on(
      table.workspaceId,
      table.instanceName,
      table.groupId,
    ),
    index("mena_product_supplier_memberships_sender_idx").on(
      table.workspaceId,
      table.senderKey,
    ),
    foreignKey({
      columns: [table.workspaceId, table.supplierId],
      foreignColumns: [
        menaProductSuppliers.workspaceId,
        menaProductSuppliers.id,
      ],
      name: "mena_product_supplier_memberships_supplier_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.groupId, table.workspaceId, table.instanceName],
      foreignColumns: [
        menaWhatsAppGroups.id,
        menaWhatsAppGroups.workspaceId,
        menaWhatsAppGroups.instanceName,
      ],
      name: "mena_product_supplier_memberships_group_fk",
    })
      .onDelete("restrict")
      .onUpdate("cascade"),
    check(
      "mena_product_supplier_memberships_role_check",
      sql`${table.role} IN ('supplier', 'buyer', 'unknown')`,
    ),
    check(
      "mena_product_supplier_memberships_trust_check",
      sql`${table.trust} IN ('trusted', 'normal', 'muted')`,
    ),
  ],
);

/**
 * One supplier's offer for a product. `product_id` stays nullable until the
 * merchant creates the draft because extraction currently forces review;
 * `suggestion_id` is the durable provenance that lets approval link the offer.
 */
export const menaProductSupplierOffers = pgTable(
  "mena_product_supplier_offers",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    supplierId: text("supplier_id").notNull(),
    productId: text("product_id").references(() => products.id, {
      onDelete: "cascade",
    }),
    suggestionId: text("suggestion_id"),
    label: text("label"),
    price: numeric("price", { precision: 12, scale: 2 }),
    currency: text("currency"),
    rawPriceText: text("raw_price_text"),
    status: text("status")
      .$type<ProductSupplierOfferStatus>()
      .notNull()
      .default("active"),
    confidence: numeric("confidence", { precision: 5, scale: 4 }),
    observedAt: timestamp("observed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mena_product_supplier_offers_workspace_id_key").on(
      table.workspaceId,
      table.id,
    ),
    index("mena_product_supplier_offers_product_status_observed_idx").on(
      table.workspaceId,
      table.productId,
      table.status,
      table.observedAt,
    ),
    index("mena_product_supplier_offers_supplier_product_idx").on(
      table.workspaceId,
      table.supplierId,
      table.productId,
    ),
    index("mena_product_supplier_offers_suggestion_idx").on(
      table.workspaceId,
      table.suggestionId,
    ),
    foreignKey({
      columns: [table.workspaceId, table.supplierId],
      foreignColumns: [
        menaProductSuppliers.workspaceId,
        menaProductSuppliers.id,
      ],
      name: "mena_product_supplier_offers_supplier_fk",
    }).onDelete("cascade"),
    // The product FK is declared on `product_id` above with a lazy column
    // reference for the same mutual-reference reason as the preferred offer.
    check(
      "mena_product_supplier_offers_price_check",
      sql`${table.price} IS NULL OR ${table.price} >= 0`,
    ),
    check(
      "mena_product_supplier_offers_currency_check",
      sql`${table.currency} IS NULL OR ${table.currency} ~ '^[A-Z]{3}$'`,
    ),
    check(
      "mena_product_supplier_offers_price_currency_check",
      sql`${table.price} IS NULL OR ${table.currency} IS NOT NULL`,
    ),
    check(
      "mena_product_supplier_offers_status_check",
      sql`${table.status} IN ('active', 'superseded', 'expired')`,
    ),
    check(
      "mena_product_supplier_offers_confidence_check",
      sql`${table.confidence} IS NULL OR (${table.confidence} >= 0 AND ${table.confidence} <= 1)`,
    ),
    check(
      "mena_product_supplier_offers_expiry_check",
      sql`${table.expiresAt} IS NULL OR ${table.expiresAt} >= ${table.observedAt}`,
    ),
  ],
);

export const products = pgTable(
  "mena_products",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    sku: text("sku"),
    name: text("name").notNull(),
    normalizedName: text("normalized_name"),
    category: text("category"),
    supplierId: text("supplier_id"),
    // No Drizzle FK here: products and supplier offers reference each other,
    // and modelling both directions makes TypeScript infer both tables as
    // `any`. The migration installs `mena_products_preferred_offer_fk`
    // (set null); the application only ever writes an offer from the same
    // workspace and clears it through that constraint.
    preferredOfferId: text("preferred_offer_id"),
    sourceTrust: text("source_trust")
      .$type<"merchant" | "customer" | "unknown">()
      .notNull()
      .default("merchant"),
    lastExtractionSuggestionId: text("last_extraction_suggestion_id"),
    updatedBy: text("updated_by"),
    updatedReason: text("updated_reason"),
    aliases: jsonb("aliases").$type<string[]>().notNull().default([]),
    description: text("description").notNull().default(""),
    price: numeric("price", { precision: 12, scale: 2 }),
    currency: text("currency"),
    /**
     * What the merchant paid for one unit, in the same currency as `price`.
     *
     * Deliberately its own column and not derived from orders: most merchants
     * never record a purchase order per unit, and a margin that needs data they
     * do not have is a margin nobody reads. Null means "not known", which the UI
     * shows as such rather than as a 100% margin.
     */
    costPrice: numeric("cost_price", { precision: 12, scale: 2 }),
    /**
     * Native north/south prices (strict plan Phase 5). Yemeni merchants
     * quote one price for الشمال (usually YER) and another for الجنوب/عدن,
     * often in different currencies; until now the second price could only
     * live as a review-time price option and the merchant had to choose one
     * to keep. These are first-class fields next to `price`, with the same
     * null-means-unknown semantics. NOTE: columns land via
     * supabase/migrations/20261222016000_product_regional_prices.sql (local
     * until the owner applies it with this batch).
     */
    priceNorth: numeric("price_north", { precision: 12, scale: 2 }),
    currencyNorth: text("currency_north"),
    priceSouth: numeric("price_south", { precision: 12, scale: 2 }),
    currencySouth: text("currency_south"),
    /** The merchant's own words for the number («25 ألف»), never rewritten. */
    rawPriceText: text("raw_price_text"),
    priceStatus: text("price_status").$type<ProductPriceStatus>(),
    features: jsonb("features")
      .$type<ProductFactRecord[]>()
      .notNull()
      .default([]),
    specifications: jsonb("specifications")
      .$type<ProductFactRecord[]>()
      .notNull()
      .default([]),
    accessories: jsonb("accessories")
      .$type<ProductFactRecord[]>()
      .notNull()
      .default([]),
    availability: text("availability")
      .$type<"unknown" | "in_stock" | "out_of_stock" | "preorder">()
      .notNull()
      .default("unknown"),
    inventoryTracked: boolean("inventory_tracked").notNull().default(false),
    stockOnHand: integer("stock_on_hand").notNull().default(0),
    stockReserved: integer("stock_reserved").notNull().default(0),
    lowStockThreshold: integer("low_stock_threshold").notNull().default(0),
    status: text("status")
      .$type<"draft" | "active" | "archived">()
      .notNull()
      .default("draft"),
    mediaUrls: jsonb("media_urls").$type<string[]>().notNull().default([]),
    /**
     * The merchant's approved post text, or null for "compose it from the
     * product". Kept on the product — not on the publication job — so the same
     * text is what the preview shows, what the share sheet sends and what the
     * queue publishes. It is absent from `parseProductInput` on purpose: a
     * normal product save must never be able to erase it.
     */
    postText: text("post_text"),
    postTextSource: text("post_text_source").$type<"ai" | "manual">(),
    postTextMeta: jsonb("post_text_meta").$type<{
      model?: string;
      provider?: string;
      generatedAt?: string;
      promptVersion?: string;
    }>(),
    postTextUpdatedAt: timestamp("post_text_updated_at", {
      withTimezone: true,
    }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mena_products_workspace_id_key").on(
      table.workspaceId,
      table.id,
    ),
    uniqueIndex("mena_products_workspace_sku_key")
      .on(table.workspaceId, table.sku)
      .where(sql`${table.sku} IS NOT NULL`),
    index("mena_products_workspace_status_updated_idx").on(
      table.workspaceId,
      table.status,
      table.updatedAt,
    ),
    index("mena_products_workspace_normalized_name_idx").on(
      table.workspaceId,
      table.normalizedName,
    ),
    check(
      "mena_products_availability_check",
      sql`${table.availability} IN ('unknown', 'in_stock', 'out_of_stock', 'preorder')`,
    ),
    check(
      "mena_products_source_trust_check",
      sql`${table.sourceTrust} IN ('merchant', 'customer', 'unknown')`,
    ),
    check(
      "mena_products_post_text_check",
      sql`${table.postTextSource} IS NULL OR ${table.postTextSource} IN ('ai', 'manual')`,
    ),
    check(
      "mena_products_post_text_pair_check",
      sql`(${table.postText} IS NULL) = (${table.postTextSource} IS NULL)`,
    ),
    check(
      "mena_products_status_check",
      sql`${table.status} IN ('draft', 'active', 'archived')`,
    ),
    check(
      "mena_products_inventory_check",
      sql`${table.stockOnHand} >= 0 AND ${table.stockReserved} >= 0 AND ${table.stockReserved} <= ${table.stockOnHand} AND ${table.lowStockThreshold} >= 0`,
    ),
    check(
      "mena_products_price_check",
      sql`${table.price} IS NULL OR ${table.price} >= 0`,
    ),
    // A negative cost is not a cost; a cost with no price is not measurable, and
    // storing one would leave a margin that can never be computed.
    check(
      "mena_products_cost_price_check",
      sql`${table.costPrice} IS NULL OR (${table.costPrice} >= 0 AND ${table.price} IS NOT NULL)`,
    ),
    check(
      "mena_products_currency_check",
      sql`${table.currency} IS NULL OR ${table.currency} ~ '^[A-Z]{3}$'`,
    ),
    check(
      "mena_products_price_north_check",
      sql`${table.priceNorth} IS NULL OR (${table.priceNorth} >= 0 AND ${table.currencyNorth} IS NOT NULL)`,
    ),
    check(
      "mena_products_currency_north_check",
      sql`${table.currencyNorth} IS NULL OR ${table.currencyNorth} ~ '^[A-Z]{3}$'`,
    ),
    check(
      "mena_products_price_south_check",
      sql`${table.priceSouth} IS NULL OR (${table.priceSouth} >= 0 AND ${table.currencySouth} IS NOT NULL)`,
    ),
    check(
      "mena_products_currency_south_check",
      sql`${table.currencySouth} IS NULL OR ${table.currencySouth} ~ '^[A-Z]{3}$'`,
    ),
    check(
      "mena_products_price_currency_check",
      sql`${table.price} IS NULL OR ${table.currency} IS NOT NULL`,
    ),
    check(
      "mena_products_price_status_check",
      sql`${table.priceStatus} IS NULL OR ${table.priceStatus} IN ('confirmed', 'unquoted', 'ambiguous', 'missing')`,
    ),
    check(
      "mena_products_category_check",
      sql`${table.category} IS NULL OR (char_length(${table.category}) > 0 AND char_length(${table.category}) <= 120)`,
    ),
    check(
      "mena_products_preferred_offer_pair_check",
      sql`${table.preferredOfferId} IS NULL OR ${table.supplierId} IS NOT NULL`,
    ),
    foreignKey({
      columns: [table.workspaceId, table.supplierId],
      foreignColumns: [
        menaProductSuppliers.workspaceId,
        menaProductSuppliers.id,
      ],
      name: "mena_products_supplier_fk",
    }).onDelete("set null"),
    // The preferred-offer FK lives only in the SQL migration (see the column
    // above): modelling both directions of the products/supplier-offers
    // reference in Drizzle makes TypeScript infer both tables as `any`.
  ],
);

export const inventoryMovementTypes = [
  "opening_balance",
  "adjustment",
  "reservation",
  "release",
  "shipment",
  "return",
] as const;

export type InventoryMovementType = (typeof inventoryMovementTypes)[number];

export const menaInventoryMovements = pgTable(
  "mena_inventory_movements",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    productId: text("product_id").notNull(),
    orderId: text("order_id"),
    actorId: text("actor_id").notNull(),
    type: text("type").$type<InventoryMovementType>().notNull(),
    stockDelta: integer("stock_delta").notNull().default(0),
    reservedDelta: integer("reserved_delta").notNull().default(0),
    reason: text("reason").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("mena_inventory_movements_workspace_product_created_idx").on(
      table.workspaceId,
      table.productId,
      table.createdAt,
    ),
    foreignKey({
      columns: [table.workspaceId, table.productId],
      foreignColumns: [products.workspaceId, products.id],
      name: "mena_inventory_movements_product_fk",
    }),
    check(
      "mena_inventory_movements_type_check",
      sql`${table.type} IN ('opening_balance', 'adjustment', 'reservation', 'release', 'shipment', 'return')`,
    ),
    check(
      "mena_inventory_movements_delta_check",
      sql`${table.stockDelta} <> 0 OR ${table.reservedDelta} <> 0`,
    ),
  ],
);

export const productPosts = pgTable(
  "mena_product_posts",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    productId: text("product_id").notNull(),
    postId: text("post_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mena_product_posts_workspace_product_post_key").on(
      table.workspaceId,
      table.productId,
      table.postId,
    ),
    index("mena_product_posts_workspace_post_idx").on(
      table.workspaceId,
      table.postId,
    ),
    foreignKey({
      columns: [table.workspaceId, table.productId],
      foreignColumns: [products.workspaceId, products.id],
      name: "mena_product_posts_product_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.workspaceId, table.postId],
      foreignColumns: [posts.workspaceId, posts.id],
      name: "mena_product_posts_post_fk",
    }).onDelete("cascade"),
  ],
);

export const productExtractionSuggestions = pgTable(
  "mena_product_extraction_suggestions",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /**
     * Hash of the message ids that were read. It identifies *what was read*, so
     * it must not be unique: a group that gains a message gets a new source key
     * while staying the same product group.
     */
    sourceKey: text("source_key").notNull(),
    /**
     * Identity of the product group itself (album id, accepted bundle id, or the
     * single message). One suggestion per group per version — the version chain,
     * not a pile of near-duplicate cards.
     */
    groupKey: text("group_key").notNull(),
    version: integer("version").notNull().default(1),
    /**
     * Ordinal of this item inside the group's answer, 1-based, matching
     * `mena_product_extraction_sources.item_index`. A group may be several
     * products at once, so the version alone cannot identify one suggestion —
     * and a replayed run must still collide with exactly one row.
     */
    itemIndex: integer("item_index").notNull().default(1),
    previousSuggestionId: text("previous_suggestion_id"),
    senderRole: text("sender_role")
      .$type<"merchant" | "customer" | "unknown">()
      .notNull()
      .default("unknown"),
    matchStrategy: text("match_strategy"),
    matchedProductId: text("matched_product_id"),
    matchScore: numeric("match_score", { precision: 5, scale: 4 }),
    extractionInputHash: text("extraction_input_hash"),
    rulesetVersion: text("ruleset_version").notNull().default("v1"),
    modelVersion: text("model_version"),
    /** Which instruction produced this row, so a prompt change is measurable. */
    promptVersion: text("prompt_version"),
    /**
     * What happened to the photos of the group: `included` when they went into
     * the same call as the text, `partial` when some were lost, `pending` when
     * the offer was stored while a download was still running. Without it a
     * text-only extraction is indistinguishable from a full one.
     */
    mediaState: text("media_state")
      .$type<"not_applicable" | "included" | "partial" | "pending" | "lost">()
      .notNull()
      .default("not_applicable"),
    overrideReason: text("override_reason"),
    classification: text("classification")
      .$type<"product" | "not_product">()
      .notNull()
      .default("product"),
    category: text("category"),
    intent: text("intent")
      .$type<ProductExtractionIntent>()
      .notNull()
      .default("unknown"),
    supplierId: text("supplier_id"),
    extractedData: jsonb("extracted_data")
      .$type<Record<string, unknown>>()
      .notNull(),
    evidence: jsonb("evidence")
      .$type<Record<string, string | null>>()
      .notNull()
      .default({}),
    confidence: jsonb("confidence")
      .$type<Record<string, number>>()
      .notNull()
      .default({}),
    aiModel: text("ai_model").notNull(),
    /**
     * Whether the extraction met the completeness licence (every required
     * field present, quoted, and at high confidence) when it was stored.
     * Persisted so filters and metrics never recompute it from JSON.
     */
    complete: boolean("complete").notNull().default(false),
    status: text("status")
      .$type<
        | "review"
        | "draft_created"
        | "possible_duplicate"
        | "dismissed"
        | "superseded"
        | "update_proposed"
        | "accepted_update"
        | "rejected_update"
      >()
      .notNull()
      .default("review"),
    /** Status retained when a suggestion is dismissed so recovery preserves duplicate/update safeguards. */
    dismissedFromStatus: text("dismissed_from_status").$type<
      | "review"
      | "possible_duplicate"
      | "superseded"
      | "update_proposed"
      | "accepted_update"
      | "rejected_update"
    >(),
    fieldReview: jsonb("field_review")
      .$type<Record<string, boolean>>()
      .notNull()
      .default({}),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    productId: text("product_id").references(() => products.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mena_product_extraction_workspace_id_key").on(
      table.workspaceId,
      table.id,
    ),
    // A source key is a record of what was read, so it is looked up but no
    // longer unique: uniqueness on it is what made a second version of the
    // same group impossible and regrouping look like a new product.
    index("mena_product_extraction_workspace_source_key_idx").on(
      table.workspaceId,
      table.sourceKey,
    ),
    uniqueIndex("mena_product_extraction_group_version_key").on(
      table.workspaceId,
      table.groupKey,
      table.version,
      table.itemIndex,
    ),
    index("mena_product_extraction_group_idx").on(
      table.workspaceId,
      table.groupKey,
    ),
    index("mena_product_extraction_workspace_status_created_idx").on(
      table.workspaceId,
      table.status,
      table.createdAt,
    ),
    check(
      "mena_product_extraction_suggestion_media_state_check",
      sql`${table.mediaState} IN ('not_applicable', 'included', 'partial', 'pending', 'lost')`,
    ),
    check(
      "mena_product_extraction_status_check",
      sql`${table.status} IN ('review', 'draft_created', 'possible_duplicate', 'dismissed', 'superseded', 'update_proposed', 'accepted_update', 'rejected_update')`,
    ),
    check(
      "mena_product_extraction_classification_check",
      sql`${table.classification} IN ('product', 'not_product')`,
    ),
    check(
      "mena_product_extraction_sender_role_check",
      sql`${table.senderRole} IN ('merchant', 'customer', 'unknown')`,
    ),
    check(
      "mena_product_extraction_category_check",
      sql`${table.category} IS NULL OR (char_length(${table.category}) > 0 AND char_length(${table.category}) <= 120)`,
    ),
    check(
      "mena_product_extraction_intent_check",
      sql`${table.intent} IN ('offer', 'inquiry', 'complaint', 'chat', 'unknown')`,
    ),
    foreignKey({
      columns: [table.workspaceId, table.supplierId],
      foreignColumns: [
        menaProductSuppliers.workspaceId,
        menaProductSuppliers.id,
      ],
      name: "mena_product_extraction_suggestions_supplier_fk",
    }).onDelete("set null"),
    /**
     * One predecessor per item per version. The item's place is part of the key
     * because a group may answer with several products at one version, and a
     * three-column key would let only the first of them be written — the second
     * insert would be refused by the index rather than stored.
     */
    uniqueIndex("mena_product_extraction_version_key").on(
      table.workspaceId,
      table.previousSuggestionId,
      table.version,
      table.itemIndex,
    ),
  ],
);

export const productExtractionSources = pgTable(
  "mena_product_extraction_sources",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    suggestionId: text("suggestion_id"),
    messageId: text("message_id")
      .notNull()
      .references(() => menaWhatsAppMessages.id, { onDelete: "cascade" }),
    itemIndex: integer("item_index").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mena_product_extraction_source_workspace_message_key").on(
      table.workspaceId,
      table.messageId,
      table.suggestionId,
      table.itemIndex,
    ),
    index("mena_product_extraction_source_suggestion_idx").on(
      table.workspaceId,
      table.suggestionId,
    ),
    foreignKey({
      columns: [table.workspaceId, table.suggestionId],
      foreignColumns: [
        productExtractionSuggestions.workspaceId,
        productExtractionSuggestions.id,
      ],
      name: "mena_product_extraction_source_suggestion_fk",
    }).onDelete("cascade"),
  ],
);

export const whatsappProductExtractionJobs = pgTable(
  "mena_whatsapp_product_extraction_jobs",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    messageId: text("message_id")
      .notNull()
      .references(() => menaWhatsAppMessages.id, { onDelete: "cascade" }),
    status: text("status")
      .$type<
        | "pending"
        | "processing"
        | "waiting_media"
        | "waiting_association"
        | "complete"
        | "review"
        | "failed"
      >()
      .notNull()
      .default("pending"),
    stage: text("stage")
      .$type<
        "received" | "media" | "association" | "extraction" | "persistence"
      >()
      .notNull()
      .default("received"),
    attempts: integer("attempts").notNull().default(0),
    /** Monotonic revision of requested work, independent of suggestion version. */
    requestGeneration: integer("request_generation").notNull().default(0),
    /** Identifies a worker claim so a superseded run cannot finish a newer one. */
    claimToken: text("claim_token"),
    rulesetVersion: text("ruleset_version").notNull().default("v1"),
    /**
     * Why the job ended, at every terminal transition. `lastError` can only
     * carry a failure, so "nothing to do" and "we dropped your message" were
     * indistinguishable — which is how two price-bearing merchant messages
     * disappeared behind a silent `complete`.
     */
    reasonCode: text("reason_code").$type<ProductExtractionReasonCode>(),
    /** Which instruction produced the answer; a prompt change stays measurable. */
    promptVersion: text("prompt_version"),
    /**
     * What the model actually returned, for the handful of seconds it matters:
     * a rejected answer cannot be diagnosed from a thrown error message alone.
     */
    rawExtractionResponse: jsonb("raw_extraction_response").$type<Record<
      string,
      unknown
    > | null>(),
    dedupeKey: text("dedupe_key"),
    idempotencyKey: text("idempotency_key"),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    deadLetterAt: timestamp("dead_letter_at", { withTimezone: true }),
    nextRunAt: timestamp("next_run_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mena_whatsapp_product_extraction_job_workspace_id_key").on(
      table.workspaceId,
      table.id,
    ),
    uniqueIndex("mena_whatsapp_product_extraction_job_message_key").on(
      table.workspaceId,
      table.messageId,
    ),
    index("mena_whatsapp_product_extraction_job_queue_idx").on(
      table.status,
      table.nextRunAt,
      table.createdAt,
    ),
    uniqueIndex("mena_whatsapp_product_extraction_job_dedupe_key").on(
      table.workspaceId,
      table.dedupeKey,
    ),
    check(
      "mena_whatsapp_product_extraction_job_status_check",
      sql`${table.status} IN ('pending', 'processing', 'waiting_media', 'waiting_association', 'complete', 'review', 'failed')`,
    ),
    check(
      "mena_whatsapp_product_extraction_job_stage_check",
      sql`${table.stage} IN ('received', 'media', 'association', 'extraction', 'persistence')`,
    ),
    // Every terminal transition names its reason, and the database agrees: a
    // reason written here that the table would reject is worse than no check,
    // because `product-extraction-reasons.ts` would then be the only truth and a
    // typo in a new code would surface as a failed job. The list is compared
    // against `EXTRACTION_REASON_CODES` by product-extraction-db-contract.test.mjs.
    check(
      "mena_whatsapp_product_extraction_job_reason_check",
      sql`${table.reasonCode} IS NULL OR ${table.reasonCode} IN ('RECORDED', 'RECORDED_ALBUM_COMPLETE', 'RECORDED_ALBUM_SEALED_PARTIAL', 'RECORDED_ALBUM_MEMBER_DELETED', 'RECORDED_ALBUM_MEDIA_UNKNOWN', 'SKIPPED_MESSAGE_UNRECEIVABLE', 'SKIPPED_ALREADY_COVERED', 'FAILED_ASSOCIATED_MESSAGE_UNAVAILABLE', 'SKIPPED_ALBUM_MEDIA_ORPHANED', 'WAITING_MEDIA', 'FAILED_MEDIA_UNRECOVERABLE', 'SKIPPED_MEDIA_EXPIRED', 'RECORDED_MEDIA_PARTIAL', 'RECORDED_ASSOCIATION_PENDING', 'WAITING_ASSOCIATION', 'REEXTRACTED_GROUP_GROWN', 'NEEDS_TEXT', 'FAILED_MODEL_RESPONSE', 'PAUSED_AI_QUOTA', 'FAILED_PERSISTENCE')`,
    ),
  ],
);

export const productPublicationJobs = pgTable(
  "mena_product_publication_jobs",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    requestKey: text("request_key").notNull(),
    productId: text("product_id").notNull(),
    channel: text("channel").$type<"facebook" | "instagram">().notNull(),
    accountId: text("account_id").notNull(),
    status: text("status")
      .$type<
        "queued" | "processing" | "published" | "failed" | "action_required"
      >()
      .notNull()
      .default("queued"),
    attempts: integer("attempts").notNull().default(0),
    postId: text("post_id").references(() => posts.id, {
      onDelete: "set null",
    }),
    permalink: text("permalink"),
    lastError: text("last_error"),
    nextRunAt: timestamp("next_run_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mena_product_publication_job_id_workspace_key").on(
      table.workspaceId,
      table.id,
    ),
    uniqueIndex("mena_product_publication_job_request_product_channel_key").on(
      table.workspaceId,
      table.requestKey,
      table.productId,
      table.channel,
      table.accountId,
    ),
    index("mena_product_publication_job_queue_idx").on(
      table.status,
      table.nextRunAt,
      table.createdAt,
    ),
    index("mena_product_publication_job_product_idx").on(
      table.workspaceId,
      table.productId,
      table.createdAt,
    ),
    foreignKey({
      columns: [table.workspaceId, table.productId],
      foreignColumns: [products.workspaceId, products.id],
      name: "mena_product_publication_job_product_fk",
    }).onDelete("cascade"),
    check(
      "mena_product_publication_job_channel_check",
      sql`${table.channel} IN ('facebook', 'instagram')`,
    ),
    check(
      "mena_product_publication_job_status_check",
      sql`${table.status} IN ('queued', 'processing', 'published', 'failed', 'action_required')`,
    ),
  ],
);

/** Append-only audit of every product field change, whatever its source. */
export const menaProductChanges = pgTable(
  "mena_product_changes",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    productId: text("product_id").notNull(),
    field: text("field").notNull(),
    beforeValue: jsonb("before_value"),
    afterValue: jsonb("after_value"),
    sourceType: text("source_type")
      .$type<"manual" | "extraction" | "order" | "publication">()
      .notNull(),
    sourceId: text("source_id"),
    actorId: text("actor_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mena_product_changes_workspace_id_key").on(
      table.workspaceId,
      table.id,
    ),
    index("mena_product_changes_product_created_idx").on(
      table.workspaceId,
      table.productId,
      table.createdAt,
    ),
    foreignKey({
      columns: [table.workspaceId, table.productId],
      foreignColumns: [products.workspaceId, products.id],
      name: "mena_product_changes_product_fk",
    }).onDelete("cascade"),
    check(
      "mena_product_changes_source_type_check",
      sql`${table.sourceType} IN ('manual', 'extraction', 'order', 'publication')`,
    ),
  ],
);

/** A merchant-facing diff proposed from a later message. Never applied automatically. */
export const menaProductChangeProposals = pgTable(
  "mena_product_change_proposals",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    productId: text("product_id").notNull(),
    suggestionId: text("suggestion_id").notNull(),
    diff: jsonb("diff").$type<Record<string, unknown>>().notNull(),
    status: text("status")
      .$type<"proposed" | "accepted" | "rejected" | "expired">()
      .notNull()
      .default("proposed"),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mena_product_change_proposals_workspace_id_key").on(
      table.workspaceId,
      table.id,
    ),
    uniqueIndex("mena_product_change_proposals_suggestion_idx").on(
      table.workspaceId,
      table.suggestionId,
    ),
    foreignKey({
      columns: [table.workspaceId, table.productId],
      foreignColumns: [products.workspaceId, products.id],
      name: "mena_product_change_proposals_product_fk",
    }).onDelete("cascade"),
    check(
      "mena_product_change_proposals_status_check",
      sql`${table.status} IN ('proposed', 'accepted', 'rejected', 'expired')`,
    ),
  ],
);

/** Why a suggestion was matched (or not) to an existing product. */
export const menaProductMatchCandidates = pgTable(
  "mena_product_match_candidates",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    suggestionId: text("suggestion_id").notNull(),
    productId: text("product_id").notNull(),
    strategy: text("strategy").notNull(),
    score: numeric("score", { precision: 5, scale: 4 }).notNull(),
    reasons: jsonb("reasons").$type<string[]>().notNull().default([]),
    signals: jsonb("signals")
      .$type<ProductMatchSignal[]>()
      .notNull()
      .default([]),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mena_product_match_candidates_workspace_id_key").on(
      table.workspaceId,
      table.id,
    ),
    index("mena_product_match_candidates_suggestion_idx").on(
      table.workspaceId,
      table.suggestionId,
    ),
    foreignKey({
      columns: [table.workspaceId, table.suggestionId],
      foreignColumns: [
        productExtractionSuggestions.workspaceId,
        productExtractionSuggestions.id,
      ],
      name: "mena_product_match_candidates_suggestion_fk",
    }).onDelete("cascade"),
  ],
);

/** Lifecycle events used by the queue strip, reports and diagnostics. */
export const menaProductExtractionEvents = pgTable(
  "mena_product_extraction_events",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    jobId: text("job_id"),
    suggestionId: text("suggestion_id"),
    event: text("event").notNull(),
    context: jsonb("context")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("mena_product_extraction_events_workspace_created_idx").on(
      table.workspaceId,
      table.event,
      table.createdAt,
    ),
  ],
);

/** Provider event keys already accepted; blocks duplicate webhook deliveries. */
export const menaWebhookIdempotency = pgTable(
  "mena_webhook_idempotency",
  {
    id: text("id").primaryKey(),
    provider: text("provider").notNull(),
    eventKey: text("event_key").notNull(),
    workspaceId: text("workspace_id").references(() => workspaces.id, {
      onDelete: "cascade",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("mena_webhook_idempotency_provider_event_key").on(
      table.provider,
      table.eventKey,
    ),
    index("mena_webhook_idempotency_created_idx").on(table.createdAt),
  ],
);

export type Product = typeof products.$inferSelect;
