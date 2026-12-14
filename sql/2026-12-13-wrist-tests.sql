-- Wear test (accuracy from two photos). Design: docs/superpowers/specs/2026-12-13-wrist-test-design.md
--
-- wrist_tests: one row per test (a start photo, later a finish photo). The saved
-- reading is a timegrapher_results row with source = 'wrist'. Photos live in the
-- private bucket wrist-photos under <user id>/. A cron job creates one reminder
-- notification per test at 24 hours. The day-3 / day-7 / day-14 re-measure nudges
-- ignore wear-test readings (owner, 2026-12-13); everything else counts them.

CREATE TABLE IF NOT EXISTS public.wrist_tests (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  watch_id       text NOT NULL,
  state          text NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'finished', 'discarded')),
  start_true_at  timestamptz NOT NULL,
  start_error_ms integer NOT NULL,
  start_tz_min   integer NOT NULL,
  start_route    text NOT NULL CHECK (start_route IN ('live', 'photo')),
  start_photo    text NOT NULL,
  end_true_at    timestamptz,
  end_error_ms   integer,
  end_tz_min     integer,
  end_route      text CHECK (end_route IN ('live', 'photo')),
  end_photo      text,
  result_id      uuid REFERENCES public.timegrapher_results(id) ON DELETE SET NULL,
  reminded_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
-- One running test per watch.
CREATE UNIQUE INDEX IF NOT EXISTS wrist_tests_one_running ON public.wrist_tests (user_id, watch_id) WHERE state = 'running';
CREATE INDEX IF NOT EXISTS wrist_tests_result ON public.wrist_tests (result_id) WHERE result_id IS NOT NULL;

ALTER TABLE public.wrist_tests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS wrist_tests_select_own ON public.wrist_tests;
CREATE POLICY wrist_tests_select_own ON public.wrist_tests FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
DROP POLICY IF EXISTS wrist_tests_insert_own ON public.wrist_tests;
CREATE POLICY wrist_tests_insert_own ON public.wrist_tests FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));
DROP POLICY IF EXISTS wrist_tests_update_own ON public.wrist_tests;
CREATE POLICY wrist_tests_update_own ON public.wrist_tests FOR UPDATE TO authenticated USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
DROP POLICY IF EXISTS wrist_tests_delete_own ON public.wrist_tests;
CREATE POLICY wrist_tests_delete_own ON public.wrist_tests FOR DELETE TO authenticated USING (user_id = (SELECT auth.uid()));

REVOKE ALL ON public.wrist_tests FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.wrist_tests TO authenticated;

-- Private photos, readable only by their owner (same shape as the receipts bucket).
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('wrist-photos', 'wrist-photos', false, 5242880, ARRAY['image/jpeg'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS wrist_photos_owner_read ON storage.objects;
CREATE POLICY wrist_photos_owner_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'wrist-photos' AND (storage.foldername(objects.name))[1] = (SELECT auth.uid())::text);
DROP POLICY IF EXISTS wrist_photos_owner_insert ON storage.objects;
CREATE POLICY wrist_photos_owner_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'wrist-photos' AND (storage.foldername(objects.name))[1] = (SELECT auth.uid())::text);
DROP POLICY IF EXISTS wrist_photos_owner_delete ON storage.objects;
CREATE POLICY wrist_photos_owner_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'wrist-photos' AND (storage.foldername(objects.name))[1] = (SELECT auth.uid())::text);

-- The reminder's notification type.
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check CHECK (type = ANY (ARRAY[
  'like', 'comment', 'comment_also', 'comment_like', 'mention', 'follow', 'follow_request', 'follow_accepted',
  'friend_request', 'friend_accepted', 'friend_code_entered', 'friends_now', 'friend_invite',
  'club_join_request', 'club_join_accepted', 'club_invite', 'club_promoted', 'system', 'badge_earned',
  'share_comment', 'message', 'message_request', 'announcement', 'wrist_test']));

-- One reminder per test, 24 hours after the start photo: a notifications row (the
-- insert webhook sends the push; the bell shows it). ref_id is the watch id. Skips a
-- member who turned reminders off, a suspended one, and a watch that is gone.
CREATE OR REPLACE FUNCTION public.wrist_test_reminders()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE n integer;
BEGIN
  WITH due AS (
    SELECT t.id, t.user_id, t.watch_id
    FROM wrist_tests t
    JOIN profiles p ON p.id = t.user_id
    WHERE t.state = 'running' AND t.reminded_at IS NULL
      AND t.start_true_at <= now() - interval '24 hours'
      AND t.start_true_at > now() - interval '14 days'
      AND COALESCE(p.is_suspended, false) = false
      AND COALESCE(p.email_prefs->>'reminders', 'true') <> 'false'
      AND EXISTS (SELECT 1 FROM watches w WHERE w.id = t.watch_id AND w.user_id = t.user_id AND NOT w.is_past)
    LIMIT 200
    FOR UPDATE OF t SKIP LOCKED
  ), marked AS (
    UPDATE wrist_tests t SET reminded_at = now() FROM due WHERE t.id = due.id
    RETURNING due.user_id, due.watch_id
  ), ins AS (
    INSERT INTO notifications (user_id, type, ref_id)
    SELECT user_id, 'wrist_test', watch_id FROM marked
    RETURNING 1
  )
  SELECT count(*) INTO n FROM ins;
  RETURN n;
END;
$function$;
REVOKE ALL ON FUNCTION public.wrist_test_reminders() FROM PUBLIC, anon, authenticated;

