-- Persist a single request key across turns and recovery after an interrupted
-- order creation. Legacy in-flight rows are populated lazily by the worker.
ALTER TABLE public.mena_meta_order_intakes
  ADD COLUMN IF NOT EXISTS client_request_id text;
