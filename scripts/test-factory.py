#!/usr/bin/env python3
"""Tests for scripts/factory/factory_lib.py: the factory's pure helpers.
Run: npm run test:scripts   (or: python3 scripts/test-factory.py)"""
import os, sys, unittest
from datetime import datetime, timedelta, timezone
from unittest import mock
from zoneinfo import ZoneInfo
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "factory"))
import factory_lib as fl

PT = ZoneInfo("America/Los_Angeles")
NOW = datetime(2026, 12, 18, 10, 0, tzinfo=PT)          # 10:00 Pacific


def run(role, when):
    return {"role": role, "started_at": when.isoformat()}


class AgentEnv(unittest.TestCase):
    def test_exactly_three_keys(self):
        env = fl.agent_env("/Users/x", "tok")
        self.assertEqual(env, {"HOME": "/Users/x",
                               "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
                               "CLAUDE_CODE_OAUTH_TOKEN": "tok"})
    def test_never_passes_an_api_key_from_the_environment(self):
        with mock.patch.dict(os.environ, {"ANTHROPIC_API_KEY": "sk-ant-secret"}):
            env = fl.agent_env("/Users/x", "tok")
        self.assertNotIn("ANTHROPIC_API_KEY", env)
        self.assertEqual(set(env), {"HOME", "PATH", "CLAUDE_CODE_OAUTH_TOKEN"})


class Budget(unittest.TestCase):
    def test_no_cap_by_default(self):
        runs = [run("builder", NOW - timedelta(minutes=i)) for i in range(40)]
        self.assertEqual(fl.budget_ok(runs, NOW), (True, ""))
        self.assertEqual(fl.budget_ok(runs, NOW, max_builds=None), (True, ""))
    def test_cap_reached(self):
        runs = [run("builder", NOW - timedelta(hours=i)) for i in range(3)]
        ok, reason = fl.budget_ok(runs, NOW, max_builds=3)
        self.assertFalse(ok)
        self.assertIn("3", reason)
    def test_only_builders_count(self):
        runs = [run("builder", NOW - timedelta(hours=1)), run("builder", NOW - timedelta(hours=2))]
        runs += [run("planner", NOW - timedelta(minutes=i)) for i in range(10)]
        runs += [run("reviewer", NOW - timedelta(minutes=i)) for i in range(10)]
        self.assertEqual(fl.budget_ok(runs, NOW, max_builds=3), (True, ""))
    def test_yesterday_pacific_is_not_counted(self):
        late = datetime(2026, 12, 17, 23, 59, tzinfo=PT)
        runs = [run("builder", NOW - timedelta(hours=1)), run("builder", NOW - timedelta(hours=2)),
                run("builder", late)]
        self.assertEqual(fl.budget_ok(runs, NOW, max_builds=3), (True, ""))
    def test_utc_timestamps_use_the_pacific_day(self):
        # 2026-12-18 07:59 UTC is 23:59 Pacific on the 17th: yesterday.
        runs = [{"role": "builder", "started_at": "2026-12-18T07:59:00Z"},
                {"role": "builder", "started_at": "2026-12-18T08:01:00+00:00"}]
        self.assertEqual(fl.budget_ok(runs, NOW, max_builds=2), (True, ""))
        self.assertFalse(fl.budget_ok(runs, NOW, max_builds=1)[0])
    def test_postgres_short_fractions_parse(self):
        # Postgres drops trailing zeros: 4 or 5 fraction digits must still parse on Python 3.9.
        runs = [{"role": "builder", "started_at": "2026-12-18T08:01:00.1234+00:00"},
                {"role": "builder", "started_at": "2026-12-18T09:15:30.12345Z"},
                {"role": "builder", "started_at": "2026-12-18T07:59:00.1234+00:00"}]    # yesterday Pacific
        self.assertEqual(fl.budget_ok(runs, NOW, max_builds=3), (True, ""))
        self.assertFalse(fl.budget_ok(runs, NOW, max_builds=2)[0])


