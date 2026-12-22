-- Applied to the live project on 2026-12-22 under version 20261222002948
-- (the Supabase migration runner stamps its own timestamp — mapped in
-- APPLIED_UNDER_ANOTHER_VERSION in migration-history.test.mjs).
--
-- Workspace-level product suppliers, supplier offers, extraction category and
-- intent, multi-signal match evidence, and operator extraction-job requeue audit.
--
-- A supplier is no longer just one sender row inside one WhatsApp group. The
-- supplier row is workspace-scoped and carries the merged phone/LID identity;
-- memberships retain each concrete group sender key that proved the supplier
-- appeared there. Offers may precede a catalog product because extraction is
-- review-first: `suggestion_id` is the provenance until approval links the
-- offer to the created product.
--
-- Idempotent and additive. FK actions mirror the Drizzle snapshot
-- structurally, with one migration-only exception: the products preferred
-- offer FK. Drizzle cannot model both directions of the products/offers
-- reference without inferring both tables as `any`, so the snapshot carries
-- the offers-to-product FK and this migration additionally installs the
-- set-null preferred-offer FK (parity checks are one-directional). Composite
-- SET NULL actions name only the nullable supplier column so deleting a
-- supplier cannot try to null the NOT NULL workspace column.

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- ---------------------------------------------------------------------------
-- Suppliers, group memberships and offers
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.mena_product_suppliers (
  id text PRIMARY KEY,
  owner_id text NOT NULL,
  workspace_id text NOT NULL REFERENCES public.mena_workspaces(id) ON DELETE CASCADE,
  identity_key text NOT NULL,
  phone_digits text,
  lid_id text,
  display_name text,
  role text NOT NULL DEFAULT 'unknown',
  trust text NOT NULL DEFAULT 'normal',
  preferred_price_label text,
  product_message_count integer NOT NULL DEFAULT 0,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mena_product_suppliers_role_check
    CHECK (role IN ('supplier', 'buyer', 'unknown')),
  CONSTRAINT mena_product_suppliers_trust_check
    CHECK (trust IN ('trusted', 'normal', 'muted'))
);

CREATE TABLE IF NOT EXISTS public.mena_product_supplier_group_memberships (
  id text PRIMARY KEY,
  owner_id text NOT NULL,
  workspace_id text NOT NULL REFERENCES public.mena_workspaces(id) ON DELETE CASCADE,
  supplier_id text NOT NULL,
  instance_name text NOT NULL,
  group_id text NOT NULL,
  sender_key text NOT NULL,
  sender_id text,
  phone_digits text,
  lid_id text,
  display_name text,
  role text NOT NULL DEFAULT 'unknown',
  trust text NOT NULL DEFAULT 'normal',
  product_message_count integer NOT NULL DEFAULT 0,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mena_product_supplier_memberships_role_check
    CHECK (role IN ('supplier', 'buyer', 'unknown')),
  CONSTRAINT mena_product_supplier_memberships_trust_check
    CHECK (trust IN ('trusted', 'normal', 'muted'))
);

