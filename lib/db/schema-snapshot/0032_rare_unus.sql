CREATE TABLE "mena_operator_audit_events" (
	"id" text PRIMARY KEY NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"workspace_id" text NOT NULL,
	"before" jsonb,
	"after" jsonb NOT NULL,
	"reference" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mena_operator_audit_events_action_check" CHECK ("mena_operator_audit_events"."action" IN ('plan.activate'))
);
--> statement-breakpoint
ALTER TABLE "mena_operator_audit_events" ADD CONSTRAINT "mena_operator_audit_events_workspace_id_mena_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."mena_workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mena_operator_audit_events_workspace_time_idx" ON "mena_operator_audit_events" USING btree ("workspace_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "mena_operator_audit_events_actor_time_idx" ON "mena_operator_audit_events" USING btree ("actor","created_at" DESC NULLS LAST);