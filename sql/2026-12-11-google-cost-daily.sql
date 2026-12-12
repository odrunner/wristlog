-- Google's bill by day, for the admin Traffic tab and the daily cost email.
--
-- Google bills every search a Gemini 3 model runs since 2026-12-01, which took
-- the bill from about $1 to about $10 a day before anyone noticed. There is no
-- API for the bill: scripts/cost-report.py (9:15am LaunchAgent) reads the
-- billing export in BigQuery (project wristlog-488706, dataset billing_export,
-- read-only key ~/.config/wrotate/google-billing.json) and upserts one row per
-- day here. Google restates recent days, so each run rewrites the last 45.
--
-- total and search_cost are after credits. `searches` counts every search,
-- free ones included. by_sku is {sku: net cost}, non-zero lines only.

CREATE TABLE IF NOT EXISTS public.google_cost_daily (
  day         date PRIMARY KEY,
  total       numeric(10,4) NOT NULL,
  search_cost numeric(10,4) NOT NULL DEFAULT 0,
  searches    integer NOT NULL DEFAULT 0,
  by_sku      jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.google_cost_daily ENABLE ROW LEVEL SECURITY;

-- Admin-only read, same shape as appstore_ratings (is_admin() is the SECURITY
-- DEFINER helper; a plain EXISTS on profiles fails for `authenticated`).
DROP POLICY IF EXISTS google_cost_daily_admin_select ON public.google_cost_daily;
CREATE POLICY google_cost_daily_admin_select ON public.google_cost_daily
  FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()));

REVOKE ALL ON public.google_cost_daily FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.google_cost_daily TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.google_cost_daily TO service_role;

NOTIFY pgrst, 'reload schema';
