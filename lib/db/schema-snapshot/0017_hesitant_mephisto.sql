CREATE TABLE "mena_whatsapp_webhook_inbox" (
	"delivery_key" text PRIMARY KEY NOT NULL,
	"encrypted_payload" text,
	"claim_token" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "mena_whatsapp_webhook_inbox_due_idx" ON "mena_whatsapp_webhook_inbox" USING btree ("available_at","created_at");--> statement-breakpoint
CREATE INDEX "mena_whatsapp_webhook_inbox_created_idx" ON "mena_whatsapp_webhook_inbox" USING btree ("created_at");