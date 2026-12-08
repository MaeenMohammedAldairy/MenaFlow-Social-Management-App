ALTER TABLE "mena_meta_inbox_items" ADD COLUMN "auto_reply_scheduling_pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "mena_meta_order_intakes" ADD COLUMN "client_request_id" text;--> statement-breakpoint
ALTER TABLE "mena_order_delivery_events" ADD COLUMN "buyer_notify_status" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "mena_order_delivery_events" ADD COLUMN "buyer_notify_lease_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mena_order_events" ADD COLUMN "buyer_notify_status" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "mena_order_events" ADD COLUMN "buyer_notify_lease_expires_at" timestamp with time zone;