-- Audit 2026-12-12, S-3: model pages named members whose profile is not public.
-- model_owners() and model_stats() looked at profiles.collection_visibility only,
-- which stays on its default ('public') when a member makes the PROFILE
-- followers-only or private. In the app can_view_collection_item() hides that
-- member's collection from anyone who does not follow them; the model page still
-- listed their username, name and avatar (logged-out visitors included) and could
-- use their watch photo as the page picture. 8 members, 38 watches on 2026-12-12.
-- Both functions now apply the profile rule as well. Owner counts are unchanged.
-- Everything else is the live text of 2026-12-12 (past watches).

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
      -- a profile that is not public is shown to followers only (can_view_collection_item's rule)
      and not (coalesce(p.profile_privacy, 'public') <> 'public' and not r.is_follower)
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
      and coalesce(p.profile_privacy, 'public') = 'public'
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
