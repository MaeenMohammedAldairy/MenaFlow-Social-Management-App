-- Preserve the decision state when a suggestion is hidden, so restoration does
-- not turn a duplicate or an already-decided update into a new product.
ALTER TABLE mena_product_extraction_suggestions
  ADD COLUMN IF NOT EXISTS dismissed_from_status text;
