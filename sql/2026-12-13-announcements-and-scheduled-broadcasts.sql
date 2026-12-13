-- Announcements (a push + a bell row, written once, sent at a set time) and
-- scheduled email broadcasts. 2026-12-13.
--
-- ANNOUNCEMENT: one row here per message. At its time `announcements_deliver()`
-- (pg_cron, every 5 minutes) inserts one `notifications` row of type
-- 'announcement' per audience member, ref_id = the announcement's id. The
-- existing insert webhook then calls send-push, which reads the text from this
-- table in the member's language; the bell shows the same row. A tap runs the
-- announcement's `action` (a key of PROMO_ACTIONS in index.html) or opens the bell.
-- Rows are created by send-broadcast ({"announce": ...}, admin only), which also
-- fills `translations`.
--
-- SCHEDULED BROADCAST: the composer's own request, kept until `send_at`. The job
-- `run-scheduled-broadcasts` calls send-broadcast ({"run_scheduled": true}),
-- which queues each due row exactly as "Send to Segment" does (the audience is
-- worked out then, not when it was scheduled) and drains the queue.

-- ── The year whose story is live (the newest one), and who has not seen it ──
-- "This year" is wrong in January: the 2026 story is still the live one.
CREATE OR REPLACE FUNCTION public.year_recap_live_year()
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT max(year)::integer FROM year_recap_meta WHERE live;
$$;
REVOKE ALL ON FUNCTION public.year_recap_live_year() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.year_recap_live_year() TO service_role;

-- Members with a story who have not been past its cover: never opened, or
-- opened and closed on the first slide (most of those were a pop-up dismissed
-- within seconds).
CREATE OR REPLACE FUNCTION public.year_recap_unseen_ids()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT y.user_id
  FROM year_recaps y
  WHERE y.year = year_recap_live_year() AND y.eligible
    AND (
      y.seen_at IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM feature_events f
        WHERE f.user_id = y.user_id
          AND (f.event = 'year_recap_done'
               OR (f.event = 'year_recap_close' AND COALESCE((f.meta->>'index')::int, 0) > 0))
      )
    );
$$;
REVOKE ALL ON FUNCTION public.year_recap_unseen_ids() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.year_recap_unseen_ids() TO service_role;

-- ── Announcements ──
CREATE TABLE IF NOT EXISTS public.announcements (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  body         text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 178),
  translations jsonb NOT NULL DEFAULT '{}'::jsonb,       -- { "de": "...", ... }; a missing language reads the English
  action       text CHECK (action IS NULL OR action ~ '^[a-z][a-z0-9_]{1,40}$'),
  segment      text NOT NULL DEFAULT 'all',
  send_at      timestamptz NOT NULL DEFAULT now(),
  status       text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'sending', 'sent', 'cancelled')),
  recipients   integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  sent_at      timestamptz
);
ALTER TABLE public.announcements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.announcements FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.announcements TO authenticated;
GRANT UPDATE (status) ON public.announcements TO authenticated;
GRANT ALL ON public.announcements TO service_role;

-- A member reads an announcement they were sent (the bell needs its text); the admin reads all.
DROP POLICY IF EXISTS announcements_read ON public.announcements;
CREATE POLICY announcements_read ON public.announcements FOR SELECT TO authenticated
  USING (
    (SELECT is_admin())
    OR EXISTS (SELECT 1 FROM notifications n
               WHERE n.user_id = (SELECT auth.uid())
                 AND n.type = 'announcement'
                 AND n.ref_id = announcements.id::text)
  );
-- The admin may cancel one that has not gone out.
DROP POLICY IF EXISTS announcements_cancel ON public.announcements;
CREATE POLICY announcements_cancel ON public.announcements FOR UPDATE TO authenticated
  USING ((SELECT is_admin()) AND status = 'scheduled')
  WITH CHECK ((SELECT is_admin()) AND status = 'cancelled');

CREATE INDEX IF NOT EXISTS announcements_due_idx ON public.announcements (send_at) WHERE status IN ('scheduled', 'sending');
-- One row per member per announcement, whatever runs twice.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_announcement_notif ON public.notifications (user_id, ref_id) WHERE type = 'announcement';

-- Who an announcement is for. Members who turned off "Updates & new features"
-- get none, as with a broadcast email; a message to one named member always arrives.
--   all | year_recap | year_recap_unseen | internal | uid:<uuid>
-- An unknown segment is nobody.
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

-- Sends what is due: up to 400 members per announcement per run (each insert
-- is one push call), so a large audience goes out over a few runs. The audience
-- is read at send time. Idle cost: one index read.
CREATE OR REPLACE FUNCTION public.announcements_deliver()
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  a record;
  n integer;
  total integer := 0;
  done integer := 0;
