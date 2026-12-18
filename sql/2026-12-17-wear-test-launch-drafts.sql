-- Wear test launch: the trial and the messages, all OFF. Nothing here is served or sent.
-- Every insert runs once (a second run adds nothing). Plan: docs/wear-test-launch.md

-- The trial: 'draft' is served to nobody. To start it at 20%: Admin -> Experiments, or
--   UPDATE experiments SET status = 'running', rollout_pct = 20, started_at = now() WHERE key = 'wrist_test';
-- min_days 60 keeps the nightly judge from deciding it before the launch does.
INSERT INTO public.experiments
  (key, name, hypothesis, status, rollout_pct, metric_key, guardrail_metric_key, min_days, owner)
VALUES
  ('wrist_test', 'Wear test',
   'Accuracy from two photos a day apart gives a saved reading to members the microphone does not work for (quartz, quiet movements).',
   'draft', 20, 'accuracy_reading_saved', 'active_days', 60, 'sql')
ON CONFLICT (key) DO NOTHING;

-- The feed card.
INSERT INTO public.promo_slots
  (eyebrow, heading, body, cta_label, cta_action, audience, status, variant, size, priority, max_impressions)
SELECT 'New', 'Wear test: accuracy from two photos',
  'A second way to measure. Photograph your watch now and again a day later to see what it gains or loses in real use. Quartz included.',
  'Open the wear test', 'open_wear_test', 'can_wear_test', 'draft', 'band', 'prompt', 0, 3
WHERE NOT EXISTS (SELECT 1 FROM public.promo_slots WHERE cta_action = 'open_wear_test');

-- Onboarding, day 10.
INSERT INTO public.email_campaigns
  (name, subject, body_html, delay_days, is_active, campaign_type, require_state, cta_action)
SELECT 'Onboarding: wear test', 'Two photos show how accurate your watch is',
  'Hi {{name}},<br><br>The microphone tells you how your watch is running right now. The <b>wear test</b> is a second way to measure: it shows what your watch gains or loses over a day or more of real use. It works for quartz watches too.<br><br><b>1. Photograph the dial.</b> On the Measure tab, tap Wear test, take the photo and check the time it shows.<br><br><b>2. Wait a day.</b> Wear the watch as usual. We remind you when it is time.<br><br><b>3. Take a second photo.</b> You get the rate in seconds per day, saved to that watch.<br><br>Only you see the photos, unless you post them.<br><br>The WRotate team',
  10, false, 'drip', 'has_watch', 'open_wear_test'
WHERE NOT EXISTS (SELECT 1 FROM public.email_campaigns WHERE cta_action = 'open_wear_test');

-- The two launch emails, in Admin -> Broadcast -> drafts. The segments share nobody.
INSERT INTO public.broadcast_drafts (subject, heading, body, segment, translate)
SELECT 'How accurate is your watch over a full day?', 'Two photos, a day apart',
  E'Hi,\n\nThe microphone tells you how your watch is running right now. The new wear test is a second way to measure: it shows what your watch gains or loses over a day or more of real use.\n\n<b>1. Photograph the dial</b>\nOpen Measure in the WRotate app, on iPhone or Android, and tap Wear test. Take the photo and check the time it shows.\n\n<b>2. Wait a day</b>\nWear the watch as usual. We remind you when it is time for the second photo.\n\n<b>3. Take the second photo</b>\nYou get the rate in seconds per day, for example +4.2, saved to that watch.\n\nThe number can differ from a microphone reading, and that is normal. Over a day of real use, position, temperature and how fully the watch is wound all play a part. It works for quartz watches too.\n\nOnly you see the photos, unless you post them.\n\n<a href="https://wrotate.com/p/go/?go=open_wear_test">Open the wear test</a>\n\nThe WRotate team',
  'wear_test_main', true
WHERE NOT EXISTS (SELECT 1 FROM public.broadcast_drafts WHERE segment = 'wear_test_main');

INSERT INTO public.broadcast_drafts (subject, heading, body, segment, translate)
SELECT 'A second way to measure your watch', 'Two photos, a day apart',
  E'Hi,\n\nYou tried measuring a watch and have no saved reading yet. The new wear test is a second way to measure. It compares two photos of the dial, a day apart, so it also works for quartz watches and very quiet movements.\n\n<b>1. Photograph the dial</b>\nOpen Measure in the WRotate app, on iPhone or Android, and tap Wear test. Take the photo and check the time it shows.\n\n<b>2. Wait a day</b>\nWear the watch as usual. We remind you when it is time for the second photo.\n\n<b>3. Take the second photo</b>\nYou get the rate in seconds per day, saved to that watch.\n\nOnly you see the photos, unless you post them.\n\n<a href="https://wrotate.com/p/go/?go=open_wear_test">Open the wear test</a>\n\nThe WRotate team',
  'wear_test_tried_mic', true
WHERE NOT EXISTS (SELECT 1 FROM public.broadcast_drafts WHERE segment = 'wear_test_tried_mic');
