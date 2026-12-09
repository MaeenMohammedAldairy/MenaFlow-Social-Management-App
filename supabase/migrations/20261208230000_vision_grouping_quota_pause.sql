-- Optional background work (WhatsApp vision grouping) is paused per workspace
-- when its share of the AI quota refuses a call. The pause is stored so a new
-- process does not ask the meter again: the refusal would be identical, and
-- every deploy used to pay for that with one refused call and one log line per
-- workspace. A past timestamp means the same as NULL.
ALTER TABLE public.mena_workspace_subscriptions
  ADD COLUMN IF NOT EXISTS vision_quota_paused_until timestamptz;