class ParseResult(unittest.TestCase):
    SAMPLE = ('{"is_error": false, "result": "OK", "subtype": "success", "duration_ms": 708, '
              '"total_cost_usd": 0.2412686, "num_turns": 1}')
    def test_real_sample(self):
        self.assertEqual(fl.parse_agent_result(self.SAMPLE),
                         {"ok": True, "cost_usd": 0.2412686, "limit_hit": False, "text": "OK"})
    def test_missing_cost_is_zero(self):
        out = fl.parse_agent_result('{"is_error": false, "result": "done"}')
        self.assertEqual(out["cost_usd"], 0.0)
        self.assertTrue(out["ok"])
    def test_error_is_not_ok(self):
        out = fl.parse_agent_result('{"is_error": true, "result": "something broke", "total_cost_usd": 0.1}')
        self.assertFalse(out["ok"]); self.assertFalse(out["limit_hit"])
        self.assertEqual(out["cost_usd"], 0.1)
    def test_garbage(self):
        for s in ("", "not json at all", "Traceback (most recent call last):", "[1, 2]"):
            out = fl.parse_agent_result(s)
            self.assertFalse(out["ok"]); self.assertFalse(out["limit_hit"])
            self.assertEqual(out["cost_usd"], 0.0)
    def test_usage_limit_refusal(self):
        out = fl.parse_agent_result('{"is_error": true, "result": "Claude AI usage limit reached|1766102400"}')
        self.assertFalse(out["ok"]); self.assertTrue(out["limit_hit"])
    def test_limit_word_without_error_is_not_a_limit_hit(self):
        out = fl.parse_agent_result('{"is_error": false, "result": "Raised the rate limit to 200."}')
        self.assertTrue(out["ok"]); self.assertFalse(out["limit_hit"])


    # --output-format stream-json --verbose: one event per line, the result last
    STREAM = "\n".join([
        '{"type":"system","subtype":"init","session_id":"s1","tools":["Bash","Edit","Glob","Grep","Read","Write"],'
        '"mcp_servers":[],"permissionMode":"dontAsk","sandbox_enabled":true}',
        '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"working"}]},"session_id":"s1"}',
        '{"type":"result","subtype":"success","is_error":false,"result":"Built it.","total_cost_usd":1.8934738,'
        '"num_turns":42,"session_id":"s1"}',
    ]) + "\n"
    def test_stream_takes_the_result_line(self):
        self.assertEqual(fl.parse_agent_result(self.STREAM),
                         {"ok": True, "cost_usd": 1.8934738, "limit_hit": False, "text": "Built it."})
    def test_stream_takes_the_last_result_line(self):
        two = self.STREAM + '{"type":"result","subtype":"success","is_error":true,"result":"broke later","total_cost_usd":2.5}\n'
        out = fl.parse_agent_result(two)
        self.assertFalse(out["ok"]); self.assertEqual(out["cost_usd"], 2.5); self.assertEqual(out["text"], "broke later")
    def test_stream_with_no_result_line_is_not_ok(self):
        cut = "\n".join(self.STREAM.splitlines()[:2]) + "\n"
        out = fl.parse_agent_result(cut)
        self.assertFalse(out["ok"]); self.assertEqual(out["cost_usd"], 0.0); self.assertFalse(out["limit_hit"])
    def test_stream_with_a_broken_line_still_finds_the_result(self):
        out = fl.parse_agent_result("not json\n" + self.STREAM)
        self.assertTrue(out["ok"]); self.assertEqual(out["cost_usd"], 1.8934738)
    def test_max_turns_is_not_ok(self):
        out = fl.parse_agent_result('{"type":"result","subtype":"error_max_turns","is_error":false,"result":"","total_cost_usd":3.0}')
        self.assertFalse(out["ok"]); self.assertFalse(out["limit_hit"]); self.assertEqual(out["cost_usd"], 3.0)
    def test_non_numeric_cost_is_zero(self):
        for bad in ('"n/a"', '{"usd": 1}', '[1]'):
            out = fl.parse_agent_result('{"is_error": false, "subtype": "success", "result": "ok", "total_cost_usd": %s}' % bad)
            self.assertTrue(out["ok"]); self.assertEqual(out["cost_usd"], 0.0)


class Backoff(unittest.TestCase):
    def test_first_hit_waits_30_minutes(self):
        self.assertEqual(fl.backoff_until(1, NOW), NOW + timedelta(minutes=30))
    def test_second_hit_waits_60_minutes(self):
        self.assertEqual(fl.backoff_until(2, NOW), NOW + timedelta(minutes=60))
    def test_third_hit_waits_for_pacific_midnight(self):
        midnight = datetime(2026, 12, 19, 0, 0, tzinfo=PT)
        self.assertEqual(fl.backoff_until(3, NOW), midnight)
        self.assertEqual(fl.backoff_until(5, NOW), midnight)
    def test_midnight_from_a_utc_now(self):
        now_utc = datetime(2026, 12, 18, 7, 30, tzinfo=timezone.utc)     # 23:30 Pacific on the 17th
        self.assertEqual(fl.backoff_until(3, now_utc), datetime(2026, 12, 18, 0, 0, tzinfo=PT))