BEGIN
  FOR a IN
    SELECT id, segment FROM announcements
    WHERE status IN ('scheduled', 'sending') AND send_at <= now()
    ORDER BY send_at
    FOR UPDATE SKIP LOCKED
  LOOP
    WITH ins AS (
      INSERT INTO notifications (user_id, type, ref_id)
      SELECT u, 'announcement', a.id::text
      FROM announcement_audience(a.segment) AS u
      WHERE NOT EXISTS (SELECT 1 FROM notifications x
                        WHERE x.user_id = u AND x.type = 'announcement' AND x.ref_id = a.id::text)
      LIMIT 400
      ON CONFLICT DO NOTHING
      RETURNING 1
    )
    SELECT count(*) INTO n FROM ins;
    total := total + n;
    IF n < 400 THEN
      UPDATE announcements SET status = 'sent', sent_at = now(), recipients = recipients + n WHERE id = a.id;
      done := done + 1;
    ELSE
      UPDATE announcements SET status = 'sending', recipients = recipients + n WHERE id = a.id;
    END IF;
  END LOOP;
  RETURN format('%s notified, %s finished', total, done);
END;
$$;
REVOKE ALL ON FUNCTION public.announcements_deliver() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.announcements_deliver() TO service_role;

-- ── Scheduled email broadcasts ──
CREATE TABLE IF NOT EXISTS public.scheduled_broadcasts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label      text NOT NULL,                 -- the English subject
  payload    jsonb NOT NULL,                -- what the composer sent: subject, html, segment, translate, first_batch, priority
  send_at    timestamptz NOT NULL,
  status     text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'running', 'queued', 'cancelled', 'failed')),
  result     jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  ran_at     timestamptz
);
ALTER TABLE public.scheduled_broadcasts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.scheduled_broadcasts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.scheduled_broadcasts TO authenticated;
GRANT UPDATE (status) ON public.scheduled_broadcasts TO authenticated;
GRANT ALL ON public.scheduled_broadcasts TO service_role;

DROP POLICY IF EXISTS scheduled_broadcasts_read ON public.scheduled_broadcasts;
CREATE POLICY scheduled_broadcasts_read ON public.scheduled_broadcasts FOR SELECT TO authenticated
  USING ((SELECT is_admin()));
DROP POLICY IF EXISTS scheduled_broadcasts_cancel ON public.scheduled_broadcasts;
CREATE POLICY scheduled_broadcasts_cancel ON public.scheduled_broadcasts FOR UPDATE TO authenticated
  USING ((SELECT is_admin()) AND status = 'scheduled')
  WITH CHECK ((SELECT is_admin()) AND status = 'cancelled');
CREATE INDEX IF NOT EXISTS scheduled_broadcasts_due_idx ON public.scheduled_broadcasts (send_at) WHERE status = 'scheduled';

-- ── Jobs ──
-- Announcements: plain SQL, every 5 minutes.
SELECT cron.unschedule('deliver-announcements') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'deliver-announcements');
SELECT cron.schedule('deliver-announcements', '*/5 * * * *', $job$SELECT public.announcements_deliver();$job$);

-- Scheduled broadcasts: the function is called only when a row is due.
SELECT cron.unschedule('run-scheduled-broadcasts') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'run-scheduled-broadcasts');
SELECT cron.schedule('run-scheduled-broadcasts', '*/15 * * * *', $job$
  SELECT net.http_post(
    url := 'https://xnzweevzrojmouzhpwzv.supabase.co/functions/v1/send-broadcast',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-campaign-secret',
      (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'campaign_trigger_secret')),
    body := '{"run_scheduled": true}'::jsonb,
    timeout_milliseconds := 120000) AS request_id
  WHERE EXISTS (SELECT 1 FROM public.scheduled_broadcasts WHERE status = 'scheduled' AND send_at <= now());
$job$);

NOTIFY pgrst, 'reload schema';

-- The bell's list of allowed row types gains 'announcement' (without it
-- announcements_deliver() fails on its first insert; found by the first test).
ALTER TABLE public.notifications DROP CONSTRAINT notifications_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check CHECK (type = ANY (ARRAY[
  'like', 'comment', 'comment_also', 'comment_like', 'mention', 'follow', 'follow_request', 'follow_accepted',
  'friend_request', 'friend_accepted', 'friend_code_entered', 'friends_now', 'friend_invite',
  'club_join_request', 'club_join_accepted', 'club_invite', 'club_promoted', 'system', 'badge_earned',
  'share_comment', 'message', 'message_request', 'announcement']));

-- The admin may also move a waiting send to another time (not only cancel it).
GRANT UPDATE (send_at) ON public.announcements TO authenticated;
GRANT UPDATE (send_at) ON public.scheduled_broadcasts TO authenticated;
DROP POLICY IF EXISTS announcements_cancel ON public.announcements;
CREATE POLICY announcements_cancel ON public.announcements FOR UPDATE TO authenticated
  USING ((SELECT public.is_admin()) AND status = 'scheduled')
  WITH CHECK ((SELECT public.is_admin()) AND status IN ('scheduled', 'cancelled'));
DROP POLICY IF EXISTS scheduled_broadcasts_cancel ON public.scheduled_broadcasts;
CREATE POLICY scheduled_broadcasts_cancel ON public.scheduled_broadcasts FOR UPDATE TO authenticated
  USING ((SELECT public.is_admin()) AND status = 'scheduled')
  WITH CHECK ((SELECT public.is_admin()) AND status IN ('scheduled', 'cancelled'));
