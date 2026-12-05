-- Journey hardening: order return restocking (Finding 4), buyer progress outbox
-- (Finding 13), replica-safe retryable media thumbnails (Finding 6), and a
-- bounded webhook dead-letter queue (Finding 10).

-- 1. Allow 'return' inventory movements so returned deliveries restock stock_on_hand
--    through the immutable ledger instead of vanishing from inventory.
ALTER TABLE public.mena_inventory_movements
  DROP CONSTRAINT IF EXISTS mena_inventory_movements_type_check;
ALTER TABLE public.mena_inventory_movements
  ADD CONSTRAINT mena_inventory_movements_type_check
  CHECK (type IN ('opening_balance', 'adjustment', 'reservation', 'release', 'shipment', 'return'));

CREATE INDEX IF NOT EXISTS mena_inventory_movements_order_return_idx
  ON public.mena_inventory_movements (workspace_id, order_id, type)
  WHERE order_id IS NOT NULL;

-- 2. Durable buyer-notification outbox on existing order event tables.
ALTER TABLE public.mena_order_events
  ADD COLUMN IF NOT EXISTS buyer_notified_at timestamptz,
  ADD COLUMN IF NOT EXISTS buyer_notify_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS buyer_notify_next_attempt_at timestamptz;

ALTER TABLE public.mena_order_delivery_events
  ADD COLUMN IF NOT EXISTS buyer_notified_at timestamptz,
  ADD COLUMN IF NOT EXISTS buyer_notify_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS buyer_notify_next_attempt_at timestamptz;

CREATE INDEX IF NOT EXISTS mena_order_events_buyer_notify_idx
  ON public.mena_order_events (coalesce(buyer_notify_next_attempt_at, created_at))
  WHERE to_status = 'shipped' AND buyer_notified_at IS NULL AND buyer_notify_attempts < 3;

CREATE INDEX IF NOT EXISTS mena_order_delivery_events_buyer_notify_idx
  ON public.mena_order_delivery_events (coalesce(buyer_notify_next_attempt_at, created_at))
  WHERE to_status IN ('delivered', 'returned') AND buyer_notified_at IS NULL AND buyer_notify_attempts < 3;

-- 3. Thumbnail retry attempts, backoff schedule and multi-replica lease.
ALTER TABLE public.mena_whatsapp_message_media
  ADD COLUMN IF NOT EXISTS thumbnail_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS thumbnail_next_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS thumbnail_lease_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS thumbnail_error text;

ALTER TABLE public.mena_whatsapp_direct_message_media
  ADD COLUMN IF NOT EXISTS thumbnail_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS thumbnail_next_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS thumbnail_lease_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS thumbnail_error text;

-- Give legacy one-shot 'failed' rows one bounded retry cycle; permanent decode
-- or missing-source errors fail terminally on that first classified attempt.
UPDATE public.mena_whatsapp_message_media
  SET thumbnail_path = NULL
  WHERE thumbnail_path = 'failed' AND download_status = 'stored';

UPDATE public.mena_whatsapp_direct_message_media
  SET thumbnail_path = NULL
  WHERE thumbnail_path = 'failed' AND download_status = 'stored';

CREATE INDEX IF NOT EXISTS mena_whatsapp_message_media_thumbnail_due_idx
  ON public.mena_whatsapp_message_media (updated_at)
  WHERE download_status = 'stored' AND thumbnail_path IS NULL AND thumbnail_attempts < 3;

CREATE INDEX IF NOT EXISTS mena_whatsapp_direct_message_media_thumbnail_due_idx
  ON public.mena_whatsapp_direct_message_media (updated_at)
  WHERE download_status = 'stored' AND thumbnail_path IS NULL AND thumbnail_attempts < 3;

-- 4. Webhook dead-letter queue: retain ciphertext for a bounded DLQ window so
--    exhausted deliveries can be inspected (metadata only) and batch-replayed.
ALTER TABLE public.mena_whatsapp_webhook_inbox
  ADD COLUMN IF NOT EXISTS instance_name text,
  ADD COLUMN IF NOT EXISTS dead_lettered_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text;

CREATE INDEX IF NOT EXISTS mena_whatsapp_webhook_inbox_dlq_instance_idx
  ON public.mena_whatsapp_webhook_inbox (instance_name, dead_lettered_at);
