-- Applied to the live project on 2026-12-22 under version 20261222012901
-- (the Supabase migration runner stamps its own timestamp — mapped in
-- APPLIED_UNDER_ANOTHER_VERSION in migration-history.test.mjs).
--
-- Enforces the connection lifecycle state machine at the database layer:
-- application code only ever writes connecting/connected/disconnected/failed
-- to mena_whatsapp_connections.status, but the column was a free-form text
-- with no CHECK, so a future writer could persist a status no reader
-- understands. Legacy or unrecognized values are normalized to
-- 'disconnected' (they do not represent a live session) before the
-- constraint is added.
--
-- Idempotent and additive.

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

UPDATE public.mena_whatsapp_connections
SET status = 'disconnected'
WHERE status NOT IN ('connecting', 'connected', 'disconnected', 'failed');

ALTER TABLE public.mena_whatsapp_connections
  ADD CONSTRAINT mena_whatsapp_connections_status_check
  CHECK (status IN ('connecting', 'connected', 'disconnected', 'failed'));
