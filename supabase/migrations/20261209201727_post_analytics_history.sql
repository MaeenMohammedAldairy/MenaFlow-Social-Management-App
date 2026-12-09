-- Phase 2 analytics foundation. Existing mena_post_metrics remains the hot/latest
-- cache used by the post list. This migration adds durable publication identities
-- and append-only normalized metric history without changing that response.

CREATE TABLE IF NOT EXISTS public.mena_post_publications (
  id text PRIMARY KEY,
  workspace_id text NOT NULL
    REFERENCES public.mena_workspaces(id) ON DELETE CASCADE,
  post_id text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('facebook', 'instagram')),
  account_id text NOT NULL,
  platform_post_id text NOT NULL,
  permalink_url text,
  published_at timestamptz,
  last_synced_at timestamptz,
  sync_status text NOT NULL DEFAULT 'never'
    CHECK (sync_status IN ('never', 'success', 'failed')),
  sync_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mena_post_publications_workspace_id_key UNIQUE (workspace_id, id),
  CONSTRAINT mena_post_publications_workspace_post_fk
    FOREIGN KEY (workspace_id, post_id)
    REFERENCES public.mena_posts(workspace_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS mena_post_publications_external_key
  ON public.mena_post_publications (workspace_id, channel, account_id, platform_post_id);
CREATE INDEX IF NOT EXISTS mena_post_publications_workspace_post_idx
  ON public.mena_post_publications (workspace_id, post_id, channel);
CREATE INDEX IF NOT EXISTS mena_post_publications_workspace_account_idx
  ON public.mena_post_publications (workspace_id, account_id, channel);

CREATE TABLE IF NOT EXISTS public.mena_post_metric_snapshots (
  id text PRIMARY KEY,
  workspace_id text NOT NULL
    REFERENCES public.mena_workspaces(id) ON DELETE CASCADE,
  publication_id text NOT NULL,
  metric_name text NOT NULL
    CHECK (metric_name IN ('impressions', 'video_views', 'reach', 'likes', 'comments', 'shares', 'saves', 'clicks')),
  metric_value integer,
  availability text NOT NULL
    CHECK (availability IN ('available', 'unsupported', 'unavailable', 'failed', 'not_collected')),
  collected_at timestamptz NOT NULL,
  source_at timestamptz,
  source_metric_name text,
  source_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT mena_post_metric_snapshots_workspace_publication_fk
    FOREIGN KEY (workspace_id, publication_id)
    REFERENCES public.mena_post_publications(workspace_id, id) ON DELETE CASCADE,
  CONSTRAINT mena_post_metric_snapshots_value_state_check
    CHECK (
      (availability = 'available' AND metric_value IS NOT NULL AND metric_value >= 0)
      OR (availability <> 'available' AND metric_value IS NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS mena_post_metric_snapshots_idempotency_key
  ON public.mena_post_metric_snapshots (publication_id, metric_name, collected_at);
CREATE INDEX IF NOT EXISTS mena_post_metric_snapshots_workspace_time_idx
  ON public.mena_post_metric_snapshots (workspace_id, collected_at);
CREATE INDEX IF NOT EXISTS mena_post_metric_snapshots_publication_time_idx
  ON public.mena_post_metric_snapshots (publication_id, collected_at, metric_name);

-- Correct the legacy Instagram cache account ID from the successful publish
-- event. The older worker wrote the Facebook page ID for both channels.
UPDATE public.mena_post_metrics m
SET account_id = e.account_id
FROM (
  SELECT DISTINCT ON (workspace_id, post_id, channel, details->>'externalPostId')
    workspace_id,
    post_id,
    channel,
    details->>'externalPostId' AS platform_post_id,
    account_id
  FROM public.mena_post_activity_events
  WHERE channel = 'instagram'
    AND event_type = 'publish_succeeded'
    AND account_id IS NOT NULL
    AND NULLIF(details->>'externalPostId', '') IS NOT NULL
  ORDER BY workspace_id, post_id, channel, details->>'externalPostId', occurred_at DESC
) e
WHERE m.workspace_id = e.workspace_id
  AND m.post_id = e.post_id
  AND m.channel = e.channel
  AND m.platform_post_id = e.platform_post_id
  AND m.account_id <> e.account_id;

-- Backfill only publications whose account identity is known from the actual
-- successful publishing event; legacy rows without that evidence remain in the
-- latest-metrics cache but are not assigned to a guessed account.
INSERT INTO public.mena_post_publications (
  id, workspace_id, post_id, channel, account_id, platform_post_id,
  permalink_url, published_at, last_synced_at, sync_status, created_at, updated_at
)
SELECT
  'legacy-' || md5(p.workspace_id || ':' || p.id || ':' || pr.channel || ':' || ev.account_id || ':' || (pr.result->>'postId')),
  p.workspace_id,
  p.id,
  pr.channel,
  ev.account_id,
  pr.result->>'postId',
  CASE WHEN pr.result->>'url' LIKE 'https://%' THEN pr.result->>'url' ELSE NULL END,
  ev.occurred_at,
  CASE WHEN m.error IS NULL AND m.fetched_at IS NOT NULL THEN m.fetched_at ELSE NULL END,
  CASE WHEN m.error IS NULL AND m.fetched_at IS NOT NULL THEN 'success' ELSE 'never' END,
  p.created_at,
  now()
FROM public.mena_posts p
CROSS JOIN LATERAL jsonb_each(
  CASE WHEN jsonb_typeof(p.publish_results) = 'object'
    THEN p.publish_results ELSE '{}'::jsonb END
) AS pr(channel, result)
JOIN LATERAL (
  SELECT e.account_id, e.occurred_at
  FROM public.mena_post_activity_events e
  WHERE e.workspace_id = p.workspace_id
    AND e.post_id = p.id
    AND e.channel = pr.channel
    AND e.event_type = 'publish_succeeded'
    AND e.account_id IS NOT NULL
    AND e.details->>'externalPostId' = pr.result->>'postId'
  ORDER BY e.occurred_at DESC
  LIMIT 1
) ev ON true
LEFT JOIN public.mena_post_metrics m
  ON m.post_id = p.id
  AND m.channel = pr.channel
  AND m.platform_post_id = pr.result->>'postId'
WHERE pr.channel IN ('facebook', 'instagram')
  AND pr.result->>'status' = 'published'
  AND NULLIF(pr.result->>'postId', '') IS NOT NULL
ON CONFLICT (workspace_id, channel, account_id, platform_post_id) DO NOTHING;

-- Preserve the latest successful pre-migration reading as a baseline point.
-- Failed legacy refresh rows are intentionally excluded: their fetched_at is the
-- failed retry time, not necessarily the time the retained values were collected.
INSERT INTO public.mena_post_metric_snapshots (
  id, workspace_id, publication_id, metric_name, metric_value, availability,
  collected_at, source_at, source_metric_name, source_metadata
)
SELECT
  'baseline-' || md5(pub.id || ':' || metric.metric_name || ':' || m.fetched_at::text),
  pub.workspace_id,
  pub.id,
  metric.metric_name,
  metric.metric_value,
  metric.availability,
  m.fetched_at,
  NULL,
  metric.source_metric_name,
  jsonb_build_object('provider', 'meta_graph', 'backfilled', true)
FROM public.mena_post_metrics m
JOIN public.mena_post_publications pub
  ON pub.workspace_id = m.workspace_id
  AND pub.post_id = m.post_id
  AND pub.channel = m.channel
  AND pub.platform_post_id = m.platform_post_id
CROSS JOIN LATERAL (VALUES
  ('impressions', CASE WHEN m.channel = 'instagram' THEN NULL ELSE m.impressions END, CASE WHEN m.channel = 'instagram' THEN NULL ELSE 'post_impressions' END, CASE WHEN m.channel = 'instagram' THEN 'unsupported' WHEN m.impressions IS NULL THEN 'unavailable' ELSE 'available' END),
  ('video_views', CASE WHEN m.channel = 'instagram' THEN m.impressions ELSE NULL END, 'views', CASE WHEN m.channel = 'facebook' THEN 'not_collected' WHEN m.impressions IS NULL THEN 'unavailable' ELSE 'available' END),
  ('reach', m.reach, CASE WHEN m.channel = 'instagram' THEN 'reach' ELSE 'post_impressions_unique' END, CASE WHEN m.reach IS NULL THEN 'unavailable' ELSE 'available' END),
  ('likes', m.likes, CASE WHEN m.channel = 'instagram' THEN 'like_count' ELSE 'likes.summary.total_count' END, CASE WHEN m.likes IS NULL THEN 'unavailable' ELSE 'available' END),
  ('comments', m.comments, CASE WHEN m.channel = 'instagram' THEN 'comments_count' ELSE 'comments.summary.total_count' END, CASE WHEN m.comments IS NULL THEN 'unavailable' ELSE 'available' END),
  ('shares', m.shares, 'shares', CASE WHEN m.shares IS NULL THEN 'unavailable' ELSE 'available' END),
  ('saves', CASE WHEN m.channel = 'instagram' THEN m.saves ELSE NULL END, 'saved', CASE WHEN m.channel = 'facebook' THEN 'unsupported' WHEN m.saves IS NULL THEN 'unavailable' ELSE 'available' END),
  ('clicks', CASE WHEN m.channel = 'facebook' THEN m.clicks ELSE NULL END, 'post_clicks', CASE WHEN m.channel = 'instagram' THEN 'unsupported' WHEN m.clicks IS NULL THEN 'unavailable' ELSE 'available' END)
) AS metric(metric_name, metric_value, source_metric_name, availability)
WHERE m.error IS NULL
ON CONFLICT (publication_id, metric_name, collected_at) DO NOTHING;

COMMENT ON TABLE public.mena_post_publications IS
  'Stable identity for each platform post, account and workspace publication; one internal post may have multiple external publications.';
COMMENT ON TABLE public.mena_post_metric_snapshots IS
  'Append-only normalized metric history per platform publication. Null values are represented by availability states, not zero.';

ALTER TABLE public.mena_post_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mena_post_metric_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mena_post_publications FROM anon, authenticated;
REVOKE ALL ON TABLE public.mena_post_metric_snapshots FROM anon, authenticated;
