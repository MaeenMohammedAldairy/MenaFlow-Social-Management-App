CREATE TABLE "mena_push_receipts" (
	"ticket_id" text PRIMARY KEY NOT NULL,
	"notification_id" text NOT NULL,
	"token" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_run_at" timestamp with time zone DEFAULT now() + interval '15 minutes' NOT NULL,
	"lease_expires_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mena_push_receipts_status_check" CHECK ("mena_push_receipts"."status" IN ('pending', 'ok', 'error', 'expired')),
	CONSTRAINT "mena_push_receipts_attempts_check" CHECK ("mena_push_receipts"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "mena_rate_limit_counters" (
	"key_hash" text PRIMARY KEY NOT NULL,
	"hits" integer NOT NULL,
	"reset_at" timestamp with time zone NOT NULL,
	CONSTRAINT "mena_rate_limit_counters_hits_check" CHECK ("mena_rate_limit_counters"."hits" >= 0)
);
--> statement-breakpoint
ALTER TABLE "mena_push_receipts" ADD CONSTRAINT "mena_push_receipts_notification_id_mena_push_notification_outbox_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."mena_push_notification_outbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mena_push_receipts_due_idx" ON "mena_push_receipts" USING btree ("next_run_at") WHERE "mena_push_receipts"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "mena_rate_limit_counters_expiry_idx" ON "mena_rate_limit_counters" USING btree ("reset_at");