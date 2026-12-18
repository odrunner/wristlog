-- Wear test: on for everyone, 2026-12-17 (the owner's call: no 20% trial first).
-- Sends nothing by itself. The onboarding emails below go out on the daily run to new
-- members only (each drip reaches a member on one day after sign-up).

-- The switch. 'won' serves the feature to everyone, internal accounts included, and the
-- nightly judge leaves it alone. To turn it off: status = 'killed' (one-way in Admin).
UPDATE experiments
SET status = 'won', rollout_pct = 100, started_at = now(), decided_at = now(), decision = 'manual',
    hypothesis = 'Launch switch for the wear test. On for everyone since 2026-12-17; not an A/B test.'
WHERE key = 'wrist_test' AND status = 'draft';

-- The promo card.
UPDATE promo_slots SET status = 'active', updated_at = now()
WHERE id = '563d68c4-5873-42c0-95ec-0c1b37bf0b61' AND status = 'draft';

-- Onboarding: day 10 on, and one line each in day 7 and day 9.
UPDATE email_campaigns SET is_active = true
WHERE delay_days = 10 AND cta_action = 'open_wear_test';

UPDATE email_campaigns
SET body_html = replace(body_html, 'Tap below to measure your watch.',
  'There is a second way to measure, and it works for quartz watches too: the <b>wear test</b>, two photos a day apart.<br><br>Tap below to measure your watch.')
WHERE delay_days = 7 AND is_active AND body_html LIKE '%Tap below to measure your watch.%' AND body_html NOT LIKE '%wear test%';

UPDATE email_campaigns
SET body_html = regexp_replace(body_html, 'The WRotate team$',
  'You can also measure a watch over a day or more of real use: tap <b>Wear test</b> on the Measure page.<br><br>The WRotate team')
WHERE delay_days = 9 AND is_active AND body_html LIKE '%The WRotate team' AND body_html NOT LIKE '%Wear test%';
