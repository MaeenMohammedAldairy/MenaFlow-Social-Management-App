-- The operator's own record of privileged changes, starting with plan activation.
--
-- There is no payment provider in this deployment: merchants pay by transfer or
-- a local wallet, and the operator flips the plan by hand. Today that happens
-- with a SQL editor, which leaves no record of who changed what, when, or on
-- whose instruction. `docs/audit/menaflow-owner-plan-2026-11-30.md` (A6) asks for
-- exactly that record, and `mena_workspace_subscriptions` has only `updated_at`:
-- it can say the row changed, never why.
--
-- The table is deliberately narrow. It records operator actions only — not
-- merchant activity — and each row is written in the same transaction as the
-- change it describes, so a change without a trace is not possible through the
-- API. Rows are append-only: no UPDATE or DELETE grant is given to the app role,
-- and no code path writes one.
--
-- `reference` is the thing the operator was told: a wallet transfer number, a
-- message date, or "cash". It is free text on purpose — the point is that a
-- future reader can find the payment, not that this schema models payments.
--
-- Applied to the live MenaFlow project (qznbujvanjvkfxpehcbq) on 2026-12-10 as
-- version `20261211003654`; the filename carries that version so the directory
-- and `supabase_migrations.schema_migrations` stay in step (enforced by
-- artifacts/api-server/src/lib/migration-history.test.mjs).
CREATE TABLE public.mena_operator_audit_events (
  id text PRIMARY KEY,
  -- Who acted. "operator:token" / "operator:clerk:<userId>" / "operator:dev" —
  -- the console's own identity strings, never a merchant's.
  actor text NOT NULL,
  action text NOT NULL
    CHECK (action IN ('plan.activate')),
  workspace_id text NOT NULL
    REFERENCES public.mena_workspaces(id) ON DELETE CASCADE,
  -- What the row said before and after, so the record survives the row changing
  -- again. JSONB instead of columns because each action has its own shape.
  before jsonb,
  after jsonb NOT NULL,
  reference text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- "what happened to this workspace, newest first" — the only read the console
-- makes, and the reason a workspace cannot disappear from the record: the rows
-- cascade only when the workspace itself is deleted.
CREATE INDEX mena_operator_audit_events_workspace_time_idx
  ON public.mena_operator_audit_events (workspace_id, created_at DESC);

-- "what did this operator do lately", for reviewing a token holder's actions.
CREATE INDEX mena_operator_audit_events_actor_time_idx
  ON public.mena_operator_audit_events (actor, created_at DESC);

ALTER TABLE public.mena_operator_audit_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mena_operator_audit_events FROM anon, authenticated;
