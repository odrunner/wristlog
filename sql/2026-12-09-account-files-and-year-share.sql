-- Weekly report 2026-12-06, items 1, 2 and 11.
--
-- 1. Account deletion left the member's files in Storage (79 of 7,504 objects
--    in the public `media` bucket belonged to accounts that no longer exist).
--    delete-user now removes them before it deletes the auth user, and asks
--    this function which ones they are.
--
--    By PATH, not by owner_id: 1,988 media objects carry no owner_id (older
--    uploads), while every member file sits under the member's own id:
--      media     watches/<uid>/…  logs/<uid>/…  wishlist/<uid>/…
--                avatars/<uid>.jpg and avatars/<uid>_thumb.jpg
--      receipts  <uid>/<watch>/<id>.<ext>
--      year-cards <token>.jpg for a recap_shares row of theirs
--    (checked against the live bucket 2026-12-06: all 7,424 objects in those
--    three media folders have a uuid as their second path part). A uuid holds
--    no LIKE wildcard, so the prefixes are exact. Club pictures
--    (clubs/<club>.jpg) and the admin's drafts are not a member's own files
--    and are left alone.
--
--    Called with the service role only (delete-user). SECURITY DEFINER because
--    it reads storage.objects; no grant to anon or authenticated.
CREATE OR REPLACE FUNCTION public.account_storage_paths(p_uid uuid)
RETURNS TABLE (bucket_id text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT o.bucket_id, o.name
    FROM storage.objects o
   WHERE p_uid IS NOT NULL AND (
         (o.bucket_id = 'media' AND (
               o.name LIKE 'watches/'  || p_uid::text || '/%'
            OR o.name LIKE 'logs/'     || p_uid::text || '/%'
            OR o.name LIKE 'wishlist/' || p_uid::text || '/%'
            OR o.name LIKE 'avatars/'  || p_uid::text || '.%'
            OR o.name LIKE 'avatars/'  || p_uid::text || '\_%'))
      OR (o.bucket_id = 'receipts' AND o.name LIKE p_uid::text || '/%')
      OR (o.bucket_id = 'year-cards' AND EXISTS (
            SELECT 1 FROM public.recap_shares s
             WHERE s.user_id = p_uid AND o.name = s.token || '.jpg')));
$$;
REVOKE ALL ON FUNCTION public.account_storage_paths(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_storage_paths(uuid) TO service_role;

-- 2. "Stop sharing" for a year link: the member deletes their own picture,
--    then their own recap_shares row (recap_shares_delete_own already exists).
--    The same rule as the three policies in sql/2026-12-08-year-cards-bucket.sql,
--    so the picture must go first, while the row still names it.
DROP POLICY IF EXISTS year_cards_owner_delete ON storage.objects;
CREATE POLICY year_cards_owner_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'year-cards' AND EXISTS (
    SELECT 1 FROM public.recap_shares s
     WHERE objects.name = s.token || '.jpg'
       AND s.user_id = (SELECT auth.uid())
       AND s.period ~ '^[0-9]{4}$'));

-- 11. The client picks the token, and the token is also a file name in a
--     public bucket: hold it to the shape every existing one has (111 of 111
--     rows on 2026-12-06 are 32 lower-case hex characters).
ALTER TABLE public.recap_shares DROP CONSTRAINT IF EXISTS recap_shares_token_check;
ALTER TABLE public.recap_shares ADD CONSTRAINT recap_shares_token_check
  CHECK (token ~ '^[0-9a-f]{32}$');

NOTIFY pgrst, 'reload schema';
