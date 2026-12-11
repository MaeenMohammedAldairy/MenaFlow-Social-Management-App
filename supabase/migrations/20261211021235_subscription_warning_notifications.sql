ALTER TABLE public.mena_push_notification_outbox
  DROP CONSTRAINT IF EXISTS mena_push_notification_outbox_event_type_check;
ALTER TABLE public.mena_push_notification_outbox
  ADD CONSTRAINT mena_push_notification_outbox_event_type_check
  CHECK (event_type IN ('customer_message', 'publish_failure', 'new_order', 'quota_exhausted', 'subscription_warning', 'auto_reply_draft'));
