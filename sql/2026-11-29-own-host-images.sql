-- 2026-11-29 — images that point at outside servers (weekly security report, F1, low).
-- Apply with: npx supabase db query --linked --file sql/2026-11-29-own-host-images.sql
--
-- A watch, wishlist or profile picture stored as an outside address makes every
-- viewer's device (share-page visitors included) contact that server. State after today:
--   * 23 of the 25 outside watch/wishlist images were copied into storage and their rows
--     repointed (one-off script, service role). Two refuse automated download and still
--     point outside: watches 'mm5xcry6ocgufb936t' (vancleefarpels.com) and wishlist
--     'wl_mm023cj99rqd6z2n61' (breguet.com).
--   * The client no longer stores an outside address when it cannot read the bytes
--     (fetchAndUploadImage in index.html).
--   * Those two were cleared on the owner's instruction (2026-11-29, "clear them"): the
--     items show the initials placeholder until a picture is added again. With no outside
--     address left, watches.image and wishlist.image get the same check as post photos
--     (logs_photo_url_own_hosts), at the end of this file.
--   * profiles.avatar_url gets its check now: every value is either our storage or
--     Google's avatar host (sign-in with Google).
alter table public.profiles
  add constraint profiles_avatar_url_known_hosts
  check (
    avatar_url is null or avatar_url = ''
    or avatar_url ~ '^https://(api\.wrotate\.com|xnzweevzrojmouzhpwzv\.supabase\.co)/storage/v1/object/public/media/[A-Za-z0-9._/?=&%-]+$'
    or avatar_url ~ '^https://lh[0-9]\.googleusercontent\.com/[A-Za-z0-9._/?=&%:~+-]+$'
  ) not valid;
alter table public.profiles validate constraint profiles_avatar_url_known_hosts;

-- The two leftovers, then the rule for watch and wishlist pictures.
update public.watches  set image = null where id = 'mm5xcry6ocgufb936t'   and image like 'https://www.vancleefarpels.com/%';
update public.wishlist set image = null where id = 'wl_mm023cj99rqd6z2n61' and image like 'https://www.breguet.com/%';

alter table public.watches
  add constraint watches_image_own_hosts
  check (image is null or image = ''
    or image ~ '^https://(api\.wrotate\.com|xnzweevzrojmouzhpwzv\.supabase\.co)/storage/v1/object/public/media/[A-Za-z0-9._/?=&%-]+$') not valid;
alter table public.watches validate constraint watches_image_own_hosts;

alter table public.wishlist
  add constraint wishlist_image_own_hosts
  check (image is null or image = ''
    or image ~ '^https://(api\.wrotate\.com|xnzweevzrojmouzhpwzv\.supabase\.co)/storage/v1/object/public/media/[A-Za-z0-9._/?=&%-]+$') not valid;
alter table public.wishlist validate constraint wishlist_image_own_hosts;
