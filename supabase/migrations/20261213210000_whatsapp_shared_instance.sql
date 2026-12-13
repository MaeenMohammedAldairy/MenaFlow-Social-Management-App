-- WhatsApp shared instance: allow the same phone number across multiple
-- workspaces.
--
-- Previously a partial unique index guaranteed at most one active (connecting/
-- connected) connection per normalized phone number. With the shared-instance
-- model every workspace that links the same number shares a single Evolution
-- instance — one linked device in WhatsApp — so multiple active rows per phone
-- are expected and correct.
--
-- The phone_digits generated column stays: it is still the canonical comparison
-- key used to resolve the shared instance for a given number.
--
-- Applied to the live project (qznbujvanjvkfxpehcbq) as version
-- 20261213221656 (Supabase stamped it with its own creation timestamp).

DROP INDEX IF EXISTS public.mena_whatsapp_connections_active_phone_key;
