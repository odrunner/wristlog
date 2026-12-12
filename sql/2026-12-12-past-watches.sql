-- Past watches (member request 2026-12-11; scope in TODO since 2026-08-29): a watch the
-- member no longer owns keeps its row, wears and readings, and is marked instead of deleted.
--   past_reason  sold | traded | gifted | lost      (private: no column grant)
--   past_date    YYYY-MM-DD, text like warranty_expiry (private)
--   sold_price   what it sold for                    (private)
--   is_past      generated flag, readable by anon/authenticated, so a profile or a shared
--                link can leave past watches out without learning why or for how much.
-- The owner reads all four through my_watches() (SELECT *) and writes the first three
-- through save_watches() (any real column; the client never sends is_past).
-- Apply BEFORE the client that selects them ships.
BEGIN;
ALTER TABLE public.watches ADD COLUMN IF NOT EXISTS past_reason text
  CHECK (past_reason IS NULL OR past_reason IN ('sold', 'traded', 'gifted', 'lost'));
ALTER TABLE public.watches ADD COLUMN IF NOT EXISTS past_date text;
ALTER TABLE public.watches ADD COLUMN IF NOT EXISTS sold_price numeric
  CHECK (sold_price IS NULL OR sold_price >= 0);
ALTER TABLE public.watches ADD COLUMN IF NOT EXISTS is_past boolean
  GENERATED ALWAYS AS (past_reason IS NOT NULL) STORED;
GRANT SELECT (is_past) ON public.watches TO anon, authenticated;

-- Everything below is the live definition with "not is_past" added where a query lists what
-- a member owns: reminders, the watch a fun fact is about, owner counts and lists on model
-- and brand pages, the value digest. Wears, posts and readings of a past watch are untouched.
-- (remeasure_d7_targets / remeasure_step_targets read the *_eligible functions, so they
-- follow without a change.)

CREATE OR REPLACE FUNCTION public.wear_reminder_targets()
 RETURNS TABLE(user_id uuid, email text, channel text, local_today date, last_watch_id text, last_brand text, last_name text, push_quiet boolean)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
  WITH valid AS MATERIALIZED (
    SELECT p.id, p.timezone
    FROM profiles p
    WHERE p.timezone IS NOT NULL AND p.timezone <> ''
      AND EXISTS (SELECT 1 FROM valid_timezones z WHERE z.name = p.timezone)
      AND COALESCE(p.is_suspended, false) = false
      -- Compared as text: a ::boolean cast throws on any non-boolean string, and one
      -- malformed profile would fail the whole RPC — that hour's sends for everyone.
      AND COALESCE(p.email_prefs->>'reminders', 'true') <> 'false'
      AND p.id NOT IN (SELECT ia.user_id FROM internal_accounts ia)
  ),
  cand AS (
    SELECT v.id AS uid,
           (now() AT TIME ZONE v.timezone)::date AS local_today
    FROM valid v
    WHERE EXTRACT(hour FROM now() AT TIME ZONE v.timezone) = 17
      -- Audience: recently active, OR a new account starting the day after its
      -- first watch was added (the day-1 drip email owns the "add a watch" nudge;
      -- reminders begin once there is something to log). New accounts age out at
      -- 14 days unless they log — then the active branch covers them.
      AND ( EXISTS (SELECT 1 FROM logs l
                    WHERE l.user_id = v.id AND l.created_at >= now() - interval '14 days')
            OR ( EXISTS (SELECT 1 FROM auth.users au
                         WHERE au.id = v.id AND au.created_at >= now() - interval '14 days')
                 AND EXISTS (SELECT 1 FROM watches w
                             WHERE w.user_id = v.id AND NOT w.is_past
                               AND (w.created_at AT TIME ZONE v.timezone)::date
                                   < (now() AT TIME ZONE v.timezone)::date) ) )
      -- Skip anyone who has ALREADY engaged for today: a log dated today, OR
      -- any log/post CREATED today in their local timezone. The app lets you
      -- pick a log's date, so posts/wears are often backdated — keying only off
      -- l.date nagged people who'd already posted today (created_at was today
      -- but the assigned date wasn't).
      AND NOT EXISTS (SELECT 1 FROM logs l
                  WHERE l.user_id = v.id
                    AND ( l.date = ((now() AT TIME ZONE v.timezone)::date)::text
                          OR (l.created_at AT TIME ZONE v.timezone)::date = (now() AT TIME ZONE v.timezone)::date ))
      AND NOT EXISTS (SELECT 1 FROM wear_reminder_sends w
                  WHERE w.user_id = v.id
                    AND w.sent_on = (now() AT TIME ZONE v.timezone)::date)
  ),
  lastw AS (
    SELECT DISTINCT ON (l.user_id) l.user_id, w.id AS watch_id, w.brand, w.name
    FROM logs l JOIN watches w ON w.id = l.watch_id AND NOT w.is_past
    WHERE l.user_id IN (SELECT uid FROM cand)
    ORDER BY l.user_id, l.date DESC, l.created_at DESC
  ),
  chan AS (
    SELECT c.uid, c.local_today,
           ( EXISTS (SELECT 1 FROM device_tokens d WHERE d.user_id = c.uid AND d.platform = 'ios')
             AND NOT EXISTS (SELECT 1 FROM push_auth_status s WHERE s.user_id = c.uid AND s.platform = 'ios' AND s.status <> 'authorized') )
           OR
           ( EXISTS (SELECT 1 FROM device_tokens d WHERE d.user_id = c.uid AND d.platform = 'android')
             AND EXISTS (SELECT 1 FROM push_auth_status s WHERE s.user_id = c.uid AND s.platform = 'android' AND s.status = 'authorized') )
           AS push_ok,
           EXISTS (SELECT 1 FROM device_tokens d WHERE d.user_id = c.uid AND d.platform = 'ios')
             AND EXISTS (SELECT 1 FROM push_auth_status s WHERE s.user_id = c.uid AND s.platform = 'ios' AND s.status = 'provisional') AS push_quiet,
           NOT EXISTS (SELECT 1 FROM wear_reminder_sends w
                       WHERE w.user_id = c.uid AND w.channel = 'email'
                         AND w.sent_on >= c.local_today - 7) AS email_due
    FROM cand c
  )
  SELECT ch.uid,
         u.email,
         CASE WHEN ch.push_ok THEN 'push'
              WHEN ch.email_due THEN 'email'
              ELSE 'push' END AS channel,
         ch.local_today,
         lw.watch_id, lw.brand, lw.name,
         -- For the sender: an 'email' row whose address is bounce-suppressed falls back to
         -- the quiet push when this is true. Without it that user got nothing, forever —
         -- no send means no ledger row, so email_due never turned false (audit 2026-09-20 S3).
         ch.push_quiet
  FROM chan ch
  JOIN auth.users u ON u.id = ch.uid
  LEFT JOIN lastw lw ON lw.user_id = ch.uid
  WHERE ch.push_ok OR ch.email_due OR ch.push_quiet;
