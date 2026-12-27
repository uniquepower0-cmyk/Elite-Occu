-- Atomic cross-instance deduplication for DAMA WhatsApp alerts
-- Prevents duplicate broadcasts across concurrent Vercel serverless lambdas,
-- webhook retries, webhook vs. history_sync races, and Primary/Mirror failover.
CREATE TABLE IF NOT EXISTS public.dama_notification_claims (
  claim_key TEXT PRIMARY KEY,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dama_notification_claims_expires_at
  ON public.dama_notification_claims (expires_at);

ALTER TABLE public.dama_notification_claims ENABLE ROW LEVEL SECURITY;

-- No public/anon/authenticated policies: only service_role bypasses RLS.

CREATE OR REPLACE FUNCTION public.claim_dama_notification(
  p_key TEXT,
  p_ttl_seconds INT DEFAULT 86400
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ttl INT := GREATEST(60, LEAST(COALESCE(p_ttl_seconds, 86400), 604800));
  v_inserted INT := 0;
BEGIN
  IF p_key IS NULL OR btrim(p_key) = '' THEN
    RETURN FALSE;
  END IF;

  -- Remove expired claim for this specific key so it can be re-claimed cleanly
  DELETE FROM public.dama_notification_claims
  WHERE claim_key = p_key
    AND expires_at <= now();

  -- Atomic insert: only one concurrent caller across all lambdas/nodes wins
  INSERT INTO public.dama_notification_claims (claim_key, claimed_at, expires_at)
  VALUES (p_key, now(), now() + make_interval(secs => v_ttl))
  ON CONFLICT (claim_key) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  -- Opportunistic lightweight pruning (~2% of calls) so the table stays tiny
  IF random() < 0.02 THEN
    DELETE FROM public.dama_notification_claims
    WHERE expires_at < now() - interval '1 hour';
  END IF;

  RETURN v_inserted = 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_dama_notification_claim(
  p_key TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_key IS NULL OR btrim(p_key) = '' THEN
    RETURN;
  END IF;

  DELETE FROM public.dama_notification_claims
  WHERE claim_key = p_key;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_dama_notification(TEXT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_dama_notification(TEXT, INT) TO service_role;

REVOKE ALL ON FUNCTION public.release_dama_notification_claim(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.release_dama_notification_claim(TEXT) TO service_role;
