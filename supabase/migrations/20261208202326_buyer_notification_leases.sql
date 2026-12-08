-- Separate delivery state from the timestamp of a successful send.
ALTER TABLE public.mena_order_events
  ADD COLUMN IF NOT EXISTS buyer_notify_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS buyer_notify_lease_expires_at timestamptz;
ALTER TABLE public.mena_order_delivery_events
  ADD COLUMN IF NOT EXISTS buyer_notify_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS buyer_notify_lease_expires_at timestamptz;
-- Previously the timestamp meant claimed, skipped or sent; never resend those
-- historical rows since their actual external delivery cannot be established.
UPDATE public.mena_order_events SET buyer_notify_status = 'unknown'
  WHERE buyer_notified_at IS NOT NULL AND buyer_notify_status = 'pending';
UPDATE public.mena_order_delivery_events SET buyer_notify_status = 'unknown'
  WHERE buyer_notified_at IS NOT NULL AND buyer_notify_status = 'pending';
CREATE INDEX IF NOT EXISTS mena_order_events_notify_lease_idx
  ON public.mena_order_events (buyer_notify_status, buyer_notify_lease_expires_at);
CREATE INDEX IF NOT EXISTS mena_order_delivery_events_notify_lease_idx
  ON public.mena_order_delivery_events (buyer_notify_status, buyer_notify_lease_expires_at);
