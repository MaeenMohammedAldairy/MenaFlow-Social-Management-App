-- Existing and newly selected groups default to explicit, manual product analysis.
ALTER TABLE public.mena_whatsapp_group_selections
  ADD COLUMN product_auto_extract boolean NOT NULL DEFAULT false;
