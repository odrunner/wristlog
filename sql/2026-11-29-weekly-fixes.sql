-- 2026-11-29 — weekly-report fixes: two onboarding emails and one experiment.
-- Apply with: npx supabase db query --linked --file sql/2026-11-29-weekly-fixes.sql
--
-- 1. Day-5 email named a button that does not exist: the button inside a watch reads
--    "Check price" (Help and What's New had the same old name; fixed in index.html).
-- 2. Day-12 email promised "the watch you own has a page" and then opened a search box.
--    Its button now opens the member's own model page (PROMO_ACTIONS.open_my_model: the
--    newest of their watches that has one; no page -> the Watches tab, as before). The
--    search line stays, as the way to find any other watch: app builds older than
--    iOS 2.12 / Android 1.9 ignore the key and open the Feed.
-- Both are updated in place by name; email_campaigns.translations refreshes itself
-- because its `src` fingerprint no longer matches the English.

update public.email_campaigns set
  body_html = replace(body_html, 'tap <b>Check Value</b>', 'tap <b>Check price</b>'),
  updated_at = now()
where name = 'Onboarding — Value check' and is_active;

update public.email_campaigns set
  cta_action = 'open_my_model',
  body_html = $b$Hi {{name}},<br><br>The watch you own has a page in WRotate, and it is worth a look.<br><br>Its page has photos, the model's history, the specs, fun facts, and wrist shots from other members who own one.<br><br><b>Many brands have a page too.</b> The brand's story, the models members own, and how members' watches from that brand actually run when measured. It is a quick way to see whether your own reading is typical.<br><br><b>Any other watch.</b> Open the <b>Watches</b> tab and search for a model by name or reference.<br><br><img src="https://wrotate.com/email-assets/search-watches.png" alt="Searching for Speedmaster — three models, each with the number of members who own one" width="380" style="max-width:100%;border-radius:10px;border:1px solid #eee;"><br><br>Tap below to open your watch's page.<br><br>The WRotate team$b$,
  updated_at = now()
where name = 'Onboarding — Your model page' and is_active;

-- 3. Experiment msr_stop_hint, as a DRAFT at 50% (started from Admin -> Experiments, or
--    admin_experiment_set_status, once the page is deployed; experiment() is false until
--    then). "Stopped by the member" is the most common way a run ends without a reading:
--    513 such sessions from 125 members in the 30 days to 2026-11-29, median 15 s in,
--    while a reading usually lands at 17 s. Treatment says how long it takes while the
--    run is short of that, and says so after an early stop instead of resetting in silence.
insert into public.experiments (key, name, hypothesis, status, rollout_pct, metric_key, min_lift_pct,
                                min_users_per_arm, min_days, guardrail_metric_key, max_guardrail_drop_pct, owner)
values
 ('msr_stop_hint', 'Measurement: say how long a reading takes',
  'Members stop a measurement a median 15 seconds in, just short of the 17 seconds a reading usually needs, and the screen resets without a word (513 sessions, 125 members in 30 days). Showing "takes about 20s" while it runs, and one line after an early stop, should get more members to a kept reading.',
  'draft', 50, 'accuracy_reading_saved', 10, 50, 7, 'd7_retained', 5, 'sql')
on conflict (key) do nothing;
