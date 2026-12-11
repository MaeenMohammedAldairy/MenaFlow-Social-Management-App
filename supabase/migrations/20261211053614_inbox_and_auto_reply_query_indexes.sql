-- Query and foreign-key indexes for the unified inbox (Meta + WhatsApp direct)
-- and auto-reply diagnostics/cascade paths.
--
-- Provenance: this migration was applied to the live MenaFlow project
-- (qznbujvanjvkfxpehcbq) out of band as version
-- `20261211053614_inbox_and_auto_reply_query_indexes` before a repository file
-- existed. The filename reuses that exact version so
-- `supabase_migrations.schema_migrations` and this directory stay in step;
-- `IF NOT EXISTS` makes the live project a no-op. The statements below are the
-- ones recorded on the live project. Index-only migrations are invisible to the
-- Drizzle snapshot/column drift gate, which is why the explicit history test in
-- `migration-history.test.mjs` exists.

-- Serves GET /social/whatsapp/direct-conversations:
-- WHERE workspace_id = $1 AND instance_name = $2 AND expires_at > now()
-- ORDER BY message_timestamp DESC, created_at DESC LIMIT 300
CREATE INDEX IF NOT EXISTS mena_whatsapp_direct_messages_workspace_recent_idx
  ON public.mena_whatsapp_direct_messages USING btree (workspace_id, instance_name, message_timestamp DESC, created_at DESC);

-- Serves GET /social/meta-inbox?personId=...:
-- WHERE workspace_id = $1 AND actor_id = $2
-- ORDER BY occurred_at DESC, id DESC
CREATE INDEX IF NOT EXISTS mena_meta_inbox_workspace_actor_time_idx
  ON public.mena_meta_inbox_items USING btree (workspace_id, actor_id, occurred_at DESC, id DESC)
  WHERE actor_id IS NOT NULL;

-- Serves ON DELETE CASCADE from mena_meta_inbox_items -> mena_meta_auto_reply_jobs(inbox_item_id)
CREATE INDEX IF NOT EXISTS mena_meta_auto_reply_jobs_inbox_item_fk_idx
  ON public.mena_meta_auto_reply_jobs USING btree (inbox_item_id);

-- Serves whatsAppInboundForWorkspace diagnostics on GET /social/whatsapp/auto-reply-settings:
-- WHERE workspace_id = $1 AND status = ...
CREATE INDEX IF NOT EXISTS mena_whatsapp_auto_reply_events_workspace_status_idx
  ON public.mena_whatsapp_auto_reply_events USING btree (workspace_id, status);
