-- Stage 3 H4-b (P3-M2): enforce message/media relational integrity and explicit
-- status/bounds CHECK constraints on group WhatsApp messages and media.
--
-- Notes:
--   - Re-verify live production rows (0 orphan media, 0 workspace/instance
--     mismatches, 0 negative indices/attempts, 0 out-of-set status values)
--     immediately before applying.
--   - ON UPDATE CASCADE matches mena_whatsapp_message_media_group_fk so
--     connection instance_name renames continue to cascade cleanly;
--     ON DELETE RESTRICT matches the rest of the WhatsApp message ownership
--     graph (messages are soft-deleted; workspace deletion erases media rows
--     before message rows).
--   - Constraints are added with NOT VALID and then validated via VALIDATE
--     CONSTRAINT so pre-existing rows are not scanned during ADD CONSTRAINT,
--     and re-running always finishes validating an unvalidated constraint.
--     (Note: when executed inside a single migration transaction, PostgreSQL
--     retains the ADD CONSTRAINT lock until COMMIT; split VALIDATE into a
--     separate transaction only if table size ever requires it.)
--   - Re-runnable and definition-checked: if a pre-existing index or constraint
--     shares the same name with a different definition, this migration raises an
--     exception instead of silently ignoring it.

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- 1. Composite target key on parent messages (for FK) and supporting index on
--    child message_media (message_id leading for FK checks, deletes, and
--    instance_name cascades).
CREATE UNIQUE INDEX IF NOT EXISTS mena_whatsapp_messages_id_workspace_instance_key
  ON public.mena_whatsapp_messages (id, workspace_id, instance_name);

CREATE INDEX IF NOT EXISTS mena_whatsapp_message_media_msg_ws_inst_idx
  ON public.mena_whatsapp_message_media (message_id, workspace_id, instance_name);

DO $$
DECLARE
  parent_ok boolean;
  child_ok boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM pg_index ix
    JOIN pg_class i ON i.oid = ix.indexrelid
    WHERE ix.indrelid = 'public.mena_whatsapp_messages'::regclass
      AND i.relname = 'mena_whatsapp_messages_id_workspace_instance_key'
      AND ix.indisunique AND ix.indisvalid AND ix.indisready AND ix.indpred IS NULL
      AND ix.indnkeyatts = 3
      AND (
        SELECT array_agg(a.attname::text ORDER BY u.ord)
        FROM unnest(ix.indkey::int2[]) WITH ORDINALITY AS u(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = u.attnum
        WHERE u.ord <= ix.indnkeyatts AND NOT a.attisdropped
      ) = ARRAY['id', 'workspace_id', 'instance_name']::text[]
  ) INTO parent_ok;

  IF NOT parent_ok THEN
    RAISE EXCEPTION 'Index mena_whatsapp_messages_id_workspace_instance_key does not match expected definition';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM pg_index ix
    JOIN pg_class i ON i.oid = ix.indexrelid
    WHERE ix.indrelid = 'public.mena_whatsapp_message_media'::regclass
      AND i.relname = 'mena_whatsapp_message_media_msg_ws_inst_idx'
      AND NOT ix.indisunique AND ix.indisvalid AND ix.indisready AND ix.indpred IS NULL
      AND ix.indnkeyatts = 3
      AND (
        SELECT array_agg(a.attname::text ORDER BY u.ord)
        FROM unnest(ix.indkey::int2[]) WITH ORDINALITY AS u(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = u.attnum
        WHERE u.ord <= ix.indnkeyatts AND NOT a.attisdropped
      ) = ARRAY['message_id', 'workspace_id', 'instance_name']::text[]
  ) INTO child_ok;

  IF NOT child_ok THEN
    RAISE EXCEPTION 'Index mena_whatsapp_message_media_msg_ws_inst_idx does not match expected definition';
  END IF;
END $$;

-- 2. Composite tenant-scoped FK (added NOT VALID, then validated below).
DO $$
BEGIN
  ALTER TABLE public.mena_whatsapp_message_media
    ADD CONSTRAINT mena_whatsapp_message_media_message_fk
    FOREIGN KEY (message_id, workspace_id, instance_name)
    REFERENCES public.mena_whatsapp_messages (id, workspace_id, instance_name)
    ON DELETE RESTRICT ON UPDATE CASCADE
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
DECLARE
  fk_ok boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM pg_constraint c
    WHERE c.conrelid = 'public.mena_whatsapp_message_media'::regclass
      AND c.confrelid = 'public.mena_whatsapp_messages'::regclass
      AND c.conname = 'mena_whatsapp_message_media_message_fk'
      AND c.contype = 'f'
      AND c.confdeltype = 'r'
      AND c.confupdtype = 'c'
      AND (
        SELECT array_agg(a.attname::text ORDER BY u.ord)
        FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = u.attnum
      ) = ARRAY['message_id', 'workspace_id', 'instance_name']::text[]
      AND (
        SELECT array_agg(a.attname::text ORDER BY u.ord)
        FROM unnest(c.confkey) WITH ORDINALITY AS u(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = u.attnum
      ) = ARRAY['id', 'workspace_id', 'instance_name']::text[]
  ) INTO fk_ok;

  IF NOT fk_ok THEN
    RAISE EXCEPTION 'Constraint mena_whatsapp_message_media_message_fk does not match expected FK definition';
  END IF;
