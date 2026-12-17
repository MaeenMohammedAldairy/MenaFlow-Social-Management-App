-- Stage 3 H4-a (P3-H2) — CONTRACT phase:
-- Drop the five legacy owner-scoped unique indexes that
-- `20261216000100_whatsapp_shared_instance_unique_indexes.sql` kept in place
-- during the Expand rollout window. Once dropped, two workspaces owned by the
-- same user can share a single Evolution `instance_name` without colliding on
-- `mena_whatsapp_sync_states`, `mena_whatsapp_messages`, or
-- `mena_whatsapp_message_media`.
--
-- IMPORTANT:
--   1. Only apply AFTER every API server and background worker has been upgraded
--      to the workspace-scoped `ON CONFLICT` release (PR #244 / commit 7a94c078
--      or later) and all older instances have stopped. Any older release issuing
--      `ON CONFLICT (owner_id, ...)` will fail with SQLSTATE 42P10 afterward.
--   2. Safety gate: before dropping any legacy index, this migration verifies
--      that all five replacement workspace-scoped unique indexes exist and are
--      unique, non-partial, valid, ready, and backed by the exact expected key
--      columns in order. If any replacement is missing or invalid, the
--      transaction aborts without dropping anything.
--   3. `DROP INDEX CONCURRENTLY` cannot run inside a transaction block
--      (SQLSTATE 25001 in `supabase db push`, `apply_migration`, and
--      `scripts/verify-migrations.mjs`). Plain `DROP INDEX IF EXISTS` (without
--      `CASCADE`) acquires a brief `ACCESS EXCLUSIVE` lock bounded by
--      `lock_timeout = '3s'`.
--   4. Re-runnable (idempotent) and verified afterward so zero legacy indexes
--      remain on the three tables.

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- 1. Pre-drop guard: verify all five replacement workspace-scoped unique indexes.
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
      RAISE EXCEPTION 'Refusing Contract drop: replacement index % on % is missing or does not match expected unique non-partial valid definition (%)',
        spec.idx_name, spec.tbl, array_to_string(spec.expected_cols, ', ');
    END IF;
  END LOOP;
END $$;

-- 2. Drop the five legacy owner-scoped unique indexes (no CASCADE).
DROP INDEX IF EXISTS public.mena_whatsapp_sync_states_owner_instance_group_key;
DROP INDEX IF EXISTS public.mena_whatsapp_messages_owner_instance_group_remote_id_key;
DROP INDEX IF EXISTS public.mena_whatsapp_messages_owner_instance_group_id_remote_id_key;
DROP INDEX IF EXISTS public.mena_whatsapp_message_media_unique_key;
DROP INDEX IF EXISTS public.mena_whatsapp_message_media_group_id_unique_key;

-- 3. Post-drop verification: confirm none of the five legacy indexes remain.
DO $$
DECLARE
  spec record;
  still_present boolean;
BEGIN
  FOR spec IN
    SELECT * FROM (VALUES
      ('public.mena_whatsapp_sync_states'::regclass,
       'mena_whatsapp_sync_states_owner_instance_group_key'),
      ('public.mena_whatsapp_messages'::regclass,
       'mena_whatsapp_messages_owner_instance_group_remote_id_key'),
      ('public.mena_whatsapp_messages'::regclass,
       'mena_whatsapp_messages_owner_instance_group_id_remote_id_key'),
      ('public.mena_whatsapp_message_media'::regclass,
       'mena_whatsapp_message_media_unique_key'),
      ('public.mena_whatsapp_message_media'::regclass,
       'mena_whatsapp_message_media_group_id_unique_key')
    ) AS v(tbl, idx_name)
  LOOP
    SELECT EXISTS (
      SELECT 1
      FROM pg_index ix
      JOIN pg_class i ON i.oid = ix.indexrelid
      WHERE ix.indrelid = spec.tbl
        AND i.relname = spec.idx_name
    ) INTO still_present;

    IF still_present THEN
      RAISE EXCEPTION 'Legacy owner-scoped index % still exists on % after Contract drop',
        spec.idx_name, spec.tbl;
    END IF;
  END LOOP;
END $$;
