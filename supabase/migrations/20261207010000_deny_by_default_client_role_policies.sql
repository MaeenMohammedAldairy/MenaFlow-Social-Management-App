-- Historical record on Supabase has no SQL in schema_migrations.statements.
-- Reconstruction from the live pg_policies catalog: existing MenaFlow/chat
-- tables had a permissive false/false policy for anon and authenticated. Apply
-- only to RLS-enabled existing tables and never overwrite a policy. This does
-- not claim to reproduce unrecorded historical SQL byte-for-byte.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p') AND c.relrowsecurity
      AND (left(c.relname, 5) = 'mena_' OR left(c.relname, 5) = 'chat_')
      AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'deny_all_client_roles')
  LOOP
    EXECUTE format('CREATE POLICY deny_all_client_roles ON %I.%I FOR ALL TO anon, authenticated USING (false) WITH CHECK (false)', current_schema(), r.relname);
  END LOOP;
END $$;
