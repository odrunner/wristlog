-- The feed card that points members at the clock page (shipped 2026-12-13,
-- sw v1605: the top-bar clock button).
--
-- Seeded as a DRAFT ('draft' = not served; the client loads only
-- status = 'active'). Set it live in Admin -> Broadcast -> promo list, or
--   update public.promo_slots set status = 'active' where cta_action = 'open_clock' and status = 'draft';
--
-- An ordinary slot: the composer, impression cap, placement and the automatic
-- translation (translate-facts fills promo_slots.translations, drafts included)
-- all apply. The button's key 'open_clock' (PROMO_ACTIONS in index.html, from
-- sw v1611) opens the clock and counts the opening as clock_opened with
-- source 'promo' (Admin -> Usage, "Clock opened"). A page cached from before
-- v1611 does not know the key and shows the card without a button.
--
-- The copy follows the clock page's own rule: the time is "checked against our
-- server"; the word for a laboratory time source is never used.
--
-- max_impressions 3: a member sees it up to three times. No dates: it runs from
-- the moment it is set live until it is archived.
-- Columns checked against the live table on 2026-12-13 (read-only).
-- Idempotent: a second run inserts nothing.
insert into public.promo_slots
  (eyebrow, heading, body, cta_label, cta_action, audience, status, variant, size, priority, max_impressions)
select
  'New',
  'A clock for setting your watch',
  'The exact time on an analog dial, checked against our server, with the date, moon phase and leap-year cycle. It is the clock button at the top of the app.',
  'Open the clock',
  'open_clock',
  'all',
  'draft',
  'band',
  'prompt',
  1,
  3
where not exists (
  select 1 from public.promo_slots where cta_action = 'open_clock'
);
