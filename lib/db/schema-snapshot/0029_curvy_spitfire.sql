CREATE TABLE "mena_client_error_reports" (
	"id" text PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"report_day" text NOT NULL,
	"name" text NOT NULL,
	"message" text NOT NULL,
	"stack" text,
	"component_stack" text,
	"platform" text,
	"app_version" text,
	"build_number" text,
	"occurrence_count" integer DEFAULT 1 NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mena_client_error_reports_occurrence_check" CHECK ("mena_client_error_reports"."occurrence_count" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "mena_client_error_reports_unique_day" ON "mena_client_error_reports" USING btree ("code","report_day");