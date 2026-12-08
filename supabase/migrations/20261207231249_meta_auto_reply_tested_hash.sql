-- Parity with the WhatsApp auto-reply flow: a merchant must run the built-in
-- reply test with the exact settings they intend to activate, and the server
-- refuses to enable the channel until the tested hash matches. The hash
-- covers language, tone and instructions — the fields that change reply
-- behaviour — and is cleared whenever saving off settings that were changed.
ALTER TABLE public.mena_meta_auto_reply_settings
  ADD COLUMN IF NOT EXISTS auto_reply_tested_hash text;

COMMENT ON COLUMN public.mena_meta_auto_reply_settings.auto_reply_tested_hash IS
  'SHA-256 of the tested language/tone/instructions tuple; null until the built-in auto-reply test passes for this workspace.';

-- Grandfathering: workspaces that already had the channel enabled when this
-- migration landed get a tested hash equal to their current tuple, so the new
-- enable gate does not lock them out before they have seen it. The hash
-- formula mirrors autoReplySettingsHash(): sha256 of the compact JSON
-- {"language":...,"tone":...,"instructions":...trimmed}. Rows whose tuple was
-- never tested under the new contract, and any change made after this
-- migration, still require a passing test — `auto_reply_tested_hash IS NULL`
-- guards this against re-running.
UPDATE public.mena_meta_auto_reply_settings
   SET auto_reply_tested_hash = encode(
         digest(
           '{"language":' || to_json(language::text)
           || ',"tone":' || to_json(tone::text)
           || ',"instructions":'
           || to_json(coalesce(regexp_replace(instructions, '^[\s]+|[\s]+$', '', 'g'), '')::text)
           || '}',
           'sha256'
         ),
         'hex'
       )
 WHERE enabled IS TRUE
   AND auto_reply_tested_hash IS NULL;