CREATE TABLE IF NOT EXISTS public.mena_product_supplier_offers (
  id text PRIMARY KEY,
  owner_id text NOT NULL,
  workspace_id text NOT NULL REFERENCES public.mena_workspaces(id) ON DELETE CASCADE,
  supplier_id text NOT NULL,
  product_id text,
  suggestion_id text,
  label text,
  price numeric(12, 2),
  currency text,
  raw_price_text text,
  status text NOT NULL DEFAULT 'active',
  confidence numeric(5, 4),
  observed_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mena_product_supplier_offers_price_check
    CHECK (price IS NULL OR price >= 0),
  CONSTRAINT mena_product_supplier_offers_currency_check
    CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  CONSTRAINT mena_product_supplier_offers_price_currency_check
    CHECK (price IS NULL OR currency IS NOT NULL),
  CONSTRAINT mena_product_supplier_offers_status_check
    CHECK (status IN ('active', 'superseded', 'expired')),
  CONSTRAINT mena_product_supplier_offers_confidence_check
    CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
  CONSTRAINT mena_product_supplier_offers_expiry_check
    CHECK (expires_at IS NULL OR expires_at >= observed_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS mena_product_suppliers_workspace_id_key
  ON public.mena_product_suppliers (workspace_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS mena_product_suppliers_workspace_identity_key
  ON public.mena_product_suppliers (workspace_id, identity_key);
CREATE INDEX IF NOT EXISTS mena_product_suppliers_workspace_phone_idx
  ON public.mena_product_suppliers (workspace_id, phone_digits);
CREATE INDEX IF NOT EXISTS mena_product_suppliers_workspace_lid_idx
  ON public.mena_product_suppliers (workspace_id, lid_id);

CREATE UNIQUE INDEX IF NOT EXISTS mena_product_supplier_memberships_workspace_id_key
  ON public.mena_product_supplier_group_memberships (workspace_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS mena_product_supplier_memberships_identity_key
  ON public.mena_product_supplier_group_memberships
    (workspace_id, supplier_id, instance_name, group_id, sender_key);
CREATE INDEX IF NOT EXISTS mena_product_supplier_memberships_group_idx
  ON public.mena_product_supplier_group_memberships (workspace_id, instance_name, group_id);
CREATE INDEX IF NOT EXISTS mena_product_supplier_memberships_sender_idx
  ON public.mena_product_supplier_group_memberships (workspace_id, sender_key);

CREATE UNIQUE INDEX IF NOT EXISTS mena_product_supplier_offers_workspace_id_key
  ON public.mena_product_supplier_offers (workspace_id, id);
CREATE INDEX IF NOT EXISTS mena_product_supplier_offers_product_status_observed_idx
  ON public.mena_product_supplier_offers (workspace_id, product_id, status, observed_at);
CREATE INDEX IF NOT EXISTS mena_product_supplier_offers_supplier_product_idx
  ON public.mena_product_supplier_offers (workspace_id, supplier_id, product_id);
CREATE INDEX IF NOT EXISTS mena_product_supplier_offers_suggestion_idx
  ON public.mena_product_supplier_offers (workspace_id, suggestion_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'mena_product_supplier_memberships_supplier_fk'
  ) THEN
    ALTER TABLE public.mena_product_supplier_group_memberships
      ADD CONSTRAINT mena_product_supplier_memberships_supplier_fk
      FOREIGN KEY (workspace_id, supplier_id)
      REFERENCES public.mena_product_suppliers (workspace_id, id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'mena_product_supplier_memberships_group_fk'
  ) THEN
    ALTER TABLE public.mena_product_supplier_group_memberships
      ADD CONSTRAINT mena_product_supplier_memberships_group_fk
      FOREIGN KEY (group_id, workspace_id, instance_name)
      REFERENCES public.mena_whatsapp_groups (id, workspace_id, instance_name)
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'mena_product_supplier_offers_supplier_fk'
  ) THEN
    ALTER TABLE public.mena_product_supplier_offers
      ADD CONSTRAINT mena_product_supplier_offers_supplier_fk
      FOREIGN KEY (workspace_id, supplier_id)
      REFERENCES public.mena_product_suppliers (workspace_id, id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'mena_product_supplier_offers_product_fk'
  ) THEN
    ALTER TABLE public.mena_product_supplier_offers
      ADD CONSTRAINT mena_product_supplier_offers_product_fk
      FOREIGN KEY (product_id)
      REFERENCES public.mena_products (id) ON DELETE CASCADE;
  END IF;
END $$;

ALTER TABLE public.mena_product_suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mena_product_supplier_group_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mena_product_supplier_offers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mena_product_suppliers FROM anon, authenticated;
REVOKE ALL ON TABLE public.mena_product_suppliers FROM PUBLIC;
REVOKE ALL ON TABLE public.mena_product_supplier_group_memberships FROM anon, authenticated;
REVOKE ALL ON TABLE public.mena_product_supplier_group_memberships FROM PUBLIC;
REVOKE ALL ON TABLE public.mena_product_supplier_offers FROM anon, authenticated;
REVOKE ALL ON TABLE public.mena_product_supplier_offers FROM PUBLIC;

DO $$
BEGIN
  CREATE POLICY deny_all_client_roles ON public.mena_product_suppliers
    FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$
BEGIN
  CREATE POLICY deny_all_client_roles ON public.mena_product_supplier_group_memberships
    FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$
BEGIN
  CREATE POLICY deny_all_client_roles ON public.mena_product_supplier_offers
    FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ---------------------------------------------------------------------------
-- Catalog product and suggestion columns
-- ---------------------------------------------------------------------------

ALTER TABLE public.mena_products
  ADD COLUMN IF NOT EXISTS category text,
  ADD COLUMN IF NOT EXISTS supplier_id text,
  ADD COLUMN IF NOT EXISTS preferred_offer_id text;

ALTER TABLE public.mena_products
  DROP CONSTRAINT IF EXISTS mena_products_category_check;
ALTER TABLE public.mena_products
  ADD CONSTRAINT mena_products_category_check
  CHECK (
    category IS NULL
    OR (char_length(category) > 0 AND char_length(category) <= 120)
  );

ALTER TABLE public.mena_products
  DROP CONSTRAINT IF EXISTS mena_products_preferred_offer_pair_check;
ALTER TABLE public.mena_products
  ADD CONSTRAINT mena_products_preferred_offer_pair_check
  CHECK (preferred_offer_id IS NULL OR supplier_id IS NOT NULL);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'mena_products_supplier_fk'
  ) THEN
    ALTER TABLE public.mena_products
      ADD CONSTRAINT mena_products_supplier_fk
      FOREIGN KEY (workspace_id, supplier_id)
      REFERENCES public.mena_product_suppliers (workspace_id, id)
      ON DELETE SET NULL (supplier_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'mena_products_preferred_offer_fk'
  ) THEN
    ALTER TABLE public.mena_products
      ADD CONSTRAINT mena_products_preferred_offer_fk
      FOREIGN KEY (preferred_offer_id)
      REFERENCES public.mena_product_supplier_offers (id) ON DELETE SET NULL;
  END IF;
END $$;

ALTER TABLE public.mena_product_extraction_suggestions
  ADD COLUMN IF NOT EXISTS category text,
  ADD COLUMN IF NOT EXISTS intent text NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS supplier_id text,
  ADD COLUMN IF NOT EXISTS complete boolean NOT NULL DEFAULT false;

-- Existing rows created before intent extraction are offers only when their
-- classification/exported data says so; the conservative default stays unknown.
UPDATE public.mena_product_extraction_suggestions
SET intent = 'unknown'
WHERE intent IS NULL OR intent NOT IN ('offer', 'inquiry', 'complaint', 'chat', 'unknown');

ALTER TABLE public.mena_product_extraction_suggestions
  DROP CONSTRAINT IF EXISTS mena_product_extraction_category_check;
ALTER TABLE public.mena_product_extraction_suggestions
  ADD CONSTRAINT mena_product_extraction_category_check
  CHECK (
    category IS NULL
    OR (char_length(category) > 0 AND char_length(category) <= 120)
  );

ALTER TABLE public.mena_product_extraction_suggestions
  DROP CONSTRAINT IF EXISTS mena_product_extraction_intent_check;
ALTER TABLE public.mena_product_extraction_suggestions
  ADD CONSTRAINT mena_product_extraction_intent_check
  CHECK (intent IN ('offer', 'inquiry', 'complaint', 'chat', 'unknown'));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mena_product_extraction_suggestions_supplier_fk'
  ) THEN
    ALTER TABLE public.mena_product_extraction_suggestions
      ADD CONSTRAINT mena_product_extraction_suggestions_supplier_fk
      FOREIGN KEY (workspace_id, supplier_id)
      REFERENCES public.mena_product_suppliers (workspace_id, id)
      ON DELETE SET NULL (supplier_id);
  END IF;
END $$;

ALTER TABLE public.mena_product_match_candidates
  ADD COLUMN IF NOT EXISTS signals jsonb NOT NULL DEFAULT '[]'::jsonb;

-- ---------------------------------------------------------------------------
-- Operator audit: extraction job requeue joins the existing plan actions.
-- ---------------------------------------------------------------------------

ALTER TABLE public.mena_operator_audit_events
  DROP CONSTRAINT IF EXISTS mena_operator_audit_events_action_check;
ALTER TABLE public.mena_operator_audit_events
  ADD CONSTRAINT mena_operator_audit_events_action_check
  CHECK (action IN ('plan.activate', 'plan.self_change', 'extraction.job_requeue'));
