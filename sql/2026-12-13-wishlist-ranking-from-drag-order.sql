-- One-time repair (weekly bugs report 2026-12-13, bug 1).
-- Since 2026-12-12 the Wishlist opens in "My Ranking", which sorts by Ranking
-- Game scores (elo_rating) once the game has been played. A member who played
-- the game and LATER dragged the list into their own order (sort_order) then
-- saw the old scores again, with wishes added after the game at the bottom,
-- and the next drag would have saved that over their order.
-- The drag was the later act, so where the two orders disagree the scores are
-- respaced from the saved order (the spacing the app itself writes on a drag).
-- Members whose orders agree, or who never played, are not touched.
-- At the time of running: one account, 44 wishes.
WITH ranked AS (
  SELECT w.user_id, w.id,
         row_number() OVER (PARTITION BY w.user_id ORDER BY w.sort_order, w.id) AS pos_saved,
         row_number() OVER (PARTITION BY w.user_id ORDER BY COALESCE(w.elo_rating, -1) DESC, w.sort_order, w.id) AS pos_score,
         count(*)     OVER (PARTITION BY w.user_id) AS n
  FROM public.wishlist w
  WHERE w.user_id IN (SELECT user_id FROM public.wishlist WHERE elo_rating IS NOT NULL)
), off AS (
  SELECT DISTINCT user_id FROM ranked WHERE pos_saved <> pos_score
)
UPDATE public.wishlist w
SET elo_rating = 1000 + (r.n - r.pos_saved + 1) * 100
FROM ranked r
WHERE r.id = w.id AND r.user_id = w.user_id AND r.user_id IN (SELECT user_id FROM off);