END $$;

ALTER TABLE public.mena_whatsapp_message_media
  VALIDATE CONSTRAINT mena_whatsapp_message_media_message_fk;

-- 3. Status and non-negative bounds CHECK constraints (NOT VALID, then validated).
DO $$
BEGIN
  ALTER TABLE public.mena_whatsapp_messages
    ADD CONSTRAINT mena_whatsapp_messages_status_check
    CHECK (message_status IN ('received', 'deleted'))
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE public.mena_whatsapp_messages
    ADD CONSTRAINT mena_whatsapp_messages_media_download_status_check
    CHECK (media_download_status IN ('pending', 'stored', 'failed', 'not_required'))
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE public.mena_whatsapp_message_media
    ADD CONSTRAINT mena_whatsapp_message_media_download_status_check
    CHECK (download_status IN ('pending', 'stored', 'failed', 'not_required'))
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE public.mena_whatsapp_message_media
    ADD CONSTRAINT mena_whatsapp_message_media_index_check
    CHECK (media_index >= 0)
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE public.mena_whatsapp_message_media
    ADD CONSTRAINT mena_whatsapp_message_media_attempts_check
    CHECK (download_attempts >= 0)
    NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Verify each CHECK targets the expected single column and contains every
-- expected literal/marker before validating.
DO $$
DECLARE
  spec record;
  chk_def text;
  tok text;
BEGIN
  FOR spec IN
    SELECT * FROM (VALUES
      ('public.mena_whatsapp_messages'::regclass,
       'mena_whatsapp_messages_status_check',
       'message_status',
       ARRAY['received', 'deleted']::text[]),
      ('public.mena_whatsapp_messages'::regclass,
       'mena_whatsapp_messages_media_download_status_check',
       'media_download_status',
       ARRAY['pending', 'stored', 'failed', 'not_required']::text[]),
      ('public.mena_whatsapp_message_media'::regclass,
       'mena_whatsapp_message_media_download_status_check',
       'download_status',
       ARRAY['pending', 'stored', 'failed', 'not_required']::text[]),
      ('public.mena_whatsapp_message_media'::regclass,
       'mena_whatsapp_message_media_index_check',
       'media_index',
       ARRAY['media_index', '>=' , '0']::text[]),
      ('public.mena_whatsapp_message_media'::regclass,
       'mena_whatsapp_message_media_attempts_check',
       'download_attempts',
       ARRAY['download_attempts', '>=', '0']::text[])
    ) AS v(tbl, con_name, col_name, markers)
  LOOP
    SELECT pg_get_constraintdef(c.oid) INTO chk_def
    FROM pg_constraint c
    WHERE c.conrelid = spec.tbl
      AND c.conname = spec.con_name
      AND c.contype = 'c'
      AND c.conkey = ARRAY[
        (SELECT attnum FROM pg_attribute
         WHERE attrelid = spec.tbl AND attname = spec.col_name AND NOT attisdropped)
      ];

    IF chk_def IS NULL THEN
      RAISE EXCEPTION 'CHECK constraint % missing or bound to wrong column on %', spec.con_name, spec.tbl;
    END IF;

    FOREACH tok IN ARRAY spec.markers LOOP
      IF position(tok IN chk_def) = 0 THEN
        RAISE EXCEPTION 'CHECK constraint % on % has unexpected definition: %', spec.con_name, spec.tbl, chk_def;
      END IF;
    END LOOP;
  END LOOP;
END $$;

ALTER TABLE public.mena_whatsapp_messages
  VALIDATE CONSTRAINT mena_whatsapp_messages_status_check;
ALTER TABLE public.mena_whatsapp_messages
  VALIDATE CONSTRAINT mena_whatsapp_messages_media_download_status_check;
ALTER TABLE public.mena_whatsapp_message_media
  VALIDATE CONSTRAINT mena_whatsapp_message_media_download_status_check;
ALTER TABLE public.mena_whatsapp_message_media
  VALIDATE CONSTRAINT mena_whatsapp_message_media_index_check;
ALTER TABLE public.mena_whatsapp_message_media
  VALIDATE CONSTRAINT mena_whatsapp_message_media_attempts_check;
