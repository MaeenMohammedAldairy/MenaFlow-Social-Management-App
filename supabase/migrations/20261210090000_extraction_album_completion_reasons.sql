-- «Album complete» and «album sealed after waiting» are different facts.
--
-- The media gate already had a ten-minute seal (`WHATSAPP_ALBUM_SEAL_AFTER_MS`)
-- that let an extraction job read the photos that survived instead of waiting
-- forever. Both endings were stored as the same `RECORDED_MEDIA_PARTIAL` reason,
-- so the merchant's card said «سُجِّل المنتج مع صور ناقصة» whether the provider
-- genuinely delivered a short album or the system simply stopped waiting.
--
-- Add one reason code for each ending. Nothing is backfilled and no existing row
-- changes meaning: old `RECORDED_MEDIA_PARTIAL` rows keep their label, and new
-- sealed runs are labelled explicitly so the review card can say «انتظرنا بقية
-- الألبوم فلم تصل» instead of implying the photos were lost.
--
-- Applied to the MenaFlow project (qznbujvanjvkfxpehcbq) as version
-- `20261209211208` on 2026-12-09: the live project stamps migrations with its
-- own creation timestamp, so the recorded version differs from this filename's
-- 20261210090000 while the statements are identical. Mapping the two, so a
-- future reconciliation of `supabase_migrations.schema_migrations` against this
-- directory does not read the difference as a missing or foreign migration:
--   20261210090000_extraction_album_completion_reasons
--     == 20261209211208_extraction_album_completion_reasons (applied)
-- The name is what identifies the change; the numeric prefix is only an
-- ordering hint, and this file must stay last in the chain either way.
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
