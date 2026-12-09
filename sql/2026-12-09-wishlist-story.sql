-- Wishlist "The Story": the Collection's Enhance write-up, on a wishlist item.
-- Same three fields and types as public.watches, so Move to Collection carries
-- them across as they are. Written by the owner's client (wishToRow upsert);
-- wishlist already grants table-level rights to authenticated, so new columns
-- need no GRANT, and the existing owner-only RLS policies cover them.
ALTER TABLE public.wishlist
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS background  text,
  ADD COLUMN IF NOT EXISTS functions   text[];

NOTIFY pgrst, 'reload schema';
