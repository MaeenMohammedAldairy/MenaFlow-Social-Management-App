-- What one unit costs the merchant, so a product can show its margin.
--
-- Margin needs a cost to subtract from the selling price, and until now nothing
-- recorded one: `price` is what the customer pays, and the only other money in
-- the database is on orders, which most merchants never create for stock they
-- already own. A margin that requires data a merchant does not have is a margin
-- nobody reads, so this is a plain field he types in the product editor.
--
-- Nullable on purpose. NULL means "cost unknown", and the UI says exactly that
-- rather than treating it as zero — a zero cost would report a 100% margin on
-- every product the merchant has not costed yet, which is worse than nothing.
--
-- The paired constraint is the interesting one: a cost with no price can never
-- produce a margin, so the row that holds it is dead weight and a permanent
-- source of "why is this blank". Refusing it at the boundary keeps the field
-- meaningful. It also means the column can be dropped without wondering which
-- rows were half-filled.
--
-- Safe to apply before the code: the column is nullable, no existing row
-- changes, and every product keeps reporting no margin until one is entered.

ALTER TABLE public.mena_products
  ADD COLUMN IF NOT EXISTS cost_price numeric(12, 2);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mena_products_cost_price_check'
      AND conrelid = 'public.mena_products'::regclass
  ) THEN
    ALTER TABLE public.mena_products
      ADD CONSTRAINT mena_products_cost_price_check
      CHECK (
        cost_price IS NULL
        OR (cost_price >= 0 AND price IS NOT NULL)
      );
  END IF;
END $$;

COMMENT ON COLUMN public.mena_products.cost_price IS
  'Unit cost in the same currency as price. NULL = not costed yet.';