$function$;

CREATE OR REPLACE FUNCTION public.measure_reminder_targets()
 RETURNS TABLE(user_id uuid, watch_id text, brand text, name text, rate numeric, measured_at timestamp with time zone, prior_rate numeric, prior_at timestamp with time zone, local_today date)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH valid AS MATERIALIZED (
    SELECT p.id, p.timezone FROM profiles p
    WHERE p.timezone IS NOT NULL AND p.timezone <> ''
      AND EXISTS (SELECT 1 FROM valid_timezones z WHERE z.name = p.timezone)
      AND COALESCE(p.is_suspended, false) = false
      -- Compared as text: a ::boolean cast throws on any non-boolean string, and one
      -- malformed profile would fail the whole RPC — that hour's sends for everyone.
      AND COALESCE(p.email_prefs->>'reminders', 'true') <> 'false'
      AND p.id NOT IN (SELECT ia.user_id FROM internal_accounts ia)
      AND ( EXISTS (SELECT 1 FROM device_tokens d WHERE d.user_id = p.id AND d.platform = 'ios')
            OR ( EXISTS (SELECT 1 FROM device_tokens d WHERE d.user_id = p.id AND d.platform = 'android')
                 AND EXISTS (SELECT 1 FROM push_auth_status s WHERE s.user_id = p.id AND s.platform = 'android' AND s.status = 'authorized') ) )
  ),
  now_users AS (
    SELECT v.id, (now() AT TIME ZONE v.timezone)::date AS local_today
    FROM valid v
    WHERE EXTRACT(hour FROM now() AT TIME ZONE v.timezone) = 12
      AND NOT EXISTS (SELECT 1 FROM measure_reminder_sends m
                      WHERE m.user_id = v.id
                        AND m.sent_on > (now() AT TIME ZONE v.timezone)::date - 30)
  ),
  last_conv AS (
    SELECT DISTINCT ON (s.user_id) s.user_id, s.watch_id, s.rate, s.created_at
    FROM measurement_sessions s
    WHERE s.user_id IN (SELECT id FROM now_users)
      AND s.converged AND s.rate IS NOT NULL AND s.watch_id IS NOT NULL
      AND s.created_at BETWEEN now() - interval '60 days' AND now() - interval '21 days'
      AND NOT EXISTS (SELECT 1 FROM measurement_sessions s2
                      WHERE s2.user_id = s.user_id AND s2.watch_id = s.watch_id
                        AND s2.created_at > now() - interval '21 days')
    ORDER BY s.user_id, s.created_at DESC
  ),
  prior AS (
    SELECT lc.user_id, p.rate AS prior_rate, p.created_at AS prior_at
    FROM last_conv lc
    JOIN LATERAL (
      SELECT s.rate, s.created_at FROM measurement_sessions s
      WHERE s.user_id = lc.user_id AND s.watch_id = lc.watch_id
        AND s.converged AND s.rate IS NOT NULL
        AND s.created_at < lc.created_at - interval '14 days'
      ORDER BY s.created_at DESC LIMIT 1
    ) p ON true
  )
  SELECT lc.user_id, lc.watch_id, w.brand, w.name, lc.rate, lc.created_at,
         pr.prior_rate, pr.prior_at, nu.local_today
  FROM last_conv lc
  JOIN now_users nu ON nu.id = lc.user_id
  JOIN watches w ON w.id = lc.watch_id AND w.user_id = lc.user_id AND NOT w.is_past
  LEFT JOIN prior pr ON pr.user_id = lc.user_id;
