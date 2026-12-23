-- applied-as: 20261223000000_whatsapp_provider_edited_at
-- Provider edit time is independent of message creation and local sync time.
ALTER TABLE public.mena_whatsapp_messages
  ADD COLUMN IF NOT EXISTS provider_edited_at timestamptz;
