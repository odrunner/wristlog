-- Admin Cost tab: the Claude subscription moved from Max ($100 + tax) to
-- Ultra ($200 + tax = $221.00) in December 2026. The row is renamed so one
-- label carries both prices; the new amount stands from January 2027.
UPDATE public.cost_monthly SET label = 'Claude plan' WHERE label = 'Claude Max';
INSERT INTO public.cost_monthly (label, month, amount) VALUES
  ('Claude plan', '2027-01-01', 221.00)
ON CONFLICT (label, month) DO UPDATE SET amount = EXCLUDED.amount, updated_at = now();
