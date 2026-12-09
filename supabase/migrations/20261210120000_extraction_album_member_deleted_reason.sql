-- «We waited and it never came» and «the sender deleted it» are different
-- endings, and only one of them is worth re-sending.
--
-- The album completion state machine already separates a finished album from a
-- deadline that expired (`RECORDED_ALBUM_COMPLETE` / `RECORDED_ALBUM_SEALED_PARTIAL`).
-- It had no way to say that a *member* of the album was deleted upstream before
-- its photo arrived: that member can never deliver, so the provider's declared
-- count is unreachable by construction. The old behaviour waited on a count that
-- could not clear and then sealed as if the sender had merely gone quiet —
-- blaming time for a deletion, and telling the merchant to wait when there is
-- nothing left to wait for.
--
-- The new code names that ending. Nothing is backfilled and no existing row
-- changes meaning: `RECORDED_ALBUM_SEALED_PARTIAL` keeps its label and its
-- «مهلة الانتظار» copy, and only runs that observe an actual deletion get the
-- new code, recorded against the live project (qznbujvanjvkfxpehcbq) as version
-- `20261209213944` on 2026-12-09.
--
-- The live project stamps migrations with its own creation timestamp, so the
-- recorded version differs from this filename's 20261210120000 while the
-- statements are identical. Mapping the two so a future reconciliation of
-- `supabase_migrations.schema_migrations` against this directory does not read
-- the difference as a missing or foreign migration:
--   20261210120000_extraction_album_member_deleted_reason
--     == 20261209213944_extraction_album_member_deleted_reason (applied)
DO $$
BEGIN
  ALTER TABLE public.mena_whatsapp_product_extraction_jobs
    DROP CONSTRAINT IF EXISTS mena_whatsapp_product_extraction_job_reason_check;
EXCEPTION WHEN undefined_table THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE public.mena_whatsapp_product_extraction_jobs
    ADD CONSTRAINT mena_whatsapp_product_extraction_job_reason_check
    CHECK (reason_code IS NULL OR reason_code IN (
      'RECORDED',
      'RECORDED_ALBUM_COMPLETE',
      'RECORDED_ALBUM_SEALED_PARTIAL',
      'RECORDED_ALBUM_MEMBER_DELETED',
      'SKIPPED_MESSAGE_UNRECEIVABLE',
      'SKIPPED_ALREADY_COVERED',
      'FAILED_ASSOCIATED_MESSAGE_UNAVAILABLE',
      'WAITING_MEDIA',
      'FAILED_MEDIA_UNRECOVERABLE',
      'RECORDED_MEDIA_PARTIAL',
      'WAITING_ASSOCIATION',
      'REEXTRACTED_GROUP_GROWN',
      'NEEDS_TEXT',
      'FAILED_MODEL_RESPONSE',
      'PAUSED_AI_QUOTA',
      'FAILED_PERSISTENCE'
    ));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
