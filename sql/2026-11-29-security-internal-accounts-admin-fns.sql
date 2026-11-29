-- 2026-11-29 — two low findings from the weekly security report.
-- Apply with: npx supabase db query --linked --file sql/2026-11-29-security-internal-accounts-admin-fns.sql
--
-- 1. internal_accounts was readable in full by every signed-in member
--    (policy USING (true)), which told anyone which user ids are staff or test
--    accounts. Now a member can read only their own row. The full list stays
--    readable by the admin (Admin -> stats excludes these accounts) and by the
--    internal accounts themselves: rollout-check.py, weekly-measurement-review.py
--    and cost-report.py sign in as the test account and read the whole list to
--    exclude it from their numbers. A policy cannot query its own table (infinite
--    recursion), hence the SECURITY DEFINER helper.

create or replace function public.is_internal_account()
returns boolean
language sql stable security definer
set search_path to 'pg_catalog', 'public'
as $$
  select exists (select 1 from public.internal_accounts where user_id = auth.uid());
$$;
revoke all on function public.is_internal_account() from public, anon;
grant execute on function public.is_internal_account() to authenticated;

drop policy if exists "Authenticated users can read internal_accounts" on public.internal_accounts;
drop policy if exists "internal_accounts read own, admin or internal" on public.internal_accounts;
create policy "internal_accounts read own, admin or internal" on public.internal_accounts
  for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_admin()) or (select public.is_internal_account()));

-- 2. 28 SECURITY DEFINER admin functions were executable by signed-out callers.
--    Each checks the caller inside its body, so nothing was exposed, but that left
--    every inner check as the only guard. The client calls them signed in as the
--    admin (index.html), identify-watch uses the service role, and the pre-warm cron
--    runs as postgres, so anon and PUBLIC lose EXECUTE; authenticated and
--    service_role keep it.
--    Only functions anon could run are touched: two cron-only ones
--    (admin_stats_refresh, admin_per_user_snapshot) are closed to authenticated on
--    purpose and must stay that way.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'admin%' and p.prosecdef
      and has_function_privilege('anon', p.oid, 'execute')
  loop
    execute format('grant execute on function %s to authenticated, service_role', f.sig);
    execute format('revoke execute on function %s from public, anon', f.sig);
  end loop;
end $$;

-- The first version of this file granted authenticated on every admin% function,
-- which briefly opened these two; put them back as their own files left them.
revoke all on function public.admin_stats_refresh() from public, anon, authenticated;
revoke execute on function public.admin_per_user_snapshot(timestamptz) from public, anon, authenticated;

notify pgrst, 'reload schema';
