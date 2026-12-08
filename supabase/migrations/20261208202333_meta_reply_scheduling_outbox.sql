-- Persist an outbox marker alongside the inbound item so a crash or database
-- outage between storage and queue insertion can be recovered by the worker.
ALTER TABLE public.mena_meta_inbox_items
  ADD COLUMN IF NOT EXISTS auto_reply_scheduling_pending boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS mena_meta_inbox_scheduling_pending_idx
  ON public.mena_meta_inbox_items (created_at)
  WHERE auto_reply_scheduling_pending = true;
