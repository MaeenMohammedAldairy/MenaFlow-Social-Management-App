-- applied-as: 20261226150000_extraction_association_pending_reason
-- Applied to the live project on 2026-12-27 under version 20261227213044: the
-- Supabase migration runner stamps its own timestamp, so the mapping lives in
-- APPLIED_UNDER_ANOTHER_VERSION in migration-history.test.mjs.
-- «بانتظار قرارك» and «صور ناقصة» are two different sentences.
--
-- A bundle whose photos conflict — two printed model codes in one album, members
-- that look like separate offers — could not be read at all: the extractor parked
-- the job in `waiting_association` and nothing ever moved it. One hundred and four
-- jobs have been parked since 2026-12-09, the oldest three weeks old, so offers
-- whose captions carried a name and a price were never recorded.
--
-- Past the review SLA the extraction is now read from the bundle's undisputed text
-- alone, with the conflicting photos excluded rather than guessed between, and the
-- association question left open on the review card. That outcome is neither of the
-- codes that already exist: `RECORDED_MEDIA_PARTIAL` says a photo is *gone forever*
-- (this one says every photo still exists and none was read), and
-- `RECORDED_ALBUM_SEALED_PARTIAL` / `RECORDED_ALBUM_MEDIA_UNKNOWN` blame a wait or a
-- failed fetch for a decision this system took on purpose.
--
-- `RECORDED_ASSOCIATION_PENDING` names it: an offer was recorded from its text, and
-- the photos wait for a human.
--
-- Nothing is backfilled and no existing row changes meaning: the 104 parked jobs
-- pick the new code up when the queue next claims them.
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
      'RECORDED_ASSOCIATION_PENDING',
      'WAITING_ASSOCIATION',
      'REEXTRACTED_GROUP_GROWN',
      'NEEDS_TEXT',
      'FAILED_MODEL_RESPONSE',
      'PAUSED_AI_QUOTA',
      'FAILED_PERSISTENCE'
    ));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
