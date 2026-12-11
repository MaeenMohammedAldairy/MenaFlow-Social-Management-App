-- Applied on the live project as 20261211031130_auto_reply_decision
-- (see APPLIED_UNDER_ANOTHER_VERSION in migration-history.test.mjs).
--
-- Telemetry for the self-correcting auto-reply pipeline: how the pipeline
-- decided for each job/event. Null on rows recorded before this column
-- existed; the owner console reads it to show "نجح من أول محاولة / صُحّح ذاتيًا /
-- مسحوب للمراجعة" per channel.
ALTER TABLE public.mena_meta_auto_reply_jobs
  ADD COLUMN IF NOT EXISTS auto_reply_decision text;

ALTER TABLE public.mena_whatsapp_auto_reply_events
  ADD COLUMN IF NOT EXISTS auto_reply_decision text;

COMMENT ON COLUMN public.mena_meta_auto_reply_jobs.auto_reply_decision IS
  'Pipeline decision: grounded|corrected|clarification|withheld; null pre-migration.';
COMMENT ON COLUMN public.mena_whatsapp_auto_reply_events.auto_reply_decision IS
  'Pipeline decision: grounded|corrected|clarification|withheld; null pre-migration.';

-- The merchant-approval draft alert ("a reply needs your approval") needs to
-- reach the outbox. Extend the event_type check so it can be queued; the
-- mobile client knows this event type and routes it to the inbox.
-- Keep subscription_warning (added by a later-main migration) in the set.
ALTER TABLE public.mena_push_notification_outbox
  DROP CONSTRAINT IF EXISTS mena_push_notification_outbox_event_type_check;

ALTER TABLE public.mena_push_notification_outbox
  ADD CONSTRAINT mena_push_notification_outbox_event_type_check
    CHECK (event_type IN (
      'customer_message',
      'publish_failure',
      'new_order',
      'quota_exhausted',
      'subscription_warning',
      'auto_reply_draft'
    ));
