CREATE TABLE public.mena_push_receipts (
  ticket_id text PRIMARY KEY,
  notification_id text NOT NULL REFERENCES public.mena_push_notification_outbox(id) ON DELETE CASCADE,
  token text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ok', 'error', 'expired')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_run_at timestamptz NOT NULL DEFAULT now() + interval '15 minutes',
  lease_expires_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mena_push_receipts_due_idx ON public.mena_push_receipts (next_run_at) WHERE status = 'pending';
ALTER TABLE public.mena_push_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mena_push_receipts FROM anon, authenticated;
