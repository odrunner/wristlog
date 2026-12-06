-- Year on the wrist: the yearly recap's storage and RPCs.
-- Plan: docs/superpowers/plans/2026-12-05-year-recap.md (Task 1)
-- Spec: docs/superpowers/specs/2026-12-05-year-recap-design.md
--
-- Nothing here is member-visible: year_recap_get returns null for everyone
-- but internal accounts until year_recap_meta.live is switched on.

-- ── 1. One frozen recap per member per year ─────────────────────────────────
-- Written once by the build-year-recap edge function (service role) and never
-- rebuilt; the only later write is seen_at, through year_recap_mark_seen.
-- No policies: the client reads it only through year_recap_get.
create table if not exists public.year_recaps (
  user_id  uuid not null references auth.users(id) on delete cascade,
  year     int  not null,
  payload  jsonb not null,
  type     text not null,
  eligible boolean not null,
  built_at timestamptz default now(),
  seen_at  timestamptz,
  primary key (user_id, year)
);

alter table public.year_recaps enable row level security;
-- service_role would otherwise inherit ALL from the default privileges;
-- it only ever builds (insert) and reads rows.
revoke all on public.year_recaps from anon, authenticated, service_role;
grant select, insert on public.year_recaps to service_role;

-- ── 2. Per-year settings and the numbers shared by everyone ─────────────────
-- cutoff: the last day counted (inclusive). type_shares and community are
-- written once by year_recap_finalize; live is the launch switch.
create table if not exists public.year_recap_meta (
  year        int primary key,
  cutoff      date not null,
  type_shares jsonb,
  community   jsonb,
  frozen_at   timestamptz,
  live        boolean not null default false
);

alter table public.year_recap_meta enable row level security;
revoke all on public.year_recap_meta from anon, authenticated, service_role;
grant select, insert, update on public.year_recap_meta to service_role;

-- ── 3. year_recap_get: the caller's own recap ───────────────────────────────
-- null unless (the year is live, or the caller is an internal account so UAT
-- works before launch) and the caller has an eligible row.
create or replace function public.year_recap_get(p_year int)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid  uuid := auth.uid();
  v_row  public.year_recaps%rowtype;
  v_meta public.year_recap_meta%rowtype;
begin
  if v_uid is null then
    return null;
  end if;

  select * into v_meta from public.year_recap_meta where year = p_year;

  if not coalesce(v_meta.live, false)
     and not exists (select 1 from public.internal_accounts ia where ia.user_id = v_uid) then
    return null;
  end if;

  select * into v_row from public.year_recaps where user_id = v_uid and year = p_year;
  if not found or not v_row.eligible then
    return null;
  end if;

  return jsonb_build_object(
    'recap',      v_row.payload,
    'type_share', (v_meta.type_shares ->> v_row.type)::int,
    'community',  v_meta.community,
    'seen',       v_row.seen_at is not null
  );
end;
$$;

revoke all on function public.year_recap_get(int) from public, anon, authenticated;
grant execute on function public.year_recap_get(int) to authenticated;

-- ── 4. year_recap_mark_seen: first open stamps seen_at, once ────────────────
create or replace function public.year_recap_mark_seen(p_year int)
returns void
language sql
security definer
set search_path = public
as $$
  update public.year_recaps
     set seen_at = now()
   where user_id = auth.uid()
     and year = p_year
     and seen_at is null;
$$;

revoke all on function public.year_recap_mark_seen(int) from public, anon, authenticated;
grant execute on function public.year_recap_mark_seen(int) to authenticated;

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

-- ── 6. Share links may name a whole year ────────────────────────────────────
-- recap_shares.period was YYYY-MM only; a year recap link uses YYYY.
alter table public.recap_shares drop constraint if exists recap_shares_period_check;
alter table public.recap_shares add  constraint recap_shares_period_check
  check (period ~ '^\d{4}(-(0[1-9]|1[0-2]))?$');

notify pgrst, 'reload schema';
