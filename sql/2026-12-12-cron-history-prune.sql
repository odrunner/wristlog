-- Audit 2026-12-12 (REL L4): cron.job_run_details was never pruned
-- (38,616 rows back to 2026-05-27, about 720 new rows a day, 15 MB).
-- Keep 30 days of run history; older rows are only noise in Admin and in
-- "did the job run" checks, which look at recent runs.
SELECT cron.schedule(
  'prune-cron-history',
  '20 4 * * *',
  $$DELETE FROM cron.job_run_details WHERE end_time < now() - interval '30 days'$$
);
