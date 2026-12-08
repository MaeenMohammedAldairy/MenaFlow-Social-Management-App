-- Reconstructed from the recorded Supabase statements, including the backfill.
ALTER TABLE public.mena_meta_auto_reply_settings
  ADD COLUMN IF NOT EXISTS auto_reply_tested_hash text;

COMMENT ON COLUMN public.mena_meta_auto_reply_settings.auto_reply_tested_hash IS
  'SHA-256 of the tested language/tone/instructions tuple; null until the built-in auto-reply test passes for this workspace.';

UPDATE public.mena_meta_auto_reply_settings
   SET auto_reply_tested_hash = encode(
         sha256(convert_to(
           '{"language":' || to_json(language::text)
           || ',"tone":' || to_json(tone::text)
           || ',"instructions":'
           || to_json(coalesce(regexp_replace(instructions, '^[\s]+|[\s]+$', '', 'g'), '')::text)
           || '}', 'UTF8'
         )),
         'hex'
       )
 WHERE enabled IS TRUE
   AND auto_reply_tested_hash IS NULL;
