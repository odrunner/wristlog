-- Next service date and yearly insurance cost on a watch (member request 2026-12-11).
-- Private like price, nickname and notes: no column SELECT grant to anon/authenticated
-- (watches uses column-level SELECT since sql/2026-09-25-watches-private-columns.sql).
-- The owner reads them through my_watches() (SELECT *) and writes them through
-- save_watches() (any real column), so neither function changes. Apply BEFORE the client
-- that selects them ships: my_watches().select('…,next_service,insurance_cost') fails on
-- a missing column.
ALTER TABLE public.watches ADD COLUMN IF NOT EXISTS next_service text;  -- YYYY-MM-DD, text like warranty_expiry
ALTER TABLE public.watches ADD COLUMN IF NOT EXISTS insurance_cost numeric
  CHECK (insurance_cost IS NULL OR insurance_cost >= 0);
NOTIFY pgrst, 'reload schema';
