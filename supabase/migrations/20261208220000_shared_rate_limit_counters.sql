CREATE TABLE public.mena_rate_limit_counters (
  key_hash text PRIMARY KEY,
  hits integer NOT NULL CHECK (hits >= 0),
  reset_at timestamptz NOT NULL
);
CREATE INDEX mena_rate_limit_counters_expiry_idx ON public.mena_rate_limit_counters (reset_at);
ALTER TABLE public.mena_rate_limit_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mena_rate_limit_counters FROM anon, authenticated;
