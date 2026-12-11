-- Broadcast drafts written outside the browser, read by the admin Broadcast tab.
-- For replies to one member: those name the member, their watches or their
-- readings, and index.html (where earlier drafts are seeded) is public. The rows
-- themselves are never committed. Each browser copies a row into its own saved
-- drafts once; nothing here sends anything.
CREATE TABLE IF NOT EXISTS public.broadcast_drafts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject    text NOT NULL,
  heading    text NOT NULL DEFAULT '',
  body       text NOT NULL,
  segment    text NOT NULL DEFAULT 'uid',
  member     text NOT NULL DEFAULT '',     -- username, for segment 'uid'
  translate  boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.broadcast_drafts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS broadcast_drafts_admin_select ON public.broadcast_drafts;
CREATE POLICY broadcast_drafts_admin_select ON public.broadcast_drafts
  FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()));

REVOKE ALL ON public.broadcast_drafts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.broadcast_drafts TO authenticated;

NOTIFY pgrst, 'reload schema';
