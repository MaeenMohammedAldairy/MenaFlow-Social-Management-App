-- applied-as: 20261226120000_whatsapp_association_evidence
-- A decision used to erase its own justification: the evidence lived on the
-- pending candidate row, which is consumed when the pair is decided. Keeping it
-- on the decision makes an automatic edge auditable after the fact — which rule
-- fired, with what confidence, and on which words.
ALTER TABLE public.mena_whatsapp_content_associations
  ADD COLUMN IF NOT EXISTS evidence jsonb,
  ADD COLUMN IF NOT EXISTS confidence real,
  ADD COLUMN IF NOT EXISTS rule text;
