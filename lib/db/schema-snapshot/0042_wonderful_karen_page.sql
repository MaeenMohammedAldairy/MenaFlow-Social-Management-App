CREATE TABLE "mena_whatsapp_group_status_events" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"instance_name" text NOT NULL,
	"group_jid" text NOT NULL,
	"group_id" text,
	"from_status" text,
	"to_status" text NOT NULL,
	"changed_by" text,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mena_whatsapp_group_jids" ADD COLUMN "status" text DEFAULT 'discovered' NOT NULL;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_group_jids" ADD COLUMN "status_changed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_group_jids" ADD COLUMN "status_changed_by" text;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_group_jids" ADD COLUMN "status_reason" text;--> statement-breakpoint
CREATE INDEX "mena_whatsapp_group_status_events_scope_idx" ON "mena_whatsapp_group_status_events" USING btree ("workspace_id","instance_name","group_jid","created_at");--> statement-breakpoint
CREATE INDEX "mena_whatsapp_group_jids_status_idx" ON "mena_whatsapp_group_jids" USING btree ("workspace_id","instance_name","status");--> statement-breakpoint
ALTER TABLE "mena_whatsapp_group_jids" ADD CONSTRAINT "mena_whatsapp_group_jids_status_check" CHECK ("mena_whatsapp_group_jids"."status" IN ('verified', 'discovered', 'rejected'));