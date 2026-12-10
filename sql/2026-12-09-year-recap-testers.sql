-- Year on the wrist: let a named member see their year before launch.
--
-- Until year_recap_meta.live is switched on, only internal accounts get their
-- year. Adding a real member to internal_accounts would also take them out of
-- every metric, give them the control arm of every experiment and show them
-- draft promo cards. This table is a narrower door: a row here opens the year
-- story (and its public link) for that member and changes nothing else.
-- After launch the table has no effect; it can be emptied or dropped.
--
-- Rows are added by hand (postgres). The app reads only the caller's own row.

create table if not exists public.year_recap_testers (
  user_id  uuid primary key references auth.users(id) on delete cascade,
  added_at timestamptz not null default now()
);

alter table public.year_recap_testers enable row level security;
revoke all on public.year_recap_testers from anon, authenticated, service_role;
grant select on public.year_recap_testers to authenticated, service_role;

drop policy if exists year_recap_testers_select_own on public.year_recap_testers;
create policy year_recap_testers_select_own on public.year_recap_testers
  for select to authenticated using (user_id = (select auth.uid()));

-- year_recap_get: as in sql/2026-12-06-year-recap.sql, plus the testers door.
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
     and not exists (select 1 from public.internal_accounts ia where ia.user_id = v_uid)
     and not exists (select 1 from public.year_recap_testers t where t.user_id = v_uid) then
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

notify pgrst, 'reload schema';
