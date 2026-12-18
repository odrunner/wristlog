-- One morning only: three extra runs of the normal queue drain right after the wear
-- test launch emails are queued (2026-12-18 11:00 UTC). The scheduled send queues and
-- drains in one call; if that call is cut short, what is left would wait for the 21:30
-- UTC drain. These pick it up within minutes (a row claimed by a cut-off run is freed
-- after 15 minutes, hence 11:20 and 11:35). Same command as drain-broadcast-queue.
-- Remove afterwards: SELECT cron.unschedule('wear-test-launch-drain');
SELECT cron.schedule('wear-test-launch-drain', '5,20,35 11 18 12 *',
  (SELECT command FROM cron.job WHERE jobname = 'drain-broadcast-queue'));
