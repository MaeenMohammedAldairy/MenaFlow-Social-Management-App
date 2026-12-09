CREATE TABLE "mena_post_metric_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"publication_id" text NOT NULL,
	"metric_name" text NOT NULL,
	"metric_value" integer,
	"availability" text NOT NULL,
	"collected_at" timestamp with time zone NOT NULL,
	"source_at" timestamp with time zone,
	"source_metric_name" text,
	"source_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "mena_post_metric_snapshots_metric_name_check" CHECK ("mena_post_metric_snapshots"."metric_name" IN ('impressions', 'video_views', 'reach', 'likes', 'comments', 'shares', 'saves', 'clicks')),
	CONSTRAINT "mena_post_metric_snapshots_availability_check" CHECK ("mena_post_metric_snapshots"."availability" IN ('available', 'unsupported', 'unavailable', 'failed', 'not_collected')),
	CONSTRAINT "mena_post_metric_snapshots_value_state_check" CHECK (("mena_post_metric_snapshots"."availability" = 'available' AND "mena_post_metric_snapshots"."metric_value" IS NOT NULL AND "mena_post_metric_snapshots"."metric_value" >= 0) OR ("mena_post_metric_snapshots"."availability" <> 'available' AND "mena_post_metric_snapshots"."metric_value" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "mena_post_publications" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"post_id" text NOT NULL,
	"channel" text NOT NULL,
	"account_id" text NOT NULL,
	"platform_post_id" text NOT NULL,
	"permalink_url" text,
	"published_at" timestamp with time zone,
	"last_synced_at" timestamp with time zone,
	"sync_status" text DEFAULT 'never' NOT NULL,
	"sync_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mena_post_publications_channel_check" CHECK ("mena_post_publications"."channel" IN ('facebook', 'instagram')),
	CONSTRAINT "mena_post_publications_sync_status_check" CHECK ("mena_post_publications"."sync_status" IN ('never', 'success', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "mena_post_metric_snapshots" ADD CONSTRAINT "mena_post_metric_snapshots_workspace_id_mena_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."mena_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mena_post_metric_snapshots" ADD CONSTRAINT "mena_post_metric_snapshots_workspace_publication_fk" FOREIGN KEY ("workspace_id","publication_id") REFERENCES "public"."mena_post_publications"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mena_post_publications" ADD CONSTRAINT "mena_post_publications_workspace_id_mena_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."mena_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mena_post_publications" ADD CONSTRAINT "mena_post_publications_workspace_post_fk" FOREIGN KEY ("workspace_id","post_id") REFERENCES "public"."mena_posts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mena_post_metric_snapshots_idempotency_key" ON "mena_post_metric_snapshots" USING btree ("publication_id","metric_name","collected_at");--> statement-breakpoint
CREATE INDEX "mena_post_metric_snapshots_workspace_time_idx" ON "mena_post_metric_snapshots" USING btree ("workspace_id","collected_at");--> statement-breakpoint
CREATE INDEX "mena_post_metric_snapshots_publication_time_idx" ON "mena_post_metric_snapshots" USING btree ("publication_id","collected_at","metric_name");--> statement-breakpoint
CREATE UNIQUE INDEX "mena_post_publications_workspace_id_key" ON "mena_post_publications" USING btree ("workspace_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "mena_post_publications_external_key" ON "mena_post_publications" USING btree ("workspace_id","channel","account_id","platform_post_id");--> statement-breakpoint
CREATE INDEX "mena_post_publications_workspace_post_idx" ON "mena_post_publications" USING btree ("workspace_id","post_id","channel");--> statement-breakpoint
CREATE INDEX "mena_post_publications_workspace_account_idx" ON "mena_post_publications" USING btree ("workspace_id","account_id","channel");