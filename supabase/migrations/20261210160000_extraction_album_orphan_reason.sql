-- A photo that arrived on an album association with no readable parent key
-- belongs to no album this system can name. The sync path already refuses to
-- invent one: it stores `messageType = albumMediaUnresolved` and leaves
-- `media_group_id` null. But nothing ever read that value — it was written in
-- one place and consumed in none — so the merchant was told nothing, and no
-- later pass could group the photo either.
--
-- Naming it as a reason is what puts it in front of a person. The job now ends
-- with `SKIPPED_ALBUM_MEDIA_ORPHANED` instead of an unremarkable `RECORDED`, so
-- the review screen can say «وصلت صورة ضمن ألبوم تعذّر تحديد صاحبه» and someone
-- can decide what it is.
--
-- Nothing is backfilled: existing orphan rows keep whatever reason they were
-- finished with. This only changes what future runs record.
--
-- Recorded against the live project (qznbujvanjvkfxpehcbq) as version
-- `20261209221926` on 2026-12-09. The live project stamps migrations with its
-- own creation timestamp, so the recorded version differs from this filename
-- while the statements are identical:
--   20261210160000_extraction_album_orphan_reason
--     == 20261209221926_extraction_album_orphan_reason (applied)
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
      'SKIPPED_ALBUM_MEDIA_ORPHANED',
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
