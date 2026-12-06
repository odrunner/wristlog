-- Year on the wrist: year_recap_finalize groups the community's top brand
-- ignoring case and surrounding spaces (final review, Minor 5).
-- Before: group by brand, so "Seiko" and "seiko" split one brand's wears and
-- the top brand could be the wrong one. Now: group by lower(btrim(brand)),
-- shown as min(btrim(brand)); ties go to the alphabetically first brand.
-- The rest of the function is unchanged from sql/2026-12-06-year-recap.sql
-- (which now carries the same text). Apply BEFORE year_recap_finalize(2026)
-- runs: the community numbers are frozen once written.

-- ── 5. year_recap_finalize: freeze type shares + community, once ────────────
-- Run once (as postgres / service role) after every row is built and before
-- live is switched on. Internal accounts are left out of every number.
-- Wears: a watch counted once per day, measurement shares and no_watch logs
-- excluded, only watches still owned (a row in watches for that member),
-- dated from January 1 up to and including the cutoff.
-- Readings: timegrapher_results created in the same window (UTC).
create or replace function public.year_recap_finalize(p_year int)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_meta      public.year_recap_meta%rowtype;
  v_start     date := make_date(p_year, 1, 1);
  v_shares    jsonb;
  v_community jsonb;
begin
  select * into v_meta from public.year_recap_meta where year = p_year for update;
  if not found then
    raise exception 'year_recap_finalize: no year_recap_meta row for %', p_year;
  end if;
  if v_meta.frozen_at is not null then
    raise exception 'year_recap_finalize: % already frozen at %', p_year, v_meta.frozen_at;
  end if;

  -- Type shares: integer percents summing to 100, by largest remainder
  -- (ties go to the alphabetically first type).
  with counted as (
    select r.type, count(*)::numeric as n
      from public.year_recaps r
     where r.year = p_year
       and r.eligible
       and not exists (select 1 from public.internal_accounts ia where ia.user_id = r.user_id)
     group by r.type
  ), base as (
    select type,
           floor(n * 100 / sum(n) over ())::int        as pct,
           (n * 100 / sum(n) over ()) - floor(n * 100 / sum(n) over ()) as rem
      from counted
  ), ranked as (
    select type, pct,
           row_number() over (order by rem desc, type asc) as rk,
           100 - sum(pct) over ()                         as leftover
      from base
  )
  select coalesce(jsonb_object_agg(type, pct + case when rk <= leftover then 1 else 0 end), '{}'::jsonb)
    into v_shares
    from ranked;

  with wears as (
    select distinct l.user_id, l.watch_id, l.date, w.brand
      from public.logs l
      join public.watches w on w.id = l.watch_id and w.user_id = l.user_id
     where l.date ~ '^\d{4}-\d{2}-\d{2}$'   -- logs.date is text, YYYY-MM-DD: compare as text
       and l.date between to_char(v_start, 'YYYY-MM-DD') and to_char(v_meta.cutoff, 'YYYY-MM-DD')
       and l.use_case is distinct from 'measurement'
       and l.use_case is distinct from 'no_watch'
       and not exists (select 1 from public.internal_accounts ia where ia.user_id = l.user_id)
  )
  select jsonb_build_object(
    -- Brands grouped ignoring case and spaces, as the builder groups them
    -- ("Seiko" and "seiko " are one brand), shown in one stored spelling.
    'top_brand', (select min(btrim(brand)) from wears
                   where nullif(btrim(brand), '') is not null
                   group by lower(btrim(brand))
                   order by count(*) desc, lower(btrim(brand)) asc
                   limit 1),
    'wears',     (select count(*) from wears)::int,
    'readings',  (select count(*)
                    from public.timegrapher_results t
                   where t.created_at >= v_start::timestamp at time zone 'UTC'
                     and t.created_at <  (v_meta.cutoff + 1)::timestamp at time zone 'UTC'
                     and not exists (select 1 from public.internal_accounts ia where ia.user_id = t.user_id))::int,
    'members',   (select count(*)
                    from public.year_recaps r
                   where r.year = p_year
                     and r.eligible
                     and not exists (select 1 from public.internal_accounts ia where ia.user_id = r.user_id))::int
  ) into v_community;

  update public.year_recap_meta
     set type_shares = v_shares,
         community   = v_community,
         frozen_at   = now()
   where year = p_year;

  return jsonb_build_object('year', p_year, 'type_shares', v_shares, 'community', v_community);
end;
$$;

revoke all on function public.year_recap_finalize(int) from public, anon, authenticated;
grant execute on function public.year_recap_finalize(int) to service_role;