def iso(t):
    """PostgREST form: UTC with +00:00."""
    return t.astimezone(timezone.utc).isoformat()


def item(id, status, age_min=60, started_min=None, attempts=0):
    """An item created age_min minutes ago; its step started started_min minutes ago (None = not set)."""
    return {"id": id, "created_at": iso(NOW - timedelta(minutes=age_min)), "source": "owner",
            "text": "an idea", "status": status, "lane": None, "plan": None, "attempts": attempts,
            "step_started_at": None if started_min is None else iso(NOW - timedelta(minutes=started_min)),
            "last_error": None, "updated_at": iso(NOW)}


STATE = {"paused": False, "max_builds": None, "backoff_until": None}


def decide(items, state=None, runs=(), now=NOW, can=None):
    return fl.next_action(items, dict(STATE, **(state or {})), list(runs), now, can)


class NextAction(unittest.TestCase):
    # One of everything, nothing stale: the order below decides what wins.
    def busy(self):
        return [item("idea1", "idea"), item("q1", "queued"), item("rev1", "reviewing"),
                item("ship1", "shipping", started_min=5), item("build1", "building", started_min=10)]

    # paused -> idle
    def test_paused_is_idle(self):
        out = decide(self.busy() + [item("stale", "building", started_min=500)], {"paused": True})
        self.assertEqual(out["do"], "idle"); self.assertIn("paused", out["why"])

    # backoff not over -> idle
    def test_backoff_not_over_is_idle(self):
        later = iso(NOW + timedelta(minutes=10))
        out = decide(self.busy(), {"backoff_until": later})
        self.assertEqual(out["do"], "idle"); self.assertIn(later, out["why"])
    def test_backoff_over_goes_on(self):
        out = decide(self.busy(), {"backoff_until": iso(NOW - timedelta(minutes=1))})
        self.assertNotEqual(out["do"], "idle")
    def test_backoff_with_a_short_fraction_parses(self):
        out = decide(self.busy(), {"backoff_until": "2026-12-18T18:30:00.1234+00:00"})   # 10:30 Pacific
        self.assertEqual(out["do"], "idle")

    # a stale in-step item -> recover (before everything else)
    def test_stale_item_is_recovered_first(self):
        out = decide(self.busy() + [item("stale", "building", started_min=91)])
        self.assertEqual(out, {"do": "recover", "item": "stale"})
    def test_each_role_timeout(self):
        for status, minutes in (("planning", 15), ("building", 90), ("reviewing", 20), ("shipping", 30)):
            with self.subTest(status=status):
                self.assertEqual(decide([item("x", status, started_min=minutes + 1)]),
                                 {"do": "recover", "item": "x"})
                self.assertNotEqual(decide([item("x", status, started_min=minutes - 1)])["do"], "recover")
    def test_timeouts_are_one_named_constant(self):
        self.assertEqual(fl.ROLE_TIMEOUT_MIN,
                         {"planning": 15, "building": 90, "reviewing": 20, "shipping": 30})
    def test_in_step_without_a_start_time_is_stale(self):
        for status in ("planning", "building", "shipping"):
            with self.subTest(status=status):
                self.assertEqual(decide([item("x", status)]), {"do": "recover", "item": "x"})
    def test_oldest_stale_item_is_recovered(self):
        items = [item("young", "planning", age_min=30, started_min=20),
                 item("old", "building", age_min=300, started_min=200),
                 item("mid", "shipping", age_min=100, started_min=40)]
        self.assertEqual(decide(items), {"do": "recover", "item": "old"})

    # oldest shipping -> ship
    def test_shipping_is_shipped_before_review(self):
        items = [item("rev1", "reviewing", age_min=500), item("q1", "queued", age_min=500),
                 item("ship_new", "shipping", age_min=10, started_min=2),
                 item("ship_old", "shipping", age_min=90, started_min=3)]
        self.assertEqual(decide(items), {"do": "ship", "item": "ship_old"})

    # oldest reviewing not started -> review
    def test_waiting_review_is_reviewed_before_build(self):
        items = [item("q1", "queued", age_min=500), item("idea1", "idea", age_min=500),
                 item("rev_new", "reviewing", age_min=10), item("rev_old", "reviewing", age_min=80)]
        self.assertEqual(decide(items), {"do": "review", "item": "rev_old"})
    def test_review_already_running_is_not_started_again(self):
        items = [item("rev1", "reviewing", started_min=5), item("q1", "queued")]
        self.assertEqual(decide(items), {"do": "build", "item": "q1"})

    # oldest queued (if budget_ok) -> build
    def test_queued_is_built_before_planning(self):
        items = [item("idea1", "idea", age_min=500),
                 item("q_new", "queued", age_min=10), item("q_old", "queued", age_min=70)]
        self.assertEqual(decide(items), {"do": "build", "item": "q_old"})
    def test_build_limit_reached_plans_instead(self):
        runs = [run("builder", NOW - timedelta(hours=1))]
        items = [item("q1", "queued"), item("idea1", "idea")]
        self.assertEqual(decide(items, {"max_builds": 1}, runs), {"do": "plan", "item": "idea1"})
    def test_build_limit_reached_with_nothing_else_says_why(self):
        runs = [run("builder", NOW - timedelta(hours=1))]
        out = decide([item("q1", "queued")], {"max_builds": 1}, runs)
        self.assertEqual(out["do"], "idle"); self.assertIn("limit of 1", out["why"])
    def test_build_under_the_limit_builds(self):
        runs = [run("builder", NOW - timedelta(hours=1))]
        self.assertEqual(decide([item("q1", "queued")], {"max_builds": 2}, runs), {"do": "build", "item": "q1"})

    # oldest idea -> plan
    def test_oldest_idea_is_planned(self):
        items = [item("new", "idea", age_min=5), item("old", "idea", age_min=500), item("mid", "idea", age_min=50)]
        self.assertEqual(decide(items), {"do": "plan", "item": "old"})

    # nothing -> idle
    def test_nothing_to_do(self):
        items = [item(s, s) for s in ("planned", "ready", "live", "stuck", "dropped")]
        items.append(item("plan1", "planning", started_min=3))
        out = decide(items)
        self.assertEqual(out["do"], "idle"); self.assertIn("nothing to do", out["why"])
        self.assertEqual(decide([])["do"], "idle")

    def test_oldest_compares_times_not_strings(self):
        # 09:00 at -08:00 is 17:00 UTC: younger than 16:30 UTC, though it sorts first as text.
        a = dict(item("a", "idea"), created_at="2026-12-18T09:00:00-08:00")
        b = dict(item("b", "idea"), created_at="2026-12-18T16:30:00.12+00:00")
        self.assertEqual(decide([a, b]), {"do": "plan", "item": "b"})

    # can: what the caller may start right now
    def test_can_skips_to_the_next_rule(self):
        items = [item("q1", "queued", age_min=500), item("idea1", "idea", age_min=10)]
        self.assertEqual(decide(items, can={"recover", "plan"}), {"do": "plan", "item": "idea1"})
    def test_can_still_recovers(self):
        items = [item("q1", "queued"), item("idea1", "idea"), item("stale", "building", started_min=100)]
        self.assertEqual(decide(items, can=frozenset({"recover", "plan"})), {"do": "recover", "item": "stale"})
    def test_can_without_recover_leaves_a_stale_item(self):
        items = [item("stale", "building", started_min=100), item("rev1", "reviewing")]
        self.assertEqual(decide(items, can={"review"}), {"do": "review", "item": "rev1"})
    def test_a_stale_shipping_item_is_never_shipped(self):
        out = decide([item("stale", "shipping", started_min=45)], can={"ship"})
        self.assertEqual(out["do"], "idle")
        out = decide([item("stale", "shipping")], can={"ship", "plan"})       # no start time: stale too
        self.assertEqual(out["do"], "idle")
    def test_can_empty_is_idle(self):
        out = decide(self.busy() + [item("stale", "building", started_min=100)], can=set())
        self.assertEqual(out["do"], "idle")
    def test_can_none_means_all(self):
        self.assertEqual(decide(self.busy(), can=None), {"do": "ship", "item": "ship1"})


