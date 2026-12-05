CREATE TABLE "mena_whatsapp_bundle_member_overrides" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"bundle_id" text NOT NULL,
	"message_id" text NOT NULL,
	"included" boolean NOT NULL,
	"decided_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mena_whatsapp_link_candidates" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"instance_name" text NOT NULL,
	"group_id" text NOT NULL,
	"source_message_id" text NOT NULL,
	"candidate_message_id" text NOT NULL,
	"candidate_group_key" text NOT NULL,
	"candidate_media_group_id" text,
	"reason" text NOT NULL,
	"rule" text NOT NULL,
	"confidence" real DEFAULT 0 NOT NULL,
	"auto_acceptable" boolean DEFAULT false NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"engine_version" text DEFAULT 'v2' NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mena_whatsapp_link_candidates_status_check" CHECK ("mena_whatsapp_link_candidates"."status" IN ('pending', 'accepted', 'dismissed', 'superseded'))
);
--> statement-breakpoint
CREATE TABLE "mena_whatsapp_senders" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"instance_name" text NOT NULL,
	"group_id" text NOT NULL,
	"sender_key" text NOT NULL,
	"phone_digits" text,
	"lid_id" text,
	"display_name" text,
	"role" text DEFAULT 'unknown' NOT NULL,
	"trust" text DEFAULT 'normal' NOT NULL,
	"product_message_count" integer DEFAULT 0 NOT NULL,
	"last_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mena_whatsapp_senders_role_check" CHECK ("mena_whatsapp_senders"."role" IN ('supplier', 'buyer', 'unknown')),
	CONSTRAINT "mena_whatsapp_senders_trust_check" CHECK ("mena_whatsapp_senders"."trust" IN ('trusted', 'normal', 'muted'))
);
--> statement-breakpoint
ALTER TABLE "mena_whatsapp_content_associations" DROP CONSTRAINT "mena_whatsapp_content_associations_decision_check";--> statement-breakpoint
ALTER TABLE "mena_whatsapp_group_selections" ADD COLUMN "link_automation" text DEFAULT 'auto' NOT NULL;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_bundle_member_overrides" ADD CONSTRAINT "mena_whatsapp_bundle_member_overrides_workspace_id_mena_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."mena_workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_bundle_member_overrides" ADD CONSTRAINT "mena_whatsapp_bundle_member_overrides_message_id_mena_whatsapp_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."mena_whatsapp_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_link_candidates" ADD CONSTRAINT "mena_whatsapp_link_candidates_workspace_id_mena_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."mena_workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_link_candidates" ADD CONSTRAINT "mena_whatsapp_link_candidates_source_message_id_mena_whatsapp_messages_id_fk" FOREIGN KEY ("source_message_id") REFERENCES "public"."mena_whatsapp_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_link_candidates" ADD CONSTRAINT "mena_whatsapp_link_candidates_candidate_message_id_mena_whatsapp_messages_id_fk" FOREIGN KEY ("candidate_message_id") REFERENCES "public"."mena_whatsapp_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_link_candidates" ADD CONSTRAINT "mena_whatsapp_link_candidates_group_fk" FOREIGN KEY ("group_id","workspace_id","instance_name") REFERENCES "public"."mena_whatsapp_groups"("id","workspace_id","instance_name") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_senders" ADD CONSTRAINT "mena_whatsapp_senders_workspace_id_mena_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."mena_workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_senders" ADD CONSTRAINT "mena_whatsapp_senders_group_fk" FOREIGN KEY ("group_id","workspace_id","instance_name") REFERENCES "public"."mena_whatsapp_groups"("id","workspace_id","instance_name") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mena_whatsapp_bundle_member_overrides_key" ON "mena_whatsapp_bundle_member_overrides" USING btree ("workspace_id","bundle_id","message_id");--> statement-breakpoint
CREATE INDEX "mena_whatsapp_bundle_member_overrides_message_idx" ON "mena_whatsapp_bundle_member_overrides" USING btree ("workspace_id","message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mena_whatsapp_link_candidates_pair_key" ON "mena_whatsapp_link_candidates" USING btree ("workspace_id","instance_name","group_id","source_message_id","candidate_group_key","engine_version");--> statement-breakpoint
CREATE INDEX "mena_whatsapp_link_candidates_inbox_idx" ON "mena_whatsapp_link_candidates" USING btree ("workspace_id","status","updated_at");--> statement-breakpoint
CREATE INDEX "mena_whatsapp_link_candidates_group_idx" ON "mena_whatsapp_link_candidates" USING btree ("workspace_id","instance_name","group_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "mena_whatsapp_senders_key" ON "mena_whatsapp_senders" USING btree ("workspace_id","instance_name","group_id","sender_key");--> statement-breakpoint
CREATE INDEX "mena_whatsapp_senders_group_idx" ON "mena_whatsapp_senders" USING btree ("workspace_id","instance_name","group_id");--> statement-breakpoint
ALTER TABLE "mena_whatsapp_group_selections" ADD CONSTRAINT "mena_whatsapp_group_selections_link_automation_check" CHECK ("mena_whatsapp_group_selections"."link_automation" IN ('auto', 'suggest', 'manual'));--> statement-breakpoint
ALTER TABLE "mena_whatsapp_content_associations" ADD CONSTRAINT "mena_whatsapp_content_associations_decision_check" CHECK (("mena_whatsapp_content_associations"."decision" = 'accepted' AND "mena_whatsapp_content_associations"."content_bundle_id" IS NOT NULL) OR ("mena_whatsapp_content_associations"."decision" IN ('rejected', 'dismissed') AND "mena_whatsapp_content_associations"."content_bundle_id" IS NULL));