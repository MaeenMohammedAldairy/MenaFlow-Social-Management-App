ALTER TABLE "mena_whatsapp_direct_message_media" DROP CONSTRAINT "mena_whatsapp_direct_media_connection_fk";
--> statement-breakpoint
ALTER TABLE "mena_whatsapp_direct_messages" DROP CONSTRAINT "mena_whatsapp_direct_messages_connection_fk";
--> statement-breakpoint
ALTER TABLE "mena_whatsapp_group_jids" DROP CONSTRAINT "mena_whatsapp_group_jids_group_fk";
--> statement-breakpoint
ALTER TABLE "mena_whatsapp_group_selections" DROP CONSTRAINT "mena_whatsapp_group_selections_group_fk";
--> statement-breakpoint
ALTER TABLE "mena_whatsapp_groups" DROP CONSTRAINT "mena_whatsapp_groups_connection_fk";
--> statement-breakpoint
ALTER TABLE "mena_whatsapp_groups" DROP CONSTRAINT "mena_whatsapp_groups_parent_fk";
--> statement-breakpoint
ALTER TABLE "mena_whatsapp_message_media" DROP CONSTRAINT "mena_whatsapp_message_media_group_fk";
--> statement-breakpoint
ALTER TABLE "mena_whatsapp_messages" DROP CONSTRAINT "mena_whatsapp_messages_group_fk";
--> statement-breakpoint
ALTER TABLE "mena_whatsapp_sync_states" DROP CONSTRAINT "mena_whatsapp_sync_states_group_fk";
--> statement-breakpoint
ALTER TABLE "mena_whatsapp_content_associations" DROP CONSTRAINT "mena_whatsapp_content_associations_group_fk";
--> statement-breakpoint
ALTER TABLE "mena_whatsapp_link_candidates" DROP CONSTRAINT "mena_whatsapp_link_candidates_group_fk";
--> statement-breakpoint
ALTER TABLE "mena_whatsapp_senders" DROP CONSTRAINT "mena_whatsapp_senders_group_fk";
--> statement-breakpoint
ALTER TABLE "mena_whatsapp_order_intakes" DROP CONSTRAINT "mena_whatsapp_order_intakes_connection_fk";
--> statement-breakpoint
ALTER TABLE "mena_whatsapp_direct_message_media" ADD CONSTRAINT "mena_whatsapp_direct_media_connection_fk" FOREIGN KEY ("workspace_id","instance_name") REFERENCES "public"."mena_whatsapp_connections"("workspace_id","instance_name") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_direct_messages" ADD CONSTRAINT "mena_whatsapp_direct_messages_connection_fk" FOREIGN KEY ("workspace_id","instance_name") REFERENCES "public"."mena_whatsapp_connections"("workspace_id","instance_name") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_group_jids" ADD CONSTRAINT "mena_whatsapp_group_jids_group_fk" FOREIGN KEY ("group_id","workspace_id","instance_name") REFERENCES "public"."mena_whatsapp_groups"("id","workspace_id","instance_name") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_group_selections" ADD CONSTRAINT "mena_whatsapp_group_selections_group_fk" FOREIGN KEY ("group_id","workspace_id","instance_name") REFERENCES "public"."mena_whatsapp_groups"("id","workspace_id","instance_name") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_groups" ADD CONSTRAINT "mena_whatsapp_groups_connection_fk" FOREIGN KEY ("workspace_id","instance_name") REFERENCES "public"."mena_whatsapp_connections"("workspace_id","instance_name") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_groups" ADD CONSTRAINT "mena_whatsapp_groups_parent_fk" FOREIGN KEY ("parent_group_id","workspace_id","instance_name") REFERENCES "public"."mena_whatsapp_groups"("id","workspace_id","instance_name") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_message_media" ADD CONSTRAINT "mena_whatsapp_message_media_group_fk" FOREIGN KEY ("group_id","workspace_id","instance_name") REFERENCES "public"."mena_whatsapp_groups"("id","workspace_id","instance_name") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_messages" ADD CONSTRAINT "mena_whatsapp_messages_group_fk" FOREIGN KEY ("group_id","workspace_id","instance_name") REFERENCES "public"."mena_whatsapp_groups"("id","workspace_id","instance_name") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_sync_states" ADD CONSTRAINT "mena_whatsapp_sync_states_group_fk" FOREIGN KEY ("group_id","workspace_id","instance_name") REFERENCES "public"."mena_whatsapp_groups"("id","workspace_id","instance_name") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_content_associations" ADD CONSTRAINT "mena_whatsapp_content_associations_group_fk" FOREIGN KEY ("group_id","workspace_id","instance_name") REFERENCES "public"."mena_whatsapp_groups"("id","workspace_id","instance_name") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_link_candidates" ADD CONSTRAINT "mena_whatsapp_link_candidates_group_fk" FOREIGN KEY ("group_id","workspace_id","instance_name") REFERENCES "public"."mena_whatsapp_groups"("id","workspace_id","instance_name") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_senders" ADD CONSTRAINT "mena_whatsapp_senders_group_fk" FOREIGN KEY ("group_id","workspace_id","instance_name") REFERENCES "public"."mena_whatsapp_groups"("id","workspace_id","instance_name") ON DELETE restrict ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "mena_whatsapp_order_intakes" ADD CONSTRAINT "mena_whatsapp_order_intakes_connection_fk" FOREIGN KEY ("workspace_id","instance_name") REFERENCES "public"."mena_whatsapp_connections"("workspace_id","instance_name") ON DELETE cascade ON UPDATE cascade;