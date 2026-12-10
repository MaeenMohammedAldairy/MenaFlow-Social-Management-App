-- «We could not fetch it» is neither a deadline nor a deletion.
--
-- The album completion state machine now ends a wait for three different reasons
-- and names each: the provider went quiet (`RECORDED_ALBUM_SEALED_PARTIAL`), the
-- sender deleted a member (`RECORDED_ALBUM_MEMBER_DELETED`), or one of our own
-- downloads gave up (`RECORDED_ALBUM_MEDIA_UNKNOWN`). The third used to have no
-- code at all: the worker skipped the whole completion decision when a member had
-- failed, so an album read from a partial fetch was recorded as a plain
-- `RECORDED` and the review card could not tell the merchant that a retry of the
-- media — not a decision about the offer — is what would help.
--
-- Nothing is backfilled and no existing row changes meaning.
--
-- Recorded against the live project (qznbujvanjvkfxpehcbq) as version
-- `20261209214235` on 2026-12-09. The live project stamps migrations with its
-- own creation timestamp, so the recorded version differs from this filename
-- while the statements are identical. Mapping the two so a future reconciliation
-- of `supabase_migrations.schema_migrations` against this directory does not read
-- the difference as a missing or foreign migration:
--   20261210140000_extraction_album_media_unknown_reason
--     == 20261209214235_extraction_album_media_unknown_reason (applied)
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
      'RECORDED_ALBUM_MEDIA_UNKNOWN',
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
