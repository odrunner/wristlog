-- 2026-11-29 — a second server-to-server secret (weekly security report, F5, low).
-- Apply with: npx supabase db query --linked --file sql/2026-11-29-data-trigger-secret.sql
--
-- One secret (CAMPAIGN_TRIGGER_SECRET, Vault 'campaign_trigger_secret') opened twelve
-- functions: the ones that send email and push, and the ones that only read or enrich
-- data. Now the data jobs have their own (edge secret DATA_TRIGGER_SECRET, Vault
-- 'data_trigger_secret'), so a leak of either cannot be used against the other group:
--   senders, unchanged: run-campaign, send-broadcast, send-email, send-push,
--     send-measure-reminders, send-wear-reminders, new-user-alert, report-notify
--   data jobs, moved:   identify-watch, auto-add-brand, translate-facts, feedback-to-github
-- Same header (x-campaign-secret); the functions check it with dataSecretOk()
-- (_shared/trigger-auth.ts). The Vault row and the edge secret are created out-of-band,
-- never in a file. To rotate without downtime: set DATA_TRIGGER_SECRET_PREVIOUS to the old
-- value, change DATA_TRIGGER_SECRET + the Vault row + ~/.config/wrotate/supabase.env,
-- then unset _PREVIOUS.
--
-- This file moves the three database callers of the data jobs to the new Vault row.

-- 1. auto_add_brand webhook (feedback insert).
CREATE OR REPLACE FUNCTION public.webhook_auto_add_brand()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM net.http_post(
    url := 'https://xnzweevzrojmouzhpwzv.supabase.co/functions/v1/auto-add-brand',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-campaign-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets
                            WHERE name = 'data_trigger_secret')),
    body := jsonb_build_object('type', TG_OP, 'table', TG_TABLE_NAME,
      'schema', TG_TABLE_SCHEMA, 'record', to_jsonb(NEW), 'old_record', NULL),
    timeout_milliseconds := 60000);
  RETURN NEW;
END;
$$;

-- 2. feedback-to-github webhook: same shape as webhook_with_secret (which the two
--    notification senders keep), reading the data secret.
CREATE OR REPLACE FUNCTION public.webhook_with_data_secret()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM net.http_post(
    url := TG_ARGV[0],
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-campaign-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets
                            WHERE name = 'data_trigger_secret')),
    body := jsonb_build_object('type', TG_OP, 'table', TG_TABLE_NAME,
      'schema', TG_TABLE_SCHEMA, 'record', to_jsonb(NEW), 'old_record', NULL),
    timeout_milliseconds := TG_ARGV[1]::int);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.webhook_with_data_secret() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS feedback ON public.feedback;
CREATE TRIGGER feedback AFTER INSERT ON public.feedback
  FOR EACH ROW EXECUTE FUNCTION public.webhook_with_data_secret(
    'https://xnzweevzrojmouzhpwzv.supabase.co/functions/v1/feedback-to-github', '5000');

-- 3. translate-facts cron job.
SELECT cron.alter_job(j.jobid, command := $c$
  SELECT net.http_post(
    url := 'https://xnzweevzrojmouzhpwzv.supabase.co/functions/v1/translate-facts',
    headers := jsonb_build_object('Content-Type','application/json','x-campaign-secret',
      (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'data_trigger_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 120000) AS request_id;
$c$)
FROM cron.job j WHERE j.jobname = 'translate-facts';
