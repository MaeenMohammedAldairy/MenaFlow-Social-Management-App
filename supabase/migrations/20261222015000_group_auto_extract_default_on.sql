-- Automatic product extraction becomes the default for newly selected
-- WhatsApp groups (strict plan Phase 5, owner decision 2026-12-21).
--
-- Until now a merchant had to discover and enable "تحليل تلقائي" per group;
-- selected groups silently produced nothing. The selection itself is the
-- opt-in, so new selection rows default product_auto_extract to true.
-- Existing rows are untouched: a merchant who turned the toggle off keeps
-- it off.
--
-- Applied live 2026-12-21 (owner decision) under the stamped version in
-- the applied-as header below.
--
-- applied-as: 20261222193629_group_auto_extract_default_on

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.mena_whatsapp_group_selections
  ALTER COLUMN product_auto_extract SET DEFAULT true;
