-- AI factory, Phase 3: changes that ship themselves.
--
-- Two new columns on the queue (sql/2026-12-19-factory.sql):
--   factory_items.ship       the ship record of an item. NULL until a ship starts;
--                            then the runner keeps on it where the ship stands
--                            (stage), whether it went out with no tap (auto), when
--                            it reached main (at), the commit that shipped and the
--                            one before it, the cache version it should serve, how
--                            often it was re-made, the after-ship check and, once
--                            one starts, the undo.
--   factory_state.auto_ship  the owner's switch that lets safe changes ship with no
--                            tap. Off by default: the owner turns it on in the
--                            Admin tab. Even when on, at most 10 items a week ship
--                            this way.
-- The runner reads and writes both columns with the service-role key. The table
-- grants of the Phase 2 file (service_role: SELECT, INSERT, UPDATE on both tables)
-- already cover new columns, so this file adds no table grant.
-- The Admin tab reaches them only through the RPCs below, each for the admin alone:
-- factory_list() is re-created to show the switch and this week's count, and
-- factory_set_auto_ship() is the switch.

ALTER TABLE public.factory_items ADD COLUMN IF NOT EXISTS ship jsonb;
ALTER TABLE public.factory_state ADD COLUMN IF NOT EXISTS auto_ship boolean NOT NULL DEFAULT false;

-- Everything the Admin tab shows: the state row, the newest 100 items (each with its
-- ship record), how many builds have started today (Pacific time) against the cap,
-- and how many items shipped with no tap in the last 7 days against the weekly limit.
CREATE OR REPLACE FUNCTION public.factory_list()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_state     jsonb;
  v_max       int;
  v_items     jsonb;
  v_builds    int;
  v_auto_week int := 0;
  v_at        text;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'admin only' USING ERRCODE = '42501'; END IF;

  SELECT jsonb_build_object(
           'paused', s.paused,
           'max_builds', s.max_builds,
           'heartbeat_at', s.heartbeat_at,
           'auth_ok', s.auth_ok,
           'backoff_until', s.backoff_until,
           'note', s.note,
           'auto_ship', s.auto_ship),
         s.max_builds
    INTO v_state, v_max
    FROM factory_state s
   WHERE s.id = 1;

  SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.created_at DESC), '[]'::jsonb)
    INTO v_items
    FROM (SELECT * FROM factory_items ORDER BY created_at DESC LIMIT 100) i;

  SELECT count(*)
    INTO v_builds
    FROM factory_runs r
   WHERE r.role = 'builder'
     AND r.started_at >= (date_trunc('day', now() AT TIME ZONE 'America/Los_Angeles')
                          AT TIME ZONE 'America/Los_Angeles');

  -- Items that shipped with no tap in the last 7 days. A ship time that is not a
  -- readable timestamp is skipped rather than allowed to break the whole tab: it
  -- must start with a date, and the cast runs in its own block.
  FOR v_at IN
    SELECT i.ship->>'at'
      FROM factory_items i
     WHERE i.ship->>'auto' = 'true'
       AND i.ship->>'at' ~ '^\d{4}-\d{2}-\d{2}'
  LOOP
    BEGIN
      IF v_at::timestamptz > now() - interval '7 days' THEN
        v_auto_week := v_auto_week + 1;
      END IF;
    EXCEPTION WHEN others THEN
      NULL;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'state', v_state,
    'items', v_items,
    'today', jsonb_build_object(
      'builds', v_builds,
      'max_builds', v_max,
      'auto_week', v_auto_week,
      'auto_week_max', 10));
END;
$$;
REVOKE ALL ON FUNCTION public.factory_list() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.factory_list() TO authenticated;

-- The switch that lets safe changes ship with no tap. Off, every change waits for
-- the owner's Ship tap as before.
CREATE OR REPLACE FUNCTION public.factory_set_auto_ship(p_on boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'admin only' USING ERRCODE = '42501'; END IF;
  IF p_on IS NULL THEN RAISE EXCEPTION 'auto ship must be true or false'; END IF;
  UPDATE factory_state SET auto_ship = p_on WHERE id = 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'factory_state row 1 is missing'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.factory_set_auto_ship(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.factory_set_auto_ship(boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';
