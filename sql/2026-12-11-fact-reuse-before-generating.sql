-- Fun facts: use what is already written before paying for a new one.
--
-- Google bills every search a new fact needs (about 4-7 per request) since
-- 2026-12-01. pick_watch_fact asked for a new fact whenever each fact of the model
-- had been shown to ANY member, even when this member had read none of them. Now it
-- serves a fact this member has not read first, and asks for new ones only when the
-- member has read them all. Same order peek_watch_fact has used since 2026-08-05.
-- Only the order of those two steps changed.
--
-- Rollback: re-run the pick_watch_fact block of sql/2026-08-05-fact-cross-user-desync.sql.

create or replace function public.pick_watch_fact(
  p_brand text, p_name text, p_wear_date date, p_log_id text default null
) returns json
language plpgsql security definer set search_path = public as $function$
declare
  v_uid   uuid := auth.uid();
  v_key   text := lower(trim(p_brand)) || '|' || lower(trim(p_name));
  v_last  int;
  v_pool  int;
  v_next  int;
  v_serve int;
  v_fact  public.watch_facts%rowtype;
  v_dayid uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;

  -- This wear_date already has a fact: return it, no advance, no generation.
  select fact_id into v_dayid from public.watch_fact_days
    where user_id = v_uid and model_key = v_key and wear_date = p_wear_date;
  if v_dayid is not null then
    select * into v_fact from public.watch_facts where id = v_dayid;
    if p_log_id is not null then
      update public.logs set fact_id = v_fact.id
        where id = p_log_id and user_id = v_uid and fact_id is null;
    end if;
    return json_build_object('fact_id', v_fact.id, 'fact', v_fact.fact,
                             'needs_generation', false, 'existing_facts', '[]'::json);
  end if;

  select last_position into v_last from public.watch_fact_progress
    where user_id = v_uid and model_key = v_key;
  if v_last is null then v_last := -1; end if;

  select count(*) into v_pool from public.watch_facts where model_key = v_key;
  v_next := v_last + 1;

  -- Lowest pool fact that has never been served to ANYONE. watch_fact_days is
  -- checked alongside logs because peek_watch_fact claims a fact for the login
  -- modal before any post exists to carry it.
  select min(f.position) into v_serve
    from public.watch_facts f
   where f.model_key = v_key
     and not exists (select 1 from public.logs l where l.fact_id = f.id)
     and not exists (select 1 from public.watch_fact_days d where d.fact_id = f.id);

  -- Every fact has been shown to someone. Prefer one THIS user has not read: new
  -- to them, and it costs nothing.
  if v_serve is null then
    select min(f.position) into v_serve
      from public.watch_facts f
     where f.model_key = v_key
       and not exists (select 1 from public.logs l
                        where l.fact_id = f.id and l.user_id = v_uid)
       and not exists (select 1 from public.watch_fact_days d
                        where d.fact_id = f.id and d.user_id = v_uid);
  end if;

  -- This user has read them all. Below the cap, generate rather than repeat.
  -- existing_facts steers the generator off what is already there.
  if v_serve is null and v_pool < 10 then
    return json_build_object(
      'fact_id', null, 'fact', null, 'needs_generation', true,
      'existing_facts', coalesce(
        (select json_agg(f.fact order by f.position) from public.watch_facts f where f.model_key = v_key),
        '[]'::json));
  end if;

  -- At the cap and all read: a repeat is unavoidable, wrap by cursor.
  if v_serve is null then
    v_serve := case when v_pool > 0 then v_next % v_pool else 0 end;
  end if;

  select * into v_fact from public.watch_facts where model_key = v_key and position = v_serve;
  if v_fact.id is null then
    return json_build_object('fact_id', null, 'fact', null, 'needs_generation', true,
                             'existing_facts', '[]'::json);
  end if;

  insert into public.watch_fact_progress(user_id, model_key, last_position, last_wear_date, current_fact_id)
    values (v_uid, v_key, v_next, p_wear_date, v_fact.id)
  on conflict (user_id, model_key) do update
    set last_position = excluded.last_position,
        last_wear_date = excluded.last_wear_date,
        current_fact_id = excluded.current_fact_id,
        updated_at = now();

  insert into public.watch_fact_days(user_id, model_key, wear_date, fact_id)
    values (v_uid, v_key, p_wear_date, v_fact.id)
  on conflict (user_id, model_key, wear_date) do nothing;

  if p_log_id is not null then
    update public.logs set fact_id = v_fact.id
      where id = p_log_id and user_id = v_uid and fact_id is null;
  end if;

  return json_build_object('fact_id', v_fact.id, 'fact', v_fact.fact,
                           'needs_generation', false, 'existing_facts', '[]'::json);
end $function$;

grant execute on function public.pick_watch_fact(text, text, date, text) to authenticated;
