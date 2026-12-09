-- Admin dashboard: say how old the cached numbers are (2026-12-09).
--
-- The heavy admin RPCs serve admin_stats_cache at any age, and the
-- refresh-admin-stats-cache cron only rewarms it within 60 minutes of a
-- dashboard read (sql/2026-09-01-admin-prewarm-activity-gate.sql). So the
-- first open after a day away showed a day-old snapshot with nothing on
-- screen to say so, mixed with the tab's live queries (2026-12-09: Usage tab
-- 24 h stale, Active (24h) read 0).
--
-- admin_stats_snapshot_at(p_keys) returns the OLDEST computed_at among the
-- given cache keys, so a tab can show "Numbers from <time>" and poll until the
-- cron has rewarmed them, then reload itself. It also stamps _dashboard_read,
-- so a tab that only polls (Traffic) keeps the refresh running too.
-- VOLATILE (default) because of that write: PostgREST runs STABLE read-only.

CREATE OR REPLACE FUNCTION public.admin_stats_snapshot_at(p_keys text[])
 RETURNS timestamptz
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE t timestamptz;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND is_admin = true) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  INSERT INTO admin_stats_cache (key, payload, computed_at) VALUES ('_dashboard_read', '{}'::jsonb, now())
  ON CONFLICT (key) DO UPDATE SET computed_at = now();
  SELECT min(computed_at) INTO t FROM admin_stats_cache
   WHERE key = ANY(p_keys) AND left(key, 1) <> '_';
  RETURN t;
END $function$;

REVOKE ALL ON FUNCTION public.admin_stats_snapshot_at(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_stats_snapshot_at(text[]) TO authenticated;

NOTIFY pgrst, 'reload schema';
