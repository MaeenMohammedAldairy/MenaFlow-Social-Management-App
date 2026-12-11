CREATE TABLE "mena_clerk_account_deletion_jobs" (
	"user_id" text PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_expires_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mena_clerk_account_deletion_jobs_status_check" CHECK ("mena_clerk_account_deletion_jobs"."status" IN ('pending', 'processing', 'failed'))
);
--> statement-breakpoint
CREATE INDEX "mena_clerk_account_deletion_jobs_due_idx" ON "mena_clerk_account_deletion_jobs" USING btree ("status","next_run_at");