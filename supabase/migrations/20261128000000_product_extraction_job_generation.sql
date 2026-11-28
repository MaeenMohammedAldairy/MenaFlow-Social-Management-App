-- Additive groundwork for durable extraction reruns and worker-claim fencing.
-- Existing workers do not use these columns yet; they keep their prior behavior.
-- A follow-up must coordinate all enqueue, claim, persistence and recovery paths
-- before these fields can guarantee that a late change is reprocessed.
ALTER TABLE public.mena_whatsapp_product_extraction_jobs
  ADD COLUMN request_generation integer NOT NULL DEFAULT 0,
  ADD COLUMN claim_token text;

COMMENT ON COLUMN public.mena_whatsapp_product_extraction_jobs.request_generation IS
  'Revision of requested work. A worker will compare its claimed revision with the latest request.';
COMMENT ON COLUMN public.mena_whatsapp_product_extraction_jobs.claim_token IS
  'Identity of the current worker claim, for rejecting writes from a superseded run.';
