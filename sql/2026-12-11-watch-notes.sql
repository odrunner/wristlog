-- A member's own free notes on a watch (where it was bought, service history, its story).
-- Member request 2026-12-11. Private like price and nickname: no column SELECT grant to
-- anon/authenticated (watches uses column-level SELECT since
-- sql/2026-09-25-watches-private-columns.sql). The owner reads it through my_watches()
-- (SELECT *) and writes it through save_watches() (any real column), so neither function
-- changes. Apply BEFORE the client that selects it ships: my_watches().select('…,notes')
-- fails on a missing column.
ALTER TABLE public.watches ADD COLUMN IF NOT EXISTS notes text
  CHECK (notes IS NULL OR char_length(notes) <= 2000);
NOTIFY pgrst, 'reload schema';
