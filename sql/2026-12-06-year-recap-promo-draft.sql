-- Year on the Wrist: the feed card that opens the story (Task 8).
-- Spec: docs/superpowers/specs/2026-12-05-year-recap-design.md
--
-- Seeded as a DRAFT ('draft' = not served; the client loads only
-- status = 'active' and eligiblePromoSlots() drops anything else). It is
-- ACTIVATED AT LAUNCH (Task 10, with the owner's go-ahead): Admin -> Broadcast
-- -> promo list -> set it live, or
--   update public.promo_slots set status = 'active' where cta_action = 'open_year_recap' and status = 'draft';
--
-- An ordinary slot, so the composer, impression caps, placement and the
-- automatic translation (translate-facts fills promo_slots.translations, drafts
-- included) all apply unchanged. The button's key 'open_year_recap' opens the
-- story; a slot with that key is shown only to a member whose year has loaded
-- (promoCtx().hasYearRecap), so "everyone" means everyone who has a year.
--
-- ends_at: shown up to 2027-01-11 00:00 UTC (the database runs in UTC; the
-- client hides a slot once ends_at <= now). audience 'all' = every member.
-- No created_by: seeded by SQL, like the other seeded slots.
--
-- Columns checked against the live table on 2026-12-05 (read-only):
-- information_schema.columns for public.promo_slots, and the CHECK constraints
-- status in (draft, active, archived), variant in (classic, tag, band, recap),
-- size in (prompt, nudge).
-- Idempotent: a second run inserts nothing.
insert into public.promo_slots
  (eyebrow, heading, body, cta_label, cta_action, audience, status, variant, size, priority, ends_at)
select
  '2026',
  'Your 2026 on the wrist',
  'Your year in watches is ready. You can also find it any time in Stats.',
  'See your year',
  'open_year_recap',
  'all',
  'draft',
  'band',
  'prompt',
  0,
  '2027-01-11T00:00:00Z'
where not exists (
  select 1 from public.promo_slots where cta_action = 'open_year_recap'
);
