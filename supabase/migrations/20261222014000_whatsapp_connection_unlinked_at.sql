-- Record WHEN a WhatsApp connection was last unlinked, so the client can
-- tell "the merchant deliberately disconnected" apart from "the connection
-- broke". Without this column the sources screen had exactly two labels —
-- connected and "جارٍ الإصلاح" (repairing) — and a deliberately unlinked
-- connection was shown as permanently broken-and-being-repaired.
--
-- Applied live 2026-12-21 (owner decision) under the stamped version in
-- the applied-as header below. Readers still treat a missing column as
-- "unknown" so the code stays safe against older databases.
--
-- Idempotent and additive: ADD COLUMN IF NOT EXISTS, no rewrite, no lock
-- beyond metadata. The CHECK constraint that guards status already exists
-- (20261222013000_whatsapp_connection_status_check.sql); this migration only
-- adds the timestamp.
--
-- applied-as: 20261222193624_whatsapp_connection_unlinked_at

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.mena_whatsapp_connections
  ADD COLUMN IF NOT EXISTS unlinked_at timestamptz;
