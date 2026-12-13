-- feed_watch_display: signed-in only again, and only for posts the caller may see.
--
-- Two gaps (weekly security report 2026-12-13, F1):
--  1. sql/2026-08-23-feed-watch-display-model-id.sql dropped and re-created the
--     function. The new function got the default grants of the day, `anon` by
--     name included, and `REVOKE ALL ... FROM PUBLIC` does not remove a grant
--     made to a role by name. A logged-out caller could run it.
--  2. It named a watch whenever ANY of its posts was not private: followers-only,
--     friends-only, club and moderated posts too, whoever asked.
--
-- Now a watch is named when it is the caller's own, the caller is the admin, or
-- one of its posts is readable by the caller. The post conditions are the ones
-- in the `logs` policies "Others can read shared logs" and "Users can read own
-- logs". The function is SECURITY DEFINER (it must read watches the caller
-- cannot), so those policies do not apply inside it and are repeated here:
-- A CHANGE TO WHO MAY READ A POST MUST BE MADE IN BOTH PLACES.

CREATE OR REPLACE FUNCTION public.feed_watch_display(ids text[])
RETURNS TABLE(id text, brand text, name text, color text, image text, ref text,
              url text, description text, background text, functions text[], model_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT w.id, w.brand, w.name, w.color, w.image,
         w.ref, w.url, w.description, w.background, w.functions, w.model_id
  FROM watches w
  WHERE w.id = ANY(ids)
    AND (SELECT auth.uid()) IS NOT NULL
    AND (
      w.user_id = (SELECT auth.uid())
      OR (SELECT is_admin())
      OR EXISTS (
        SELECT 1 FROM logs l
        WHERE l.watch_id = w.id
          AND (
            l.user_id = (SELECT auth.uid())
            OR (
              l.moderation_status IS NULL
              AND (
                l.visibility = 'public'
                OR (
                  (l.visibility = 'followers' OR l.visibility IS NULL)
                  AND EXISTS (SELECT 1 FROM follows f
                              WHERE f.follower_id = (SELECT auth.uid())
                                AND f.following_id = l.user_id)
                )
                OR (
                  l.visibility = 'friends'
                  AND EXISTS (SELECT 1 FROM friend_requests r
                              WHERE r.status = 'accepted'
                                AND ((r.initiator_id = (SELECT auth.uid()) AND r.target_id = l.user_id)
                                  OR (r.target_id = (SELECT auth.uid()) AND r.initiator_id = l.user_id)))
                )
                OR (
                  l.club_id IS NOT NULL
                  AND l.visibility IS DISTINCT FROM 'private'
                  AND EXISTS (SELECT 1 FROM club_members m
                              WHERE m.club_id = l.club_id
                                AND m.user_id = (SELECT auth.uid()))
                )
              )
            )
          )
      )
    );
$$;

COMMENT ON FUNCTION public.feed_watch_display(text[]) IS
  'Display-only watch fields for feed cards, for a signed-in caller and only for '
  'watches on a post that caller may read. The post conditions repeat the logs '
  'SELECT policies: change both together. See sql/2026-12-13-feed-watch-display-caller-visibility.sql.';

REVOKE ALL ON FUNCTION public.feed_watch_display(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.feed_watch_display(text[]) TO authenticated;

NOTIFY pgrst, 'reload schema';
