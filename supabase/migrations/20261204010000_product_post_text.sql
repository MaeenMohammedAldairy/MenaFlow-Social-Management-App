-- The merchant's approved post text for a product, if he wrote or approved one.
--
-- Until now the text of a product post existed only as a computation: the queue
-- composed it from name + description + price + availability at the moment it
-- published (`composeProductPostBody`). Nothing could be reviewed before it went
-- public, nothing could be reused, and a generated draft had nowhere to live
-- except the screen it was typed on.
--
-- The text belongs to the product, not to a publication job: the catalog
-- preview, the share sheet and the publish queue must all say the same thing,
-- and a republish should not throw the approved wording away. `post_text IS
-- NULL` keeps today's behaviour exactly — the text is composed on demand.
--
-- Nothing here is written by `PUT /social/products/:id`: that endpoint replaces
-- every product field it knows, and a field it does not know cannot be erased by
-- a product save. The text has its own two endpoints.
--
-- Safe to apply before the code that uses it: every column is nullable, no
-- existing row changes, and the queue composes exactly as before while
-- `post_text` is null.

ALTER TABLE public.mena_products
  ADD COLUMN IF NOT EXISTS post_text text,
  ADD COLUMN IF NOT EXISTS post_text_source text,
  ADD COLUMN IF NOT EXISTS post_text_meta jsonb,
  ADD COLUMN IF NOT EXISTS post_text_updated_at timestamptz;

-- Two sources only: a model wrote it, or the merchant did. A value outside this
-- list would make the «مولّد» badge a guess.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mena_products_post_text_check'
      AND conrelid = 'public.mena_products'::regclass
  ) THEN
    ALTER TABLE public.mena_products
      ADD CONSTRAINT mena_products_post_text_check
      CHECK (post_text_source IS NULL OR post_text_source IN ('ai', 'manual'));
  END IF;
END $$;

-- A source without a text (or the reverse) is a half-written state nobody can
-- explain later, so it is refused at the boundary.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mena_products_post_text_pair_check'
      AND conrelid = 'public.mena_products'::regclass
  ) THEN
    ALTER TABLE public.mena_products
      ADD CONSTRAINT mena_products_post_text_pair_check
      CHECK ((post_text IS NULL) = (post_text_source IS NULL));
  END IF;
END $$;
