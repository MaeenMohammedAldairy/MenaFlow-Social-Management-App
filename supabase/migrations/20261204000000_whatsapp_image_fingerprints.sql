-- What a model read off one stored WhatsApp photo, for content-based grouping.
--
-- Grouping used to decide which ad a photo belongs to from time and sender
-- alone, which fails when several offers are posted minutes apart: the last
-- text claims every photo. This table holds the missing evidence — brand,
-- model code, the words printed on the image, a short category — one row per
-- media row, reusable across groups through the image's content hash.
--
-- Nothing here is a grouping decision: no association is written by the
-- fingerprint pass itself, and `WHATSAPP_VISION_GROUPING_SHADOW=true` keeps the
-- pass read-only.
--
-- Safe to apply before the code that uses it is deployed: no existing table is
-- touched, and nothing reads the table until the vision grouping flags are set.

CREATE TABLE IF NOT EXISTS public.mena_whatsapp_image_fingerprints (
  id text PRIMARY KEY,
  owner_id text NOT NULL,
  workspace_id text NOT NULL
    REFERENCES public.mena_workspaces(id) ON DELETE RESTRICT,
  media_id text NOT NULL
    REFERENCES public.mena_whatsapp_message_media(id) ON DELETE CASCADE,
  message_id text NOT NULL,
  image_sha256 text NOT NULL,
  prompt_version text NOT NULL,
  fingerprint jsonb NOT NULL,
  provider text NOT NULL,
  model text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- One reading per media row: a re-read replaces it instead of adding a second.
CREATE UNIQUE INDEX IF NOT EXISTS mena_whatsapp_image_fingerprints_media_key
  ON public.mena_whatsapp_image_fingerprints (workspace_id, media_id);

-- The same photo forwarded into another group is not sent to a model twice.
CREATE INDEX IF NOT EXISTS mena_whatsapp_image_fingerprints_sha256_idx
  ON public.mena_whatsapp_image_fingerprints (workspace_id, image_sha256);

-- The grouping pass reads the fingerprints of a window of messages.
CREATE INDEX IF NOT EXISTS mena_whatsapp_image_fingerprints_message_idx
  ON public.mena_whatsapp_image_fingerprints (workspace_id, message_id);

ALTER TABLE public.mena_whatsapp_image_fingerprints ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mena_whatsapp_image_fingerprints FROM anon, authenticated;
