-- Manual presentation and routing override only; original albums/edges stay intact.
ALTER TABLE public.mena_whatsapp_bundle_member_overrides
  ADD COLUMN IF NOT EXISTS cover_media_id text REFERENCES public.mena_whatsapp_message_media(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS primary_ad boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS moved_to_bundle_id text,
  DROP CONSTRAINT IF EXISTS wa_member_choice_state,
  ADD CONSTRAINT wa_member_choice_state CHECK (
    (included AND moved_to_bundle_id IS NULL) OR
    (NOT included AND NOT primary_ad AND cover_media_id IS NULL AND moved_to_bundle_id IS DISTINCT FROM bundle_id)
  );
CREATE UNIQUE INDEX IF NOT EXISTS wa_member_one_cover ON public.mena_whatsapp_bundle_member_overrides(workspace_id,bundle_id) WHERE cover_media_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS wa_member_one_ad ON public.mena_whatsapp_bundle_member_overrides(workspace_id,bundle_id) WHERE primary_ad;
CREATE UNIQUE INDEX IF NOT EXISTS wa_member_one_move ON public.mena_whatsapp_bundle_member_overrides(workspace_id,message_id) WHERE moved_to_bundle_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS wa_member_cover_fk ON public.mena_whatsapp_bundle_member_overrides(cover_media_id);
