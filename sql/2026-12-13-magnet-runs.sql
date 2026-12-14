-- Magnetism check prototype (2026-12-13): one row per run the tester chose to save,
-- so the readings can be compared across watches and phones without relaying them
-- by hand. Dev flag magnet_check only; a member reads and writes only their own rows.
-- Values are microtesla; the *_vec columns are x, y, z in the phone's own frame.
CREATE TABLE IF NOT EXISTS public.magnet_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  label       text CHECK (char_length(label) <= 80),
  model       text CHECK (char_length(model) <= 40),
  app_version text CHECK (char_length(app_version) <= 20),
  peak_ut     real,
  peak_vec    real[],
  noise_ut    real,
  base_vec    real[],
  moved       boolean NOT NULL DEFAULT false,
  up_vec      real[],
  down_vec    real[],
  flip_deg    real
);
ALTER TABLE public.magnet_runs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS magnet_runs_select_own ON public.magnet_runs;
CREATE POLICY magnet_runs_select_own ON public.magnet_runs FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
DROP POLICY IF EXISTS magnet_runs_insert_own ON public.magnet_runs;
CREATE POLICY magnet_runs_insert_own ON public.magnet_runs FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));
GRANT SELECT, INSERT ON public.magnet_runs TO authenticated;

-- When things happened in a run, in ms since the background was taken: lets a reading
-- be judged against the moment the phone was found to have moved. jolts = taps ignored.
ALTER TABLE public.magnet_runs
  ADD COLUMN IF NOT EXISTS jolts    integer,
  ADD COLUMN IF NOT EXISTS live_ms  integer,
  ADD COLUMN IF NOT EXISTS moved_ms integer,
  ADD COLUMN IF NOT EXISTS peak_ms  integer,
  ADD COLUMN IF NOT EXISTS up_ms    integer,
  ADD COLUMN IF NOT EXISTS down_ms  integer;
