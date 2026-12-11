-- Backfill missing `published_at` timestamps on `mena_post_publications` from
-- matching `publish_succeeded` events in `mena_post_activity_events`, and add a
-- supporting partial expression index. Applied on live project qznbujvanjvkfxpehcbq
-- as version 20261211054627.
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

CREATE INDEX IF NOT EXISTS mena_post_activity_publish_external_post_idx
  ON public.mena_post_activity_events
  (workspace_id, post_id, channel, account_id, (details->>'externalPostId'))
  WHERE event_type = 'publish_succeeded';
