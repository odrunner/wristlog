-- Audit 2026-12-12 (REL L4): email_events is 58 MB, mostly the full SES event kept
-- in `raw` (about 1.7 KB a row). After 90 days nothing reads it except four
-- timestamps (admin_email_engagement_compute, admin_broadcast_batch_metrics):
--   raw->'open'->>'timestamp', raw->'delivery'->>'timestamp',
--   raw->'mail'->>'timestamp', raw->>'created_at'
-- So a sent / delivered / opened row older than 90 days keeps exactly those and
-- drops the rest. Bounce, complaint, click and unsubscribe rows keep everything.
-- A function that starts reading another part of `raw` must add it here.
CREATE OR REPLACE FUNCTION public.trim_email_event_raw()
RETURNS integer
LANGUAGE sql
SET search_path = public
AS $$
  WITH done AS (
    UPDATE email_events e
       SET raw = jsonb_strip_nulls(jsonb_build_object(
             'trimmed',    true,
             'eventType',  e.raw->'eventType',
             'created_at', e.raw->'created_at',
             'mail',       CASE WHEN e.raw->'mail'->'timestamp'     IS NOT NULL THEN jsonb_build_object('timestamp', e.raw->'mail'->'timestamp') END,
             'delivery',   CASE WHEN e.raw->'delivery'->'timestamp' IS NOT NULL THEN jsonb_build_object('timestamp', e.raw->'delivery'->'timestamp') END,
             'open',       CASE WHEN e.raw->'open'->'timestamp'     IS NOT NULL THEN jsonb_build_object('timestamp', e.raw->'open'->'timestamp') END))
     WHERE e.event_type IN ('sent', 'delivered', 'opened')
       AND e.created_at < now() - interval '90 days'
       AND e.raw IS NOT NULL
       AND e.raw->'trimmed' IS NULL
    RETURNING 1
  )
  SELECT count(*)::int FROM done;
$$;
REVOKE ALL ON FUNCTION public.trim_email_event_raw() FROM PUBLIC, anon, authenticated;

SELECT cron.schedule('trim-email-event-raw', '35 4 * * *', $$SELECT public.trim_email_event_raw()$$);
