-- Performance indexes and duplicate index cleanup:
-- 1. Match selectDueGroupMedia() predicate and sort (updated_at ASC, id ASC) so
--    the media worker performs an index-only scan instead of scanning all pending
--    or non-pending rows.
-- 2. Drop duplicate btree index on mena_meta_auto_reply_jobs(inbox_item_id),
--    keeping mena_meta_auto_reply_jobs_inbox_item_fk_idx.

CREATE INDEX IF NOT EXISTS mena_whatsapp_messages_media_due_updated_idx
  ON public.mena_whatsapp_messages (updated_at ASC, id ASC)
  WHERE (
    message_status <> 'deleted'
    AND media_available = true
    AND media_download_status = 'pending'
    AND group_id IS NOT NULL
    AND source_media_payload IS NOT NULL
  );

DROP INDEX IF EXISTS public.mena_meta_auto_reply_jobs_inbox_item_idx;
