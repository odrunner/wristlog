-- Admin Cost tab: what the app costs each month, and per active member.
--
-- Three kinds of cost, one place:
--   google_cost_daily     Google's bill by day (sql/2026-12-11-google-cost-daily.sql)
--   anthropic_cost_daily  the Anthropic API bill by day (WRotate workspace only),
--                         written by scripts/cost-report.py from the Admin cost_report
--   cost_monthly          bills that come once a month (Supabase, a subscription),
--                         typed in the tab. An amount stands for the following months
--                         until a newer one is entered; 0 ends it.
-- admin_monthly_active() counts the members who did something in each month, so a
-- month's total can be divided by them.

CREATE TABLE IF NOT EXISTS public.anthropic_cost_daily (
  day        date PRIMARY KEY,
  total      numeric(10,4) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.anthropic_cost_daily ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS anthropic_cost_daily_admin_select ON public.anthropic_cost_daily;
CREATE POLICY anthropic_cost_daily_admin_select ON public.anthropic_cost_daily
  FOR SELECT TO authenticated USING ((SELECT public.is_admin()));
REVOKE ALL ON public.anthropic_cost_daily FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.anthropic_cost_daily TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.anthropic_cost_daily TO service_role;

CREATE TABLE IF NOT EXISTS public.cost_monthly (
  label      text NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 60),
  month      date NOT NULL CHECK (month = date_trunc('month', month)::date),
  amount     numeric(10,2) NOT NULL CHECK (amount >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (label, month)
);
ALTER TABLE public.cost_monthly ENABLE ROW LEVEL SECURITY;
-- The admin types these in the tab, so the admin may write as well as read.
DROP POLICY IF EXISTS cost_monthly_admin_all ON public.cost_monthly;
CREATE POLICY cost_monthly_admin_all ON public.cost_monthly
  FOR ALL TO authenticated
  USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));
REVOKE ALL ON public.cost_monthly FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cost_monthly TO authenticated;

-- Supabase invoices as charged (payment emails, 2026-03 .. 2026-12).
INSERT INTO public.cost_monthly (label, month, amount) VALUES
  ('Supabase', '2026-03-01', 25.00), ('Supabase', '2026-04-01', 40.97),
  ('Supabase', '2026-05-01', 44.22), ('Supabase', '2026-06-01', 45.19),
  ('Supabase', '2026-07-01', 44.21), ('Supabase', '2026-08-01', 45.19),
  ('Supabase', '2026-09-01', 49.94), ('Supabase', '2026-10-01', 48.86),
  ('Supabase', '2026-11-01', 49.94), ('Supabase', '2026-12-01', 48.86)
ON CONFLICT (label, month) DO NOTHING;

-- Members who did something in each month (UTC): logged, added, measured,
-- identified, priced, liked, commented or followed. Opening the app alone is not
-- counted, because that is only recorded as "last seen" and has no history.
-- Internal accounts are left out.
CREATE OR REPLACE FUNCTION public.admin_monthly_active(p_months int DEFAULT 12)
RETURNS TABLE(month date, active bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT date_trunc('month', a.ts)::date, count(DISTINCT a.uid)
  FROM (
    SELECT user_id AS uid, created_at AS ts FROM public.logs
    UNION ALL SELECT user_id, created_at FROM public.watches
    UNION ALL SELECT user_id, created_at FROM public.identify_attempts
    UNION ALL SELECT user_id, created_at FROM public.valuation_events
    UNION ALL SELECT user_id, created_at FROM public.measurement_sessions
    UNION ALL SELECT user_id, created_at FROM public.timegrapher_results
    UNION ALL SELECT user_id, created_at FROM public.likes
    UNION ALL SELECT user_id, created_at FROM public.comments
    UNION ALL SELECT user_id, created_at FROM public.comment_likes
    UNION ALL SELECT follower_id, created_at FROM public.follows
  ) a
  WHERE public.is_admin()
    AND a.ts >= date_trunc('month', now()) - make_interval(months => greatest(p_months, 1) - 1)
    AND a.uid IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.internal_accounts i WHERE i.user_id = a.uid)
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = a.uid)
  GROUP BY 1 ORDER BY 1 DESC
$$;
REVOKE ALL ON FUNCTION public.admin_monthly_active(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_monthly_active(int) TO authenticated;

NOTIFY pgrst, 'reload schema';
