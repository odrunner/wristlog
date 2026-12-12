-- Admin Cost tab: one-time fees. A `once` row counts in its own month only and
-- sits under Bills; advertising rows are one-time too.
ALTER TABLE public.cost_monthly ADD COLUMN IF NOT EXISTS once boolean NOT NULL DEFAULT false;
UPDATE public.cost_monthly SET once = true WHERE ads AND NOT once;

-- From the receipts: Apple Developer Program (ordered 2026-03-04, $99.00 + $10.44
-- tax), Google Play developer registration (2026-10-25, $25.00), and the
-- Cloudflare invoice of 2026-03-01 ($11.56).
INSERT INTO public.cost_monthly (label, month, amount, once) VALUES
  ('Apple Developer Program', '2026-03-01', 109.44, true),
  ('Google Play registration', '2026-10-01', 25.00, true),
  ('Cloudflare', '2026-03-01', 11.56, true)
ON CONFLICT (label, month) DO NOTHING;
