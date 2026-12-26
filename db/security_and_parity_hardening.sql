-- Security & Parity Hardening Migration (C3, M7, L5)
-- Applied to live Supabase project uuvomcxbgldgtmuqtymk

-- 1. Enable RLS + authenticated read policies on medical_specialties & specialty_aliases (C3)
ALTER TABLE public.medical_specialties ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.specialty_aliases ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow authenticated read medical_specialties" ON public.medical_specialties;
CREATE POLICY "Allow authenticated read medical_specialties"
  ON public.medical_specialties
  FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "Allow authenticated read specialty_aliases" ON public.specialty_aliases;
CREATE POLICY "Allow authenticated read specialty_aliases"
  ON public.specialty_aliases
  FOR SELECT
  TO authenticated
  USING (true);

-- 2. Tighten rtdb_nodes RLS to exclude secret/internal paths while preserving state/history/feeds/audit_logs/safe settings (C3)
DROP POLICY IF EXISTS "Allow authenticated read rtdb_nodes" ON public.rtdb_nodes;
CREATE POLICY "Allow authenticated read rtdb_nodes"
  ON public.rtdb_nodes
  FOR SELECT
  TO authenticated
  USING (
    path NOT IN ('settings/bridge_env_push', 'settings/hmis_crawler_sessions')
    AND path NOT LIKE 'locks/%'
  );

-- 3. Tighten profiles RLS: remove public/anon read & prevent self role escalation (C3)
DROP POLICY IF EXISTS "Public profiles are viewable by everyone" ON public.profiles;
DROP POLICY IF EXISTS "Allow authenticated read profiles" ON public.profiles;
CREATE POLICY "Allow authenticated read profiles"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "Allow users to update their own profile" ON public.profiles;
CREATE POLICY "Allow users to update their own profile"
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (id = ((SELECT auth.uid())::text))
  WITH CHECK (
    id = ((SELECT auth.uid())::text)
    AND role IS NOT DISTINCT FROM (
      SELECT p.role FROM public.profiles p WHERE p.id = ((SELECT auth.uid())::text)
    )
  );

-- 4. Lock down SECURITY DEFINER RPCs & switch views to security_invoker = true (C3)
REVOKE EXECUTE ON FUNCTION public.append_rtdb_audit_log(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.append_rtdb_audit_log(jsonb) TO service_role;
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO service_role;

ALTER VIEW public.active_occupancy_view SET (security_invoker = true);
ALTER VIEW public.active_debt_watch_view SET (security_invoker = true);
ALTER VIEW public.or_schedule_occupancy_view SET (security_invoker = true);

-- 5. Drop buggy unused RPC (L5)
DROP FUNCTION IF EXISTS public.sync_or_cases_set_based(json);

-- 6. Guarded zero-data-loss drop of empty orphan tables (M7)
DO $$
BEGIN
  IF (SELECT count(*) FROM public.post_comments) = 0
     AND (SELECT count(*) FROM public.posts) = 0
     AND (SELECT count(*) FROM public.app_ai_settings) = 0 THEN
    DROP TABLE public.post_comments;
    DROP TABLE public.posts;
    DROP TABLE public.app_ai_settings;
  ELSE
    RAISE EXCEPTION 'Refusing to drop non-empty orphan tables';
  END IF;
END $$;
