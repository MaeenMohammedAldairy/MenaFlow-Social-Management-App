-- applied-as: 20261226170000_attribute_numeric_lid_messages
-- Applied to the live project on 2026-12-27 under version 20261227213104: the
-- Supabase migration runner stamps its own timestamp, so the mapping lives in
-- APPLIED_UNDER_ANOTHER_VERSION in migration-history.test.mjs.
-- A numeric LID stored as a display name is an identity nobody can use.
--
-- WhatsApp reports the author of a group message in more than one shape, and the
-- importer already normalises them (`whatsapp-message-sender.ts`): `…@s.whatsapp.net`,
-- `+967…`, `phone:967…`, and `NNN@lid` all collapse to `phone:<digits>` or
-- `lid:<id>`. What it cannot normalise is a payload that carries no author JID at
-- all: Evolution's history sync sometimes omits `key.participant` and puts the raw
-- 14–15 digit LID in `pushName`. The import path handles that case by asking this
-- group's sender registry (`resolveWhatsAppSenderByNumericLid`), and stores nothing
-- when the registry has no row for that LID yet — which is what happened for 1,179
-- messages (14% of the table, imported 2026-08…12), most of them while the LID was
-- still unknown.
--
-- Those rows are unusable for authorship: `sameWhatsAppSender(null, …)` is false by
-- design, so their photos can never be paired with their own captions, and the
-- merchant sees a number where a name belongs. The registry has since learned the
-- LID↔phone pairs, so the answer the importer would give *today* is now available
-- for the rows it could not attribute then.
--
-- This backfill applies exactly the resolver's rule and nothing more:
--   * only rows with `sender_id IS NULL` whose `sender_name` is a bare 14–15 digit
--     LID (the same pattern the resolver accepts);
--   * only when that LID maps to exactly ONE phone in the same
--     (workspace, instance, group) — more than one is ambiguity, and ambiguity is
--     skipped, never guessed;
--   * otherwise, when the registry holds a `lid:<id>` row for it, the key is
--     `lid:<id>`;
--   * anything else is left untouched.
-- Measured against the live project (qznbujvanjvkfxpehcbq) on 2026-12-26: 1,161 of
-- the 1,179 resolve to a single phone; 12 remain unattributed because the registry
-- still does not know their LID.
--
-- The name is replaced only where it *was* the LID: with the registry's display
-- name when that name exists and is not itself numeric, otherwise NULL. A number in
-- a name column is not a name, and leaving it there would keep the id in front of
-- the merchant after the identity moved to `sender_id`.
--
-- `updated_at` is deliberately not touched: this is a repair of an attribution, not
-- a new observation, and bumping it would reorder surfaces that sort by recency.
WITH candidates AS (
  SELECT
    message.id,
    message.workspace_id,
    message.instance_name,
    message.group_id,
    btrim(message.sender_name) AS lid
  FROM public.mena_whatsapp_messages AS message
  WHERE
    message.sender_id IS NULL
    AND btrim(coalesce(message.sender_name, '')) ~ '^[0-9]{14,15}$'
),
resolved AS (
  SELECT
    candidates.id,
    (
      SELECT min(registry.phone_digits)
      FROM public.mena_whatsapp_senders AS registry
      WHERE
        registry.workspace_id = candidates.workspace_id
        AND registry.instance_name = candidates.instance_name
        AND registry.group_id = candidates.group_id
        AND registry.lid_id = candidates.lid
        AND registry.phone_digits IS NOT NULL
        AND (
          SELECT count(DISTINCT inner_registry.phone_digits)
          FROM public.mena_whatsapp_senders AS inner_registry
          WHERE
            inner_registry.workspace_id = candidates.workspace_id
            AND inner_registry.instance_name = candidates.instance_name
            AND inner_registry.group_id = candidates.group_id
            AND inner_registry.lid_id = candidates.lid
            AND inner_registry.phone_digits IS NOT NULL
        ) = 1
    ) AS single_phone,
    EXISTS (
      SELECT 1
      FROM public.mena_whatsapp_senders AS registry
      WHERE
        registry.workspace_id = candidates.workspace_id
        AND registry.instance_name = candidates.instance_name
        AND registry.group_id = candidates.group_id
        AND registry.sender_key = 'lid:' || candidates.lid
    ) AS has_lid_row,
    (
      SELECT min(registry.display_name)
      FROM public.mena_whatsapp_senders AS registry
      WHERE
        registry.workspace_id = candidates.workspace_id
        AND registry.instance_name = candidates.instance_name
        AND registry.group_id = candidates.group_id
        AND registry.lid_id = candidates.lid
        AND btrim(coalesce(registry.display_name, '')) ~ '[^0-9]'
    ) AS display_name
  FROM candidates
)
UPDATE public.mena_whatsapp_messages AS message
SET
  sender_id = CASE
    WHEN resolved.single_phone IS NOT NULL THEN 'phone:' || resolved.single_phone
    WHEN resolved.has_lid_row THEN 'lid:' || btrim(message.sender_name)
    ELSE NULL
  END,
  sender_name = resolved.display_name
FROM resolved
WHERE
  message.id = resolved.id
  AND (
    resolved.single_phone IS NOT NULL
    OR resolved.has_lid_row
  )
  -- The row must still be unattributed: a concurrent import may have resolved it
  -- between the SELECT above and this UPDATE.
  AND message.sender_id IS NULL;
