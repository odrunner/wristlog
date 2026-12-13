-- Who follows whom is for signed-in members only (the user's rule, 2026-12-13).
--
-- Before: `follows` had two SELECT policies for everyone with USING (true)
-- ("Anyone can read follows", "follows_read"), so a logged-out caller holding
-- the public key could list all 275 follow rows, the followers of the 179
-- non-public profiles included (weekly security report 2026-12-13, F2).
--
-- After: only the signed-in policies remain: `follows_select` (authenticated,
-- every row: the app shows follower lists and counts on other members'
-- profiles) and `users_can_view_own_followers`. A logged-out read returns no rows.
--
-- The table grant to `anon` stays on purpose: policies on other tables look
-- into `follows`, and a caller without the table privilege would get
-- "permission denied" from those instead of an empty answer.
-- No logged-out page reads this table (checked: profile/, p/, w/, open.html,
-- model-page.js; all 17 reads in index.html are signed-in paths). Functions
-- that read it for logged-out pages (model_owners, can_view_collection_item)
-- are SECURITY DEFINER and are not affected.
DROP POLICY IF EXISTS "Anyone can read follows" ON public.follows;
DROP POLICY IF EXISTS follows_read ON public.follows;
