-- Stage 3 H4-c (P3-M3): widen Direct Message status CHECK constraints to allow
-- future DM deletion states (`deleted` on mena_whatsapp_direct_messages.status
-- and `not_required` on mena_whatsapp_direct_message_media.download_status).
--
-- The original inline CHECKs in 20261113001000 and 20261126020000 had
-- auto-generated names (notably `mena_whatsapp_direct_message_media_download_status_check`
-- vs Drizzle's `mena_whatsapp_direct_media_status_check`). Drop every existing
-- single-column CHECK on the target column via pg_constraint so no narrower
-- legacy CHECK can survive alongside the widened named constraint.
--
-- Additive widening only: all previously valid rows remain valid.
-- `SET LOCAL` assumes execution inside a single transaction (the behavior of
-- `supabase db push`, `apply_migration`, and multi-statement `pg.query`).

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $$
DECLARE
  rec record;
BEGIN
  FOR rec IN
    SELECT con.conname
    FROM pg_constraint con
    WHERE con.conrelid = 'public.mena_whatsapp_direct_messages'::regclass
      AND con.contype = 'c'
      AND con.conkey = ARRAY[
        (SELECT attnum FROM pg_attribute
         WHERE attrelid = con.conrelid AND attname = 'status' AND NOT attisdropped)
      ]
  LOOP
    EXECUTE format(
      'ALTER TABLE public.mena_whatsapp_direct_messages DROP CONSTRAINT IF EXISTS %I',
      rec.conname
    );
  END LOOP;

  ALTER TABLE public.mena_whatsapp_direct_messages
    ADD CONSTRAINT mena_whatsapp_direct_messages_status_check
    CHECK (status IN ('received', 'sending', 'sent', 'failed', 'unknown', 'deleted'));
END $$;

DO $$
DECLARE
  rec record;
BEGIN
  FOR rec IN
    SELECT con.conname
    FROM pg_constraint con
    WHERE con.conrelid = 'public.mena_whatsapp_direct_message_media'::regclass
      AND con.contype = 'c'
      AND con.conkey = ARRAY[
        (SELECT attnum FROM pg_attribute
         WHERE attrelid = con.conrelid AND attname = 'download_status' AND NOT attisdropped)
      ]
  LOOP
    EXECUTE format(
      'ALTER TABLE public.mena_whatsapp_direct_message_media DROP CONSTRAINT IF EXISTS %I',
      rec.conname
    );
  END LOOP;

  ALTER TABLE public.mena_whatsapp_direct_message_media
    ADD CONSTRAINT mena_whatsapp_direct_media_status_check
    CHECK (download_status IN ('pending', 'stored', 'failed', 'not_required'));
END $$;
