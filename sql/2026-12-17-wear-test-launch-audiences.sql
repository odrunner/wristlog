-- Wear test launch: who its messages go to, and what the reminder email reads.
-- Sends nothing. Apply BEFORE deploying send-email and send-broadcast.

-- send-email asks whether a push reaches the member's lock screen before it emails a
-- wear test reminder. The table had no service_role grant.
GRANT SELECT ON public.push_auth_status TO service_role;

-- The members of a broadcast segment that is easier to say in SQL. Opt-outs, suspended
-- and internal accounts are send-broadcast's job, as for every segment.
--   has_watch            owns a watch today
--   wear_test_main       owns a watch, has no wear test, and is not in the group below
--   wear_test_tried_mic  owns a watch, has no wear test, used the microphone, saved no reading
-- The last two share nobody, so nobody gets both launch emails. Unknown = nobody.
CREATE OR REPLACE FUNCTION public.broadcast_segment_ids(p_segment text)
RETURNS TABLE(user_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH owners AS (
    SELECT DISTINCT w.user_id AS uid FROM watches w WHERE w.is_past IS NOT TRUE
  ), tagged AS (
    SELECT o.uid,
           EXISTS (SELECT 1 FROM wrist_tests t WHERE t.user_id = o.uid) AS tested,
           EXISTS (SELECT 1 FROM measurement_sessions m WHERE m.user_id = o.uid)
             AND NOT EXISTS (SELECT 1 FROM timegrapher_results r WHERE r.user_id = o.uid) AS tried_mic
    FROM owners o
  )
  SELECT t.uid FROM tagged t
  WHERE p_segment = 'has_watch'
     OR (p_segment = 'wear_test_main' AND NOT t.tested AND NOT t.tried_mic)
     OR (p_segment = 'wear_test_tried_mic' AND NOT t.tested AND t.tried_mic)
  ORDER BY t.uid;
$$;
REVOKE ALL ON FUNCTION public.broadcast_segment_ids(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.broadcast_segment_ids(text) TO service_role;

-- Announcements learn 'has_watch'. Otherwise as in
-- sql/2026-12-13-announcements-and-scheduled-broadcasts.sql.
--   all | has_watch | year_recap | year_recap_unseen | internal | uid:<uuid>
CREATE OR REPLACE FUNCTION public.announcement_audience(p_segment text)
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT p.id
  FROM profiles p
  WHERE p.is_suspended IS NOT TRUE
    AND (
      (CASE WHEN p_segment ~ '^uid:[0-9a-f-]{36}$' THEN p.id = substr(p_segment, 5)::uuid ELSE false END)
      OR (
        (p.email_prefs->>'updates') IS DISTINCT FROM 'false'
        AND (
          p_segment = 'all'
          OR (p_segment = 'has_watch' AND p.id IN (SELECT b.user_id FROM broadcast_segment_ids('has_watch') b))
          OR (p_segment = 'internal' AND EXISTS (SELECT 1 FROM internal_accounts i WHERE i.user_id = p.id))
          OR (p_segment = 'year_recap' AND EXISTS (
                SELECT 1 FROM year_recaps y
                WHERE y.user_id = p.id AND y.eligible AND y.year = year_recap_live_year()))
          OR (p_segment = 'year_recap_unseen' AND p.id IN (SELECT year_recap_unseen_ids()))
        )
      )
    );
$$;
REVOKE ALL ON FUNCTION public.announcement_audience(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.announcement_audience(text) TO service_role;

NOTIFY pgrst, 'reload schema';
