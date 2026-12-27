-- applied-as: 20261226180000_replace_numeric_lid_display_names
-- Applied to the live project on 2026-12-27 under version 20261227213935: the
-- Supabase migration runner stamps its own timestamp, so the mapping lives in
-- APPLIED_UNDER_ANOTHER_VERSION in migration-history.test.mjs.
-- The other half of the LID problem: the identity moved, the number stayed.
--
-- `20261226170000` gave 1,161 messages their author, but it only promised the
-- rows that had no `sender_id`. The rows that already had one kept whatever was
-- in `sender_name`, and for 984 of them that is a bare 14–15 digit LID: the
-- importer stored the number because it was the only trace of who spoke, then
-- resolved the identity from it and never revisited the name. The merchant sees
-- a `phone:` attribution and a number where the name goes — the same defect one
-- layer up, and the importer no longer writes it (see
-- `resolveWhatsAppSenderByNumericLidIdentity`).
--
-- The rule is the resolver's own, applied to what is already stored:
--   * only rows whose `sender_name` is a bare 14–15 digit LID (the shape
--     `isWhatsAppNumericLid` accepts) and that already carry a `sender_id`;
--   * only when the (workspace, instance, group) registry holds exactly ONE
--     non-numeric display name for that LID — two names are ambiguity, and
--     ambiguity is skipped, never guessed;
--   * and only when the registry does not contradict the stored identity: a
--     `phone:` row must match the single phone the registry knows for that LID
--     (or the registry knows no phone for it), and a `lid:` row must carry the
--     LID it is named after.
-- Measured against the live project (qznbujvanjvkfxpehcbq) on 2026-12-26: 984
-- rows across 10 distinct LIDs qualify; 0 have an ambiguous name, 0 have an
-- ambiguous phone, and 0 disagree with the phone already stored.
--
-- `updated_at` is deliberately not touched: this renames an existing
-- attribution, it is not a new observation, and bumping it would reorder the
-- surfaces that sort by recency.
WITH named AS (
  SELECT
    message.id,
    (
      SELECT min(btrim(registry.display_name))
      FROM public.mena_whatsapp_senders AS registry
      WHERE
        registry.workspace_id = message.workspace_id
        AND registry.instance_name = message.instance_name
        AND registry.group_id IS NOT DISTINCT FROM message.group_id
        AND registry.lid_id = btrim(message.sender_name)
        AND btrim(coalesce(registry.display_name, '')) ~ '[^0-9]'
        AND (
          SELECT count(DISTINCT btrim(inner_registry.display_name))
          FROM public.mena_whatsapp_senders AS inner_registry
          WHERE
            inner_registry.workspace_id = message.workspace_id
            AND inner_registry.instance_name = message.instance_name
            AND inner_registry.group_id IS NOT DISTINCT FROM message.group_id
            AND inner_registry.lid_id = btrim(message.sender_name)
            AND btrim(coalesce(inner_registry.display_name, '')) ~ '[^0-9]'
        ) = 1
    ) AS single_name,
    (
      SELECT count(DISTINCT registry.phone_digits)
      FROM public.mena_whatsapp_senders AS registry
      WHERE
        registry.workspace_id = message.workspace_id
        AND registry.instance_name = message.instance_name
        AND registry.group_id IS NOT DISTINCT FROM message.group_id
        AND registry.lid_id = btrim(message.sender_name)
        AND registry.phone_digits IS NOT NULL
    ) AS phone_count,
    (
      SELECT min(registry.phone_digits)
      FROM public.mena_whatsapp_senders AS registry
      WHERE
        registry.workspace_id = message.workspace_id
        AND registry.instance_name = message.instance_name
        AND registry.group_id IS NOT DISTINCT FROM message.group_id
        AND registry.lid_id = btrim(message.sender_name)
        AND registry.phone_digits IS NOT NULL
    ) AS single_phone
  FROM public.mena_whatsapp_messages AS message
  WHERE
    message.sender_id IS NOT NULL
    AND btrim(coalesce(message.sender_name, '')) ~ '^[0-9]{14,15}$'
)
UPDATE public.mena_whatsapp_messages AS message
SET sender_name = named.single_name
FROM named
WHERE
  message.id = named.id
  AND named.single_name IS NOT NULL
  AND (
    -- A `phone:` attribution must be the phone the registry gives this LID, or
    -- the registry must know no phone for it at all.
    (
      message.sender_id LIKE 'phone:%'
      AND (named.phone_count = 0 OR named.single_phone = split_part(message.sender_id, ':', 2))
    )
    -- A `lid:` attribution is already the LID itself; only the name changes.
    OR message.sender_id = 'lid:' || btrim(message.sender_name)
  )
  -- The row must still be named by the LID: a concurrent import may have
  -- renamed it between the SELECT above and this UPDATE.
  AND btrim(coalesce(message.sender_name, '')) ~ '^[0-9]{14,15}$';
