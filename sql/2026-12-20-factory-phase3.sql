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
-- grants of the Phase 1 file, sql/2026-12-19-factory.sql (service_role: SELECT, INSERT, UPDATE on both tables)
-- already cover new columns, so this file adds no table grant.
-- The Admin tab reaches them only through the RPCs below, each for the admin alone:
-- factory_list() is re-created to show the switch and this week's count,
-- factory_set_auto_ship() is the switch, and factory_decide() is re-created so an
-- item that may already be on main cannot be dropped.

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
     WHERE i.ship->'auto' = 'true'::jsonb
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

-- The owner's decision on an item, re-created for one new rule: an item whose change
-- may already be on main cannot be dropped. Dropping it there would leave the change
-- live with nothing watching it and no Undo. "May be on main" = the item is shipping
-- and its ship record is past the `start` and `checks` stages, or carries the
-- `pushing` mark the runner writes just before it pushes, or an undo is under way.
-- Every other move is as in sql/2026-12-19-factory.sql.
CREATE OR REPLACE FUNCTION public.factory_decide(p_id uuid, p_decision text, p_note text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_status text;
  v_ship   jsonb;
  v_plan   jsonb;
  v_stage  text;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'admin only' USING ERRCODE = '42501'; END IF;

  SELECT status, ship, plan INTO v_status, v_ship, v_plan
    FROM factory_items WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'no factory item %', p_id; END IF;

  IF p_decision = 'drop' AND v_status = 'shipping' THEN
    v_stage := CASE WHEN jsonb_typeof(v_ship) = 'object' THEN v_ship->>'stage' END;
    IF (jsonb_typeof(v_ship) = 'object'
          AND (v_ship ? 'pushing' OR v_ship ? 'undo'
               OR (v_stage IS NOT NULL AND v_stage NOT IN ('start', 'checks'))))
       OR (jsonb_typeof(v_plan) = 'object' AND v_plan->'undo' = 'true'::jsonb) THEN
      RAISE EXCEPTION 'cannot drop an item that is going live or being undone';
    END IF;
  END IF;

  IF p_decision = 'approve' AND v_status = 'planned' THEN
    UPDATE factory_items SET status = 'queued', updated_at = now() WHERE id = p_id;
  ELSIF p_decision = 'change' AND v_status = 'planned' THEN
    UPDATE factory_items
       SET status = 'idea', owner_note = p_note, plan = NULL, updated_at = now()
     WHERE id = p_id;
  ELSIF p_decision = 'drop' AND v_status <> 'live' THEN
    UPDATE factory_items SET status = 'dropped', updated_at = now() WHERE id = p_id;
  ELSIF p_decision = 'ship' AND v_status = 'ready' THEN
    UPDATE factory_items SET status = 'shipping', updated_at = now() WHERE id = p_id;
  ELSIF p_decision = 'undo' AND v_status = 'live' THEN
    UPDATE factory_items
       SET status = 'shipping',
           -- A plan that is missing or not a JSON object starts over as {}.
           plan = jsonb_set(CASE WHEN jsonb_typeof(plan) = 'object' THEN plan ELSE '{}'::jsonb END,
                            '{undo}', 'true'::jsonb),
           updated_at = now()
     WHERE id = p_id;
  ELSE
    RAISE EXCEPTION 'cannot % an item that is %', p_decision, v_status;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.factory_decide(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.factory_decide(uuid, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
