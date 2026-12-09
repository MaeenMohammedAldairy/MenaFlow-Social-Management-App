-- Client-side crash reports from the mobile app's error boundary.
--
-- The crash screen shows a stable diagnostic code (MF-...); until now that
-- code only existed on the merchant's phone, so a crash was invisible unless
-- the merchant sent a screenshot. The app reports the code plus a truncated
-- message/stack to POST /api/diagnostics/client-errors, best effort, and this
-- table is where those reports land for the owner console's alert rules.
--
-- Rows are deduplicated per (code, report_day) rather than one row per crash:
-- the intake endpoint is unauthenticated (a crash can happen before sign-in),
-- and an unbounded write path is its own vulnerability. occurrence_count keeps
-- the real volume visible, and one row per distinct crash signature per day
-- keeps the table small without any retention job.
--
-- No user ids are stored: the diagnostic value is in the code, not in who hit
-- it.
CREATE TABLE public.mena_client_error_reports (
  id text PRIMARY KEY,
  code text NOT NULL,
  report_day text NOT NULL,
  name text NOT NULL,
  message text NOT NULL,
  stack text,
  component_stack text,
  platform text,
  app_version text,
  build_number text,
  occurrence_count integer NOT NULL DEFAULT 1,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mena_client_error_reports_occurrence_check CHECK (occurrence_count >= 1)
);
CREATE UNIQUE INDEX mena_client_error_reports_unique_day
  ON public.mena_client_error_reports (code, report_day);
CREATE INDEX mena_client_error_reports_last_seen_idx
  ON public.mena_client_error_reports (last_seen_at);
ALTER TABLE public.mena_client_error_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mena_client_error_reports FROM anon, authenticated;
