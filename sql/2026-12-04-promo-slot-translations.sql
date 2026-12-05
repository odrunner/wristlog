-- Promo cards (the admin-written cards in the feed) in every app language.
--
-- A card's eyebrow, heading, body and button label are written once in English
-- in Admin. `translations` holds the other languages in the shape the drips use:
--   {"de": {"src": "<fingerprint of the English>", "heading": "…", "body": "…", …}, …}
-- (only the fields the English has). The app shows the reader's language when it
-- is there and the English otherwise (promoTr() in index.html).
--
-- Filled by the translate-facts job (pg_cron, every three minutes) on a run with
-- no fact, model page or brand page waiting: cards that are not archived and not
-- the recap card (its text comes from the app's own dictionary). Only answers that
-- pass _shared/translate-lib.ts are stored; a card that keeps failing is left
-- alone after three tries (translate_attempts) and stays English.
ALTER TABLE public.promo_slots ADD COLUMN IF NOT EXISTS translations jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.promo_slots ADD COLUMN IF NOT EXISTS translate_attempts integer NOT NULL DEFAULT 0;

-- Editing the English throws its translations away, so they are made again and a
-- reader never sees the old wording in their language.
CREATE OR REPLACE FUNCTION public.promo_slots_reset_translations()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.eyebrow IS DISTINCT FROM OLD.eyebrow OR NEW.heading IS DISTINCT FROM OLD.heading
     OR NEW.body IS DISTINCT FROM OLD.body OR NEW.cta_label IS DISTINCT FROM OLD.cta_label THEN
    NEW.translations := '{}'::jsonb;
    NEW.translate_attempts := 0;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS promo_slots_reset_translations ON public.promo_slots;
CREATE TRIGGER promo_slots_reset_translations
  BEFORE UPDATE OF eyebrow, heading, body, cta_label ON public.promo_slots
  FOR EACH ROW EXECUTE FUNCTION public.promo_slots_reset_translations();
-- A trigger function: no EXECUTE grant needed, and none is left with PUBLIC.
REVOKE ALL ON FUNCTION public.promo_slots_reset_translations() FROM PUBLIC, anon, authenticated;

-- Readable like the card's other columns. promo_slots is an existing table: its
-- table-level grants (authenticated: read under RLS, admin writes; service_role:
-- the job) already cover a new column, and the app reads cards with select('*').
NOTIFY pgrst, 'reload schema';
