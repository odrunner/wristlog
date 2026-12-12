-- Admin Cost tab: history from before the Google billing export existed.
--
-- Google charges the card $10 each time the balance reaches $10, so the
-- "payment received" emails are the only record of what was paid before the
-- export. Each payment is stored on the day Google received it, marked
-- by_sku.payment so the tab can label it. A day the billing export already
-- holds is left alone, and the daily job replaces a payment row with the real
-- bill for any day the export covers.
INSERT INTO public.google_cost_daily (day, total, search_cost, searches, by_sku) VALUES
  ('2026-04-20', 10, 0, 0, '{"payment": true}'),
  ('2026-04-22', 10, 0, 0, '{"payment": true}'),
  ('2026-05-29', 10, 0, 0, '{"payment": true}'),
  ('2026-06-30', 10, 0, 0, '{"payment": true}'),
  ('2026-07-24', 10, 0, 0, '{"payment": true}'),
  ('2026-08-02', 10, 0, 0, '{"payment": true}'),
  ('2026-08-17', 10, 0, 0, '{"payment": true}'),
  ('2026-08-29', 10, 0, 0, '{"payment": true}'),
  ('2026-09-17', 10, 0, 0, '{"payment": true}'),
  ('2026-09-26', 20, 0, 0, '{"payment": true}'),
  ('2026-10-11', 10, 0, 0, '{"payment": true}'),
  ('2026-10-22', 10, 0, 0, '{"payment": true}'),
  ('2026-11-01', 10, 0, 0, '{"payment": true}'),
  ('2026-11-12', 10, 0, 0, '{"payment": true}'),
  ('2026-11-14', 10, 0, 0, '{"payment": true}'),
  ('2026-11-23', 10, 0, 0, '{"payment": true}'),
  ('2026-12-01', 10, 0, 0, '{"payment": true}'),
  ('2026-12-06', 10, 0, 0, '{"payment": true}'),
  ('2026-12-07', 20, 0, 0, '{"payment": true}'),
  ('2026-12-09', 20, 0, 0, '{"payment": true}'),
  ('2026-12-10', 10, 0, 0, '{"payment": true}'),
  ('2026-12-11', 30, 0, 0, '{"payment": true}')
ON CONFLICT (day) DO NOTHING;

-- The Claude subscription (Max, $100 plus tax). Stands for every later month
-- until a newer amount is entered in the tab.
INSERT INTO public.cost_monthly (label, month, amount) VALUES
  ('Claude Max', '2026-03-01', 110.50)
ON CONFLICT (label, month) DO NOTHING;
