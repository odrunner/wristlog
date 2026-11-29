-- 2026-11-29 — second batch from the weekly report: two emails and one experiment.
-- Apply with: npx supabase db query --linked --file sql/2026-11-29-weekly-batch-2.sql
--
-- 1. Welcome email (day 1) opened with "See what your watches are worth", which needs a
--    watch the new member does not have yet. Measuring comes first now (it is what most
--    new members do first), the feed second, and the value check last, worded for
--    someone who has not added a watch. Same three things, same subject, updated in
--    place; translations refresh themselves.
update public.email_campaigns set
  body_html = $b$Hi {{name}},<br><br>Welcome to WRotate! Three things worth trying this week:<br><br><b>1. Measure your watch's accuracy</b><br>In the WRotate app for iPhone or Android, open the <b>Measure</b> tab and place your watch against your phone's microphone. You'll get a rate reading in about 30 seconds — no extra equipment needed.<br><br><b>2. See what everyone else is wearing</b><br>The feed shows what other collectors have on their wrist today. Post your own wrist shot and choose who sees it — everyone, your followers, or just you.<br><br><b>3. See what your watches are worth</b><br>Add a watch to your collection, then open it and tap <b>Check price</b> for an AI market estimate — or the <b>$</b> button in your collection header to price everything at once. Values are kept over time, so you can see which way your collection is moving.<br><br>Questions or ideas? Just reply to this email.$b$,
  updated_at = now()
where name = 'Welcome — 3 things to try' and is_active;

-- 2. One name for the accuracy screen: its title is "Accuracy History"; the day-9 email
--    (and What's New) called it "Accuracy Overview".
update public.email_campaigns set
  body_html = replace(body_html, 'Accuracy Overview', 'Accuracy History'),
  updated_at = now()
where name = 'Onboarding — Accuracy Overview' and is_active;

-- 3. Experiment lang_auto, as a DRAFT at 50%: open the app in the phone's language
--    outright (treatment) instead of offering it in a one-line banner (control). Only
--    members whose phone is set to es/it/fr/tr/de/pt and who have no language stored
--    are affected; both arms log feature_events 'lang_offer_eligible' with their arm,
--    and the comparison that matters is among those members, not the nightly judge's
--    all-member numbers (most members have an English phone).
insert into public.experiments (key, name, hypothesis, status, rollout_pct, metric_key, min_lift_pct,
                                min_users_per_arm, min_days, guardrail_metric_key, max_guardrail_drop_pct, owner)
values
 ('lang_auto', 'Open in the phone''s language',
  'Sign-ups from Italy, Germany, Turkey and Portugal mostly never set a language (35 of 47 since Nov 13) and few add a watch. The app opens in English and offers the phone''s language in a one-line banner. Opening in that language outright, with the banner offering English instead, should get more of them to add a watch. Judge on members who logged lang_offer_eligible, by arm.',
  'draft', 50, 'watch_added', 10, 50, 14, 'd7_retained', 5, 'sql')
on conflict (key) do nothing;
