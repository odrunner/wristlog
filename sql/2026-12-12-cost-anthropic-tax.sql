-- Admin Cost tab: the Claude API column now includes the 10.5% sales tax the
-- card is charged on credit purchases (Anthropic's cost report is pre-tax).
-- One-time: rows written before the daily job started adding it. The job
-- (scripts/cost-report.py, ANTHROPIC_SALES_TAX) writes taxed totals from here on.
UPDATE public.anthropic_cost_daily
   SET total = round((total * 1.105)::numeric, 4), updated_at = now()
 WHERE updated_at < '2026-12-12 04:00+00';
