-- Prevent accidental clearing of `published_at` on `mena_post_publications`
-- once recorded, and backfill any null rows from `publish_succeeded` events.
-- Applied on live project qznbujvanjvkfxpehcbq as version 20261211142532.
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
