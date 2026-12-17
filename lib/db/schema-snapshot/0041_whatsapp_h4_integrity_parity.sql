CREATE TABLE "mena_whatsapp_association_queue" (
	"message_id" text PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now(),
	"claim_token" uuid,
	"lease_until" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "mena_whatsapp_association_queue_status_check" CHECK ("mena_whatsapp_association_queue"."status" IN ('pending','processing','waiting','failed','completed')),
	CONSTRAINT "mena_whatsapp_association_queue_attempts_check" CHECK ("mena_whatsapp_association_queue"."attempts" >= 0),
	CONSTRAINT "mena_whatsapp_association_queue_claim_token_check" CHECK (("mena_whatsapp_association_queue"."status" = 'processing') = ("mena_whatsapp_association_queue"."claim_token" IS NOT NULL)),
	CONSTRAINT "mena_whatsapp_association_queue_lease_until_check" CHECK (("mena_whatsapp_association_queue"."status" = 'processing') = ("mena_whatsapp_association_queue"."lease_until" IS NOT NULL)),
	CONSTRAINT "mena_whatsapp_association_queue_completed_at_check" CHECK (("mena_whatsapp_association_queue"."status" = 'completed') = ("mena_whatsapp_association_queue"."completed_at" IS NOT NULL)),
	CONSTRAINT "mena_whatsapp_association_queue_available_at_check" CHECK ("mena_whatsapp_association_queue"."status" NOT IN ('pending','waiting') OR "mena_whatsapp_association_queue"."available_at" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "mena_whatsapp_direct_message_media" DROP CONSTRAINT "mena_whatsapp_direct_media_status_check";--> statement-breakpoint
ALTER TABLE "mena_whatsapp_direct_messages" DROP CONSTRAINT "mena_whatsapp_direct_messages_status_check";--> statement-breakpoint
ALTER TABLE "mena_whatsapp_product_extraction_jobs" DROP CONSTRAINT "mena_whatsapp_product_extraction_job_reason_check";--> statement-breakpoint
DROP INDEX "mena_whatsapp_message_media_unique_key";--> statement-breakpoint
DROP INDEX "mena_whatsapp_message_media_group_id_unique_key";--> statement-breakpoint
DROP INDEX "mena_whatsapp_messages_owner_instance_group_remote_id_key";--> statement-breakpoint
DROP INDEX "mena_whatsapp_messages_owner_instance_group_id_remote_id_key";--> statement-breakpoint
DROP INDEX "mena_whatsapp_sync_states_owner_instance_group_key";--> statement-breakpoint
ALTER TABLE "mena_whatsapp_association_queue" ADD CONSTRAINT "mena_whatsapp_association_queue_message_id_mena_whatsapp_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."mena_whatsapp_messages"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "mena_wa_assoc_due" ON "mena_whatsapp_association_queue" USING btree ("available_at","message_id") WHERE "mena_whatsapp_association_queue"."status" IN ('pending','waiting','failed') AND "mena_whatsapp_association_queue"."available_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "mena_wa_assoc_expired" ON "mena_whatsapp_association_queue" USING btree ("lease_until") WHERE "mena_whatsapp_association_queue"."status" = 'processing';--> statement-breakpoint
CREATE INDEX "mena_wa_assoc_token" ON "mena_whatsapp_association_queue" USING btree ("claim_token") WHERE "mena_whatsapp_association_queue"."status" = 'processing';--> statement-breakpoint
ALTER TABLE "mena_whatsapp_message_media" ADD CONSTRAINT "mena_whatsapp_message_media_message_fk" FOREIGN KEY ("message_id","workspace_id","instance_name") REFERENCES "public"."mena_whatsapp_messages"("id","workspace_id","instance_name") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
CREATE UNIQUE INDEX "mena_whatsapp_message_media_ws_inst_jid_msg_idx_type_key" ON "mena_whatsapp_message_media" USING btree ("workspace_id","instance_name","group_jid","message_id","media_index","media_type");--> statement-breakpoint
CREATE UNIQUE INDEX "mena_whatsapp_message_media_ws_inst_gid_msg_idx_type_key" ON "mena_whatsapp_message_media" USING btree ("workspace_id","instance_name","group_id","message_id","media_index","media_type");--> statement-breakpoint
CREATE INDEX "mena_whatsapp_message_media_msg_ws_inst_idx" ON "mena_whatsapp_message_media" USING btree ("message_id","workspace_id","instance_name");--> statement-breakpoint
CREATE UNIQUE INDEX "mena_whatsapp_messages_id_workspace_instance_key" ON "mena_whatsapp_messages" USING btree ("id","workspace_id","instance_name");--> statement-breakpoint
CREATE UNIQUE INDEX "mena_whatsapp_messages_ws_instance_group_jid_remote_id_key" ON "mena_whatsapp_messages" USING btree ("workspace_id","instance_name","group_jid","remote_message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mena_whatsapp_messages_ws_instance_group_id_remote_id_key" ON "mena_whatsapp_messages" USING btree ("workspace_id","instance_name","group_id","remote_message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mena_whatsapp_sync_states_workspace_instance_group_jid_key" ON "mena_whatsapp_sync_states" USING btree ("workspace_id","instance_name","group_jid");--> statement-breakpoint
ALTER TABLE "mena_whatsapp_direct_message_media" ADD CONSTRAINT "mena_whatsapp_direct_media_status_check" CHECK ("mena_whatsapp_direct_message_media"."download_status" IN ('pending', 'stored', 'failed', 'not_required'));--> statement-breakpoint
ALTER TABLE "mena_whatsapp_direct_messages" ADD CONSTRAINT "mena_whatsapp_direct_messages_status_check" CHECK ("mena_whatsapp_direct_messages"."status" IN ('received', 'sending', 'sent', 'failed', 'unknown', 'deleted'));--> statement-breakpoint
ALTER TABLE "mena_whatsapp_message_media" ADD CONSTRAINT "mena_whatsapp_message_media_download_status_check" CHECK ("mena_whatsapp_message_media"."download_status" IN ('pending', 'stored', 'failed', 'not_required'));--> statement-breakpoint
ALTER TABLE "mena_whatsapp_message_media" ADD CONSTRAINT "mena_whatsapp_message_media_index_check" CHECK ("mena_whatsapp_message_media"."media_index" >= 0);--> statement-breakpoint
ALTER TABLE "mena_whatsapp_message_media" ADD CONSTRAINT "mena_whatsapp_message_media_attempts_check" CHECK ("mena_whatsapp_message_media"."download_attempts" >= 0);--> statement-breakpoint
ALTER TABLE "mena_whatsapp_messages" ADD CONSTRAINT "mena_whatsapp_messages_status_check" CHECK ("mena_whatsapp_messages"."message_status" IN ('received', 'deleted'));--> statement-breakpoint
ALTER TABLE "mena_whatsapp_messages" ADD CONSTRAINT "mena_whatsapp_messages_media_download_status_check" CHECK ("mena_whatsapp_messages"."media_download_status" IN ('pending', 'stored', 'failed', 'not_required'));--> statement-breakpoint
ALTER TABLE "mena_whatsapp_product_extraction_jobs" ADD CONSTRAINT "mena_whatsapp_product_extraction_job_reason_check" CHECK ("mena_whatsapp_product_extraction_jobs"."reason_code" IS NULL OR "mena_whatsapp_product_extraction_jobs"."reason_code" IN ('RECORDED', 'RECORDED_ALBUM_COMPLETE', 'RECORDED_ALBUM_SEALED_PARTIAL', 'RECORDED_ALBUM_MEMBER_DELETED', 'RECORDED_ALBUM_MEDIA_UNKNOWN', 'SKIPPED_MESSAGE_UNRECEIVABLE', 'SKIPPED_ALREADY_COVERED', 'FAILED_ASSOCIATED_MESSAGE_UNAVAILABLE', 'SKIPPED_ALBUM_MEDIA_ORPHANED', 'WAITING_MEDIA', 'FAILED_MEDIA_UNRECOVERABLE', 'RECORDED_MEDIA_PARTIAL', 'WAITING_ASSOCIATION', 'REEXTRACTED_GROUP_GROWN', 'NEEDS_TEXT', 'FAILED_MODEL_RESPONSE', 'PAUSED_AI_QUOTA', 'FAILED_PERSISTENCE'));