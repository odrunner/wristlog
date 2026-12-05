-- Let the translate-facts job try again the rows it gave up on (audit 2026-12-04, B8).
--
-- APPLY ONLY AFTER `translate-facts` IS DEPLOYED with the 2026-12-05 fixes. The job
-- runs every three minutes; on the old code these rows fail the same way again and
-- are back at three attempts within nine minutes.
--
-- What was stuck on 2026-12-05 (read-only counts) and why:
--   watch_models  24 rows: spec values + reference notes missing in es 19 / it 24 / pt 20.
--                 Every one of them has a decade in a reference note ("1990s").
--                 Spanish, Italian and Portuguese write it short ("anos 90"), the
--                 number check wanted "1990" back, so the answer was refused three
--                 times. Fixed in translate-facts/lib.ts numbersKept().
--   brand_pages    6 rows: Portuguese story missing. NOT reset here, they were never
--                 at three attempts: the work-list filter simply stopped selecting
--                 them (fixed in lib.ts modelWorkFilter()); the next idle runs do them.
--   watch_facts    3 rows: Portuguese missing after three attempts. Plain sentences
--                 with nothing the check could refuse on; the function logs do not
--                 go back far enough to say why. One more round of three attempts.
--
-- Nothing is deleted and no translation is changed: only the attempt counter.
UPDATE public.watch_models SET translate_attempts = 0
 WHERE translate_attempts >= 3 AND (description IS NOT NULL OR history IS NOT NULL);

UPDATE public.watch_facts SET translate_attempts = 0
 WHERE translate_attempts >= 3
   AND (translations->>'es' IS NULL OR translations->>'it' IS NULL OR translations->>'fr' IS NULL
     OR translations->>'tr' IS NULL OR translations->>'de' IS NULL OR translations->>'pt' IS NULL);

-- Check afterwards (expect the counts to fall to 0 over the next hours):
--   SELECT count(*) FROM watch_models WHERE (description IS NOT NULL OR history IS NOT NULL)
--     AND (translations->'es'->>'extras' IS NULL OR translations->'it'->>'extras' IS NULL OR translations->'pt'->>'extras' IS NULL);
--   SELECT count(*) FROM brand_pages WHERE translations->'pt'->>'history' IS NULL;
--   SELECT count(*) FROM watch_facts WHERE translations->>'pt' IS NULL;
