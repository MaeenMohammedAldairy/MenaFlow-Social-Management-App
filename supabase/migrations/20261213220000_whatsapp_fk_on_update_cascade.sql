-- Allow instance_name updates to cascade to child tables.
--
-- The shared-instance migration changed how Evolution instance names are
-- derived: from workspace id to phone number.  Existing connection rows
-- carry the old workspace-derived name, and the connect route now resolves
-- the phone-derived name and updates the row via onConflictDoUpdate.  The
-- child FKs (groups, direct messages, media, order intakes) default to
-- ON UPDATE NO ACTION, which blocks that update while child rows exist.
--
-- Recreate each FK with ON UPDATE CASCADE so the instance_name rename
-- propagates automatically.  The ON DELETE behaviour is preserved as-is.
--
-- Applied to the live project (qznbujvanjvkfxpehcbq) as version
-- 20261214002144 (Supabase stamped its own creation timestamp).

ALTER TABLE public.mena_whatsapp_groups
  DROP CONSTRAINT IF EXISTS mena_whatsapp_groups_connection_fk,
  ADD CONSTRAINT mena_whatsapp_groups_connection_fk
    FOREIGN KEY (workspace_id, instance_name)
    REFERENCES public.mena_whatsapp_connections(workspace_id, instance_name)
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public.mena_whatsapp_direct_messages
  DROP CONSTRAINT IF EXISTS mena_whatsapp_direct_messages_connection_fk,
  ADD CONSTRAINT mena_whatsapp_direct_messages_connection_fk
    FOREIGN KEY (workspace_id, instance_name)
    REFERENCES public.mena_whatsapp_connections(workspace_id, instance_name)
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE public.mena_whatsapp_direct_message_media
  DROP CONSTRAINT IF EXISTS mena_whatsapp_direct_media_connection_fk,
  ADD CONSTRAINT mena_whatsapp_direct_media_connection_fk
    FOREIGN KEY (workspace_id, instance_name)
    REFERENCES public.mena_whatsapp_connections(workspace_id, instance_name)
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE public.mena_whatsapp_order_intakes
  DROP CONSTRAINT IF EXISTS mena_whatsapp_order_intakes_connection_fk,
  ADD CONSTRAINT mena_whatsapp_order_intakes_connection_fk
    FOREIGN KEY (workspace_id, instance_name)
    REFERENCES public.mena_whatsapp_connections(workspace_id, instance_name)
    ON DELETE CASCADE ON UPDATE CASCADE;