class RecoverStatus(unittest.TestCase):
    def test_first_time_goes_back_one_step(self):
        for status, back in (("planning", "idea"), ("building", "queued"),
                             ("reviewing", "queued"), ("shipping", "ready")):
            with self.subTest(status=status):
                self.assertEqual(fl.recover_status(item("x", status, attempts=0)), (back, 1))
    def test_attempts_none_counts_as_zero(self):
        self.assertEqual(fl.recover_status(dict(item("x", "building"), attempts=None)), ("queued", 1))
    def test_stale_building_with_one_attempt_is_stuck(self):
        self.assertEqual(fl.recover_status(item("x", "building", started_min=100, attempts=1)), ("stuck", 1))
    def test_more_attempts_stay_stuck(self):
        self.assertEqual(fl.recover_status(item("x", "shipping", attempts=3)), ("stuck", 3))
    def test_other_status_is_an_error(self):
        for status in ("idea", "queued", "stuck", "live"):
            with self.subTest(status=status), self.assertRaises(ValueError):
                fl.recover_status(item("x", status))


def good_plan(**over):
    p = {"summary": "Show the wear count on the watch card.", "steps": ["Add the count", "Test it"],
         "lane": "auto", "member_visible": True, "needs_sql": False, "needs_function_deploy": False,
         "touches_native": False, "files_expected": ["index.html"], "questions": [],
         "tests": ["unit test for the count"]}
    p.update(over)
    return p


