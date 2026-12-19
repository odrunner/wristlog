-- AI factory queue.
--
-- The factory turns ideas into shipped changes. These three tables are its queue:
--   factory_items  one row per idea, from the moment it is written down to live
--                  (or dropped); the plan, the review and the branch ride on it
--   factory_runs   one row per agent run (planner, builder, reviewer): when it ran,
--                  what it cost, whether it worked or hit a usage limit
--   factory_state  a single row: the pause switch, the daily build cap and the
--                  runner's heartbeat
-- The runner on the Mac Mini reads and writes the tables with the service-role key.
-- The Admin tab never touches the tables: it goes only through the four RPCs below,
-- and each of them is for the admin alone.

CREATE TABLE IF NOT EXISTS public.factory_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  source          text CHECK (source IN ('owner', 'scout', 'chore')),
  "text"          text NOT NULL CHECK (char_length("text") <= 2000),
  status          text NOT NULL DEFAULT 'idea' CHECK (status IN (
                    'idea', 'planning', 'planned', 'queued', 'building', 'reviewing',
                    'ready', 'shipping', 'live', 'stuck', 'dropped')),
  lane            text CHECK (lane IN ('auto', 'approval', 'never')),
  plan            jsonb,
  review          jsonb,
  owner_note      text,
  branch          text,
  pr_url          text,
  commit_sha      text,
  attempts        int DEFAULT 0,
  step_started_at timestamptz,
  last_error      text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.factory_runs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id     uuid REFERENCES public.factory_items (id),
  role        text CHECK (role IN ('planner', 'builder', 'reviewer')),
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  cost_usd    numeric,
  ok          boolean,
  limit_hit   boolean
);

CREATE TABLE IF NOT EXISTS public.factory_state (
  id            int PRIMARY KEY CHECK (id = 1),
  paused        boolean DEFAULT false,
  max_builds    int,  -- NULL = no cap
  heartbeat_at  timestamptz,
  auth_ok       boolean,
  backoff_until timestamptz,
  note          text
);
INSERT INTO public.factory_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- RLS on with no policies: only the runner (service_role) and the RPCs reach the rows.
ALTER TABLE public.factory_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.factory_runs  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.factory_state ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.factory_items FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.factory_runs  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.factory_state FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.factory_items TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.factory_runs  TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.factory_state TO service_role;
-- The identity sequence picks up the schema's sequence defaults (anon and
-- authenticated included). An identity column needs no sequence right to insert,
-- so nobody but its owner and service_role keeps one.
REVOKE ALL ON SEQUENCE public.factory_runs_id_seq FROM PUBLIC, anon, authenticated;

-- Write an idea down. Returns its id.
CREATE OR REPLACE FUNCTION public.factory_submit(p_text text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_text text;
  v_id   uuid;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'admin only' USING ERRCODE = '42501'; END IF;
  -- Trim every kind of space at both ends, the non-ASCII ones (no-break space,
  -- ideographic space, zero-width space, byte-order mark) included.
  v_text := regexp_replace(coalesce(p_text, ''),
    '^[[:space:]\u0085\u00a0\u1680\u180e\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]+|[[:space:]\u0085\u00a0\u1680\u180e\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]+$',
    '', 'g');
  IF v_text = '' THEN RAISE EXCEPTION 'the idea is empty'; END IF;
  IF char_length(v_text) > 2000 THEN RAISE EXCEPTION 'the idea is longer than 2000 characters'; END IF;
  INSERT INTO factory_items (source, "text", status)
  VALUES ('owner', v_text, 'idea')
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.factory_submit(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.factory_submit(text) TO authenticated;

-- Everything the Admin tab shows: the state row, the newest 100 items, and how many
-- builds have started today (Pacific time) against the cap.
CREATE OR REPLACE FUNCTION public.factory_list()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_state  jsonb;
  v_max    int;
  v_items  jsonb;
  v_builds int;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'admin only' USING ERRCODE = '42501'; END IF;

  SELECT jsonb_build_object(
           'paused', s.paused,
           'max_builds', s.max_builds,
           'heartbeat_at', s.heartbeat_at,
           'auth_ok', s.auth_ok,
           'backoff_until', s.backoff_until,
           'note', s.note),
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

  RETURN jsonb_build_object(
    'state', v_state,
    'items', v_items,
    'today', jsonb_build_object('builds', v_builds, 'max_builds', v_max));
END;
$$;
REVOKE ALL ON FUNCTION public.factory_list() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.factory_list() TO authenticated;

-- The owner's decision on an item. Allowed moves:
--   approve  planned -> queued
--   change   planned -> idea (the note is kept for the planner, the plan is cleared)
--   drop     anything not live -> dropped
--   ship     ready -> shipping
--   undo     live -> shipping, with plan.undo = true
-- Anything else raises.
CREATE OR REPLACE FUNCTION public.factory_decide(p_id uuid, p_decision text, p_note text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_status text;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'admin only' USING ERRCODE = '42501'; END IF;

  SELECT status INTO v_status FROM factory_items WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'no factory item %', p_id; END IF;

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

-- The pause switch. A paused factory starts no new runs.
CREATE OR REPLACE FUNCTION public.factory_set_paused(p_paused boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'admin only' USING ERRCODE = '42501'; END IF;
  IF p_paused IS NULL THEN RAISE EXCEPTION 'paused must be true or false'; END IF;
  UPDATE factory_state SET paused = p_paused WHERE id = 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'factory_state row 1 is missing'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.factory_set_paused(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.factory_set_paused(boolean) TO authenticated;

NOTIFY pgrst, 'reload schema';
