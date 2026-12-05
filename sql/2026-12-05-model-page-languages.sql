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


-- ─────────────────────────────────────────────────────────────────────────────
-- The public model page in the visitor's language (audit 2026-12-04, B7; TODO "Up Next" 1).
--
-- model_page(p_slug) is what /w/?m=<slug> and the /w/<slug>/ snapshots call when
-- nobody is signed in. It returned English only. It gains an optional p_lang:
--   model_page(p_slug)              exactly what it returned before
--   model_page(p_slug, p_lang)      the same, plus
--     model.translations = {<p_lang>: {...}}   that one language's stored entry
--                                              (watch_models.translations: description,
--                                              history, specs, ref_notes, cals, extras);
--                                              the page lays it over the English itself,
--                                              with the same rules as inside the app
--     teasers                                  cut from each fact's translation when it
--                                              has one (watch_facts.translations), from
--                                              the English fact otherwise
--   Anything but a two-letter code other than 'en' is treated as no language.
--
-- Backward compatible in both directions:
--   * Old pages (and every snapshot already published) send only p_slug; the default
--     makes that call land on the new function and get the old answer.
--   * New pages send p_lang only for a non-English visitor. Until this file is applied
--     that call fails (no such function) and the page asks again with p_slug alone, so
--     it shows English text under translated labels. Nothing breaks in either order.
--
-- A defaulted parameter is a NEW function, not a change to the old one. If both
-- existed, a call with p_slug alone would match both and PostgREST would refuse to
-- choose (PGRST203), breaking every model page. So the old one is dropped and the
-- new one created in ONE transaction: there is no moment with two candidates or
-- with none. DROP has no CASCADE on purpose: if anything depended on the old
-- signature the whole file fails and nothing changes (checked 2026-12-05: no
-- dependants in pg_depend, no other function body calls it).
-- Between COMMIT and PostgREST reloading its schema cache, a p_slug-only request is
-- still planned as model_page(p_slug => $1), which resolves to the new function.
--
-- Read from the live definition (pg_get_functiondef, 2026-12-05) and kept as it was:
-- plpgsql, SECURITY DEFINER, search_path = public, volatile, the merged-slug loop,
-- the payload keys. brand_page() needs no change: it already returns brand.translations.
BEGIN;

DROP FUNCTION public.model_page(text);

CREATE FUNCTION public.model_page(p_slug text, p_lang text DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_m public.watch_models%rowtype;
  v_hops int := 0;
  v_lang text := case when p_lang ~ '^[a-z]{2}$' and p_lang <> 'en' then p_lang end;
  v_model json;
begin
  select * into v_m from watch_models where slug = p_slug;
  -- A merged model's slug keeps working: follow merged_into to the canonical
  -- row (261 of 1240 slugs were dead ends after admin merges, 2026-10-12).
  -- Depth-capped in case a merge target was itself merged later. The payload
  -- carries the canonical slug, so the client rewrites the URL and the
  -- canonical link stays correct.
  while v_m.id is not null and v_m.merged_into is not null and v_hops < 5 loop
    select * into v_m from watch_models where id = v_m.merged_into;
    v_hops := v_hops + 1;
  end loop;
  if v_m.id is null or v_m.merged_into is not null then return null; end if;
  -- One language's entry only, and only when the model has one. Without it the object
  -- is built exactly as before (json, same keys in the same order), so an English
  -- visitor's payload is byte for byte what it always was.
  if v_lang is not null and jsonb_typeof(v_m.translations -> v_lang) = 'object' then
    v_model := json_build_object('id', v_m.id, 'brand', v_m.brand, 'name', v_m.name, 'slug', v_m.slug,
                               'specs', v_m.specs, 'hero_image', v_m.hero_image, 'hero_credit', v_m.hero_credit,
                               'description', v_m.description, 'history', v_m.history,
                               'refs_by_era', v_m.refs_by_era, 'calibers_by_era', v_m.calibers_by_era,
                               'translations', json_build_object(v_lang, v_m.translations -> v_lang));
  else
    v_model := json_build_object('id', v_m.id, 'brand', v_m.brand, 'name', v_m.name, 'slug', v_m.slug,
                               'specs', v_m.specs, 'hero_image', v_m.hero_image, 'hero_credit', v_m.hero_credit,
                               'description', v_m.description, 'history', v_m.history,
                               'refs_by_era', v_m.refs_by_era, 'calibers_by_era', v_m.calibers_by_era);
  end if;
  return json_build_object(
    'model', v_model,
    'teasers', coalesce((select json_agg(f.teaser order by f.position)
        from (select left(coalesce((regexp_match(t.txt, '^.*?[.!?](?=\s|$)'))[1], t.txt), 140) as teaser, t.position
              from (select coalesce(nullif(btrim(case when v_lang is not null then wf.translations ->> v_lang end), ''), wf.fact) as txt,
                           wf.position
                    from watch_facts wf where wf.model_key = v_m.facts_key
                    order by wf.position limit 6) t) f), '[]'::json),
    'owners', public.model_owners(v_m.id));
end $function$;

-- New functions start closed (sql/2026-11-15-security-defaults-visits-clubs.sql): the
-- logged-out page calls this as anon, the app as authenticated.
REVOKE ALL ON FUNCTION public.model_page(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.model_page(text, text) TO anon, authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- Check afterwards:
--   SELECT oid::regprocedure, proacl FROM pg_proc WHERE proname = 'model_page';   -- one row, (text,text)
--   SELECT (model_page('rolex-submariner')::jsonb -> 'model') ? 'translations';           -- false
--   SELECT model_page('rolex-submariner', 'de')::jsonb #> '{model,translations,de,description}';
--   SELECT model_page('rolex-submariner', 'de') -> 'teasers';
