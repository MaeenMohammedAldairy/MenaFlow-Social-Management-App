-- Repair analytics publication dates erased by repeated metric refreshes.
--
-- `20261209201727_post_analytics_history.sql` backfilled
-- `mena_post_publications.published_at` from the latest `publish_succeeded`
-- activity event. The runtime upsert in `persistPublicationMetricSnapshot`
-- later wrote `published_at = NULL` on every refresh whenever the stored
-- `publish_results` payload did not contain a `publishedAt` key (legacy
-- payloads never do). On the live project all 22 publications ended up with a
-- NULL date, so the dashboard had to resolve every row through a correlated
-- subquery over the activity ledger. The runtime no longer overwrites a known
-- date with NULL; this migration restores the rows that were already damaged.
--
-- Only NULL dates are touched and the source is the same event evidence the
-- dashboard falls back to, so the statement is idempotent and never guesses a
-- date for a publication without a successful publish event.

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

-- New publications can still legitimately have no publish date in their result
-- payload, so the dashboard keeps its COALESCE(...) fallback. This partial
-- index matches that fallback's equality predicates exactly; without it the
-- correlated `max(occurred_at)` probe scans the whole activity ledger for each
-- publication in a wide range.
--
-- Index-only migration: as with `20261209223347_performance_and_fk_indexes`,
-- the Drizzle snapshot journal describes columns and tables, not indexes, so
-- no snapshot change is needed or possible here.
CREATE INDEX IF NOT EXISTS mena_post_activity_publish_external_post_idx
  ON public.mena_post_activity_events
  (workspace_id, post_id, channel, account_id, (details->>'externalPostId'))
  WHERE event_type = 'publish_succeeded';
