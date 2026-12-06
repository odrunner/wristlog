-- Weekly report 2026-12-06, item 27: would members want a paid tier?
--
-- A demand test, registered as a DRAFT at 50% (started from Admin ->
-- Experiments; experiment('pro_interest') is false until then). The treatment
-- arm sees one row in Stats, "WRotate Pro ... Coming later" with a "Tell me
-- when" button, and only members with two or more kept readings see it
-- (renderProInterest in index.html). Nothing is sold.
--
-- The answer is read from feature_events, one event of each kind per member:
--   select count(*) filter (where event = 'pro_interest_shown')  shown,
--          count(*) filter (where event = 'pro_interest_tapped') tapped
--     from (select distinct user_id, event from feature_events
--            where event in ('pro_interest_shown', 'pro_interest_tapped')) e
--    where not exists (select 1 from internal_accounts i where i.user_id = e.user_id);
--
-- The tap is deliberately NOT the experiment's target metric: the control arm
-- can never tap, and evaluate_experiment() calls "control 0, treatment above 0"
-- a win, which would roll the row out to everyone overnight. The target is
-- active days and the guardrail is 7-day return, so the nightly judge only
-- answers the question the control arm can answer: does the row cost visits?
insert into public.experiments (key, name, hypothesis, status, rollout_pct, metric_key, min_lift_pct,
                                min_users_per_arm, min_days, guardrail_metric_key, max_guardrail_drop_pct, owner)
values
 ('pro_interest', 'Pro demand test: "Tell me when" row in Stats',
  'Before building a paid tier: members with two or more kept readings see a "WRotate Pro, coming later" row in Stats with a "Tell me when" button. The answer is the share of members shown the row who tap it (feature_events pro_interest_shown / pro_interest_tapped), not the metric below, which only checks that the row does not cost visits. Nothing is sold.',
  'draft', 50, 'active_days', 10, 50, 14, 'd7_retained', 5, 'sql')
on conflict (key) do nothing;
