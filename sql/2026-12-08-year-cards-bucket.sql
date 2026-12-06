-- Year on the wrist: a real link-preview picture for the public year page.
--
-- The public year page (share-recap?t=<token>) had only an SVG as its
-- og:image, and iMessage, WhatsApp, X, Facebook, Slack and Discord show no
-- SVG preview. The app now draws the same 1200 x 630 summary on a canvas
-- (from the public part of the stored year only) and uploads it as
-- year-cards/<token>.jpg; share-recap points og:image at it when it exists
-- and nothing has been redacted since the year was frozen.
--
-- Public bucket: crawlers read the picture with no session, at
-- https://api.wrotate.com/storage/v1/object/public/year-cards/<token>.jpg.
-- Writes: a signed-in member, only an object named exactly <token>.jpg for a
-- recap_shares row of theirs whose period is a year (four digits). Upsert
-- needs INSERT, UPDATE and SELECT, so all three carry the same rule. No
-- DELETE policy and nothing for anon.
--
-- objects.name is qualified inside the subquery on purpose (a bare `name`
-- once bound to another table's column in a storage policy). No helper
-- function, so no GRANT EXECUTE is needed; recap_shares already grants
-- SELECT to authenticated and its own RLS (select-own) agrees with the rule.

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('year-cards', 'year-cards', true, 409600, ARRAY['image/jpeg'])
ON CONFLICT (id) DO UPDATE SET public = true, file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS year_cards_owner_read ON storage.objects;
CREATE POLICY year_cards_owner_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'year-cards' AND EXISTS (
    SELECT 1 FROM public.recap_shares s
     WHERE objects.name = s.token || '.jpg'
       AND s.user_id = (SELECT auth.uid())
       AND s.period ~ '^[0-9]{4}$'));

DROP POLICY IF EXISTS year_cards_owner_insert ON storage.objects;
CREATE POLICY year_cards_owner_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'year-cards' AND EXISTS (
    SELECT 1 FROM public.recap_shares s
     WHERE objects.name = s.token || '.jpg'
       AND s.user_id = (SELECT auth.uid())
       AND s.period ~ '^[0-9]{4}$'));

DROP POLICY IF EXISTS year_cards_owner_update ON storage.objects;
CREATE POLICY year_cards_owner_update ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'year-cards' AND EXISTS (
    SELECT 1 FROM public.recap_shares s
     WHERE objects.name = s.token || '.jpg'
       AND s.user_id = (SELECT auth.uid())
       AND s.period ~ '^[0-9]{4}$'))
  WITH CHECK (bucket_id = 'year-cards' AND EXISTS (
    SELECT 1 FROM public.recap_shares s
     WHERE objects.name = s.token || '.jpg'
       AND s.user_id = (SELECT auth.uid())
       AND s.period ~ '^[0-9]{4}$'));
