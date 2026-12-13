-- A private (or followers-only) profile's follower list is for its approved
-- followers only (the user's rule, 2026-12-13). Until now the app hid it by not
-- asking; the server answered any signed-in member (`follows_select`, USING true).
--
-- New rule for a signed-in member reading the row "A follows B":
--   it is their own row (they are A or B), or
--   they may see B: B's profile is public, or they follow B.
-- The test is on B only. Testing A as well would also hide a private member in
-- the follower list and count of every public profile they follow (63 rows);
-- the rule asked for is about the private profile's own list.
--
-- What changes for members: on someone's Following list, a private profile the
-- viewer does not follow is no longer named (86 rows, on 34 members' lists).
-- Counts stay the true numbers through follow_counts(); the list says how many
-- names it left out.
-- What does not change: every read the server makes of this table for the
-- caller is of the caller's own rows (the `logs` policy, feed_page), and the
-- other readers are SECURITY DEFINER functions.

-- May the caller see this member's follower list? The same test the profile
-- screen applies before it shows a profile (viewUserProfile in index.html).
-- SECURITY DEFINER because a policy on `follows` cannot read `follows` itself.
CREATE OR REPLACE FUNCTION public.follow_list_visible(p_owner uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT p_owner = (SELECT auth.uid())
      OR EXISTS (SELECT 1 FROM profiles p
                 WHERE p.id = p_owner
                   AND coalesce(p.profile_privacy, 'public') NOT IN ('private', 'followers', 'friends_only'))
      OR EXISTS (SELECT 1 FROM follows f
                 WHERE f.follower_id = (SELECT auth.uid()) AND f.following_id = p_owner);
$$;
REVOKE ALL ON FUNCTION public.follow_list_visible(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.follow_list_visible(uuid) TO authenticated;

-- The two numbers on a profile, for a caller who may see that profile. NULL
-- otherwise. True counts: a number names nobody.
CREATE OR REPLACE FUNCTION public.follow_counts(p_user uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT CASE WHEN (SELECT auth.uid()) IS NOT NULL AND public.follow_list_visible(p_user) THEN
    jsonb_build_object(
      'followers', (SELECT count(*) FROM follows WHERE following_id = p_user),
      'following', (SELECT count(*) FROM follows WHERE follower_id = p_user))
  END;
$$;
REVOKE ALL ON FUNCTION public.follow_counts(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.follow_counts(uuid) TO authenticated;

DROP POLICY IF EXISTS follows_select ON public.follows;
CREATE POLICY follows_select ON public.follows FOR SELECT TO authenticated
  USING (
    follower_id = (SELECT auth.uid())
    OR following_id = (SELECT auth.uid())
    OR public.follow_list_visible(following_id)
  );

NOTIFY pgrst, 'reload schema';
