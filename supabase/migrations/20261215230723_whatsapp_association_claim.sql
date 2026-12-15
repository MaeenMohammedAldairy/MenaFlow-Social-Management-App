-- One invocation per selected group per round. Lazy admission includes late
-- imports without touching the webhook write path. Caller supplies a fresh UUID.
CREATE FUNCTION public.claim_whatsapp_associations(p_workspace text, p_instance text, p_group text, p_token uuid)
RETURNS TABLE(id text) LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
BEGIN
  IF p_token IS NULL THEN RAISE EXCEPTION 'Missing claim token'; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended(jsonb_build_array(p_workspace,p_instance,p_group)::text, 41)) THEN
    RETURN;
  END IF;
  INSERT INTO public.mena_whatsapp_association_queue(message_id)
  SELECT m.id FROM public.mena_whatsapp_messages m
  WHERE m.workspace_id=p_workspace AND m.instance_name=p_instance AND m.group_id=p_group
    AND m.message_status='received' AND m.source <> 'archive'
    AND NOT EXISTS (SELECT FROM public.mena_whatsapp_association_queue q WHERE q.message_id=m.id)
  ORDER BY coalesce(m.message_timestamp,m.created_at),m.created_at,m.id LIMIT 60
  ON CONFLICT DO NOTHING;

  -- A worker can die without reporting failure, including on its last attempt.
  UPDATE public.mena_whatsapp_association_queue q SET status='failed', available_at=NULL,
    claim_token=NULL, lease_until=NULL, updated_at=now(), last_error='lease_expired'
  FROM public.mena_whatsapp_messages m WHERE m.id=q.message_id
    AND m.workspace_id=p_workspace AND m.instance_name=p_instance AND m.group_id=p_group
    AND q.status='processing' AND q.lease_until<=now() AND q.attempts>=5;

  RETURN QUERY WITH batch AS MATERIALIZED (
    SELECT q.message_id, coalesce(m.message_timestamp,m.created_at) AS sent, m.created_at
    FROM public.mena_whatsapp_association_queue q JOIN public.mena_whatsapp_messages m ON m.id=q.message_id
    WHERE m.workspace_id=p_workspace AND m.instance_name=p_instance AND m.group_id=p_group
      AND m.message_status='received' AND m.source <> 'archive'
      AND ((q.status IN ('pending','waiting','failed') AND q.available_at <= now())
        OR (q.status='processing' AND q.lease_until <= now()))
    ORDER BY sent,m.created_at,m.id LIMIT 60 FOR UPDATE OF q SKIP LOCKED
  ), claimed AS (
    UPDATE public.mena_whatsapp_association_queue q SET status='processing', attempts=q.attempts+1,
      claim_token=p_token, lease_until=now()+interval '10 minutes', updated_at=now()
    FROM batch b WHERE q.message_id=b.message_id RETURNING q.message_id
  ) SELECT b.message_id FROM batch b JOIN claimed USING(message_id)
    ORDER BY b.sent,b.created_at,b.message_id;
END $$;
REVOKE EXECUTE ON FUNCTION public.claim_whatsapp_associations(text,text,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_whatsapp_associations(text,text,text,uuid) TO service_role;

-- NULL available_at parks exhausted jobs for manual review. Never persist
-- exception text: upstream errors may contain customer data or credentials.
CREATE FUNCTION public.defer_whatsapp_associations(p_token uuid, p_waiting boolean)
RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
  UPDATE public.mena_whatsapp_association_queue
  SET status=CASE WHEN p_waiting AND attempts<5 THEN 'waiting' ELSE 'failed' END,
      available_at=CASE WHEN attempts<5 THEN now()+interval '1 minute' * (1 << (attempts-1)) END,
      last_error=CASE WHEN p_waiting THEN 'pending_media' ELSE 'association_pass_failed' END,
      updated_at=now(), claim_token=NULL, lease_until=NULL
  WHERE status='processing' AND claim_token=p_token AND lease_until>now();
$$;
REVOKE EXECUTE ON FUNCTION public.defer_whatsapp_associations(uuid,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.defer_whatsapp_associations(uuid,boolean) TO service_role;
CREATE INDEX mena_wa_assoc_token ON public.mena_whatsapp_association_queue(claim_token) WHERE status='processing';
