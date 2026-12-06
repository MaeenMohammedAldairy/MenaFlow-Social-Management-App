-- Message–media grouping & link-review pipeline:
-- 1. Reversible `dismissed` association state alongside `accepted` / `rejected`.
-- 2. Per-group 3-level link automation (`auto` | `suggest` | `manual`).
-- 3. Canonical sender registry (`@lid` <-> phone aliases, supplier/buyer role, trust).
-- 4. Persisted link-review candidates with structured evidence (no per-GET recompute).
-- 5. Photo/message-level bundle split overrides for mixed-product albums.

ALTER TABLE public.mena_whatsapp_content_associations
  DROP CONSTRAINT IF EXISTS mena_whatsapp_content_associations_decision_check,
  DROP CONSTRAINT IF EXISTS mena_whatsapp_content_associations_bundle_decision_check;

ALTER TABLE public.mena_whatsapp_content_associations
  ADD CONSTRAINT mena_whatsapp_content_associations_decision_check
    CHECK (
      (decision = 'accepted' AND content_bundle_id IS NOT NULL) OR
      (decision IN ('rejected', 'dismissed') AND content_bundle_id IS NULL)
    );

ALTER TABLE public.mena_whatsapp_group_selections
  ADD COLUMN IF NOT EXISTS link_automation text NOT NULL DEFAULT 'auto';

ALTER TABLE public.mena_whatsapp_group_selections
  DROP CONSTRAINT IF EXISTS mena_whatsapp_group_selections_link_automation_check;
ALTER TABLE public.mena_whatsapp_group_selections
  ADD CONSTRAINT mena_whatsapp_group_selections_link_automation_check
    CHECK (link_automation IN ('auto', 'suggest', 'manual'));

CREATE TABLE IF NOT EXISTS public.mena_whatsapp_senders (
  id text PRIMARY KEY,
  owner_id text NOT NULL,
  workspace_id text NOT NULL REFERENCES public.mena_workspaces(id) ON DELETE RESTRICT,
  instance_name text NOT NULL,
  group_id text NOT NULL,
  sender_key text NOT NULL,
  phone_digits text,
  lid_id text,
  display_name text,
  role text NOT NULL DEFAULT 'unknown',
  trust text NOT NULL DEFAULT 'normal',
  product_message_count integer NOT NULL DEFAULT 0,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mena_whatsapp_senders_role_check CHECK (role IN ('supplier', 'buyer', 'unknown')),
  CONSTRAINT mena_whatsapp_senders_trust_check CHECK (trust IN ('trusted', 'normal', 'muted')),
  CONSTRAINT mena_whatsapp_senders_group_fk
    FOREIGN KEY (group_id, workspace_id, instance_name)
    REFERENCES public.mena_whatsapp_groups(id, workspace_id, instance_name)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS mena_whatsapp_senders_key
  ON public.mena_whatsapp_senders (workspace_id, instance_name, group_id, sender_key);
CREATE INDEX IF NOT EXISTS mena_whatsapp_senders_group_idx
  ON public.mena_whatsapp_senders (workspace_id, instance_name, group_id);

ALTER TABLE public.mena_whatsapp_senders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mena_whatsapp_senders FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.mena_whatsapp_link_candidates (
  id text PRIMARY KEY,
  owner_id text NOT NULL,
  workspace_id text NOT NULL REFERENCES public.mena_workspaces(id) ON DELETE RESTRICT,
  instance_name text NOT NULL,
  group_id text NOT NULL,
  source_message_id text NOT NULL REFERENCES public.mena_whatsapp_messages(id) ON DELETE CASCADE,
  candidate_message_id text NOT NULL REFERENCES public.mena_whatsapp_messages(id) ON DELETE CASCADE,
  candidate_group_key text NOT NULL,
  candidate_media_group_id text,
  reason text NOT NULL,
  rule text NOT NULL,
  confidence real NOT NULL DEFAULT 0,
  auto_acceptable boolean NOT NULL DEFAULT false,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending',
  engine_version text NOT NULL DEFAULT 'v2',
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mena_whatsapp_link_candidates_status_check
    CHECK (status IN ('pending', 'accepted', 'dismissed', 'superseded')),
  CONSTRAINT mena_whatsapp_link_candidates_group_fk
    FOREIGN KEY (group_id, workspace_id, instance_name)
    REFERENCES public.mena_whatsapp_groups(id, workspace_id, instance_name)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS mena_whatsapp_link_candidates_pair_key
  ON public.mena_whatsapp_link_candidates
  (workspace_id, instance_name, group_id, source_message_id, candidate_group_key, engine_version);
CREATE INDEX IF NOT EXISTS mena_whatsapp_link_candidates_inbox_idx
  ON public.mena_whatsapp_link_candidates (workspace_id, status, updated_at);
CREATE INDEX IF NOT EXISTS mena_whatsapp_link_candidates_group_idx
  ON public.mena_whatsapp_link_candidates (workspace_id, instance_name, group_id, status);

ALTER TABLE public.mena_whatsapp_link_candidates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mena_whatsapp_link_candidates FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS public.mena_whatsapp_bundle_member_overrides (
  id text PRIMARY KEY,
  owner_id text NOT NULL,
  workspace_id text NOT NULL REFERENCES public.mena_workspaces(id) ON DELETE RESTRICT,
  bundle_id text NOT NULL,
  message_id text NOT NULL REFERENCES public.mena_whatsapp_messages(id) ON DELETE CASCADE,
  included boolean NOT NULL,
  decided_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS mena_whatsapp_bundle_member_overrides_key
  ON public.mena_whatsapp_bundle_member_overrides (workspace_id, bundle_id, message_id);
CREATE INDEX IF NOT EXISTS mena_whatsapp_bundle_member_overrides_message_idx
  ON public.mena_whatsapp_bundle_member_overrides (workspace_id, message_id);

ALTER TABLE public.mena_whatsapp_bundle_member_overrides ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mena_whatsapp_bundle_member_overrides FROM anon, authenticated;