SELECT cron.unschedule('wrist-test-reminders') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'wrist-test-reminders');
SELECT cron.schedule('wrist-test-reminders', '7 * * * *', $$SELECT public.wrist_test_reminders();$$);

-- The re-measure nudges: "first kept reading" ignores wear-test readings. Both are the
-- live definitions of 2026-12-13 with that one line added (CREATE OR REPLACE keeps grants).
CREATE OR REPLACE FUNCTION public.remeasure_d7_eligible()
 RETURNS TABLE(user_id uuid, local_today date, watch_id text, rate numeric, measured_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH valid AS MATERIALIZED (
    SELECT p.id, p.timezone FROM profiles p
    WHERE p.timezone IS NOT NULL AND p.timezone <> ''
      AND EXISTS (SELECT 1 FROM valid_timezones z WHERE z.name = p.timezone)
      AND COALESCE(p.is_suspended, false) = false
      -- Compared as text: a ::boolean cast throws on any non-boolean string, and one
      -- malformed profile would fail the whole RPC — that hour's sends for everyone.
      AND COALESCE(p.email_prefs->>'reminders', 'true') <> 'false'
      AND p.id NOT IN (SELECT ia.user_id FROM internal_accounts ia)
      AND NOT EXISTS (SELECT 1 FROM remeasure_d7_sends s WHERE s.user_id = p.id)
  ),
  now_users AS (
    SELECT v.id, v.timezone, (now() AT TIME ZONE v.timezone)::date AS local_today
    FROM valid v
    WHERE EXTRACT(hour FROM now() AT TIME ZONE v.timezone) = 19
  ),
  first_kept AS (
    SELECT DISTINCT ON (t.user_id) t.user_id, t.watch_id, t.rate::numeric AS rate, t.created_at
    FROM timegrapher_results t
    WHERE t.user_id IN (SELECT id FROM now_users)
      -- A wear-test reading is not a microphone measurement to repeat.
      AND t.source IS DISTINCT FROM 'wrist'
    ORDER BY t.user_id, t.created_at ASC
  )
  SELECT nu.id, nu.local_today, fk.watch_id, fk.rate, fk.created_at
  FROM now_users nu
  JOIN first_kept fk ON fk.user_id = nu.id
  WHERE fk.watch_id IS NOT NULL AND fk.rate IS NOT NULL
    AND nu.local_today - (fk.created_at AT TIME ZONE nu.timezone)::date BETWEEN 7 AND 8
    AND EXISTS (SELECT 1 FROM watches w WHERE w.id = fk.watch_id AND w.user_id = nu.id AND NOT w.is_past)
    AND NOT EXISTS (SELECT 1 FROM measurement_sessions ms
                    WHERE ms.user_id = nu.id AND ms.watch_id = fk.watch_id AND ms.converged
                      AND ms.created_at > fk.created_at + interval '1 day');
$function$;

CREATE OR REPLACE FUNCTION public.remeasure_step_eligible()
 RETURNS TABLE(user_id uuid, step smallint, local_today date, watch_id text, rate numeric, measured_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH valid AS MATERIALIZED (
    SELECT p.id, p.timezone FROM profiles p
    WHERE p.timezone IS NOT NULL AND p.timezone <> ''
      AND EXISTS (SELECT 1 FROM valid_timezones z WHERE z.name = p.timezone)
      AND COALESCE(p.is_suspended, false) = false
      -- Compared as text: a ::boolean cast throws on a non-boolean string and one
      -- malformed profile would fail the whole RPC.
      AND COALESCE(p.email_prefs->>'reminders', 'true') <> 'false'
      AND p.id NOT IN (SELECT ia.user_id FROM internal_accounts ia)
  ),
  now_users AS (
    SELECT v.id, v.timezone, (now() AT TIME ZONE v.timezone)::date AS local_today
    FROM valid v
    WHERE EXTRACT(hour FROM now() AT TIME ZONE v.timezone) = 19
  ),
  first_kept AS (
    SELECT DISTINCT ON (t.user_id) t.user_id, t.watch_id, t.rate::numeric AS rate, t.created_at
    FROM timegrapher_results t
    WHERE t.user_id IN (SELECT id FROM now_users)
      -- A wear-test reading is not a microphone measurement to repeat.
      AND t.source IS DISTINCT FROM 'wrist'
    ORDER BY t.user_id, t.created_at ASC
  ),
  aged AS (
    SELECT nu.id, nu.local_today, fk.watch_id, fk.rate, fk.created_at,
           nu.local_today - (fk.created_at AT TIME ZONE nu.timezone)::date AS age
    FROM now_users nu JOIN first_kept fk ON fk.user_id = nu.id
    WHERE fk.watch_id IS NOT NULL AND fk.rate IS NOT NULL
  )
  SELECT a.id, s.step, a.local_today, a.watch_id, a.rate, a.created_at
  FROM aged a
  JOIN (VALUES (3::smallint, 3, 4), (14::smallint, 14, 15)) AS s(step, lo, hi) ON a.age BETWEEN s.lo AND s.hi
  WHERE EXISTS (SELECT 1 FROM watches w WHERE w.id = a.watch_id AND w.user_id = a.id AND NOT w.is_past)
    AND NOT EXISTS (SELECT 1 FROM remeasure_step_sends x WHERE x.user_id = a.id AND x.step = s.step)
    AND NOT EXISTS (SELECT 1 FROM measurement_sessions ms
                    WHERE ms.user_id = a.id AND ms.watch_id = a.watch_id AND ms.converged
                      AND ms.created_at > a.created_at + interval '1 day');
$function$;

NOTIFY pgrst, 'reload schema';
