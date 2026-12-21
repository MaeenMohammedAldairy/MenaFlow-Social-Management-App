-- M1 — WhatsApp group trust tri-state (B1a, decision approved 2026-12-17).
-- Applied to the live project on 2026-12-21 under version 20261221195747
-- (the Supabase migration runner stamps its own timestamp — mapped in
-- APPLIED_UNDER_ANOTHER_VERSION in migration-history.test.mjs).
--
-- Adds the `status` lifecycle (`verified` / `discovered` / `rejected`) to
-- `mena_whatsapp_group_jids` plus an append-only transition audit table fed by
-- a database trigger. Purpose: stop the silent-drop + implicit-trust model in
-- which any registered group produced product extraction with no recorded
-- merchant consent and any unregistered group vanished from processing
-- entirely (MF-AUD-01, `lib/whatsapp-sync.ts` `if (!groupIdentity) return`).
--
-- Decisions encoded here:
--   1. Rows that already exist were registered through explicit historical
--      flows, so they are grandfathered `verified` (approved M1 decision).
--      The grandfather query is stable across re-runs: a row only matches
--      while it predates the decision cutoff or already carries an explicit
--      merchant selection.
--   2. New rows default to `discovered`: messages and media inventory are
--      retained, but no product extraction jobs and no AI calls happen until
--      the merchant verifies (group-selection save is that explicit act).
--   3. Every transition is audited from the database itself (trigger), so no
--      code path — including future ones — can change status silently.
--
-- Idempotent: ADD COLUMN IF NOT EXISTS / CREATE TABLE IF NOT EXISTS / guarded
-- constraint and trigger creation. `SET LOCAL` keeps the lock budget bounded
-- (`scripts/verify-migrations.mjs` replays this chain on scratch databases).

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

-- 1. Trust columns on the group identity table.
ALTER TABLE mena_whatsapp_group_jids
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'discovered',
  ADD COLUMN IF NOT EXISTS status_changed_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS status_changed_by text,
  ADD COLUMN IF NOT EXISTS status_reason text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mena_whatsapp_group_jids_status_check'
      AND conrelid = 'mena_whatsapp_group_jids'::regclass
  ) THEN
    ALTER TABLE mena_whatsapp_group_jids
      ADD CONSTRAINT mena_whatsapp_group_jids_status_check
      CHECK (status IN ('verified', 'discovered', 'rejected'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS mena_whatsapp_group_jids_status_idx
  ON mena_whatsapp_group_jids (workspace_id, instance_name, status);

-- 2. Append-only audit table (no foreign keys on purpose: audit rows must
--    survive parent cleanup and must never block operational deletes).
CREATE TABLE IF NOT EXISTS mena_whatsapp_group_status_events (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  instance_name text NOT NULL,
  group_jid text NOT NULL,
  group_id text,
  from_status text,
  to_status text NOT NULL,
  changed_by text,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mena_whatsapp_group_status_events_scope_idx
  ON mena_whatsapp_group_status_events (workspace_id, instance_name, group_jid, created_at);

-- Same deny-by-default posture as every sensitive surface in this schema:
-- clients (anon/authenticated) get nothing; only service-role/DB roles read.
ALTER TABLE mena_whatsapp_group_status_events ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policy p
    WHERE p.polrelid = 'mena_whatsapp_group_status_events'::regclass
      AND p.polname = 'deny_all_client_roles'
  ) THEN
    CREATE POLICY deny_all_client_roles ON mena_whatsapp_group_status_events
      FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);
  END IF;
END $$;

REVOKE ALL ON public.mena_whatsapp_group_status_events FROM anon, authenticated;
REVOKE ALL ON public.mena_whatsapp_group_status_events FROM PUBLIC;

-- 3. Trigger: the single writer of the audit table.
CREATE OR REPLACE FUNCTION mena_whatsapp_group_status_event_fn()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  -- UPDATE OF status can fire without a value change (same-state rewrite);
  -- those must not spam the audit trail. TG_OP lives here, inside the
  -- function body — PostgreSQL's trigger WHEN clause cannot see it.
  IF TG_OP = 'UPDATE' AND OLD.status IS NOT DISTINCT FROM NEW.status THEN
    RETURN NEW;
  END IF;
  INSERT INTO mena_whatsapp_group_status_events (
    id, workspace_id, instance_name, group_jid, group_id,
    from_status, to_status, changed_by, reason, created_at
  ) VALUES (
    gen_random_uuid()::text,
    NEW.workspace_id, NEW.instance_name, NEW.group_jid, NEW.group_id,
    CASE WHEN TG_OP = 'UPDATE' THEN OLD.status ELSE NULL END,
    NEW.status, NEW.status_changed_by, NEW.status_reason, now()
  );
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS mena_whatsapp_group_jids_status_event_trigger
  ON mena_whatsapp_group_jids;

CREATE TRIGGER mena_whatsapp_group_jids_status_event_trigger
  AFTER INSERT OR UPDATE OF status ON mena_whatsapp_group_jids
  FOR EACH ROW
  EXECUTE FUNCTION mena_whatsapp_group_status_event_fn();

-- 4. Grandfathering (decision 2, option "existing rows → verified"): rows
--    registered before this decision — and any row that already carries an
--    explicit merchant selection from the deploy gap — must not lose the
--    processing they had. Re-runnable: post-deploy `discovered` rows match
--    neither branch and stay untouched.
UPDATE mena_whatsapp_group_jids j
SET status = 'verified',
    status_changed_at = now(),
    status_changed_by = 'grandfather:2026-12-17',
    status_reason = 'pre_m1_rows_verified_by_decision'
WHERE j.status = 'discovered'
  AND (
    j.created_at < TIMESTAMPTZ '2026-12-17'
    OR EXISTS (
      SELECT 1 FROM mena_whatsapp_group_selections s
      WHERE s.workspace_id = j.workspace_id
        AND s.instance_name = j.instance_name
        AND s.group_id = j.group_id
        AND s.selected = true
    )
  );
