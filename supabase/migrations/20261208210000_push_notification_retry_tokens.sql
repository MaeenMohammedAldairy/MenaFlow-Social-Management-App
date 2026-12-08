-- Keep only recipients whose Expo tickets can be retried. NULL denotes a first
-- attempt; clearing the value on settlement avoids retaining tokens needlessly.
ALTER TABLE public.mena_push_notification_outbox
  ADD COLUMN retry_tokens jsonb;
