ALTER TABLE "mena_whatsapp_direct_message_media" ADD COLUMN "thumbnail_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_direct_message_media" ADD COLUMN "thumbnail_next_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_direct_message_media" ADD COLUMN "thumbnail_lease_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_direct_message_media" ADD COLUMN "thumbnail_error" text;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_message_media" ADD COLUMN "thumbnail_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_message_media" ADD COLUMN "thumbnail_next_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_message_media" ADD COLUMN "thumbnail_lease_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_message_media" ADD COLUMN "thumbnail_error" text;--> statement-breakpoint
ALTER TABLE "mena_order_delivery_events" ADD COLUMN "buyer_notified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mena_order_delivery_events" ADD COLUMN "buyer_notify_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mena_order_delivery_events" ADD COLUMN "buyer_notify_next_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mena_order_events" ADD COLUMN "buyer_notified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mena_order_events" ADD COLUMN "buyer_notify_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mena_order_events" ADD COLUMN "buyer_notify_next_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_webhook_inbox" ADD COLUMN "instance_name" text;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_webhook_inbox" ADD COLUMN "dead_lettered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_webhook_inbox" ADD COLUMN "last_error" text;--> statement-breakpoint
CREATE INDEX "mena_order_delivery_events_buyer_notify_idx" ON "mena_order_delivery_events" USING btree (coalesce("buyer_notify_next_attempt_at", "created_at")) WHERE "mena_order_delivery_events"."to_status" IN ('delivered', 'returned') AND "mena_order_delivery_events"."buyer_notified_at" IS NULL AND "mena_order_delivery_events"."buyer_notify_attempts" < 3;--> statement-breakpoint
CREATE INDEX "mena_order_events_buyer_notify_idx" ON "mena_order_events" USING btree (coalesce("buyer_notify_next_attempt_at", "created_at")) WHERE "mena_order_events"."to_status" = 'shipped' AND "mena_order_events"."buyer_notified_at" IS NULL AND "mena_order_events"."buyer_notify_attempts" < 3;--> statement-breakpoint
CREATE INDEX "mena_whatsapp_webhook_inbox_dlq_instance_idx" ON "mena_whatsapp_webhook_inbox" USING btree ("instance_name","dead_lettered_at");