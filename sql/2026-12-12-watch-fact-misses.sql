-- Audit 2026-12-12 (BUG B10): when Google knows nothing about a model,
-- identify-watch stored nothing, so the next wear asked again and paid for the
-- same searches (10 such answers in 14 days). Remember the miss per model;
-- identify-watch skips the search for 30 days after one.
-- Touched only by the edge function (service role). No client access.
CREATE TABLE IF NOT EXISTS public.watch_fact_misses (
  model_key text PRIMARY KEY,
  missed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.watch_fact_misses ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON public.watch_fact_misses TO service_role;
