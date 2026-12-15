-- Server-only work state. Resolve scope and effective send time from the
-- message at claim time so group moves cannot leave stale routing data.
CREATE TABLE public.mena_whatsapp_association_queue (
  message_id text PRIMARY KEY REFERENCES public.mena_whatsapp_messages(id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN
    ('pending','processing','waiting','failed','completed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at timestamptz DEFAULT now(),
  claim_token uuid,
  lease_until timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CHECK ((status = 'processing') = (claim_token IS NOT NULL)),
  CHECK ((status = 'processing') = (lease_until IS NOT NULL)),
  CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
  CHECK (status NOT IN ('pending','waiting') OR available_at IS NOT NULL)
);
ALTER TABLE public.mena_whatsapp_association_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mena_whatsapp_association_queue FROM anon, authenticated;
REVOKE ALL ON public.mena_whatsapp_association_queue FROM PUBLIC;
CREATE INDEX mena_wa_assoc_due ON public.mena_whatsapp_association_queue (available_at, message_id)
  WHERE status IN ('pending','waiting','failed') AND available_at IS NOT NULL;
CREATE INDEX mena_wa_assoc_expired ON public.mena_whatsapp_association_queue (lease_until)
  WHERE status = 'processing';
