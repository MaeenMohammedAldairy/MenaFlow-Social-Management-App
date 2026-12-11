-- Keep external identity deletion retryable after the workspace and its
-- workspace-scoped deletion request have been erased.
-- Recorded on the MenaFlow production project as 20261211014712.
CREATE TABLE IF NOT EXISTS public.mena_clerk_account_deletion_jobs (
  user_id text PRIMARY KEY,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  next_run_at timestamptz NOT NULL DEFAULT now(),
  lease_expires_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mena_clerk_account_deletion_jobs_status_check
    CHECK (status IN ('pending', 'processing', 'failed'))
);

CREATE INDEX IF NOT EXISTS mena_clerk_account_deletion_jobs_due_idx
  ON public.mena_clerk_account_deletion_jobs (status, next_run_at);

ALTER TABLE public.mena_clerk_account_deletion_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mena_clerk_account_deletion_jobs FROM anon, authenticated;