$function$;

CREATE OR REPLACE FUNCTION public.remeasure_d7_eligible()
 RETURNS TABLE(user_id uuid, local_today date, watch_id text, rate numeric, measured_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH valid AS MATERIALIZED (
    SELECT p.id, p.timezone FROM profiles p
    WHERE p.timezone IS NOT NULL AND p.timezone <> ''
      AND EXISTS (SELECT 1 FROM valid_timezones z WHERE z.name = p.timezone)
      AND COALESCE(p.is_suspended, false) = false
      -- Compared as text: a ::boolean cast throws on any non-boolean string, and one
      -- malformed profile would fail the whole RPC — that hour's sends for everyone.
      AND COALESCE(p.email_prefs->>'reminders', 'true') <> 'false'
      AND p.id NOT IN (SELECT ia.user_id FROM internal_accounts ia)
      AND NOT EXISTS (SELECT 1 FROM remeasure_d7_sends s WHERE s.user_id = p.id)
  ),
  now_users AS (
    SELECT v.id, v.timezone, (now() AT TIME ZONE v.timezone)::date AS local_today
    FROM valid v
    WHERE EXTRACT(hour FROM now() AT TIME ZONE v.timezone) = 19
  ),
  first_kept AS (
    SELECT DISTINCT ON (t.user_id) t.user_id, t.watch_id, t.rate::numeric AS rate, t.created_at
    FROM timegrapher_results t
    WHERE t.user_id IN (SELECT id FROM now_users)
    ORDER BY t.user_id, t.created_at ASC
  )
  SELECT nu.id, nu.local_today, fk.watch_id, fk.rate, fk.created_at
  FROM now_users nu
  JOIN first_kept fk ON fk.user_id = nu.id
  WHERE fk.watch_id IS NOT NULL AND fk.rate IS NOT NULL
    AND nu.local_today - (fk.created_at AT TIME ZONE nu.timezone)::date BETWEEN 7 AND 8
    AND EXISTS (SELECT 1 FROM watches w WHERE w.id = fk.watch_id AND w.user_id = nu.id AND NOT w.is_past)
    AND NOT EXISTS (SELECT 1 FROM measurement_sessions ms
                    WHERE ms.user_id = nu.id AND ms.watch_id = fk.watch_id AND ms.converged
                      AND ms.created_at > fk.created_at + interval '1 day');
$function$;

CREATE OR REPLACE FUNCTION public.remeasure_step_eligible()
 RETURNS TABLE(user_id uuid, step smallint, local_today date, watch_id text, rate numeric, measured_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH valid AS MATERIALIZED (
    SELECT p.id, p.timezone FROM profiles p
    WHERE p.timezone IS NOT NULL AND p.timezone <> ''
      AND EXISTS (SELECT 1 FROM valid_timezones z WHERE z.name = p.timezone)
      AND COALESCE(p.is_suspended, false) = false
      -- Compared as text: a ::boolean cast throws on a non-boolean string and one
      -- malformed profile would fail the whole RPC.
      AND COALESCE(p.email_prefs->>'reminders', 'true') <> 'false'
      AND p.id NOT IN (SELECT ia.user_id FROM internal_accounts ia)
  ),
  now_users AS (
    SELECT v.id, v.timezone, (now() AT TIME ZONE v.timezone)::date AS local_today
    FROM valid v
    WHERE EXTRACT(hour FROM now() AT TIME ZONE v.timezone) = 19
  ),
  first_kept AS (
    SELECT DISTINCT ON (t.user_id) t.user_id, t.watch_id, t.rate::numeric AS rate, t.created_at
    FROM timegrapher_results t
    WHERE t.user_id IN (SELECT id FROM now_users)
    ORDER BY t.user_id, t.created_at ASC
  ),
  aged AS (
    SELECT nu.id, nu.local_today, fk.watch_id, fk.rate, fk.created_at,
           nu.local_today - (fk.created_at AT TIME ZONE nu.timezone)::date AS age
    FROM now_users nu JOIN first_kept fk ON fk.user_id = nu.id
    WHERE fk.watch_id IS NOT NULL AND fk.rate IS NOT NULL
  )
  SELECT a.id, s.step, a.local_today, a.watch_id, a.rate, a.created_at
  FROM aged a
  JOIN (VALUES (3::smallint, 3, 4), (14::smallint, 14, 15)) AS s(step, lo, hi) ON a.age BETWEEN s.lo AND s.hi
  WHERE EXISTS (SELECT 1 FROM watches w WHERE w.id = a.watch_id AND w.user_id = a.id AND NOT w.is_past)
    AND NOT EXISTS (SELECT 1 FROM remeasure_step_sends x WHERE x.user_id = a.id AND x.step = s.step)
    AND NOT EXISTS (SELECT 1 FROM measurement_sessions ms
                    WHERE ms.user_id = a.id AND ms.watch_id = a.watch_id AND ms.converged
                      AND ms.created_at > a.created_at + interval '1 day');
$function$;

CREATE OR REPLACE FUNCTION public.model_owners(p_model_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_viewer uuid := auth.uid();
begin
  return (
  with owner_watches as (
    select w.id, w.user_id, w.image, w.watch_privacy, w.year_range, w.purchase_date
    from watches w
    where w.model_id = p_model_id and not w.is_past
      -- internal accounts stay out of counts/lists, EXCEPT the viewer's own row:
      -- the client shows total-1 as "others", so the viewer must always count themselves.
      and (w.user_id = v_viewer
        or not exists (select 1 from internal_accounts ia where ia.user_id = w.user_id))
  ),
  owners as (select distinct user_id from owner_watches),
  rels as (
    select o.user_id,
      (v_viewer is not null and exists (select 1 from follows f
          where f.follower_id = v_viewer and f.following_id = o.user_id)) as is_follower
    from owners o
  ),
  rels2 as (
    select r.user_id, r.is_follower,
      (r.is_follower and exists (select 1 from friend_requests fr
          where fr.status = 'accepted'
            and ((fr.initiator_id = v_viewer and fr.target_id = r.user_id)
              or (fr.initiator_id = r.user_id and fr.target_id = v_viewer)))) as is_friend
    from rels r
  ),
  gated as (
    select r.user_id, r.is_follower, r.is_friend,
           p.username, p.display_name, p.avatar_url
    from rels2 r join profiles p on p.id = r.user_id
    where r.user_id is distinct from v_viewer
      and not (coalesce(p.collection_visibility, 'followers') = 'private')
      and not (coalesce(p.collection_visibility, 'followers') in ('followers', 'friends_only') and not r.is_follower)
      and not (coalesce(p.collection_visibility, 'followers') = 'friends' and not r.is_friend)
  ),
  visible_watches as (
    select ow.*, g.username, g.display_name, g.avatar_url, g.is_follower, g.is_friend
    from owner_watches ow join gated g on g.user_id = ow.user_id
    where case
      when g.is_friend   then coalesce(ow.watch_privacy, 'x') <> 'private'
      when g.is_follower then ow.watch_privacy in ('public', 'followers') or ow.watch_privacy is null
      else                    ow.watch_privacy = 'public' or ow.watch_privacy is null
    end
  ),
  per_owner as (
    select vw.user_id, vw.username, vw.display_name, vw.avatar_url,
      (select coalesce(
        (select l.photo_url from logs l
          where l.watch_id in (select id from visible_watches v2 where v2.user_id = vw.user_id)
            and l.user_id = vw.user_id and l.photo_url is not null
            and case
              when vw.is_friend   then l.visibility <> 'private'
              when vw.is_follower then l.visibility in ('public', 'followers')
              else                     l.visibility = 'public'
            end
          order by l.created_at desc limit 1),
        max(vw2.image))
       from visible_watches vw2 where vw2.user_id = vw.user_id) as photo,
      min(coalesce(substring(vw.year_range from '\d{4}'), left(vw.purchase_date, 4))) as year
    from visible_watches vw
    group by vw.user_id, vw.username, vw.display_name, vw.avatar_url, vw.is_follower, vw.is_friend
  )
  select json_build_object(
    'total_owners', (select count(*) from owners),
    'era_min', (select min(coalesce(substring(year_range from '\d{4}'), left(purchase_date, 4)))
                  from owner_watches where coalesce(substring(year_range from '\d{4}'), left(purchase_date, 4)) ~ '^\d{4}$'),
    'era_max', (select max(coalesce(substring(year_range from '\d{4}'), left(purchase_date, 4)))
                  from owner_watches where coalesce(substring(year_range from '\d{4}'), left(purchase_date, 4)) ~ '^\d{4}$'),
    'visible', coalesce((select json_agg(row_to_json(po)) from per_owner po), '[]'::json)));
end $function$;

CREATE OR REPLACE FUNCTION public.brand_cards()
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with bw as (
    select m.brand, m.id model_id, w.user_id
    from watches w join watch_models m on m.id = w.model_id
    where not w.is_past
      and not exists (select 1 from internal_accounts ia where ia.user_id = w.user_id)
  ),
  models as (
    select m.brand, m.id, m.name, m.hero_image, count(distinct bw.user_id) owners
    from watch_models m left join bw on bw.model_id = m.id
    where m.merged_into is null and not m.is_auto
    group by m.id
    having count(distinct bw.user_id) > 0 or (m.description is not null and m.hero_image is not null)
  )
  select coalesce(json_agg(json_build_object(
    'brand', b.brand, 'slug', b.slug, 'founded', b.founded,
    'models', (select count(*) from models mo where mo.brand = b.brand),
    'owners', (select count(distinct user_id) from bw where bw.brand = b.brand),
    'image', (select mo.hero_image from models mo where mo.brand = b.brand and mo.hero_image is not null
              order by mo.owners desc, mo.name limit 1)
  ) order by b.brand), '[]'::json)
  from brand_pages b where b.history is not null
$function$;

CREATE OR REPLACE FUNCTION public.brand_page(p_slug text DEFAULT NULL::text, p_brand text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_b public.brand_pages%rowtype;
  v_viewer uuid := auth.uid();
  v_out json;
begin
  if p_slug is not null then
    select * into v_b from brand_pages where slug = lower(p_slug);
  elsif p_brand is not null then
    select * into v_b from brand_pages where brand = p_brand;
  end if;
  if v_b.id is null or v_b.history is null then return null; end if;

  with bw as (   -- members' watches of this brand (any model of it, curated or not)
    select w.id, w.user_id, w.model_id from watches w join watch_models m on m.id = w.model_id
    where m.brand = v_b.brand and not w.is_past
      and not exists (select 1 from internal_accounts ia where ia.user_id = w.user_id)
  ),
  sess as (
    select bw.model_id, bw.user_id, ms.rate from measurement_sessions ms join bw on bw.id = ms.watch_id
    where ms.converged and ms.rate is not null
  ),
  brand_member as (
    select user_id, percentile_cont(0.5) within group (order by rate) r from sess group by user_id
  ),
  brand_acc as (
    select count(*) n_members, (select count(*) from sess) n_sessions,
           percentile_cont(0.5) within group (order by r) med,
           json_agg(round(r::numeric, 1) order by r) members
    from brand_member
  ),
  model_member as (
    select model_id, user_id, percentile_cont(0.5) within group (order by rate) r from sess group by model_id, user_id
  ),
  model_acc as (
    select model_id, count(*) n, percentile_cont(0.5) within group (order by r) med from model_member group by model_id
  ),
  models as (    -- curated families with an owner or a page of their own
    select m.id, m.name, m.slug, m.hero_image, m.hero_credit,
           (m.description is not null and m.hero_image is not null) has_page,
           count(distinct bw.user_id) owners
    from watch_models m left join bw on bw.model_id = m.id
    where m.brand = v_b.brand and m.merged_into is null and not m.is_auto
    group by m.id
    having count(distinct bw.user_id) > 0 or (m.description is not null and m.hero_image is not null)
  ),
  models_out as (
    select mo.id, mo.name, mo.slug, mo.hero_image, mo.has_page, mo.owners,
           case when ma.n >= 3 then round(ma.med::numeric, 1) end med,
           coalesce(ma.n, 0) n_measured
    from models mo left join model_acc ma on ma.model_id = mo.id
  ),
  hero as (
    select hero_image, hero_credit, name from models where hero_image is not null
    order by owners desc, name limit 1
  ),
  shots_all as (   -- first photo of any public, unmoderated post; videos skipped (as model_stats)
    select l.id, l.created_at, (l.visibility = 'public') is_pub,
           case when l.photo_url like '[%' then l.photo_url::jsonb->>0 else l.photo_url end url
    from logs l join watches w on w.id = l.watch_id join watch_models m on m.id = w.model_id and m.brand = v_b.brand
    where l.moderation_status is null and l.photo_url is not null
      and shot_visible(v_viewer, l.user_id, l.visibility)
  ),
  shots as (
    select id, url, created_at, is_pub from shots_all
    where url like 'http%' and url !~* '\.(mp4|mov|webm|m3u8)(\?|$)'
  )
  select json_build_object(
    'brand', json_build_object('id', v_b.id, 'brand', v_b.brand, 'slug', v_b.slug,
                               'description', v_b.description, 'history', v_b.history,
                               'founded', v_b.founded, 'country', v_b.country,
                               'translations', v_b.translations),
    'hero', (select json_build_object('image', hero_image, 'credit', hero_credit, 'model', name) from hero),
    'owners', (select count(distinct user_id) from bw),
    'accuracy', (select case when n_members >= 3 then json_build_object(
                   'n_members', n_members, 'n_sessions', n_sessions,
                   'med', round(med::numeric, 1), 'members', members) end from brand_acc),
    'models', (select coalesce(json_agg(row_to_json(models_out) order by (hero_image is null), owners desc, name), '[]'::json) from models_out),
    'shots', (select coalesce(json_agg(json_build_object('id', id, 'url', url) order by created_at desc), '[]'::json)
                from (select * from shots order by created_at desc limit 9) s9),
    'shots_total', (select count(*) from shots),
    'shots_shared', (select count(*) from shots where not is_pub)
  ) into v_out;
  return v_out;
end $function$;

CREATE OR REPLACE FUNCTION public.browse_watch_models(p_q text DEFAULT NULL::text, p_brand text DEFAULT NULL::text, p_limit integer DEFAULT 30, p_offset integer DEFAULT 0)
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(json_agg(row_to_json(t)), '[]'::json) from (
    select m.id, m.brand, m.name, m.slug,
           count(distinct w.user_id) as owners,
           coalesce(m.hero_image, (
             select w2.image from watches w2
             join profiles p2 on p2.id = w2.user_id
             where w2.model_id = m.id and w2.image is not null and not w2.is_past
               and (w2.watch_privacy = 'public' or w2.watch_privacy is null)
               and coalesce(p2.collection_visibility, 'followers') = 'public'
               and not exists (select 1 from internal_accounts ia where ia.user_id = w2.user_id)
             order by w2.created_at desc limit 1)) as image
    from watch_models m
    join watches w on w.model_id = m.id and not w.is_past
      and not exists (select 1 from internal_accounts ia where ia.user_id = w.user_id)
    where m.merged_into is null and not m.is_auto   -- Explore lists curated families only
      and (p_brand is null or m.brand = p_brand)
      and (p_q is null or trim(p_q) = ''
           or m.canonical_key ilike '%' || lower(trim(p_q)) || '%'
           or exists (select 1 from watch_model_aliases a
                       where a.model_id = m.id and a.alias_key ilike '%' || lower(trim(p_q)) || '%'))
    group by m.id
    order by count(distinct w.user_id) desc, count(w.id) desc, m.brand, m.name
    limit least(greatest(p_limit, 1), 60) offset greatest(p_offset, 0)
  ) t
$function$;

CREATE OR REPLACE FUNCTION public.model_brands(p_limit integer DEFAULT 24)
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(json_agg(row_to_json(t)), '[]'::json) from (
    select m.brand, count(distinct m.id) as models, count(distinct w.user_id) as owners
    from watch_models m
    join watches w on w.model_id = m.id and not w.is_past
      and not exists (select 1 from internal_accounts ia where ia.user_id = w.user_id)
    where m.merged_into is null and not m.is_auto
    group by m.brand
    order by count(distinct w.user_id) desc, count(distinct m.id) desc
    limit least(greatest(p_limit, 1), 60)
  ) t
$function$;

CREATE OR REPLACE FUNCTION public.model_stats(p_model_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_viewer uuid := auth.uid();
  v_brand  text;
  v_cal    text;
  v_out    json;
begin
  select brand into v_brand from watch_models where id = p_model_id;
  if v_brand is null then return null; end if;

  -- calibre to fall back on: the viewer's own watch first (recorded, else inferred
  -- from the model's calibres by era), else the model's most common recorded one,
  -- else the model's only calibre.
  select watch_caliber_key(w.caliber, w.model_id, w.year_range) into v_cal from watches w
  where v_viewer is not null and w.user_id = v_viewer and w.model_id = p_model_id
    and watch_caliber_key(w.caliber, w.model_id, w.year_range) is not null
  order by (caliber_key(w.caliber) is null), w.created_at limit 1;
  if v_cal is null then
    select caliber_key(w.caliber) into v_cal from watches w
    where w.model_id = p_model_id and caliber_key(w.caliber) is not null
      and not exists (select 1 from internal_accounts ia where ia.user_id = w.user_id)
    group by 1 order by count(*) desc, 1 limit 1;
  end if;
  if v_cal is null then v_cal := model_era_caliber(p_model_id, null); end if;
  -- The calibre comparison only shows when the model itself has < 3 measuring
  -- members; skip its (inference-heavy) work otherwise.
  if (select count(distinct ms.user_id) from measurement_sessions ms join watches w on w.id = ms.watch_id
      where w.model_id = p_model_id and ms.converged and ms.rate is not null
        and (w.user_id = v_viewer or not exists (select 1 from internal_accounts ia where ia.user_id = w.user_id))) >= 3 then
    v_cal := null;
  end if;

  with ow as (
    select w.* from watches w
    where w.model_id = p_model_id
      and (w.user_id = v_viewer or not exists (select 1 from internal_accounts ia where ia.user_id = w.user_id))
  ),
  pub as (
    select ow.* from ow join profiles p on p.id = ow.user_id
    where (ow.watch_privacy = 'public' or ow.watch_privacy is null) and not ow.is_past
      and coalesce(p.collection_visibility, 'followers') = 'public'
      and ow.user_id is distinct from v_viewer
  ),
  sess as (
    select ms.user_id, ms.rate from measurement_sessions ms join ow on ow.id = ms.watch_id
    where ms.converged and ms.rate is not null
  ),
  per_member as (
    select user_id, percentile_cont(0.5) within group (order by rate) r from sess group by user_id
  ),
  acc as (
    select count(*) n_members, (select count(*) from sess) n_sessions,
           percentile_cont(0.5) within group (order by r) med,
           json_agg(round(r::numeric, 1) order by r) members
    from per_member
  ),
  measured as (   -- measured watches, with the recorded calibre key and production year
    select w.id, w.user_id, w.model_id, caliber_key(w.caliber) rk,
           (substring(coalesce(w.year_range, '') from '\d{4}'))::int yr
    from watches w
    where v_cal is not null
      and exists (select 1 from measurement_sessions ms where ms.watch_id = w.id and ms.converged and ms.rate is not null)
      and (w.user_id = v_viewer or not exists (select 1 from internal_accounts ia where ia.user_id = w.user_id))
  ),
  inferred as (   -- era calibre once per (model, year), only for models whose era table mentions v_cal at all
    select d.model_id, d.yr, model_era_caliber(d.model_id, d.yr) k
    from (select distinct model_id, yr from measured where rk is null and model_id is not null) d
    join watch_models m on m.id = d.model_id
    where lower(m.calibers_by_era::text) like '%' || v_cal || '%'
  ),
  cal_watches as (   -- measured watches whose calibre (recorded, else inferred) is v_cal
    select me.id, me.user_id, me.model_id from measured me
    left join inferred i on i.model_id = me.model_id and i.yr is not distinct from me.yr
    where coalesce(me.rk, i.k) = v_cal
  ),
  cal_sess as (
    select cw.user_id, cw.model_id, ms.rate from measurement_sessions ms join cal_watches cw on cw.id = ms.watch_id
    where ms.converged and ms.rate is not null
  ),
  cal_member as (
    select user_id, percentile_cont(0.5) within group (order by rate) r from cal_sess group by user_id
  ),
  cal as (
    select count(*) n_members, (select count(distinct model_id) from cal_sess) n_models,
           percentile_cont(0.5) within group (order by r) med,
           json_agg(round(r::numeric, 1) order by r) members
    from cal_member
  ),
  latest_gen as (   -- the most recent production range members recorded, e.g. '2020-present'
    select year_range from ow
    where year_range ~ '\d{4}'
    order by (substring(year_range from '\d{4}'))::int desc, year_range limit 1
  ),
  gen_watches as (
    select ow.* from ow where exists (select 1 from latest_gen g where lower(trim(ow.year_range)) = lower(trim(g.year_range)))
  ),
  spec_src as (select * from gen_watches union all select * from ow where not exists (select 1 from gen_watches)),
  spec_field as (
    select f.k, lower(trim(f.v)) v, count(*) n,
           row_number() over (partition by f.k order by count(*) desc, lower(trim(f.v))) rn
    from spec_src ow, lateral (values
      ('caliber', ow.caliber), ('case_diameter', ow.case_diameter), ('water_resistance', ow.water_resistance),
      ('movement_type', ow.movement_type), ('case_material', ow.case_material), ('year_range', ow.year_range)) f(k, v)
    where f.v is not null and trim(f.v) <> ''
    group by f.k, lower(trim(f.v))
  ),
  top_ref as (
    select trim(ref) ref, count(*) n from ow where ref is not null and trim(ref) <> '' group by trim(ref) order by n desc, ref limit 1
  ),
  shots_all as (   -- wrist shots: first photo of any unmoderated post the viewer may see (shot_visible; gated on post visibility, not watch privacy); videos skipped
    select l.id, l.created_at, (l.visibility = 'public') is_pub,
           case when l.photo_url like '[%' then l.photo_url::jsonb->>0 else l.photo_url end url
    from logs l join watches w on w.id = l.watch_id and w.model_id = p_model_id
    where l.moderation_status is null and l.photo_url is not null
      and shot_visible(v_viewer, l.user_id, l.visibility)
  ),
  shots as (
    select id, url, created_at, is_pub from shots_all
    where url like 'http%' and url !~* '\.(mp4|mov|webm|m3u8)(\?|$)'
  ),
  photos as (   -- hero fallback when the model has no curated image
    select url from (
      select pub.image url, pub.created_at ts from pub where pub.image like 'http%'
      union all
      select url, created_at from shots where is_pub   -- the hero fallback stays public-only
    ) x order by ts desc limit 4
  ),
  related as (
    select m.id, m.brand, m.name, m.slug, count(distinct w.user_id) owners
    from watch_models m join watches w on w.model_id = m.id
    where m.brand = v_brand and m.id <> p_model_id and m.merged_into is null
      and not exists (select 1 from internal_accounts ia where ia.user_id = w.user_id)
    group by m.id order by owners desc limit 6
  ),
  brand_count as (
    select count(distinct m.id) n from watch_models m join watches w on w.model_id = m.id
    where m.brand = v_brand and m.merged_into is null
      and not exists (select 1 from internal_accounts ia where ia.user_id = w.user_id)
  ),
  mine as (
    select w.id, w.brand, w.name, w.ref, w.caliber, s.rate last_rate, round(s.amplitude::numeric) last_amp, s.created_at last_at
    from watches w
    left join lateral (
      select ms.rate, ms.amplitude, ms.created_at from measurement_sessions ms
      where ms.watch_id = w.id and ms.converged and ms.rate is not null
      order by ms.created_at desc limit 1
    ) s on true
    where w.user_id = v_viewer and w.model_id = p_model_id and not w.is_past
    order by s.created_at desc nulls last, w.created_at
  )
  select json_build_object(
    'owners', (select count(distinct user_id) from ow where not is_past),
    'wishlisted', (select count(distinct user_id) from wishlist wl2
                    where wl2.model_id = p_model_id
                      and not exists (select 1 from internal_accounts ia where ia.user_id = wl2.user_id)),
    'wishlisted_by_me', (v_viewer is not null and exists (select 1 from wishlist wl3 where wl3.model_id = p_model_id and wl3.user_id = v_viewer)),
    'top_ref', (select ref from top_ref),
    'accuracy', (select case when n_members >= 3 then json_build_object(
                   'n_members', n_members, 'n_sessions', n_sessions,
                   'med', round(med::numeric, 1), 'members', members) end from acc),
    'caliber', (select case when n_members >= 3 and (select n_members from acc) < 3 then json_build_object(
                   'key', v_cal, 'n_members', n_members, 'n_models', n_models,
                   'med', round(med::numeric, 1), 'members', members) end from cal),
    'specs_gen', (select year_range from latest_gen),
    'specs_agg', (select coalesce(json_object_agg(k, json_build_object('v', v, 'n', n)), '{}'::json)
                    from spec_field where rn = 1),
    'photos', (select coalesce(json_agg(url), '[]'::json) from photos),
    'shots', (select coalesce(json_agg(json_build_object('id', id, 'url', url) order by created_at desc), '[]'::json)
                from (select * from shots order by created_at desc limit 9) s9),
    'shots_total', (select count(*) from shots),
    'shots_shared', (select count(*) from shots where not is_pub),
    'related', (select coalesce(json_agg(row_to_json(related)), '[]'::json) from related),
    'brand_models', (select n from brand_count),
    'mine', (select coalesce(json_agg(row_to_json(mine)), '[]'::json) from mine)
  ) into v_out;
  return v_out;
end $function$;

CREATE OR REPLACE FUNCTION public.value_digest_targets()
 RETURNS TABLE(user_id uuid, email text, display_name text, total_value numeric, priced_count integer, watch_count integer, unpriced_count integer, stale_count integer, last_checked text, gain numeric, gain_n integer, top_brand text, top_name text, top_value numeric)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
  WITH valid AS MATERIALIZED (
    SELECT p.id, p.display_name FROM profiles p
    WHERE COALESCE(p.is_suspended, false) = false
      AND COALESCE((p.email_prefs->>'digest')::boolean, true) = true
      AND p.id NOT IN (SELECT ia.user_id FROM internal_accounts ia)
      AND EXISTS (SELECT 1 FROM user_presence u WHERE u.user_id = p.id AND u.last_seen_at >= now() - interval '90 days')
      AND EXISTS (SELECT 1 FROM watches w WHERE w.user_id = p.id AND w.market_price IS NOT NULL AND NOT w.is_past)
      AND NOT EXISTS (SELECT 1 FROM value_digest_sends s WHERE s.user_id = p.id AND s.sent_on > current_date - 25)
  ),
  agg AS (
    SELECT w.user_id,
      sum(w.market_price) FILTER (WHERE w.market_price IS NOT NULL) AS total_value,
      count(*) FILTER (WHERE w.market_price IS NOT NULL)::int AS priced_count,
      count(*)::int AS watch_count,
      count(*) FILTER (WHERE w.market_price IS NULL)::int AS unpriced_count,
      count(*) FILTER (WHERE w.market_price IS NOT NULL AND (w.market_price_date IS NULL OR w.market_price_date < to_char(current_date - 60, 'YYYY-MM-DD')))::int AS stale_count,
      max(w.market_price_date) FILTER (WHERE w.market_price IS NOT NULL) AS last_checked,
      sum(w.market_price - w.price) FILTER (WHERE w.market_price IS NOT NULL AND w.price IS NOT NULL AND w.price > 0) AS gain,
      count(*) FILTER (WHERE w.market_price IS NOT NULL AND w.price IS NOT NULL AND w.price > 0)::int AS gain_n
    FROM watches w WHERE w.user_id IN (SELECT id FROM valid) AND NOT w.is_past GROUP BY w.user_id
  ),
  top AS (
    SELECT DISTINCT ON (w.user_id) w.user_id, w.brand, w.name, w.market_price
    FROM watches w WHERE w.user_id IN (SELECT id FROM valid) AND w.market_price IS NOT NULL AND NOT w.is_past
    ORDER BY w.user_id, w.market_price DESC
  )
  SELECT v.id, u.email, v.display_name, a.total_value, a.priced_count, a.watch_count, a.unpriced_count, a.stale_count,
         a.last_checked, a.gain, a.gain_n, t.brand, t.name, t.market_price
  FROM valid v
  JOIN auth.users u ON u.id = v.id
  JOIN agg a ON a.user_id = v.id
  LEFT JOIN top t ON t.user_id = v.id;
$function$;

CREATE OR REPLACE FUNCTION public.fun_fact_vars(p_uids uuid[])
 RETURNS TABLE(user_id uuid, brand text, name text, model_key text, fact text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select
    u.id,
    w.brand,
    w.name,
    case when w.brand is null then null
         else lower(trim(w.brand)) || '|' || lower(trim(w.name)) end,
    f.fact
  from unnest(p_uids) as u(id)
  left join lateral (
    select w.brand, w.name
    from watches w
    where w.user_id = u.id and not w.is_past
      and trim(coalesce(w.brand, '')) <> ''
      and trim(coalesce(w.name, ''))  <> ''
    order by w.created_at desc
    limit 1
  ) w on true
  left join lateral (
    select wf.fact
    from watch_facts wf
    where w.brand is not null
      and wf.model_key = lower(trim(w.brand)) || '|' || lower(trim(w.name))
      -- Same completeness bar as looksCompleteFact(): no rows cut mid-sentence
      -- by the early generation bug.
      and length(trim(wf.fact)) between 40 and 500
      and trim(wf.fact) ~ '[.!?]$'
    order by wf.position
    limit 1
  ) f on true;
$function$;

COMMIT;
NOTIFY pgrst, 'reload schema';
