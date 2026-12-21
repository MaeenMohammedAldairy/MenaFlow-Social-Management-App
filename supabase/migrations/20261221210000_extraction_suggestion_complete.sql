-- Applied to the live project on 2026-12-21 under version 20261221234509
-- (the Supabase migration runner stamps its own timestamp — mapped in
-- APPLIED_UNDER_ANOTHER_VERSION in migration-history.test.mjs).
--
-- Store the extraction completeness licence on the suggestion row, and index
-- the per-job event lookup the waiting-event throttle performs.
--
-- `complete` (every required field present, quoted, and at >= 0.85 confidence,
-- price confirmed, no unverified variants) used to exist only inside the
-- extraction call: list queries and metrics had to recompute it from the
-- stored JSON, or guess. It is now a column written at insert time.
--
-- The backfill reproduces the exact licence rule from the stored JSON:
-- per-field presence + evidence + confidence, confirmed price, and no
-- unverified variants. It is a pure function of the row, so re-running this
-- migration recomputes the same values. Rows are updated in batches of those
-- whose stored value differs, so a re-run is a no-op and a large table never
-- holds the lock budget hostage.
--
-- The events index serves the waiting-event throttle in
-- `recordExtractionEvent` (latest WAITING_* event per job): without it the
-- throttle lookup would scan by workspace alone.
--
-- Idempotent: ADD COLUMN / CREATE INDEX IF NOT EXISTS; the UPDATE only
-- touches rows where the stored value differs from the recomputation.
-- `SET LOCAL` keeps the lock budget bounded
-- (`scripts/verify-migrations.mjs` replays this chain on scratch databases).

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE mena_product_extraction_suggestions
  ADD COLUMN IF NOT EXISTS complete boolean NOT NULL DEFAULT false;

DO $$
DECLARE
  licence boolean;
BEGIN
  LOOP
    UPDATE mena_product_extraction_suggestions s
    SET complete = (
      s.classification = 'product'
      AND s.extracted_data->>'name' IS NOT NULL AND s.extracted_data->>'name' <> ''
      AND s.extracted_data->>'description' IS NOT NULL AND s.extracted_data->>'description' <> ''
      AND s.extracted_data->>'price' IS NOT NULL AND s.extracted_data->>'price' <> ''
      AND s.extracted_data->>'currency' IS NOT NULL AND s.extracted_data->>'currency' <> ''
      AND s.extracted_data->>'availability' IS NOT NULL AND s.extracted_data->>'availability' <> ''
      AND COALESCE((s.confidence->>'name')::numeric, 0) >= 0.85
      AND COALESCE((s.confidence->>'description')::numeric, 0) >= 0.85
      AND COALESCE((s.confidence->>'price')::numeric, 0) >= 0.85
      AND COALESCE((s.confidence->>'currency')::numeric, 0) >= 0.85
      AND COALESCE((s.confidence->>'availability')::numeric, 0) >= 0.85
      AND s.evidence->>'name' IS NOT NULL
      AND s.evidence->>'description' IS NOT NULL
      AND s.evidence->>'price' IS NOT NULL
      AND s.evidence->>'currency' IS NOT NULL
      AND s.evidence->>'availability' IS NOT NULL
      AND s.extracted_data->>'priceStatus' = 'confirmed'
      AND COALESCE((s.extracted_data->>'unverifiedVariants')::boolean, false) = false
    )
    WHERE s.id IN (
      SELECT id FROM mena_product_extraction_suggestions
      WHERE complete IS DISTINCT FROM (
        classification = 'product'
        AND extracted_data->>'name' IS NOT NULL AND extracted_data->>'name' <> ''
        AND extracted_data->>'description' IS NOT NULL AND extracted_data->>'description' <> ''
        AND extracted_data->>'price' IS NOT NULL AND extracted_data->>'price' <> ''
        AND extracted_data->>'currency' IS NOT NULL AND extracted_data->>'currency' <> ''
        AND extracted_data->>'availability' IS NOT NULL AND extracted_data->>'availability' <> ''
        AND COALESCE((confidence->>'name')::numeric, 0) >= 0.85
        AND COALESCE((confidence->>'description')::numeric, 0) >= 0.85
        AND COALESCE((confidence->>'price')::numeric, 0) >= 0.85
        AND COALESCE((confidence->>'currency')::numeric, 0) >= 0.85
        AND COALESCE((confidence->>'availability')::numeric, 0) >= 0.85
        AND evidence->>'name' IS NOT NULL
        AND evidence->>'description' IS NOT NULL
        AND evidence->>'price' IS NOT NULL
        AND evidence->>'currency' IS NOT NULL
        AND evidence->>'availability' IS NOT NULL
        AND extracted_data->>'priceStatus' = 'confirmed'
        AND COALESCE((extracted_data->>'unverifiedVariants')::boolean, false) = false
      )
      ORDER BY created_at
      LIMIT 500
    )
    RETURNING s.complete INTO licence;
    EXIT WHEN NOT FOUND;
  END LOOP;
END $$;

CREATE INDEX IF NOT EXISTS mena_product_extraction_events_job_event_created_idx
  ON mena_product_extraction_events (job_id, event, created_at DESC);
