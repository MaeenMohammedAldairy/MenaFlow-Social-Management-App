-- applied-as: 20261226160000_extraction_media_expired_reason
-- Applied to the live project on 2026-12-27 under version 20261227213054: the
-- Supabase migration runner stamps its own timestamp, so the mapping lives in
-- APPLIED_UNDER_ANOTHER_VERSION in migration-history.test.mjs.
-- «واتساب لم يعد يخدم هذه الصور» ليس عطلًا في جهتنا.
--
-- All 136 jobs recorded as `FAILED_MEDIA_UNRECOVERABLE` read as one hundred and
-- thirty-six machine faults. 133 of them were never a fault: the message itself
-- was 89–97 days old when the history sync imported it, so its media row was
-- written terminal at import with `WHATSAPP_MEDIA_EXPIRED_UPSTREAM` and nothing
-- was ever requested for it. The extraction job then reached the media gate,
-- found no text and no stored photo, and labelled a fact about the message's age
-- as a download that gave up. Nothing was spent, nothing can be retried, and the
-- only repair the merchant was offered — «تحقّق من توفرها قبل إعادة المحاولة» —
-- was advice that could not help.
--
-- `SKIPPED_MEDIA_EXPIRED` names it, and the job completes rather than fails: a
-- `failed` row is one a human can revive, and this one is finished. The runtime
-- rule is evidence, never age for the bundle as a whole (see
-- `classifyTerminalMediaExpiry`): a message counts as expired only when it has
-- media rows and *every* row is evidence of expiry. One unexplained message and
-- the bundle stays `FAILED_MEDIA_UNRECOVERABLE`, because "we do not know" must
-- never be reported as "WhatsApp deleted it".
--
-- The reclassification below is deliberately narrow and idempotent. It touches a
-- job only when all of these hold:
--   * it is `failed` with `FAILED_MEDIA_UNRECOVERABLE`;
--   * its message has media rows and every one of them is `failed` with
--     `WHATSAPP_MEDIA_EXPIRED_UPSTREAM` — no stored row, no other reason;
--   * its message carries no text (a bundle with text would have been read);
--   * and, when the message belongs to a protocol album, every media row of that
--     whole album is expired by the same evidence.
-- Measured against the live project (qznbujvanjvkfxpehcbq) on 2026-12-26: 133
-- rows qualify, 3 do not (a stored photo with no recorded reason) and keep their
-- existing label.
--
-- `updated_at` is left alone on purpose. The row's timestamps belong to when the
-- job actually ran; bumping them would let a three-week-old skip outrank a fresh
-- failure of the same group in the extraction summary, which picks the newest row.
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
      'SKIPPED_MEDIA_EXPIRED',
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

UPDATE public.mena_whatsapp_product_extraction_jobs AS job
SET
  status = 'complete',
  stage = 'media',
  reason_code = 'SKIPPED_MEDIA_EXPIRED',
  last_error = 'WHATSAPP_MEDIA_EXPIRED_UPSTREAM',
  dead_letter_at = NULL
FROM public.mena_whatsapp_messages AS message
WHERE
  message.id = job.message_id
  AND job.status = 'failed'
  AND job.reason_code = 'FAILED_MEDIA_UNRECOVERABLE'
  AND coalesce(
    nullif(btrim(message.text_body), ''),
    nullif(btrim(message.caption), '')
  ) IS NULL
  AND EXISTS (
    SELECT 1
    FROM public.mena_whatsapp_message_media AS media
    WHERE media.message_id = job.message_id
  )
  AND NOT EXISTS (
    SELECT 1
    FROM public.mena_whatsapp_message_media AS media
    WHERE
      media.message_id = job.message_id
      AND NOT (
        media.download_status = 'failed'
        AND media.failure_reason = 'WHATSAPP_MEDIA_EXPIRED_UPSTREAM'
      )
  )
  AND (
    message.media_group_id IS NULL
    OR NOT EXISTS (
      SELECT 1
      FROM public.mena_whatsapp_messages AS sibling
      JOIN public.mena_whatsapp_message_media AS sibling_media
        ON sibling_media.message_id = sibling.id
      WHERE
        sibling.workspace_id = message.workspace_id
        AND sibling.media_group_id = message.media_group_id
        AND sibling.media_group_source IS NOT DISTINCT FROM message.media_group_source
        AND NOT (
          sibling_media.download_status = 'failed'
          AND sibling_media.failure_reason = 'WHATSAPP_MEDIA_EXPIRED_UPSTREAM'
        )
    )
  );
