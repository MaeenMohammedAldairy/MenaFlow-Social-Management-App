-- Engagement for published posts, so a post card can show how the post did.
--
-- Until now the only post data stored was `publish_results` (did it go out, with
-- what id), and the only engagement fetched was *account-level* insights on the
-- account screen. A merchant looking at his posts could see what he published
-- and not what it achieved.
--
-- Stored rather than fetched on view: a list renders dozens of cards, and one
-- Graph call per card is slow, rate-limited, and fails as a screen rather than
-- as a number. A row here is a snapshot, `fetched_at` says how old it is, and
-- the UI shows that age instead of pretending the figure is live.
--
-- One row per post+channel+account, enforced by the unique index so the refresh
-- is an upsert and a repeated sync cannot double-count. Every metric is
-- nullable on purpose: Facebook reports impressions and reach, Instagram
-- reports likes and saves, and "did not report" must stay distinguishable from
-- "reported zero" — a zero reach and an unknown reach mean different things to
-- a merchant deciding whether to repost.
--
-- Cascade on both foreign keys: deleting a post or a workspace must not leave
-- orphaned metrics behind, and nothing else references this table.
--
-- Safe to apply before the code: a new table with no readers changes nothing.

CREATE TABLE IF NOT EXISTS public.mena_post_metrics (
  id text PRIMARY KEY,
  workspace_id text NOT NULL
    REFERENCES public.mena_workspaces(id) ON DELETE CASCADE,
  post_id text NOT NULL
    REFERENCES public.mena_posts(id) ON DELETE CASCADE,
  channel text NOT NULL,
  account_id text NOT NULL,
  platform_post_id text,
  impressions integer,
  reach integer,
  likes integer,
  comments integer,
  shares integer,
  saves integer,
  clicks integer,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS mena_post_metrics_post_channel_key
  ON public.mena_post_metrics (post_id, channel, account_id);

CREATE INDEX IF NOT EXISTS mena_post_metrics_workspace_fetched_idx
  ON public.mena_post_metrics (workspace_id, fetched_at);

-- A negative count is not a measurement. Guarded here rather than in the
-- refresh code because the table is written by a worker as well as a route.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mena_post_metrics_non_negative_check'
      AND conrelid = 'public.mena_post_metrics'::regclass
  ) THEN
    ALTER TABLE public.mena_post_metrics
      ADD CONSTRAINT mena_post_metrics_non_negative_check
      CHECK (
        (impressions IS NULL OR impressions >= 0)
        AND (reach IS NULL OR reach >= 0)
        AND (likes IS NULL OR likes >= 0)
        AND (comments IS NULL OR comments >= 0)
        AND (shares IS NULL OR shares >= 0)
        AND (saves IS NULL OR saves >= 0)
        AND (clicks IS NULL OR clicks >= 0)
      );
  END IF;
END $$;

COMMENT ON TABLE public.mena_post_metrics IS
  'Latest engagement snapshot per published post, channel and account.';

-- Supabase grants anon/authenticated on every table in public by default. The API
-- reaches this table with its own database role, so the grants serve nothing
-- except the door: RLS with no policies plus a revoked grant is the same
-- lockdown every other table here carries.
ALTER TABLE public.mena_post_metrics ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mena_post_metrics FROM anon, authenticated;
