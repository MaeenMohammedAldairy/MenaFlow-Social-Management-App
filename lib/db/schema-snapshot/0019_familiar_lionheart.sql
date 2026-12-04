CREATE TABLE "mena_whatsapp_image_fingerprints" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"media_id" text NOT NULL,
	"message_id" text NOT NULL,
	"image_sha256" text NOT NULL,
	"prompt_version" text NOT NULL,
	"fingerprint" jsonb NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mena_whatsapp_image_fingerprints" ADD CONSTRAINT "mena_whatsapp_image_fingerprints_workspace_id_mena_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."mena_workspaces"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_image_fingerprints" ADD CONSTRAINT "mena_whatsapp_image_fingerprints_media_id_mena_whatsapp_message_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."mena_whatsapp_message_media"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mena_whatsapp_image_fingerprints_media_key" ON "mena_whatsapp_image_fingerprints" USING btree ("workspace_id","media_id");--> statement-breakpoint
CREATE INDEX "mena_whatsapp_image_fingerprints_sha256_idx" ON "mena_whatsapp_image_fingerprints" USING btree ("workspace_id","image_sha256");--> statement-breakpoint
CREATE INDEX "mena_whatsapp_image_fingerprints_message_idx" ON "mena_whatsapp_image_fingerprints" USING btree ("workspace_id","message_id");