class AfterPlan(unittest.TestCase):
    def test_auto_with_sql_needs_approval(self):
        self.assertEqual(fl.after_plan(good_plan(needs_sql=True)), ("planned", "approval"))
    def test_each_risk_forces_approval(self):
        for over in ({"needs_sql": True}, {"needs_function_deploy": True}, {"touches_native": True},
                     {"questions": ["Which screen?"]}):
            with self.subTest(over=over):
                self.assertEqual(fl.after_plan(good_plan(**over)), ("planned", "approval"))
    def test_clean_auto_stays_auto(self):
        self.assertEqual(fl.after_plan(good_plan()), ("planned", "auto"))
    def test_approval_stays_approval(self):
        self.assertEqual(fl.after_plan(good_plan(lane="approval")), ("planned", "approval"))
    def test_never_is_dropped(self):
        self.assertEqual(fl.after_plan(good_plan(lane="never")), ("dropped", "never"))
        self.assertEqual(fl.after_plan(good_plan(lane="never", needs_sql=True)), ("dropped", "never"))
    def test_unknown_lane_is_approval(self):
        for lane in ("fast", None, ""):
            with self.subTest(lane=lane):
                self.assertEqual(fl.after_plan(good_plan(lane=lane)), ("planned", "approval"))


class ValidatePlan(unittest.TestCase):
    def test_good_plan_has_no_problems(self):
        self.assertEqual(fl.validate_plan(good_plan()), [])
        self.assertEqual(fl.validate_plan(good_plan(steps=["s"] * 12, summary="x" * 400)), [])
    def test_missing_key(self):
        for key in good_plan():
            with self.subTest(key=key):
                p = good_plan(); del p[key]
                problems = fl.validate_plan(p)
                self.assertEqual(len(problems), 1); self.assertIn(key, problems[0])
    def test_thirteen_steps(self):
        problems = fl.validate_plan(good_plan(steps=["s"] * 13))
        self.assertEqual(len(problems), 1); self.assertIn("steps", problems[0])
    def test_no_steps(self):
        self.assertEqual(len(fl.validate_plan(good_plan(steps=[]))), 1)
    def test_steps_must_be_non_empty_strings(self):
        for steps in ("do it", ["ok", ""], ["ok", 3], ["ok", "   "]):
            with self.subTest(steps=steps):
                problems = fl.validate_plan(good_plan(steps=steps))
                self.assertEqual(len(problems), 1); self.assertIn("steps", problems[0])
    def test_not_a_dict(self):
        for obj in (None, [], "plan", 3):
            with self.subTest(obj=obj):
                self.assertEqual(len(fl.validate_plan(obj)), 1)
    def test_summary(self):
        for summary in ("x" * 401, "", "  ", None, ["a"]):
            with self.subTest(summary=summary):
                problems = fl.validate_plan(good_plan(summary=summary))
                self.assertEqual(len(problems), 1); self.assertIn("summary", problems[0])
    def test_lane(self):
        for lane in ("sometimes", None, "AUTO"):
            with self.subTest(lane=lane):
                problems = fl.validate_plan(good_plan(lane=lane))
                self.assertEqual(len(problems), 1); self.assertIn("lane", problems[0])
    def test_flags_must_be_real_bools(self):
        for key in ("member_visible", "needs_sql", "needs_function_deploy", "touches_native"):
            for bad in (1, 0, "true", None):
                with self.subTest(key=key, bad=bad):
                    problems = fl.validate_plan(good_plan(**{key: bad}))
                    self.assertEqual(len(problems), 1); self.assertIn(key, problems[0])
    def test_lists_must_be_lists(self):
        for key in ("files_expected", "questions", "tests"):
            for bad in ("index.html", None, {"a": 1}):
                with self.subTest(key=key, bad=bad):
                    problems = fl.validate_plan(good_plan(**{key: bad}))
                    self.assertEqual(len(problems), 1); self.assertIn(key, problems[0])
    def test_several_problems_are_all_listed(self):
        p = good_plan(steps=[], lane="x"); del p["tests"]
        self.assertEqual(len(fl.validate_plan(p)), 3)


if __name__ == "__main__":
    unittest.main(verbosity=1)
