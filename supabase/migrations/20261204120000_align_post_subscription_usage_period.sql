-- Aligns PostgreSQL post-quota enforcement with `resolveEntitlements()` in
-- artifacts/api-server/src/lib/entitlements.ts.
--
-- Previously the trigger always wrote to the UTC calendar month (`YYYY-MM`),
-- while the app read `billing:YYYY-MM-DD` for active subscriptions with a
-- `current_period_start`. Billing workspaces therefore displayed 0 posts used
-- and bypassed the product-publish pre-check until the background queue failed.
-- The trigger also charged monthly post quota for `source_type = 'meta_import'`
-- rows (posts that were already live on Meta before being imported).

CREATE OR REPLACE FUNCTION public.mena_enforce_post_subscription_limit()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  subscription_plan text;
  subscription_status text;
  trial_ends_at timestamptz;
  period_start timestamptz;
  period_end timestamptz;
  v_now timestamptz := now();
  v_calendar_key text := to_char(date_trunc('month', now() AT TIME ZONE 'UTC'), 'YYYY-MM');
  v_period_key text;
  effective_plan text;
  post_limit integer;
  current_usage integer;
BEGIN
  -- Importing an already-published Meta post is catalog backfill, not a new post.
  IF NEW.source_type = 'meta_import' THEN
    RETURN NEW;
  END IF;

  SELECT plan_id, status, mena_workspace_subscriptions.trial_ends_at,
         current_period_start, current_period_end
  INTO subscription_plan, subscription_status, trial_ends_at, period_start, period_end
  FROM public.mena_workspace_subscriptions
  WHERE workspace_id = NEW.workspace_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SUBSCRIPTION_CONFIGURATION_MISSING'
      USING ERRCODE = 'P0001';
  END IF;

  -- Keep branch-for-branch identical to resolveEntitlements() in entitlements.ts.
  IF subscription_status = 'trialing' AND trial_ends_at IS NOT NULL AND trial_ends_at > v_now THEN
    effective_plan := 'growth';
    v_period_key := v_calendar_key;
  ELSIF subscription_status = 'active'
    AND (period_end IS NULL OR period_end > v_now)
    AND period_start IS NOT NULL
    AND period_end IS NOT NULL THEN
    effective_plan := CASE WHEN subscription_plan IN ('starter', 'growth') THEN subscription_plan ELSE 'free' END;
    v_period_key := 'billing:' || to_char(period_start AT TIME ZONE 'UTC', 'YYYY-MM-DD');
  ELSIF subscription_status = 'active' AND (period_end IS NULL OR period_end > v_now) THEN
    effective_plan := CASE WHEN subscription_plan IN ('starter', 'growth') THEN subscription_plan ELSE 'free' END;
    v_period_key := v_calendar_key;
  ELSE
    effective_plan := 'free';
    v_period_key := v_calendar_key;
  END IF;

  -- Plan limits mirror subscriptionPlans in lib/plan-catalog.ts
  -- (guarded by scripts/plan-limit-guard.test.mjs).
  post_limit := CASE effective_plan
    WHEN 'starter' THEN 100
    WHEN 'growth' THEN 500
    ELSE 10
  END;

  INSERT INTO public.mena_workspace_subscription_usage (
    workspace_id, period_key, posts_created
  ) VALUES (NEW.workspace_id, v_period_key, 0)
  ON CONFLICT (workspace_id, period_key) DO NOTHING;

  SELECT posts_created INTO current_usage
  FROM public.mena_workspace_subscription_usage
  WHERE workspace_id = NEW.workspace_id
    AND mena_workspace_subscription_usage.period_key = v_period_key
  FOR UPDATE;

  IF current_usage >= post_limit THEN
    RAISE EXCEPTION 'SUBSCRIPTION_LIMIT_REACHED:posts'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.mena_workspace_subscription_usage
  SET posts_created = posts_created + 1, updated_at = v_now
  WHERE workspace_id = NEW.workspace_id
    AND mena_workspace_subscription_usage.period_key = v_period_key;

  RETURN NEW;
END;
$$;

-- Backfill billing-bucket post counts from actual non-import post timestamps so
-- workspaces already inside a billing period see their true usage immediately.
INSERT INTO public.mena_workspace_subscription_usage (
  workspace_id, period_key, posts_created, updated_at
)
SELECT
  s.workspace_id,
  'billing:' || to_char(s.current_period_start AT TIME ZONE 'UTC', 'YYYY-MM-DD'),
  COUNT(p.id)::integer,
  now()
FROM public.mena_workspace_subscriptions AS s
LEFT JOIN public.mena_posts AS p
  ON p.workspace_id = s.workspace_id
 AND p.source_type <> 'meta_import'
 AND p.created_at >= s.current_period_start
 AND p.created_at < s.current_period_end
WHERE s.status = 'active'
  AND s.current_period_start IS NOT NULL
  AND s.current_period_end IS NOT NULL
  AND s.current_period_end > now()
GROUP BY s.workspace_id, s.current_period_start
ON CONFLICT (workspace_id, period_key)
DO UPDATE SET
  posts_created = EXCLUDED.posts_created,
  updated_at = now();
