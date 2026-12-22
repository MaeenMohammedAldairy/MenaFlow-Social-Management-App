-- Native north/south prices on products (strict plan Phase 5).
--
-- Yemeni merchants quote one price for الشمال (usually YER) and another for
-- الجنوب/عدن, often in different currencies. The catalog had a single
-- price+currency, so the second regional price could only survive as a
-- review-time price option the merchant had to pick between. These columns
-- make both prices first-class. Additive and nullable: existing products
-- simply have no regional price until the merchant sets one.
--
-- Applied live 2026-12-21 (owner decision) under the stamped version in
-- the applied-as header below, ahead of deploying code that writes them.
--
-- applied-as: 20261222193644_product_regional_prices

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.mena_products
  ADD COLUMN IF NOT EXISTS price_north numeric(12,2),
  ADD COLUMN IF NOT EXISTS currency_north text,
  ADD COLUMN IF NOT EXISTS price_south numeric(12,2),
  ADD COLUMN IF NOT EXISTS currency_south text;

ALTER TABLE public.mena_products
  ADD CONSTRAINT mena_products_price_north_check
    CHECK (price_north IS NULL OR (price_north >= 0 AND currency_north IS NOT NULL)),
  ADD CONSTRAINT mena_products_currency_north_check
    CHECK (currency_north IS NULL OR currency_north ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT mena_products_price_south_check
    CHECK (price_south IS NULL OR (price_south >= 0 AND currency_south IS NOT NULL)),
  ADD CONSTRAINT mena_products_currency_south_check
    CHECK (currency_south IS NULL OR currency_south ~ '^[A-Z]{3}$');
