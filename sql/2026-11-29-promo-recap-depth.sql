-- Month-in-review card: record how far into the deck a member got.
-- Spec: docs/superpowers/specs/2026-08-07-month-in-review-promo-design.md
--
-- Until now the only thing recorded was "the card appeared" (impression), so
-- four months in nobody could say whether the deck is read or scrolled past.
-- Two new promo_events:
--   swipe   the member left the cover (reached slide 2)
--   finish  the member reached the last slide
-- The client logs each at most once per member per month (noteRecapDepth in
-- index.html), so the counts below read as people.
--
-- Neither counts against max_impressions — only 'impression' does.

alter table public.promo_events drop constraint if exists promo_events_event_check;
alter table public.promo_events add constraint promo_events_event_check
  check (event in ('impression', 'click', 'dismiss', 'submit', 'thumbs_up', 'thumbs_down', 'swipe', 'finish'));

-- DROP first: adding OUT columns changes the return type, which CREATE OR
-- REPLACE cannot do. The admin tab is the only caller.
drop function if exists public.promo_slot_stats();

create or replace function public.promo_slot_stats()
returns table (
  slot_id uuid,
  impressions bigint,
  clicks bigint,
  dismissals bigint,
  submissions bigint,
  thumbs_up bigint,
  thumbs_down bigint,
  distinct_users bigint,
  swipes bigint,
  finishes bigint
)
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
begin
  if not exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_admin) then
    raise exception 'admin only';
  end if;
  return query
    select e.slot_id,
           count(*) filter (where e.event = 'impression'),
           count(*) filter (where e.event = 'click'),
           count(*) filter (where e.event = 'dismiss'),
           count(*) filter (where e.event = 'submit'),
           count(*) filter (where e.event = 'thumbs_up'),
           count(*) filter (where e.event = 'thumbs_down'),
           count(distinct e.user_id),
           count(*) filter (where e.event = 'swipe'),
           count(*) filter (where e.event = 'finish')
    from public.promo_events e
    where not exists (select 1 from public.internal_accounts i where i.user_id = e.user_id)
    group by e.slot_id;
end;
$function$;

-- A re-created function starts closed (default privileges, 2026-11-15). The
-- body is admin-only; the grant only lets the admin's session reach it.
grant execute on function public.promo_slot_stats() to authenticated;

notify pgrst, 'reload schema';
