-- Model pages: calibre labels in every app language (audit 2026-12-04, B5).
--
-- watch_models.translations gains one more key per language, written by the
-- translate-facts job with the other extras:
--   "cals": {"Swiss Quartz": "Schweizer Quarz"}   calibers_by_era[].caliber labels that are
--                                                 words, keyed by the English label itself
--                                                 (a calibre's name, "ETA 2824-2", is never sent)
-- and the extras marker moves to 2, so the job makes every model's extras once more
-- (six models per idle run; a page keeps showing the extras it has meanwhile).
--
-- No new table, column or function signature, so no grants.
--
-- The trigger that keeps translations from outliving their English now also
-- watches calibers_by_era and removes "cals" with the other extras. Without this
-- a calibre edited by hand would keep its old marker and never be translated;
-- it could not show a wrong label either way, because labels are matched by
-- their English text, not by position. Safe to apply before or after the
-- function is deployed: until then there is simply no "cals" key to remove.
BEGIN;

CREATE OR REPLACE FUNCTION public.watch_models_reset_translations()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.description IS DISTINCT FROM OLD.description OR NEW.history IS DISTINCT FROM OLD.history THEN
    NEW.translations := '{}'::jsonb;
    NEW.translate_attempts := 0;
  ELSIF NEW.specs IS DISTINCT FROM OLD.specs OR NEW.refs_by_era IS DISTINCT FROM OLD.refs_by_era
     OR NEW.calibers_by_era IS DISTINCT FROM OLD.calibers_by_era THEN
    NEW.translations := COALESCE((
      SELECT jsonb_object_agg(e.key,
        CASE WHEN jsonb_typeof(e.value) = 'object' THEN e.value - 'specs' - 'ref_notes' - 'cals' - 'extras' ELSE e.value END)
      FROM jsonb_each(NEW.translations) AS e), '{}'::jsonb);
    NEW.translate_attempts := 0;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS watch_models_reset_translations ON public.watch_models;
CREATE TRIGGER watch_models_reset_translations
  BEFORE UPDATE OF description, history, specs, refs_by_era, calibers_by_era ON public.watch_models
  FOR EACH ROW EXECUTE FUNCTION public.watch_models_reset_translations();

COMMIT;
