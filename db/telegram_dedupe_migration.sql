-- Atomic cross-instance deduplication for Telegram webhooks, callbacks, and burst requests
CREATE TABLE IF NOT EXISTS public.telegram_dedupe_claims (
  claim_key TEXT PRIMARY KEY,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_telegram_dedupe_claims_expires_at
  ON public.telegram_dedupe_claims (expires_at);

ALTER TABLE public.telegram_dedupe_claims ENABLE ROW LEVEL SECURITY;

-- No public/anon/authenticated policies: only service_role bypasses RLS.

CREATE OR REPLACE FUNCTION public.claim_telegram_dedupe(
  p_key TEXT,
  p_ttl_seconds INT DEFAULT 300
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ttl INT := GREATEST(1, LEAST(COALESCE(p_ttl_seconds, 300), 86400));
  v_inserted INT := 0;
BEGIN
  IF p_key IS NULL OR btrim(p_key) = '' THEN
    RETURN TRUE;
  END IF;

  -- Remove expired claim for this specific key so it can be re-claimed cleanly
  DELETE FROM public.telegram_dedupe_claims
  WHERE claim_key = p_key
    AND expires_at <= now();

  -- Atomic insert: only one concurrent caller across Primary, Mirror, and all lambdas wins
  INSERT INTO public.telegram_dedupe_claims (claim_key, claimed_at, expires_at)
  VALUES (p_key, now(), now() + make_interval(secs => v_ttl))
  ON CONFLICT (claim_key) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  -- Opportunistic lightweight pruning (~2% of calls) so the table stays tiny
  IF random() < 0.02 THEN
    DELETE FROM public.telegram_dedupe_claims
    WHERE expires_at < now() - interval '10 minutes';
  END IF;

  RETURN v_inserted = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_telegram_dedupe(TEXT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_telegram_dedupe(TEXT, INT) TO service_role;
