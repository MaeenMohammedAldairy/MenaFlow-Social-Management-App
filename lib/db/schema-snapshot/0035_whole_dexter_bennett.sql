ALTER TABLE "mena_push_notification_outbox" DROP CONSTRAINT "mena_push_notification_outbox_event_type_check";--> statement-breakpoint
ALTER TABLE "mena_whatsapp_auto_reply_events" ADD COLUMN "auto_reply_decision" text;--> statement-breakpoint
ALTER TABLE "mena_meta_auto_reply_jobs" ADD COLUMN "auto_reply_decision" text;--> statement-breakpoint
ALTER TABLE "mena_meta_auto_reply_settings" ADD COLUMN "auto_reply_tested_hash" text;--> statement-breakpoint
ALTER TABLE "mena_push_notification_outbox" ADD CONSTRAINT "mena_push_notification_outbox_event_type_check" CHECK ("mena_push_notification_outbox"."event_type" IN ('customer_message', 'publish_failure', 'new_order', 'quota_exhausted', 'subscription_warning', 'auto_reply_draft'));