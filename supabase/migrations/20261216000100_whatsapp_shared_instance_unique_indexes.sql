-- Stage 3 H4-a (P3-H2) — EXPAND phase only:
-- Add workspace-scoped unique indexes alongside the legacy owner-scoped unique
-- indexes on sync states, messages, and media so both the previous release
-- (`ON CONFLICT (owner_id, ...)`) and the upcoming release
-- (`ON CONFLICT (workspace_id, ...)`) can run concurrently without SQLSTATE
-- 42P10 during rollout or rollback.
--
-- IMPORTANT:
--   1. This migration intentionally does NOT drop the five legacy owner-scoped
--      unique indexes. Because those legacy indexes remain in place during the
--      Expand window, sharing a single Evolution instance across two workspaces
--      owned by the same user will continue to be rejected until the separate
--      Contract migration drops the legacy indexes after all old API/worker
--      instances have stopped.
--   2. Re-runnable and definition-checked: if an index with the same name
--      already exists with a different definition (wrong columns/order, non-
--      unique, partial, or invalid/not-ready), the verification block aborts
--      the transaction instead of silently accepting it.
--   3. `SET LOCAL` assumes execution inside a single transaction (the behavior
--      of `supabase db push`, `apply_migration`, and multi-statement `pg.query`
--      in `scripts/verify-migrations.mjs`). Do not run statements individually
--      outside a transaction block if you rely on these timeouts.

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- 1. mena_whatsapp_sync_states
CREATE UNIQUE INDEX IF NOT EXISTS mena_whatsapp_sync_states_workspace_instance_group_jid_key
  ON public.mena_whatsapp_sync_states (workspace_id, instance_name, group_jid);

-- 2. mena_whatsapp_messages
CREATE UNIQUE INDEX IF NOT EXISTS mena_whatsapp_messages_ws_instance_group_jid_remote_id_key
  ON public.mena_whatsapp_messages (workspace_id, instance_name, group_jid, remote_message_id);

CREATE UNIQUE INDEX IF NOT EXISTS mena_whatsapp_messages_ws_instance_group_id_remote_id_key
  ON public.mena_whatsapp_messages (workspace_id, instance_name, group_id, remote_message_id);

-- 3. mena_whatsapp_message_media
CREATE UNIQUE INDEX IF NOT EXISTS mena_whatsapp_message_media_ws_inst_jid_msg_idx_type_key
  ON public.mena_whatsapp_message_media (workspace_id, instance_name, group_jid, message_id, media_index, media_type);

CREATE UNIQUE INDEX IF NOT EXISTS mena_whatsapp_message_media_ws_inst_gid_msg_idx_type_key
  ON public.mena_whatsapp_message_media (workspace_id, instance_name, group_id, message_id, media_index, media_type);

-- Verify that every newly ensured index is unique, non-partial, valid, ready,
-- and backed by the exact expected key columns in order (catches stale or
-- malformed pre-existing indexes with the same name).
DO $$
DECLARE
  spec record;
  matched boolean;
BEGIN
  FOR spec IN
    SELECT * FROM (VALUES
      ('public.mena_whatsapp_sync_states'::regclass,
       'mena_whatsapp_sync_states_workspace_instance_group_jid_key',
       ARRAY['workspace_id', 'instance_name', 'group_jid']::text[]),
      ('public.mena_whatsapp_messages'::regclass,
       'mena_whatsapp_messages_ws_instance_group_jid_remote_id_key',
       ARRAY['workspace_id', 'instance_name', 'group_jid', 'remote_message_id']::text[]),
      ('public.mena_whatsapp_messages'::regclass,
       'mena_whatsapp_messages_ws_instance_group_id_remote_id_key',
       ARRAY['workspace_id', 'instance_name', 'group_id', 'remote_message_id']::text[]),
      ('public.mena_whatsapp_message_media'::regclass,
       'mena_whatsapp_message_media_ws_inst_jid_msg_idx_type_key',
       ARRAY['workspace_id', 'instance_name', 'group_jid', 'message_id', 'media_index', 'media_type']::text[]),
      ('public.mena_whatsapp_message_media'::regclass,
       'mena_whatsapp_message_media_ws_inst_gid_msg_idx_type_key',
       ARRAY['workspace_id', 'instance_name', 'group_id', 'message_id', 'media_index', 'media_type']::text[])
    ) AS v(tbl, idx_name, expected_cols)
  LOOP
    SELECT EXISTS (
      SELECT 1
      FROM pg_index ix
      JOIN pg_class i ON i.oid = ix.indexrelid
      WHERE ix.indrelid = spec.tbl
        AND i.relname = spec.idx_name
        AND ix.indisunique
        AND ix.indisvalid
        AND ix.indisready
        AND ix.indpred IS NULL
        AND ix.indnkeyatts = array_length(spec.expected_cols, 1)
        AND (
          SELECT array_agg(a.attname::text ORDER BY u.ord)
          FROM unnest(ix.indkey::int2[]) WITH ORDINALITY AS u(attnum, ord)
          JOIN pg_attribute a ON a.attrelid = spec.tbl AND a.attnum = u.attnum
          WHERE u.ord <= ix.indnkeyatts AND NOT a.attisdropped
        ) = spec.expected_cols
    ) INTO matched;

    IF NOT matched THEN
      RAISE EXCEPTION 'Index % on % does not match expected unique non-partial valid definition (%)',
        spec.idx_name, spec.tbl, array_to_string(spec.expected_cols, ', ');
    END IF;
  END LOOP;
END $$;
