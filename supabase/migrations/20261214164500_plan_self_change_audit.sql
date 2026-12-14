-- Self-service plan changes join the audit ledger.
--
-- The workspace owner can switch their own plan from the settings screen (no
-- payment provider: switches are instant and free until one exists), and every
-- switch is written in the same transaction as the change it describes — the
-- same guarantee the operator's `plan.activate` rows have, under the action
-- `plan.self_change` and actor `workspace:<userId>`.
--
-- Only the CHECK that pins the allowed action list moves; the Drizzle mirror in
-- lib/db/src/schema/operator-audit.ts changes in the same commit, and the
-- original CREATE TABLE file stays as applied history.

ALTER TABLE public.mena_operator_audit_events
  DROP CONSTRAINT mena_operator_audit_events_action_check;

ALTER TABLE public.mena_operator_audit_events
  ADD CONSTRAINT mena_operator_audit_events_action_check
  CHECK (action IN ('plan.activate', 'plan.self_change'));
