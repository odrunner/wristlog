-- A member's own name for a watch ("Blue", "Dad's"), so two watches of the same model can be
-- told apart (Reddit / email feedback 2026-12-10: two Aquanaut Travel Times, same reference).
-- Private like price: no column SELECT grant to anon/authenticated (watches uses column-level
-- SELECT since sql/2026-09-25-watches-private-columns.sql). The owner reads it through
-- my_watches() (SELECT *) and writes it through save_watches() (any real column), so neither
-- function changes. model_stats() serialises only the viewer's own rows ("mine").
ALTER TABLE public.watches ADD COLUMN IF NOT EXISTS nickname text
  CHECK (nickname IS NULL OR char_length(nickname) <= 40);
NOTIFY pgrst, 'reload schema';
