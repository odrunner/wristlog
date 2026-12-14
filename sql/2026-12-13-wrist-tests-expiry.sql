-- Wear test: a second reminder two days before a test ends, and a daily job that
-- removes tests nobody came back to (with their photos). Follows 2026-12-13-wrist-tests.sql.

-- The server job reads and deletes expired tests with the service key.
GRANT SELECT, DELETE ON public.wrist_tests TO service_role;

ALTER TABLE public.wrist_tests ADD COLUMN IF NOT EXISTS expiry_reminded_at timestamptz;

-- The list of allowed types as it stood on 2026-12-13, plus 'wrist_test_expiring'.
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check CHECK (type = ANY (ARRAY[
  'like', 'comment', 'comment_also', 'comment_like', 'mention', 'follow', 'follow_request', 'follow_accepted',
  'friend_request', 'friend_accepted', 'friend_code_entered', 'friends_now', 'friend_invite',
  'club_join_request', 'club_join_accepted', 'club_invite', 'club_promoted', 'system', 'badge_earned',
  'share_comment', 'message', 'message_request', 'announcement', 'wrist_test', 'wrist_test_expiring']));

-- Two reminders per test, each a notifications row (the insert webhook sends the push):
-- 'wrist_test' 24 hours after the start photo, 'wrist_test_expiring' from day 12, two
-- days before the test ends. A test first seen after day 12 gets only the second.
CREATE OR REPLACE FUNCTION public.wrist_test_reminders()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE n integer; m integer;
BEGIN
  WITH due AS (
    SELECT t.id, t.user_id, t.watch_id
    FROM wrist_tests t
    JOIN profiles p ON p.id = t.user_id
    WHERE t.state = 'running' AND t.reminded_at IS NULL
      AND t.start_true_at <= now() - interval '24 hours'
      AND t.start_true_at > now() - interval '12 days'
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

  WITH due AS (
    SELECT t.id, t.user_id, t.watch_id
    FROM wrist_tests t
    JOIN profiles p ON p.id = t.user_id
    WHERE t.state = 'running' AND t.expiry_reminded_at IS NULL
      AND t.start_true_at <= now() - interval '12 days'
      AND t.start_true_at > now() - interval '14 days'
      AND COALESCE(p.is_suspended, false) = false
      AND COALESCE(p.email_prefs->>'reminders', 'true') <> 'false'
      AND EXISTS (SELECT 1 FROM watches w WHERE w.id = t.watch_id AND w.user_id = t.user_id AND NOT w.is_past)
    LIMIT 200
    FOR UPDATE OF t SKIP LOCKED
  ), marked AS (
    UPDATE wrist_tests t SET expiry_reminded_at = now() FROM due WHERE t.id = due.id
    RETURNING due.user_id, due.watch_id
  ), ins AS (
    INSERT INTO notifications (user_id, type, ref_id)
    SELECT user_id, 'wrist_test_expiring', watch_id FROM marked
    RETURNING 1
  )
  SELECT count(*) INTO m FROM ins;
  RETURN n + m;
END;
$function$;
REVOKE ALL ON FUNCTION public.wrist_test_reminders() FROM PUBLIC, anon, authenticated;

-- Once a day: remove tests past fourteen days and their photos (edge function
-- wrist-cleanup; SQL may not delete from storage.objects).
SELECT cron.unschedule('wrist-test-cleanup') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'wrist-test-cleanup');
SELECT cron.schedule('wrist-test-cleanup', '40 4 * * *', $cron$
  SELECT net.http_post(
    url := 'https://xnzweevzrojmouzhpwzv.supabase.co/functions/v1/wrist-cleanup',
    headers := jsonb_build_object('Content-Type','application/json','x-campaign-secret',
      (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'data_trigger_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 60000) AS request_id;
$cron$);

NOTIFY pgrst, 'reload schema';
