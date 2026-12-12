-- Audit round 2026-12-12: the no-decision database fixes.
-- (audit-results/2026-12-12-security-audit.md S-2, S-4, S-5; -performance-audit.md DB-N3, DB-N5)

-- S-5: admin_active_days() was the one admin_* function with no admin check, so any
-- signed-in member could ask how many days another member was active. It is only
-- called from inside admin_user_stats (the admin's own session, or the pre-warm,
-- which sets the admin's claims), so the check costs those callers nothing.
CREATE OR REPLACE FUNCTION public.admin_active_days(target_user_id uuid, window_days integer DEFAULT 30)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT CASE WHEN public.is_admin() THEN (
    SELECT count(DISTINCT day)::bigint FROM (
      SELECT created_at::date AS day FROM logs WHERE user_id = target_user_id AND created_at >= NOW() - (window_days || ' days')::interval
      UNION ALL SELECT created_at::date FROM watches WHERE user_id = target_user_id AND created_at >= NOW() - (window_days || ' days')::interval
      UNION ALL SELECT created_at::date FROM timegrapher_results WHERE user_id = target_user_id AND created_at >= NOW() - (window_days || ' days')::interval
      UNION ALL SELECT created_at::date FROM valuation_events WHERE user_id = target_user_id AND created_at >= NOW() - (window_days || ' days')::interval
      UNION ALL SELECT created_at::date FROM identify_attempts WHERE user_id = target_user_id AND created_at >= NOW() - (window_days || ' days')::interval
    ) d
  ) END;
$function$;

-- S-4: an old "USING (true)" policy sat beside cm_select and, being permissive,
-- overrode it: member lists of private clubs were readable by anyone, logged out
-- included. cm_select (own row, public club, or fellow member) is the rule.
DROP POLICY IF EXISTS "Anyone can read club members" ON public.club_members;

-- S-2: a saved link is shown to other members as an href. The page now passes it
-- through safeLinkUrl(); this keeps a script address out of the table as well.
-- 0 rows matched on 2026-12-12, so both validate at once.
ALTER TABLE public.watches  ADD CONSTRAINT watches_url_no_script
  CHECK (url IS NULL OR url !~* '^\s*(javascript|data|vbscript|file|blob):');
ALTER TABLE public.wishlist ADD CONSTRAINT wishlist_url_no_script
  CHECK (url IS NULL OR url !~* '^\s*(javascript|data|vbscript|file|blob):');

-- DB-N3: valuation_events had only its primary key and was scanned whole 4.0 M
-- times by the admin functions (per-member lookups by user_id and date).
-- DB-N5: the bounce check (every sender run) looks up delivered rows by address.
-- Run each of these alone: CONCURRENTLY cannot share a transaction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_valuation_events_user_created
  ON public.valuation_events (user_id, created_at);
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_email_events_to_type
  ON public.email_events (email_to, event_type);

-- DB-N3: the admin pre-warm re-ran all ten dashboard queries every 10 minutes for
-- an hour after each dashboard open (58% of all database time). 15 minutes keeps
-- an open dashboard warm (the open itself stamps _dashboard_read) and stops
-- refreshing soon after it is closed. Only the interval changes.
CREATE OR REPLACE FUNCTION public.admin_stats_refresh()
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE admin_id uuid; f text; t0 timestamptz; report text := ''; last_read timestamptz;
BEGIN
  SELECT computed_at INTO last_read FROM admin_stats_cache WHERE key = '_dashboard_read';
  IF last_read IS NULL OR last_read < now() - interval '15 minutes' THEN
    RETURN 'idle (last dashboard read: ' || coalesce(last_read::text, 'never') || ')';
  END IF;
  SELECT id INTO admin_id FROM profiles WHERE is_admin = true ORDER BY created_at LIMIT 1;
  IF admin_id IS NULL THEN RETURN 'no admin profile'; END IF;
  PERFORM set_config('request.jwt.claims',
                     json_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
  FOREACH f IN ARRAY ARRAY['admin_active_dau', 'admin_email_engagement', 'admin_traffic_stats',
                           'admin_engine_stats', 'admin_dod_counts', 'admin_email_clickthrough',
                           'admin_per_user_trend', 'admin_last_active', 'admin_measurement_counts',
                           'admin_user_stats'] LOOP
    t0 := clock_timestamp();
    BEGIN
      EXECUTE format('SELECT count(*) FROM public.%I(true)', f);
      report := report || f || '=' || round(extract(epoch FROM clock_timestamp() - t0) * 1000) || 'ms ';
    EXCEPTION WHEN OTHERS THEN
      report := report || f || '=ERR(' || SQLERRM || ') ';
    END;
  END LOOP;
  RETURN report;
END $function$;
