-- Weekly report 2026-12-06, item 29: permissions a logged-out visitor holds
-- and can never use.
--
-- 1. Trigger functions. Eight SECURITY DEFINER functions that only ever run
--    from a trigger (seven table triggers and the ensure_rls event trigger)
--    were callable by name by everyone, logged out included. A trigger does
--    not need its caller to hold EXECUTE: checked on this database on
--    2026-12-06 with a throwaway table inside a rolled-back transaction
--    (function revoked from PUBLIC, anon and authenticated; an insert as anon
--    still fired it). So the grant only ever served a direct call.
REVOKE ALL ON FUNCTION public.capture_measurement_session() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.device_tokens_claim() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.handle_profile_deletion() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notify_friend_request() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notify_report_inserted() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_watch_model_id() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;

-- 2. Table rights with no access rule behind them. Every table below has row
--    level security on and NO policy for that command that applies to anon
--    (neither TO anon nor TO public), so the grant already let nothing
--    through: an insert was refused by RLS, an update or delete matched no
--    row. 138 grants on 55 tables. After this the answer is "permission
--    denied" in every case, where update and delete used to answer "0 rows".
--    Generated from pg_policy on 2026-12-06; a grant backed by any policy,
--    including one that needs auth.uid(), is left alone, and so is SELECT
--    except on the two year-share tables named in the report (their only
--    logged-out reader is the share-recap function, with the service role).
--    A table that later gets a logged-out policy needs its grant back in the
--    same SQL file, as CLAUDE.md already asks for new tables.
REVOKE DELETE ON public.app_feedback FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.brands FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.broadcast_queue FROM anon;
REVOKE UPDATE ON public.club_invites FROM anon;
REVOKE UPDATE ON public.club_join_requests FROM anon;
REVOKE UPDATE ON public.club_members FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.collection_shares FROM anon;
REVOKE UPDATE ON public.comment_likes FROM anon;
REVOKE DELETE ON public.content_reports FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.deep_test_chunks FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.demo_views FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.email_events FROM anon;
REVOKE UPDATE, DELETE ON public.eula_acceptances FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.experiment_assignments FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.experiment_decisions FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.experiment_metrics FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.experiments FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.fact_clicks FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.fact_impressions FROM anon;
REVOKE UPDATE, DELETE ON public.feature_events FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.featured_posts FROM anon;
REVOKE UPDATE ON public.follow_requests FROM anon;
REVOKE UPDATE ON public.follows FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.identify_attempts FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.internal_accounts FROM anon;
REVOKE UPDATE ON public.likes FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.measure_reminder_sends FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.measurement_batch_runs FROM anon;
REVOKE INSERT, DELETE ON public.measurement_sessions FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.piezo_raw_captures FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.post_cta_events FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.push_auth_status FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.rate_limits FROM anon;
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.recap_share_views FROM anon;
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.recap_shares FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.remeasure_d7_sends FROM anon;
REVOKE UPDATE, DELETE ON public.review_prompt_events FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.share_comments FROM anon;
REVOKE UPDATE, DELETE ON public.timegrapher_debug_logs FROM anon;
REVOKE UPDATE, DELETE ON public.timegrapher_tick_logs FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.timegrapher_tuning FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.user_activity_days FROM anon;
REVOKE DELETE ON public.user_badges FROM anon;
REVOKE UPDATE ON public.user_blocks FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.user_presence FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.valid_timezones FROM anon;
REVOKE UPDATE, DELETE ON public.valuation_events FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.value_digest_sends FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.watch_fact_days FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.watch_fact_progress FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.watch_facts FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.watch_model_aliases FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.watch_models FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.wear_reminder_sends FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.wishlist_shares FROM anon;

NOTIFY pgrst, 'reload schema';
