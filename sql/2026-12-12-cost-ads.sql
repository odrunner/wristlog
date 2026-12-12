-- Admin Cost tab: advertising. An ads row counts in its own month only (a bill
-- stands for later months until a newer amount; ad spend does not repeat).
ALTER TABLE public.cost_monthly ADD COLUMN IF NOT EXISTS ads boolean NOT NULL DEFAULT false;

-- Apple Ads, from the 33 invoices Apple emailed: what the card was charged in
-- the month of each invoice, tax included, promo credits left out. The three
-- refunds of 2026-05-06 ($354.12) are taken off April, the month they refund
-- ($498.06 charged). No invoices were sent for May to September.
INSERT INTO public.cost_monthly (label, month, amount, ads) VALUES
  ('Apple Ads', '2026-04-01', 143.94, true),
  ('Apple Ads', '2026-10-01',  34.36, true),
  ('Apple Ads', '2026-11-01', 315.17, true),
  ('Apple Ads', '2026-12-01', 101.93, true)
ON CONFLICT (label, month) DO NOTHING;
