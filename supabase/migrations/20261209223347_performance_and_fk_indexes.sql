-- Three foreign-key indexes that existed only in the live database.
--
-- Provenance, stated plainly so nobody has to guess: this migration was applied
-- to the live MenaFlow project (qznbujvanjvkfxpehcbq) out of band on 2026-12-09
-- as version `20261209223347_performance_and_fk_indexes`, without a matching
-- file in this directory. The repository therefore stopped describing the
-- database: a fresh project built from `supabase/migrations/` alone was missing
-- these three indexes, and the Drizzle drift gate cannot see the difference
-- because `lib/db/schema-snapshot/` is generated from the Drizzle schema, not
-- from these files. This file closes that gap.
--
-- The filename deliberately reuses the live version prefix. Supabase records a
-- file's prefix as its version, so naming it exactly `20261209223347` keeps this
-- directory and `supabase_migrations.schema_migrations` in step: the live
-- project already counts it as applied, while a fresh database applies it here
-- and ends up with the same objects.
--
-- `IF NOT EXISTS` makes the live project a no-op instead of a conflict, and the
-- statements match `pg_get_indexdef` on the live database character for
-- character. Each target table is created earlier in this chain
-- (`mena_whatsapp_product_extraction_jobs` in `20261102001000`,
-- `mena_whatsapp_image_fingerprints` in `20261204000000`,
-- `mena_whatsapp_bundle_member_overrides` in `20261204130000`).
--
-- Why they matter: without an index on the referencing column, every delete or
-- key update on the parent table has to scan the child table to enforce the
-- foreign key. Two of the three parents are the message and media rows that the
-- retention workers prune on a schedule, so the cost was paid per retained row.

-- `mena_whatsapp_bundle_member_overrides` (workspace_id, message_id) and
-- (workspace_id, bundle_id, message_id) are covered; a lookup by `message_id`
-- alone — what the FK check does — was not.
CREATE INDEX IF NOT EXISTS mena_whatsapp_bundle_member_overrides_message_fk_idx
  ON public.mena_whatsapp_bundle_member_overrides USING btree (message_id);

-- `mena_whatsapp_image_fingerprints` is indexed by (workspace_id, media_id), so
-- the FK's own probe on `media_id` alone had no usable prefix.
CREATE INDEX IF NOT EXISTS mena_whatsapp_image_fingerprints_media_fk_idx
  ON public.mena_whatsapp_image_fingerprints USING btree (media_id);

-- Same shape: the unique key is (workspace_id, message_id), which cannot serve a
-- check that only knows `message_id`.
CREATE INDEX IF NOT EXISTS mena_whatsapp_product_extraction_job_message_fk_idx
  ON public.mena_whatsapp_product_extraction_jobs USING btree (message_id);
