CREATE TABLE public.mena_whatsapp_webhook_inbox (
  delivery_key text PRIMARY KEY,
  encrypted_payload text,
  claim_token text,
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX mena_whatsapp_webhook_inbox_due_idx
  ON public.mena_whatsapp_webhook_inbox (available_at, created_at);
CREATE INDEX mena_whatsapp_webhook_inbox_created_idx
  ON public.mena_whatsapp_webhook_inbox (created_at);

ALTER TABLE public.mena_whatsapp_webhook_inbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mena_whatsapp_webhook_inbox FROM anon, authenticated;
REVOKE ALL ON TABLE public.mena_whatsapp_webhook_inbox FROM PUBLIC;
