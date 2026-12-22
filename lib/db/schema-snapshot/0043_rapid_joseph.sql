CREATE TABLE "mena_product_supplier_group_memberships" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"supplier_id" text NOT NULL,
	"instance_name" text NOT NULL,
	"group_id" text NOT NULL,
	"sender_key" text NOT NULL,
	"sender_id" text,
	"phone_digits" text,
	"lid_id" text,
	"display_name" text,
	"role" text DEFAULT 'unknown' NOT NULL,
	"trust" text DEFAULT 'normal' NOT NULL,
	"product_message_count" integer DEFAULT 0 NOT NULL,
	"last_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mena_product_supplier_memberships_role_check" CHECK ("mena_product_supplier_group_memberships"."role" IN ('supplier', 'buyer', 'unknown')),
	CONSTRAINT "mena_product_supplier_memberships_trust_check" CHECK ("mena_product_supplier_group_memberships"."trust" IN ('trusted', 'normal', 'muted'))
);
--> statement-breakpoint
CREATE TABLE "mena_product_supplier_offers" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"supplier_id" text NOT NULL,
	"product_id" text,
	"suggestion_id" text,
	"label" text,
	"price" numeric(12, 2),
	"currency" text,
	"raw_price_text" text,
	"status" text DEFAULT 'active' NOT NULL,
	"confidence" numeric(5, 4),
	"observed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mena_product_supplier_offers_price_check" CHECK ("mena_product_supplier_offers"."price" IS NULL OR "mena_product_supplier_offers"."price" >= 0),
	CONSTRAINT "mena_product_supplier_offers_currency_check" CHECK ("mena_product_supplier_offers"."currency" IS NULL OR "mena_product_supplier_offers"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "mena_product_supplier_offers_price_currency_check" CHECK ("mena_product_supplier_offers"."price" IS NULL OR "mena_product_supplier_offers"."currency" IS NOT NULL),
	CONSTRAINT "mena_product_supplier_offers_status_check" CHECK ("mena_product_supplier_offers"."status" IN ('active', 'superseded', 'expired')),
	CONSTRAINT "mena_product_supplier_offers_confidence_check" CHECK ("mena_product_supplier_offers"."confidence" IS NULL OR ("mena_product_supplier_offers"."confidence" >= 0 AND "mena_product_supplier_offers"."confidence" <= 1)),
	CONSTRAINT "mena_product_supplier_offers_expiry_check" CHECK ("mena_product_supplier_offers"."expires_at" IS NULL OR "mena_product_supplier_offers"."expires_at" >= "mena_product_supplier_offers"."observed_at")
);
--> statement-breakpoint
CREATE TABLE "mena_product_suppliers" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"identity_key" text NOT NULL,
	"phone_digits" text,
	"lid_id" text,
	"display_name" text,
	"role" text DEFAULT 'unknown' NOT NULL,
	"trust" text DEFAULT 'normal' NOT NULL,
	"preferred_price_label" text,
	"product_message_count" integer DEFAULT 0 NOT NULL,
	"last_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mena_product_suppliers_role_check" CHECK ("mena_product_suppliers"."role" IN ('supplier', 'buyer', 'unknown')),
	CONSTRAINT "mena_product_suppliers_trust_check" CHECK ("mena_product_suppliers"."trust" IN ('trusted', 'normal', 'muted'))
);
--> statement-breakpoint
ALTER TABLE "mena_operator_audit_events" DROP CONSTRAINT "mena_operator_audit_events_action_check";--> statement-breakpoint
ALTER TABLE "mena_product_match_candidates" ADD COLUMN "signals" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "mena_product_extraction_suggestions" ADD COLUMN "category" text;--> statement-breakpoint
ALTER TABLE "mena_product_extraction_suggestions" ADD COLUMN "intent" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "mena_product_extraction_suggestions" ADD COLUMN "supplier_id" text;--> statement-breakpoint
ALTER TABLE "mena_product_extraction_suggestions" ADD COLUMN "complete" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mena_products" ADD COLUMN "category" text;--> statement-breakpoint
ALTER TABLE "mena_products" ADD COLUMN "supplier_id" text;--> statement-breakpoint
ALTER TABLE "mena_products" ADD COLUMN "preferred_offer_id" text;--> statement-breakpoint
ALTER TABLE "mena_product_supplier_group_memberships" ADD CONSTRAINT "mena_product_supplier_group_memberships_workspace_id_mena_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."mena_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mena_product_supplier_group_memberships" ADD CONSTRAINT "mena_product_supplier_memberships_supplier_fk" FOREIGN KEY ("workspace_id","supplier_id") REFERENCES "public"."mena_product_suppliers"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mena_product_supplier_group_memberships" ADD CONSTRAINT "mena_product_supplier_memberships_group_fk" FOREIGN KEY ("group_id","workspace_id","instance_name") REFERENCES "public"."mena_whatsapp_groups"("id","workspace_id","instance_name") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "mena_product_supplier_offers" ADD CONSTRAINT "mena_product_supplier_offers_workspace_id_mena_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."mena_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mena_product_supplier_offers" ADD CONSTRAINT "mena_product_supplier_offers_product_id_mena_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."mena_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mena_product_supplier_offers" ADD CONSTRAINT "mena_product_supplier_offers_supplier_fk" FOREIGN KEY ("workspace_id","supplier_id") REFERENCES "public"."mena_product_suppliers"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mena_product_suppliers" ADD CONSTRAINT "mena_product_suppliers_workspace_id_mena_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."mena_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mena_product_supplier_memberships_workspace_id_key" ON "mena_product_supplier_group_memberships" USING btree ("workspace_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "mena_product_supplier_memberships_identity_key" ON "mena_product_supplier_group_memberships" USING btree ("workspace_id","supplier_id","instance_name","group_id","sender_key");--> statement-breakpoint
CREATE INDEX "mena_product_supplier_memberships_group_idx" ON "mena_product_supplier_group_memberships" USING btree ("workspace_id","instance_name","group_id");--> statement-breakpoint
CREATE INDEX "mena_product_supplier_memberships_sender_idx" ON "mena_product_supplier_group_memberships" USING btree ("workspace_id","sender_key");--> statement-breakpoint
CREATE UNIQUE INDEX "mena_product_supplier_offers_workspace_id_key" ON "mena_product_supplier_offers" USING btree ("workspace_id","id");--> statement-breakpoint
CREATE INDEX "mena_product_supplier_offers_product_status_observed_idx" ON "mena_product_supplier_offers" USING btree ("workspace_id","product_id","status","observed_at");--> statement-breakpoint
CREATE INDEX "mena_product_supplier_offers_supplier_product_idx" ON "mena_product_supplier_offers" USING btree ("workspace_id","supplier_id","product_id");--> statement-breakpoint
CREATE INDEX "mena_product_supplier_offers_suggestion_idx" ON "mena_product_supplier_offers" USING btree ("workspace_id","suggestion_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mena_product_suppliers_workspace_id_key" ON "mena_product_suppliers" USING btree ("workspace_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "mena_product_suppliers_workspace_identity_key" ON "mena_product_suppliers" USING btree ("workspace_id","identity_key");--> statement-breakpoint
CREATE INDEX "mena_product_suppliers_workspace_phone_idx" ON "mena_product_suppliers" USING btree ("workspace_id","phone_digits");--> statement-breakpoint
CREATE INDEX "mena_product_suppliers_workspace_lid_idx" ON "mena_product_suppliers" USING btree ("workspace_id","lid_id");--> statement-breakpoint
ALTER TABLE "mena_product_extraction_suggestions" ADD CONSTRAINT "mena_product_extraction_suggestions_supplier_fk" FOREIGN KEY ("workspace_id","supplier_id") REFERENCES "public"."mena_product_suppliers"("workspace_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mena_products" ADD CONSTRAINT "mena_products_supplier_fk" FOREIGN KEY ("workspace_id","supplier_id") REFERENCES "public"."mena_product_suppliers"("workspace_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mena_product_extraction_suggestions" ADD CONSTRAINT "mena_product_extraction_category_check" CHECK ("mena_product_extraction_suggestions"."category" IS NULL OR (char_length("mena_product_extraction_suggestions"."category") > 0 AND char_length("mena_product_extraction_suggestions"."category") <= 120));--> statement-breakpoint
ALTER TABLE "mena_product_extraction_suggestions" ADD CONSTRAINT "mena_product_extraction_intent_check" CHECK ("mena_product_extraction_suggestions"."intent" IN ('offer', 'inquiry', 'complaint', 'chat', 'unknown'));--> statement-breakpoint
ALTER TABLE "mena_products" ADD CONSTRAINT "mena_products_category_check" CHECK ("mena_products"."category" IS NULL OR (char_length("mena_products"."category") > 0 AND char_length("mena_products"."category") <= 120));--> statement-breakpoint
ALTER TABLE "mena_products" ADD CONSTRAINT "mena_products_preferred_offer_pair_check" CHECK ("mena_products"."preferred_offer_id" IS NULL OR "mena_products"."supplier_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "mena_operator_audit_events" ADD CONSTRAINT "mena_operator_audit_events_action_check" CHECK ("mena_operator_audit_events"."action" IN ('plan.activate', 'plan.self_change', 'extraction.job_requeue'));