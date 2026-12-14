-- Cascade ON UPDATE for the nine child FKs that reference
-- mena_whatsapp_groups(id, workspace_id, instance_name).
--
-- The shared-instance migration changed how Evolution instance names are
-- derived: from workspace id to phone number.  Existing group rows carry the
-- old workspace-derived instance_name, and renaming the parent
-- mena_whatsapp_connections row (via onConflictDoUpdate) cascades through the
-- mena_whatsapp_groups_connection_fk that the connections-level cascade
-- migration already set to ON UPDATE CASCADE.  But the *second-level* children
-- — every table that points at mena_whatsapp_groups — still defaulted to
-- ON UPDATE NO ACTION, which blocked the rename while child rows existed
-- (62 groups, 1041 messages, 15 selections on the affected workspace).
--
-- Recreate each FK with ON UPDATE CASCADE so the instance_name rename
-- propagates through the groups table to its children automatically.  The
-- ON DELETE behaviour is preserved as RESTRICT for all nine.
--
-- Applied to the live project (qznbujvanjvkfxpehcbq) as version
-- 20261214003601 (Supabase stamped its own creation timestamp).

ALTER TABLE public.mena_whatsapp_groups
  DROP CONSTRAINT IF EXISTS mena_whatsapp_groups_parent_fk,
  ADD CONSTRAINT mena_whatsapp_groups_parent_fk
    FOREIGN KEY (parent_group_id, workspace_id, instance_name)
    REFERENCES public.mena_whatsapp_groups (id, workspace_id, instance_name)
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public.mena_whatsapp_group_jids
  DROP CONSTRAINT IF EXISTS mena_whatsapp_group_jids_group_fk,
  ADD CONSTRAINT mena_whatsapp_group_jids_group_fk
    FOREIGN KEY (group_id, workspace_id, instance_name)
    REFERENCES public.mena_whatsapp_groups (id, workspace_id, instance_name)
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public.mena_whatsapp_group_selections
  DROP CONSTRAINT IF EXISTS mena_whatsapp_group_selections_group_fk,
  ADD CONSTRAINT mena_whatsapp_group_selections_group_fk
    FOREIGN KEY (group_id, workspace_id, instance_name)
    REFERENCES public.mena_whatsapp_groups (id, workspace_id, instance_name)
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public.mena_whatsapp_sync_states
  DROP CONSTRAINT IF EXISTS mena_whatsapp_sync_states_group_fk,
  ADD CONSTRAINT mena_whatsapp_sync_states_group_fk
    FOREIGN KEY (group_id, workspace_id, instance_name)
    REFERENCES public.mena_whatsapp_groups (id, workspace_id, instance_name)
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public.mena_whatsapp_messages
  DROP CONSTRAINT IF EXISTS mena_whatsapp_messages_group_fk,
  ADD CONSTRAINT mena_whatsapp_messages_group_fk
    FOREIGN KEY (group_id, workspace_id, instance_name)
    REFERENCES public.mena_whatsapp_groups (id, workspace_id, instance_name)
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public.mena_whatsapp_message_media
  DROP CONSTRAINT IF EXISTS mena_whatsapp_message_media_group_fk,
  ADD CONSTRAINT mena_whatsapp_message_media_group_fk
    FOREIGN KEY (group_id, workspace_id, instance_name)
    REFERENCES public.mena_whatsapp_groups (id, workspace_id, instance_name)
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public.mena_whatsapp_content_associations
  DROP CONSTRAINT IF EXISTS mena_whatsapp_content_associations_group_fk,
  ADD CONSTRAINT mena_whatsapp_content_associations_group_fk
    FOREIGN KEY (group_id, workspace_id, instance_name)
    REFERENCES public.mena_whatsapp_groups (id, workspace_id, instance_name)
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public.mena_whatsapp_senders
  DROP CONSTRAINT IF EXISTS mena_whatsapp_senders_group_fk,
  ADD CONSTRAINT mena_whatsapp_senders_group_fk
    FOREIGN KEY (group_id, workspace_id, instance_name)
    REFERENCES public.mena_whatsapp_groups (id, workspace_id, instance_name)
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public.mena_whatsapp_link_candidates
  DROP CONSTRAINT IF EXISTS mena_whatsapp_link_candidates_group_fk,
  ADD CONSTRAINT mena_whatsapp_link_candidates_group_fk
    FOREIGN KEY (group_id, workspace_id, instance_name)
    REFERENCES public.mena_whatsapp_groups (id, workspace_id, instance_name)
    ON DELETE RESTRICT ON UPDATE CASCADE;
