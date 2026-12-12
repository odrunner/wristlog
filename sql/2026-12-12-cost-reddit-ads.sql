-- Admin Cost tab: Reddit Ads, from the card statement (Reddit sends no
-- receipts by email). The sum of the charges in each month; 22 charges,
-- $883.09 in all, 2026-03-15 to 2026-07-26.
INSERT INTO public.cost_monthly (label, month, amount, once, ads) VALUES
  ('Reddit Ads', '2026-03-01', 221.00, true, true),
  ('Reddit Ads', '2026-04-01', 591.00, true, true),
  ('Reddit Ads', '2026-05-01',  58.58, true, true),
  ('Reddit Ads', '2026-07-01',  12.51, true, true)
ON CONFLICT (label, month) DO NOTHING;
