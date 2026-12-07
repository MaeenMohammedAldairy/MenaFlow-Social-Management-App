CREATE TABLE "mena_post_metrics" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"post_id" text NOT NULL,
	"channel" text NOT NULL,
	"account_id" text NOT NULL,
	"platform_post_id" text,
	"impressions" integer,
	"reach" integer,
	"likes" integer,
	"comments" integer,
	"shares" integer,
	"saves" integer,
	"clicks" integer,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mena_post_metrics" ADD CONSTRAINT "mena_post_metrics_workspace_id_mena_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."mena_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mena_post_metrics" ADD CONSTRAINT "mena_post_metrics_post_id_mena_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."mena_posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mena_post_metrics_post_channel_key" ON "mena_post_metrics" USING btree ("post_id","channel","account_id");--> statement-breakpoint
CREATE INDEX "mena_post_metrics_workspace_fetched_idx" ON "mena_post_metrics" USING btree ("workspace_id","fetched_at");