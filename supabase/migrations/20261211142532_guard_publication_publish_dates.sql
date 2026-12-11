-- Make the analytics publish-date repair survive the still-deployed worker.
--
-- `20261211054627_restore_publication_publish_dates` restored all 22 dates on
-- 2026-12-11 05:46 UTC. By 14:16 UTC every one of them was NULL again: the
-- deployed metric-refresh worker still runs the pre-fix upsert from
-- `persistPublicationMetricSnapshot`, which writes `published_at = NULL`
-- whenever the stored `publish_results` payload has no `publishedAt` key.
-- The corrected runtime (in this repository) omits the column in that case,
-- but it cannot take effect until the API is redeployed.
--
-- This trigger enforces the same rule in the database: a known publish date can
-- be replaced with another known date, but never erased by a missing value.
-- No code path in this repository intentionally clears `published_at`; if a
-- future change needs to, drop this trigger explicitly in that migration.
-- INSERTs are unaffected, so new publications with no publish evidence remain
-- NULL and the dashboard's COALESCE(...) event fallback still applies.

CREATE OR REPLACE FUNCTION public.mena_post_publications_keep_published_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.published_at IS NULL AND OLD.published_at IS NOT NULL THEN
    NEW.published_at := OLD.published_at;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS mena_post_publications_keep_published_at
  ON public.mena_post_publications;
CREATE TRIGGER mena_post_publications_keep_published_at
  BEFORE UPDATE ON public.mena_post_publications
  FOR EACH ROW
  EXECUTE FUNCTION public.mena_post_publications_keep_published_at();

-- Re-run the data repair. Only NULL dates are touched and the source is the
-- same `publish_succeeded` evidence the dashboard falls back to, so this is
-- idempotent and safe to replay on any database in the chain.
UPDATE public.mena_post_publications AS pub
SET published_at = ev.occurred_at,
    updated_at = now()
FROM (
  SELECT
    e.workspace_id,
    e.post_id,
    e.channel,
    e.account_id,
    e.details->>'externalPostId' AS platform_post_id,
    max(e.occurred_at) AS occurred_at
  FROM public.mena_post_activity_events AS e
  WHERE e.event_type = 'publish_succeeded'
    AND e.account_id IS NOT NULL
    AND NULLIF(e.details->>'externalPostId', '') IS NOT NULL
  GROUP BY
    e.workspace_id,
    e.post_id,
    e.channel,
    e.account_id,
    e.details->>'externalPostId'
) AS ev
WHERE pub.published_at IS NULL
  AND pub.workspace_id = ev.workspace_id
  AND pub.post_id = ev.post_id
  AND pub.channel = ev.channel
  AND pub.account_id = ev.account_id
  AND pub.platform_post_id = ev.platform_post_id;
