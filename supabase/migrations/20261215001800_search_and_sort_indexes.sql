-- Applied to live Supabase project qznbujvanjvkfxpehcbq as version
-- 20261215001800_search_and_sort_indexes.
--
-- Enables pg_trgm in the extensions schema (matching Supabase conventions) to
-- accelerate ILIKE '%...%' catalog and WhatsApp message searches, and adds a
-- composite sort index matching /social/whatsapp/groups/:groupJid/messages.

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;

CREATE INDEX IF NOT EXISTS mena_products_name_trgm_idx
  ON public.mena_products USING gin (name extensions.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS mena_products_sku_trgm_idx
  ON public.mena_products USING gin (sku extensions.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS mena_products_description_trgm_idx
  ON public.mena_products USING gin (description extensions.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS mena_whatsapp_messages_text_trgm_idx
  ON public.mena_whatsapp_messages USING gin (text_body extensions.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS mena_whatsapp_messages_caption_trgm_idx
  ON public.mena_whatsapp_messages USING gin (caption extensions.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS mena_whatsapp_messages_sender_trgm_idx
  ON public.mena_whatsapp_messages USING gin (sender_name extensions.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS mena_whatsapp_messages_group_sort_idx
  ON public.mena_whatsapp_messages (
    workspace_id,
    instance_name,
    group_id,
    (coalesce(message_timestamp, created_at)) DESC,
    created_at DESC,
    id DESC
  );
