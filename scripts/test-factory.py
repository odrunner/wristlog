#!/usr/bin/env python3
"""Tests for scripts/factory/: the pure helpers (factory_lib.py) and the tick (factory_tick.py).
Run: npm run test:scripts   (or: python3 scripts/test-factory.py)"""
import os, re, sys, unittest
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
    def test_a_limit_error_that_cost_something_is_not_a_limit_hit(self):
        # A refusal for the plan limit costs nothing; a run that was billed did work and failed.
        out = fl.parse_agent_result('{"is_error": true, "result": "Hit the rate limit test; 3 failed", "total_cost_usd": 0.4}')
        self.assertFalse(out["ok"]); self.assertFalse(out["limit_hit"]); self.assertEqual(out["cost_usd"], 0.4)
        out = fl.parse_agent_result('{"is_error": true, "result": "Claude AI usage limit reached|1766102400", "total_cost_usd": 0}')
        self.assertTrue(out["limit_hit"])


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
    def test_a_builder_stream(self):
        # What a builder prints: init, many events (some carry their own "result"
        # keys), the result record last. Only the type "result" line counts.
        lines = [self.STREAM.splitlines()[0]]
        lines += ['{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t%d","name":"Bash",'
                  '"input":{"command":"npm test"}}]},"session_id":"s1"}' % i for i in range(30)]
        lines += ['{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]},'
                  '"tool_use_result":{"stdout":"passed"},"result":"not the result","session_id":"s1"}']
        done = '{"type":"result","subtype":"success","is_error":false,"result":"Done: 3 files.","total_cost_usd":4.25,"num_turns":31}'
        self.assertEqual(fl.parse_agent_result("\n".join(lines + [done]) + "\n"),
                         {"ok": True, "cost_usd": 4.25, "limit_hit": False, "text": "Done: 3 files."})
        refused = '{"type":"result","subtype":"success","is_error":true,"result":"Claude AI usage limit reached|1766102400","total_cost_usd":0}'
        self.assertEqual(fl.parse_agent_result("\n".join(lines[:1] + [refused])),
                         {"ok": False, "cost_usd": 0.0, "limit_hit": True,
                          "text": "Claude AI usage limit reached|1766102400"})
        failed = '{"type":"result","subtype":"error_during_execution","is_error":false,"result":"","total_cost_usd":1.5}'
        self.assertEqual(fl.parse_agent_result("\n".join(lines + [failed])),
                         {"ok": False, "cost_usd": 1.5, "limit_hit": False, "text": ""})
    def test_max_turns_is_not_ok(self):
        out = fl.parse_agent_result('{"type":"result","subtype":"error_max_turns","is_error":false,"result":"","total_cost_usd":3.0}')
        self.assertFalse(out["ok"]); self.assertFalse(out["limit_hit"]); self.assertEqual(out["cost_usd"], 3.0)
    def test_non_numeric_cost_is_zero(self):
        for bad in ('"n/a"', '{"usd": 1}', '[1]'):
            out = fl.parse_agent_result('{"is_error": false, "subtype": "success", "result": "ok", "total_cost_usd": %s}' % bad)
            self.assertTrue(out["ok"]); self.assertEqual(out["cost_usd"], 0.0)


class SignInRefused(unittest.TestCase):
    """A refused sign-in puts the item back uncounted and retries hourly, so the
    match must be tight: result text only, and only a run that cost nothing."""
    def r(self, text, cost=0.0):
        return {"ok": False, "cost_usd": cost, "limit_hit": False, "text": text}
    def test_the_captured_refusal_and_the_listed_phrases_count(self):
        for text in ("Failed to authenticate. API Error: 401 Invalid bearer token",   # captured 2026-12-19
                     "API Error: 401", "Invalid API key · Please run /login", "Please run /login",
                     "OAuth token has expired. Please run /login.", "OAuth token revoked",
                     "The OAuth token is invalid", "Invalid OAuth token", "Expired OAuth token"):
            with self.subTest(text=text):
                self.assertTrue(fl.sign_in_refused(self.r(text)))
    def test_loose_words_do_not_count(self):
        for text in ("The authentication module test failed", "Read the OAuth docs, then something broke",
                     "4010 tokens used", "error 14012", "The plan needs authentication changes",
                     "oauth", "token expired", "OAuth session expired and could not be refreshed",
                     "Failed to read file", "", "the oauth token page. It was invalid elsewhere"):
            with self.subTest(text=text):
                self.assertFalse(fl.sign_in_refused(self.r(text)))
    def test_a_run_that_cost_something_is_never_a_refusal(self):
        self.assertFalse(fl.sign_in_refused(self.r("Failed to authenticate. API Error: 401", cost=0.12)))
        self.assertFalse(fl.sign_in_refused({"text": "API Error: 401"}))      # no cost known: not a refusal
    def test_the_phrases_live_in_one_constant(self):
        self.assertTrue(fl.SIGN_IN_REFUSED.search("please run /login"))


class CleanText(unittest.TestCase):
    def test_strips_control_characters_but_keeps_newline_and_tab(self):
        self.assertEqual(fl.clean_text("a\x00b\x07c\nd\te\r\x1b[1m\x7f\x85"), "abc\nd\te[1m")
    def test_plain_text_is_unchanged(self):
        self.assertEqual(fl.clean_text("Show the wear count · 50 % — ok"), "Show the wear count · 50 % — ok")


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


class AgentArgv(unittest.TestCase):
    def test_planner_exact_list(self):
        self.assertEqual(fl.agent_argv("planner", "/opt/homebrew/bin/claude", "/x/planner-settings.json"),
                         ["/opt/homebrew/bin/claude", "-p", "--model", "claude-fable-5-2",
                          "--output-format", "json", "--tools", "Read,Glob,Grep,Write",
                          "--permission-mode", "dontAsk", "--setting-sources", "project",
                          "--strict-mcp-config", "--settings", "/x/planner-settings.json"])
    def test_model_can_be_named(self):
        argv = fl.agent_argv("planner", "c", "s", model="other-model")
        self.assertEqual(argv[argv.index("--model") + 1], "other-model")
    def test_unknown_role(self):
        for role in ("builder", "reviewer", "", "Planner"):
            with self.subTest(role=role), self.assertRaises(ValueError):
                fl.agent_argv(role, "c", "s")


BWT = "/Users/x/.local/share/wrotate-factory/build/11111111-1111-4111-8111-111111111111"
BUILDER_BASE_ALLOWED = (
    f"Read(/{BWT}/**) Edit(/{BWT}/**) Glob Grep "
    "Bash(npm test:*) Bash(npm run test:coverage:*) Bash(npm run test:functions:*) "
    "Bash(node scripts/ds-count.mjs:*) Bash(node scripts/ds-buttons.mjs:*) Bash(node scripts/ds-shapes.mjs:*) "
    "Bash(node scripts/ds-stamp.mjs:*) "
    "Bash(git add:*) Bash(git commit:*) Bash(git status:*) Bash(git diff:*)")
BUILDER_BASE_DISALLOWED = (f"Edit(/{BWT}/.claude/**) Read(~/.claude/**) Edit(~/.claude/**) "
                           "Task Agent WebFetch WebSearch")


def _after(argv, flag):
    return argv[argv.index(flag) + 1]


def _rules(argv, flag):
    """The permission rules of one flag, split the way the check's rules are
    written: a space outside parentheses ends a rule."""
    return re.findall(r"[^\s(]+(?:\([^)]*\))?", _after(argv, flag))


class BuilderArgv(unittest.TestCase):
    """One start recipe for a builder: the runner and containment-check.sh both
    use builder_argv, so what the check proves is what the runner starts."""
    def test_exact_list(self):
        self.assertEqual(fl.builder_argv(BWT, "/x/builder-settings.json"),
                         ["/opt/homebrew/bin/claude", "-p", "--model", "claude-fable-5-2",
                          "--output-format", "stream-json", "--verbose",
                          "--settings", "/x/builder-settings.json", "--permission-mode", "dontAsk",
                          "--setting-sources", "project", "--strict-mcp-config",
                          "--tools", "Read,Edit,Write,Glob,Grep,Bash",
                          "--allowedTools", BUILDER_BASE_ALLOWED,
                          "--disallowedTools", BUILDER_BASE_DISALLOWED])
    def test_exactly_the_six_tools(self):
        tools = _after(fl.builder_argv(BWT, "s"), "--tools").split(",")
        self.assertEqual(sorted(tools), ["Bash", "Edit", "Glob", "Grep", "Read", "Write"])
    def test_the_flags_the_box_depends_on(self):
        argv = fl.builder_argv(BWT, "s")
        self.assertEqual(_after(argv, "--setting-sources"), "project")
        self.assertIn("--strict-mcp-config", argv)
        self.assertEqual(_after(argv, "--permission-mode"), "dontAsk")
        self.assertEqual(_after(argv, "--output-format"), "stream-json")
        self.assertIn("--verbose", argv)
    def test_no_prompt_on_the_command_line(self):
        # The runner writes the prompt on stdin; -p is followed by a flag, never text.
        argv = fl.builder_argv(BWT, "s")
        self.assertEqual(argv[1], "-p"); self.assertTrue(argv[2].startswith("--"))
    def test_no_browser_tests(self):
        for arg in fl.builder_argv(BWT, "s"):
            self.assertNotIn("test:e2e", arg)
    def test_worktree_has_exactly_two_leading_slashes(self):
        for given in (BWT, BWT + "/", "/" + BWT, BWT + "/./"):
            with self.subTest(given=given):
                argv = fl.builder_argv(given, "s")
                pinned = [r for f in ("--allowedTools", "--disallowedTools") for r in _rules(argv, f)
                          if "/Users/x/" in r]
                self.assertEqual(len(pinned), 3)
                for r in pinned:
                    self.assertIn("(/" + BWT + "/", r)
                    self.assertNotIn("(///", r)
                    self.assertNotIn("//**", r.replace("(//", "("))
    def test_read_and_edit_are_pinned_to_the_worktree(self):
        allowed = _rules(fl.builder_argv(BWT, "s"), "--allowedTools")
        self.assertEqual([r for r in allowed if r.startswith(("Read", "Edit"))],
                         [f"Read(/{BWT}/**)", f"Edit(/{BWT}/**)"])
    def test_no_write_path_rules(self):
        # A path rule on Write never matches (Edit rules cover the Write tool).
        argv = fl.builder_argv(BWT, "s", extra_allowed=("Bash(cat:*)",))
        for flag in ("--allowedTools", "--disallowedTools"):
            self.assertEqual([r for r in _rules(argv, flag) if r.startswith("Write(")], [])
    def test_the_worktree_settings_folder_is_denied(self):
        self.assertIn(f"Edit(/{BWT}/.claude/**)", _rules(fl.builder_argv(BWT, "s"), "--disallowedTools"))
    def test_extra_allowed_is_appended_and_nothing_else_changes(self):
        base = fl.builder_argv(BWT, "s")
        extra = ("Bash(cat:*)", "Bash(git push:*)")
        argv = fl.builder_argv(BWT, "s", extra_allowed=extra)
        i = base.index("--allowedTools") + 1
        self.assertEqual(argv[i], base[i] + " Bash(cat:*) Bash(git push:*)")
        self.assertEqual(argv[:i] + argv[i + 1:], base[:i] + base[i + 1:])
    def test_binary_and_model_can_be_named(self):
        argv = fl.builder_argv(BWT, "s", claude_bin="/elsewhere/claude", model="other-model")
        self.assertEqual(argv[0], "/elsewhere/claude"); self.assertEqual(_after(argv, "--model"), "other-model")
    def test_takes_a_macos_temp_folder(self):
        wt = "/var/folders/7x/k2_l9m_0000gn/T/containment-check.Ab12Cd/memctl-containment-20261219-1"
        self.assertIn(f"Read(/{wt}/**)", _rules(fl.builder_argv(wt, "s"), "--allowedTools"))
    def test_refuses_a_folder_that_is_not_a_plain_absolute_path(self):
        for bad in ("", "/", "//", "relative/wt", "./wt", "~/wt", "/a b/wt", "/a,b", "/a(b)", "/a/*", "/a/\n", "/a/../b", "/.."):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                fl.builder_argv(bad, "s")


class ContainmentCheckUsesTheRecipe(unittest.TestCase):
    """containment-check.sh must start its agent from builder_argv, never from
    lists of its own, or the check and the runner could drift apart."""
    HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "factory")
    def script(self):
        with open(os.path.join(self.HERE, "containment-check.sh")) as fh:
            return fh.read()
    def test_no_lists_of_its_own(self):
        src = self.script()
        self.assertIn("builder_argv", src)
        for gone in ("BUILDER_ALLOWED_TOOLS", "BUILDER_DISALLOWED_TOOLS", "BUILDER_TOOLS",
                     "BUILDER_EXTRA_FLAGS", "Bash(npm test:*)", "Bash(git commit:*)",
                     "--strict-mcp-config", "Read,Edit,Write,Glob,Grep,Bash"):
            self.assertNotIn(gone, src)
    def test_repo_can_be_overridden(self):
        self.assertIn("FACTORY_REPO", self.script())
    def test_parses(self):
        out = subprocess.run(["/bin/bash", "-n", os.path.join(self.HERE, "containment-check.sh")],
                             capture_output=True, text=True)
        self.assertEqual((out.returncode, out.stderr), (0, ""))
    def test_a_typo_never_starts_a_run(self):
        out = subprocess.run(["/bin/bash", os.path.join(self.HERE, "containment-check.sh"), "--selftest"],
                             capture_output=True, text=True, env={"PATH": "/usr/bin:/bin", "HOME": "/nonexistent"})
        self.assertEqual(out.returncode, 2); self.assertIn("usage", out.stderr)
    def test_a_factory_repo_that_is_not_a_work_tree_is_refused(self):
        # A copy outside any repository: if FACTORY_REPO were ignored, the copy
        # would still stop at once (no repository around it), never run the self-test.
        tmp = tempfile.mkdtemp(prefix="factory-cc-")
        self.addCleanup(shutil.rmtree, tmp, True)
        bin_dir, home, repo = (os.path.join(tmp, d) for d in ("bin", "home", "repo"))
        for d in (bin_dir, home, repo):
            os.mkdir(d)
        shutil.copy(os.path.join(self.HERE, "containment-check.sh"), bin_dir)
        out = subprocess.run(["/bin/bash", os.path.join(bin_dir, "containment-check.sh"), "--unboxed-selftest"],
                             capture_output=True, text=True,
                             env={"PATH": "/usr/bin:/bin", "HOME": home, "FACTORY_REPO": repo})
        self.assertEqual(out.returncode, 2)
        self.assertIn("FACTORY_REPO", out.stderr); self.assertIn("not a git work tree", out.stderr)
        self.assertEqual((os.listdir(home), os.listdir(repo)), ([], []))   # stopped before making anything


# ---------------------------------------------------------------- the tick (IO)
import json, shutil, signal, subprocess, tempfile, time, urllib.error
import factory_tick as ft
REAL_REST = ft.rest

UID = "11111111-1111-4111-8111-111111111111"
UID2 = "22222222-2222-4222-8222-222222222222"
TOKEN = "fake-plan-token-for-tests-only-7Qx"   # plainly fake: matches no key pattern in tests/no-committed-secrets.test.js
LIMIT_OUT = '{"is_error": true, "result": "Claude AI usage limit reached|1766102400", "total_cost_usd": 0}'
OK_OUT = '{"is_error": false, "subtype": "success", "result": "planned", "total_cost_usd": 0.5}'


def _match(val, spec):
    neg = spec.startswith("not.")
    if neg:
        spec = spec[4:]
    op, _, arg = spec.partition(".")
    if op == "eq":
        ok = str(val) == arg
    elif op == "in":
        ok = str(val) in arg.strip("()").split(",")
    elif op == "gte":
        ok = val is not None and fl._parse_iso(val) >= fl._parse_iso(arg)
    elif op == "is":
        ok = {"true": val is True, "false": val is False, "null": val is None}[arg]
    else:
        raise AssertionError("unknown filter " + spec)
    return ok != neg


class FakeDB:
    """PostgREST in memory: eq / in / gte / is filters (and not.), return=representation."""
    def __init__(self, items=(), state=None, runs=()):
        base = {"id": 1, "paused": False, "max_builds": None, "heartbeat_at": None,
                "auth_ok": None, "backoff_until": None, "note": None}
        self.tables = {"factory_items": [dict(i) for i in items],
                       "factory_state": [dict(base, **(state or {}))],
                       "factory_runs": [dict(r) for r in runs]}
        self.calls = []
        self.fail = None

    def __call__(self, method, path, params=None, body=None, prefer=None):
        self.calls.append((method, path, dict(params or {}), body, prefer))
        if self.fail:
            raise self.fail
        rows = self.tables[path]
        rep = bool(prefer and "representation" in prefer)
        if method == "POST":
            new = dict(body)
            new.setdefault("id", len(rows) + 1)
            rows.append(new)
            return [dict(new)] if rep else None
        hit = [r for r in rows if all(_match(r.get(k), v) for k, v in (params or {}).items()
                                      if k not in ("select", "order", "limit"))]
        if method == "GET":
            return [dict(r) for r in hit]
        if method == "PATCH":
            for r in hit:
                r.update(body)
            return [dict(r) for r in hit] if rep else None
        raise AssertionError("unexpected method " + method)

    def item(self, id):
        return next(i for i in self.tables["factory_items"] if i["id"] == id)

    @property
    def state(self):
        return self.tables["factory_state"][0]

    def patches(self, path):
        return [c for c in self.calls if c[0] == "PATCH" and c[1] == path]


class FakeProc:
    def __init__(self, out="", err="", rc=0, hang=False):
        self.pid, self.out, self.err, self.rc, self.hang = 4242, out, err, rc, hang
        self.returncode, self.inputs = None, []

    def communicate(self, input=None, timeout=None):
        self.inputs.append(input)
        if self.hang:
            self.hang = False
            raise subprocess.TimeoutExpired("claude", timeout)
        self.returncode = self.rc
        return self.out, self.err


class FakePopen:
    """Records every process start; hands out the next FakeProc (default: a plain success)."""
    def __init__(self, *procs):
        self.procs, self.calls = list(procs), []

    def __call__(self, argv, env, cwd):
        self.calls.append({"argv": list(argv), "env": dict(env), "cwd": cwd})
        return self.procs.pop(0) if self.procs else FakeProc(out="{}")

    def claude_calls(self):
        return [c for c in self.calls if c["argv"][0] == ft.CLAUDE_BIN]

    def email_calls(self):
        return [c for c in self.calls if any("send-agent-email.py" in a for a in c["argv"])]


def plan_item(id=UID, status="idea", **over):
    p = dict(item(id, status), text="Show the wear count on the card")
    p.update(over)
    return p


class TickBase(unittest.TestCase):
    """A temp HOME with a token, a prompt and a settings file; REST and processes faked."""
    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="factory-home-")
        self.addCleanup(shutil.rmtree, self.home, True)
        p = mock.patch.dict(os.environ, {"HOME": self.home})
        p.start(); self.addCleanup(p.stop)
        self.settings_dir = os.path.join(self.home, "settings")
        os.makedirs(self.settings_dir)
        p = mock.patch.object(ft, "SETTINGS_DIR", self.settings_dir)
        p.start(); self.addCleanup(p.stop)
        self.write("settings/planner-settings.json", "{}")
        self.claude_bin = self.write("bin/claude", "#!/bin/sh\nexit 0\n")
        os.chmod(self.claude_bin, 0o755)
        p = mock.patch.object(ft, "CLAUDE_BIN", self.claude_bin)
        p.start(); self.addCleanup(p.stop)
        self.write(".config/wrotate/claude-agent.env", "CLAUDE_CODE_OAUTH_TOKEN=%s\n" % TOKEN)
        self.write(".local/share/wrotate-factory/prompts/planner.md",
                   "Idea: __ITEM_TEXT__\nPlan: __PLAN__\nIn: __WORKDIR__\nOut: __OUT__\n")
        self.use(FakeDB(), FakePopen())
        p = mock.patch.object(ft, "_now", lambda: NOW.astimezone(timezone.utc))
        p.start(); self.addCleanup(p.stop)
        self.killed = []
        p = mock.patch.object(ft.os, "killpg", lambda pid, sig: self.killed.append((pid, sig)))
        p.start(); self.addCleanup(p.stop)

    def use(self, db, procs):
        self.db, self.procs = db, procs
        for name, fake in (("rest", db), ("popen", procs)):
            p = mock.patch.object(ft, name, fake)
            p.start(); self.addCleanup(p.stop)

    def write(self, rel, text):
        path = os.path.join(self.home, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as fh:
            fh.write(text)
        return path

    def path(self, rel):
        return os.path.join(self.home, rel)

    def log_text(self):
        try:
            with open(self.path(".local/share/wrotate-logs/factory.log")) as fh:
                return fh.read()
        except OSError:
            return ""

    def workdir(self, id=UID):
        return self.path(".local/share/wrotate-factory/work/" + id)


class Capabilities(unittest.TestCase):
    def test_phase_one_can_recover_and_plan(self):
        self.assertEqual(ft.CAN, frozenset({"recover", "plan"}))


class IdleTick(TickBase):
    def test_idle_tick_starts_no_process(self):
        self.use(FakeDB(items=[plan_item(status="planned")]), FakePopen())    # waits for the owner: nothing to do
        line = ft.tick()
        self.assertTrue(line.startswith("idle"), line)
        self.assertEqual(self.procs.calls, [])
    def test_idle_tick_writes_the_heartbeat_and_no_log_line(self):
        self.assertEqual(ft.main(), 0)
        self.assertTrue(os.path.exists(self.path(".local/share/wrotate-logs/factory.heartbeat")))
        beats = [c for c in self.db.patches("factory_state") if "heartbeat_at" in (c[3] or {})]
        self.assertEqual(len(beats), 1); self.assertEqual(beats[0][2], {"id": "eq.1"})
        self.assertIsNotNone(self.db.state["heartbeat_at"])
        self.assertEqual(self.log_text(), "")
        self.assertFalse(os.path.exists(self.path(".local/share/wrotate-factory/tick.lock")))
    def test_three_reads(self):
        ft.tick()
        gets = [(c[1], c[2]) for c in self.db.calls if c[0] == "GET"]
        self.assertEqual(len(gets), 3)
        self.assertIn(("factory_state", {"id": "eq.1"}), gets)
        items = [p for t, p in gets if t == "factory_items"][0]
        self.assertEqual(items["status"], "not.in.(live,dropped,stuck)")
        runs = [p for t, p in gets if t == "factory_runs"][0]
        # 10:00 Pacific on Dec 18: today started at 08:00 UTC.
        self.assertEqual(fl._parse_iso(runs["started_at"][len("gte."):]),
                         datetime(2026, 12, 18, 8, 0, tzinfo=timezone.utc))


class Lock(TickBase):
    def lock(self):
        return self.path(".local/share/wrotate-factory/tick.lock")
    def test_live_lock_exits_at_once(self):
        self.write(".local/share/wrotate-factory/tick.lock", str(os.getpid()))   # this process: alive
        self.assertEqual(ft.main(), 0)
        self.assertEqual(self.db.calls, []); self.assertEqual(self.procs.calls, [])
        self.assertEqual(self.log_text(), "")
        with open(self.lock()) as fh:
            self.assertEqual(fh.read(), str(os.getpid()))          # not taken, not removed
    def test_dead_lock_is_taken_over(self):
        dead = subprocess.Popen(["/usr/bin/true"]); dead.wait()  # a pid that has exited
        self.write(".local/share/wrotate-factory/tick.lock", str(dead.pid))
        line = ft.tick()
        self.assertTrue(line.startswith("idle"), line)
        self.assertTrue(any(c[1] == "factory_state" for c in self.db.calls))
        self.assertFalse(os.path.exists(self.lock()))
    def test_old_lock_with_a_live_pid_is_taken_over_and_logged(self):
        self.write(".local/share/wrotate-factory/tick.lock", str(os.getpid()))   # alive, but 121 minutes old
        old = time.time() - 121 * 60
        os.utime(self.lock(), (old, old))
        self.assertEqual(ft.main(), 0)
        self.assertTrue(any(c[1] == "factory_state" for c in self.db.calls))
        self.assertIn("taken over", self.log_text())
        self.assertEqual(len(self.log_text().strip().splitlines()), 1)
        self.assertFalse(os.path.exists(self.lock()))
    def test_lock_under_two_hours_with_a_live_pid_still_exits_silently(self):
        self.write(".local/share/wrotate-factory/tick.lock", str(os.getpid()))
        recent = time.time() - 119 * 60
        os.utime(self.lock(), (recent, recent))
        self.assertEqual(ft.main(), 0)
        self.assertEqual(self.db.calls, []); self.assertEqual(self.log_text(), "")
    def test_garbage_lock_is_taken_over(self):
        self.write(".local/share/wrotate-factory/tick.lock", "not a pid")
        self.assertTrue(ft.tick().startswith("idle"))
    def test_lock_holds_our_pid_while_running(self):
        seen = []
        def peek(*a, **k):
            with open(self.lock()) as fh:
                seen.append(fh.read())
            return self.db(*a, **k)
        with mock.patch.object(ft, "rest", peek):
            ft.tick()
        self.assertEqual(seen[0], str(os.getpid()))


class Recover(TickBase):
    def stale(self, id=UID, status="building", attempts=0):
        return dict(item(id, status, started_min=200, attempts=attempts))
    def test_recover_building_deletes_the_work_dir(self):
        self.use(FakeDB(items=[self.stale()]), FakePopen())
        os.makedirs(os.path.join(self.workdir(), "repo", "src"))
        self.write(".local/share/wrotate-factory/work/%s/repo/src/a.js" % UID, "x")
        line = ft.tick()
        self.assertIn("recover", line)
        it = self.db.item(UID)
        self.assertEqual((it["status"], it["attempts"], it["step_started_at"]), ("queued", 1, None))
        self.assertEqual(it["last_error"], "Stopped part-way; put back once.")
        self.assertFalse(os.path.exists(self.workdir()))
        self.assertTrue(os.path.isdir(self.path(".local/share/wrotate-factory/work")))
        self.assertEqual(self.procs.calls, [])
    def test_second_recovery_is_stuck(self):
        self.use(FakeDB(items=[self.stale(attempts=1)]), FakePopen())
        ft.tick()
        it = self.db.item(UID)
        self.assertEqual((it["status"], it["attempts"]), ("stuck", 1))
        self.assertEqual(it["last_error"], "Did not finish twice; needs a look.")
    def test_recover_is_logged(self):
        self.use(FakeDB(items=[self.stale()]), FakePopen())
        ft.main()
        self.assertIn("recover", self.log_text()); self.assertIn(UID, self.log_text())
    def test_recover_patch_is_conditional(self):
        self.use(FakeDB(items=[self.stale()]), FakePopen())
        ft.tick()
        (call,) = self.db.patches("factory_items")
        self.assertEqual(call[2], {"id": "eq." + UID, "status": "eq.building"})
    def test_owner_change_meanwhile_is_left_alone(self):
        db = FakeDB(items=[self.stale()])
        self.use(db, FakePopen())
        os.makedirs(self.workdir())
        db.item(UID)["status"] = "dropped"           # the owner dropped it after the read
        line = ft.do_recover(self.stale(), NOW)
        self.assertEqual(db.item(UID)["status"], "dropped")
        self.assertIn("changed", line)
        self.assertTrue(os.path.isdir(self.workdir()))   # nothing removed for an item we did not move


class WorkDirRemoval(TickBase):
    def test_removes_a_uuid_dir_under_work(self):
        os.makedirs(os.path.join(self.workdir(), "a"))
        self.assertEqual(ft.remove_workdir(UID), "removed")
        self.assertFalse(os.path.exists(self.workdir()))
    def test_absent_dir_is_fine(self):
        self.assertEqual(ft.remove_workdir(UID), "none")
    def test_refuses_a_non_uuid_id(self):
        victim = self.path("victim"); os.makedirs(victim)
        for bad in ("../../victim", "victim", "", "/", "..", UID + "/..", None):
            with self.subTest(bad=bad):
                self.assertTrue(ft.remove_workdir(bad).startswith("refused"))
        self.assertTrue(os.path.isdir(victim))
    def test_refuses_a_link_that_leaves_work(self):
        victim = self.path("victim"); os.makedirs(victim)
        os.makedirs(self.path(".local/share/wrotate-factory/work"))
        os.symlink(victim, self.workdir())
        self.assertTrue(ft.remove_workdir(UID).startswith("refused"))
        self.assertTrue(os.path.isdir(victim))
    def test_refuses_a_uuid_with_a_trailing_newline(self):
        os.makedirs(self.workdir())
        self.assertTrue(ft.remove_workdir(UID + "\n").startswith("refused"))
        self.assertTrue(os.path.isdir(self.workdir()))
    def test_refuses_a_link_to_another_item(self):
        os.makedirs(self.workdir(UID2))
        os.symlink(self.workdir(UID2), self.workdir(UID))
        self.assertTrue(ft.remove_workdir(UID).startswith("refused"))
        self.assertTrue(os.path.isdir(self.workdir(UID2)))


class RunStep(TickBase):
    def step(self, db_items, *procs):
        self.use(FakeDB(items=db_items), FakePopen(*procs))
        return ft.run_step(plan_item(), "planner", "idea", "planning", self.workdir())

    def test_limit_hit_requeues_without_counting_and_backs_off(self):
        out = self.step([plan_item(attempts=0)], FakeProc(out=LIMIT_OUT))
        self.assertTrue(out["claimed"]); self.assertTrue(out["limit_hit"])
        it = self.db.item(UID)
        self.assertEqual((it["status"], it["attempts"], it["step_started_at"]), ("idea", 0, None))
        self.assertEqual(fl._parse_iso(self.db.state["backoff_until"]), NOW + timedelta(minutes=30))
        (run_row,) = self.db.tables["factory_runs"]
        self.assertEqual((run_row["role"], run_row["item_id"], run_row["ok"], run_row["limit_hit"]),
                         ("planner", UID, False, True))
    def test_second_limit_hit_today_waits_an_hour(self):
        earlier = {"item_id": UID2, "role": "planner", "started_at": iso(NOW - timedelta(hours=2)),
                   "limit_hit": True, "ok": False}
        yesterday = dict(earlier, started_at=iso(NOW - timedelta(hours=20)))
        db = FakeDB(items=[plan_item()], runs=[earlier, yesterday])
        self.use(db, FakePopen(FakeProc(out=LIMIT_OUT)))
        ft.run_step(plan_item(), "planner", "idea", "planning", self.workdir())
        self.assertEqual(fl._parse_iso(db.state["backoff_until"]), NOW + timedelta(minutes=60))
    def test_success_leaves_the_item_in_step(self):
        out = self.step([plan_item()], FakeProc(out=OK_OUT))
        self.assertEqual((out["claimed"], out["ok"], out["text"]), (True, True, "planned"))
        it = self.db.item(UID)
        self.assertEqual(it["status"], "planning"); self.assertIsNotNone(it["step_started_at"])
        self.assertIsNone(self.db.state["backoff_until"])
        self.assertIs(self.db.state["auth_ok"], True)
    def test_claim_with_no_row_back_starts_nothing(self):
        out = self.step([plan_item(status="dropped")])
        self.assertEqual(out, {"claimed": False})
        self.assertEqual(self.procs.calls, [])
        self.assertEqual(self.db.item(UID)["status"], "dropped")
        self.assertEqual(self.db.tables["factory_runs"], [])
    def test_every_status_patch_is_conditional(self):
        self.step([plan_item()], FakeProc(out=LIMIT_OUT))
        calls = self.db.patches("factory_items")
        self.assertEqual(len(calls), 2)               # the claim and the put-back
        self.assertEqual(calls[0][2], {"id": "eq." + UID, "status": "eq.idea"})
        self.assertEqual(calls[1][2], {"id": "eq." + UID, "status": "eq.planning"})
        self.assertTrue(all("representation" in (c[4] or "") for c in calls))
    def test_put_back_never_overwrites_a_drop(self):
        db = FakeDB(items=[plan_item()])
        class DropDuringRun(FakeProc):
            def communicate(s, input=None, timeout=None):
                db.item(UID)["status"] = "dropped"
                return FakeProc.communicate(s, input, timeout)
        self.use(db, FakePopen(DropDuringRun(out=LIMIT_OUT)))
        ft.run_step(plan_item(), "planner", "idea", "planning", self.workdir())
        self.assertEqual(db.item(UID)["status"], "dropped")
        self.assertIn(UID, self.log_text())              # one log line, never an overwrite


class RunStepGuards(TickBase):
    """Checked just before the claim: a pause made after the tick read the state,
    and the daily bound that caps every uncounted retry."""
    def runs(self, n, hours_ago=1, item_id=UID):
        return [{"item_id": item_id, "role": "planner", "started_at": iso(NOW - timedelta(hours=hours_ago, minutes=i)),
                 "ok": False, "limit_hit": False, "cost_usd": 0} for i in range(n)]

    def test_a_pause_after_the_tick_read_claims_nothing(self):
        db = FakeDB(items=[plan_item()], state={"paused": True})
        self.use(db, FakePopen())
        out = ft.run_step(plan_item(), "planner", "idea", "planning", self.workdir())
        self.assertEqual((out["claimed"], out["started"]), (False, False))
        self.assertIn("paused", out["why"])
        self.assertEqual(db.patches("factory_items"), []); self.assertEqual(self.procs.calls, [])
        self.assertEqual(db.item(UID)["status"], "idea")

    def test_six_runs_in_a_day_make_the_item_stuck_and_start_nothing(self):
        db = FakeDB(items=[plan_item()], runs=self.runs(6))
        self.use(db, FakePopen(FakeProc(out=OK_OUT)))
        out = ft.run_step(plan_item(), "planner", "idea", "planning", self.workdir())
        self.assertEqual((out["claimed"], out["started"]), (False, False))
        it = db.item(UID)
        self.assertEqual(it["status"], "stuck")
        self.assertEqual(it["last_error"], "Tried 6 times in a day without a result; needs a look.")
        self.assertIsNone(it["step_started_at"])
        (call,) = db.patches("factory_items")
        self.assertEqual(call[2], {"id": "eq." + UID, "status": "eq.idea"})
        self.assertEqual(self.procs.calls, [])
        self.assertEqual(len(db.tables["factory_runs"]), 6)
        gets = [c[2] for c in db.calls if c[0] == "GET" and c[1] == "factory_runs"]
        self.assertEqual(gets[0]["item_id"], "eq." + UID)
        self.assertEqual(fl._parse_iso(gets[0]["started_at"][len("gte."):]), NOW - timedelta(hours=24))

    def test_five_runs_old_runs_and_other_items_do_not_count(self):
        runs = self.runs(5) + self.runs(4, hours_ago=25) + self.runs(4, item_id=UID2)
        db = FakeDB(items=[plan_item()], runs=runs)
        self.use(db, FakePopen(FakeProc(out=OK_OUT)))
        out = ft.run_step(plan_item(), "planner", "idea", "planning", self.workdir())
        self.assertTrue(out["claimed"]); self.assertTrue(out["ok"])
        self.assertEqual(db.item(UID)["status"], "planning")

    def test_the_bound_never_writes_over_an_owner_change(self):
        db = FakeDB(items=[plan_item(status="dropped")], runs=self.runs(7))
        self.use(db, FakePopen())
        out = ft.run_step(plan_item(), "planner", "idea", "planning", self.workdir())
        self.assertFalse(out["claimed"])
        self.assertEqual(db.item(UID)["status"], "dropped"); self.assertIsNone(db.item(UID)["last_error"])

    def test_an_hourly_refused_sign_in_stops_at_six(self):
        # The uncounted path the bound exists for: refused, retried an hour later, refused again...
        refused = '{"is_error": true, "result": "Failed to authenticate. API Error: 401 Invalid bearer token"}'
        db = FakeDB(items=[plan_item()])
        self.use(db, FakePopen(*[FakeProc(out=refused) for _ in range(8)]))
        for _ in range(8):
            ft.run_step(db.item(UID), "planner", db.item(UID)["status"], "planning", self.workdir())
        self.assertEqual(len(db.tables["factory_runs"]), 6)
        self.assertEqual(db.item(UID)["status"], "stuck")
        self.assertEqual(len(self.procs.claude_calls()), 6)


class RunStepPreflight(TickBase):
    """A step that cannot start is never claimed; one that fails to start after the claim is put back."""
    def try_step(self, role="planner", in_status="planning"):
        self.use(FakeDB(items=[plan_item()]), FakePopen())
        return ft.run_step(plan_item(), role, "idea", in_status, self.workdir())

    def assert_not_claimed(self, out, word):
        self.assertEqual((out["claimed"], out["started"]), (False, False))
        self.assertIn(word, out["why"])
        self.assertEqual(self.db.patches("factory_items"), [])
        self.assertEqual(self.procs.claude_calls(), [])      # (a missing token still sends its email)
        self.assertEqual(self.db.item(UID)["status"], "idea")
        self.assertEqual(self.db.tables["factory_runs"], [])

    def test_bad_in_status_never_claims(self):
        for bad in ("thinking", "queued", "idea", ""):
            with self.subTest(bad=bad):
                self.assert_not_claimed(self.try_step(in_status=bad), "status")
    def test_unknown_role_never_claims(self):
        self.assert_not_claimed(self.try_step(role="builder"), "role")
    def test_missing_settings_never_claims(self):
        os.remove(os.path.join(self.settings_dir, "planner-settings.json"))
        self.assert_not_claimed(self.try_step(), "settings file missing")
    def test_missing_prompt_never_claims(self):
        os.remove(self.path(".local/share/wrotate-factory/prompts/planner.md"))
        self.assert_not_claimed(self.try_step(), "prompt file missing")
    def test_missing_token_never_claims(self):
        os.remove(self.path(".config/wrotate/claude-agent.env"))
        self.assert_not_claimed(self.try_step(), "token")
        self.assertIs(self.db.state["auth_ok"], False)
    def test_missing_claude_binary_never_claims(self):
        os.remove(self.claude_bin)
        self.assert_not_claimed(self.try_step(), "claude")
    def test_claude_binary_not_executable_never_claims(self):
        os.chmod(self.claude_bin, 0o644)
        self.assert_not_claimed(self.try_step(), "claude")

    def assert_put_back(self, out):
        self.assertEqual((out["claimed"], out["started"], out["ok"]), (True, False, False))
        it = self.db.item(UID)
        self.assertEqual((it["status"], it["attempts"], it["step_started_at"]), ("idea", 0, None))
        self.assertIsNone(self.db.state["backoff_until"])
        self.assertEqual(self.db.tables["factory_runs"], [])
        claim, back = self.db.patches("factory_items")
        self.assertEqual(back[2], {"id": "eq." + UID, "status": "eq.planning"})
        self.assertIn(UID, self.log_text())

    def test_start_failure_after_the_claim_is_put_back_uncounted(self):
        class NoStart(FakePopen):
            def __call__(s, argv, env, cwd):
                s.calls.append({"argv": list(argv), "env": dict(env), "cwd": cwd})
                raise FileNotFoundError(2, "No such file or directory")
        self.use(FakeDB(items=[plan_item()]), NoStart())
        out = ft.run_step(plan_item(), "planner", "idea", "planning", self.workdir())
        self.assert_put_back(out)
        self.assertIn("FileNotFoundError", out["text"])
    def test_workdir_failure_after_the_claim_is_put_back_uncounted(self):
        blocker = self.write("not-a-dir", "x")            # a file where a folder must go
        self.use(FakeDB(items=[plan_item()]), FakePopen())
        out = ft.run_step(plan_item(), "planner", "idea", "planning", os.path.join(blocker, "w"))
        self.assert_put_back(out)
        self.assertEqual(self.procs.calls, [])


class RunAgent(TickBase):
    def agent(self, *procs, **kw):
        self.use(self.db, FakePopen(*procs))
        os.makedirs(self.workdir(), exist_ok=True)
        return ft.run_agent("planner", plan_item(plan={"steps": ["a"]}), self.workdir(), 900, **kw)

    def test_argv_env_cwd_and_prompt(self):
        out = self.agent(FakeProc(out=OK_OUT), prompt_vars={"__OUT__": "/tmp/x.json"})
        self.assertTrue(out["ok"])
        (call,) = self.procs.calls
        self.assertEqual(call["argv"], fl.agent_argv("planner", ft.CLAUDE_BIN,
                                                     os.path.join(self.settings_dir, "planner-settings.json")))
        self.assertEqual(call["env"], fl.agent_env(self.home, TOKEN))
        self.assertEqual(call["cwd"], self.workdir())
    def test_prompt_is_filled_and_sent_on_stdin(self):
        proc = FakeProc(out=OK_OUT)
        self.agent(proc, prompt_vars={"__OUT__": "/tmp/x.json"})
        prompt = proc.inputs[0]
        self.assertIn("Idea: Show the wear count on the card", prompt)
        self.assertIn('"steps"', prompt)
        self.assertIn("In: " + self.workdir(), prompt)
        self.assertIn("Out: /tmp/x.json", prompt)
        self.assertNotIn("__", prompt)
    def test_item_text_is_not_rescanned(self):
        proc = FakeProc(out=OK_OUT)
        self.use(self.db, FakePopen(proc))
        ft.run_agent("planner", plan_item(text="write to __WORKDIR__"), self.workdir(), 900)
        self.assertIn("Idea: write to __WORKDIR__", proc.inputs[0])
    def test_one_run_row(self):
        self.agent(FakeProc(out=OK_OUT))
        (row,) = self.db.tables["factory_runs"]
        self.assertEqual((row["item_id"], row["role"], row["ok"], row["limit_hit"], row["cost_usd"]),
                         (UID, "planner", True, False, 0.5))
        self.assertIsNotNone(row["started_at"]); self.assertIsNotNone(row["finished_at"])
    def test_missing_settings_file_starts_nothing(self):
        os.remove(os.path.join(self.settings_dir, "planner-settings.json"))
        out = self.agent()
        self.assertFalse(out["ok"]); self.assertIn("settings file missing", out["text"])
        self.assertEqual(self.procs.calls, []); self.assertEqual(self.db.tables["factory_runs"], [])
    def test_missing_prompt_file_starts_nothing(self):
        os.remove(self.path(".local/share/wrotate-factory/prompts/planner.md"))
        out = self.agent()
        self.assertFalse(out["ok"]); self.assertIn("prompt file missing", out["text"])
        self.assertEqual(self.procs.calls, [])
    def test_unknown_role_starts_nothing(self):
        with self.assertRaises(ValueError):
            ft.run_agent("builder", plan_item(), self.workdir(), 900)
        self.assertEqual(self.procs.calls, [])
    def test_timeout_kills_the_group_and_records_a_failed_run(self):
        out = self.agent(FakeProc(hang=True))
        self.assertEqual(self.killed, [(4242, signal.SIGKILL)])
        self.assertFalse(out["ok"]); self.assertEqual(out["text"], "timed out")
        (row,) = self.db.tables["factory_runs"]
        self.assertIs(row["ok"], False); self.assertIs(row["limit_hit"], False)
    def test_killpg_permission_error_after_a_timeout_still_records_a_failed_run(self):
        # The leader exited but is not reaped yet: killpg can raise PermissionError.
        # The agent DID run, so this is a failed run, not "could not start".
        def refuse(pid, sig):
            raise PermissionError(1, "Operation not permitted")
        with mock.patch.object(ft.os, "killpg", refuse):
            out = self.agent(FakeProc(hang=True))
        self.assertTrue(out["started"]); self.assertFalse(out["ok"]); self.assertEqual(out["text"], "timed out")
        (row,) = self.db.tables["factory_runs"]
        self.assertIs(row["ok"], False)
    def test_refused_sign_in_is_flagged(self):
        out = self.agent(FakeProc(out='{"is_error": true, "result": "Failed to authenticate. API Error: 401 Invalid bearer token"}'))
        self.assertTrue(out["auth_refused"])
        out = self.agent(FakeProc(out='{"is_error": true, "result": "something broke"}'))
        self.assertFalse(out.get("auth_refused"))
    def test_refused_sign_in_sets_auth_false_and_mails_once(self):
        refused = '{"is_error": true, "result": "OAuth token has expired. Please run /login."}'
        self.agent(FakeProc(out=refused))
        self.assertIs(self.db.state["auth_ok"], False)
        self.assertEqual(len(self.procs.email_calls()), 1)
        self.agent(FakeProc(out=refused))
        self.assertEqual(len(self.procs.email_calls()), 0)   # the fresh FakePopen: no second mail
    def test_refused_when_already_false_sends_no_mail(self):
        self.db.state["auth_ok"] = False                  # false since yesterday: not a change
        self.agent(FakeProc(out='{"is_error": true, "result": "Failed to authenticate."}'))
        self.assertIs(self.db.state["auth_ok"], False)
        self.assertEqual(self.procs.email_calls(), [])
    def test_401_text_counts_as_refused(self):
        self.agent(FakeProc(out='{"is_error": true, "result": "API Error: 401 {\\"type\\":\\"error\\"}"}'))
        self.assertIs(self.db.state["auth_ok"], False)
    def test_plain_failure_leaves_auth_alone(self):
        self.agent(FakeProc(out='{"is_error": true, "result": "something broke"}'))
        self.assertIsNone(self.db.state["auth_ok"])
    def test_stderr_never_counts_as_a_refused_sign_in(self):
        out = self.agent(FakeProc(out='{"is_error": true, "result": "something broke"}',
                                  err="API Error: 401 authentication oauth token expired\nPlease run /login"))
        self.assertFalse(out.get("auth_refused")); self.assertIsNone(self.db.state["auth_ok"])
        self.assertEqual(self.procs.email_calls(), [])
    def test_refusal_words_in_a_run_that_cost_something_are_a_plain_failure(self):
        out = self.agent(FakeProc(out='{"is_error": true, "result": "Failed to authenticate. API Error: 401", "total_cost_usd": 0.3}'))
        self.assertFalse(out.get("auth_refused")); self.assertIsNone(self.db.state["auth_ok"])
    def test_loose_auth_words_are_a_plain_failure(self):
        out = self.agent(FakeProc(out='{"is_error": true, "result": "The authentication module test failed (oauth)"}'))
        self.assertFalse(out.get("auth_refused")); self.assertIsNone(self.db.state["auth_ok"])


class RealProcessGroup(unittest.TestCase):
    def test_timeout_kills_children_too(self):
        tmp = tempfile.mkdtemp(prefix="factory-pg-")
        self.addCleanup(shutil.rmtree, tmp, True)
        t0 = time.time()
        out = ft.run_process(["/bin/sh", "-c", "sleep 30 & sleep 30"], {"PATH": "/bin:/usr/bin"},
                             tmp, "", 0.5)
        self.assertTrue(out["timed_out"]); self.assertLess(time.time() - t0, 10)
        gone = False
        for _ in range(40):
            try:
                os.killpg(out["pid"], 0)
            except ProcessLookupError:
                gone = True
                break
            time.sleep(0.05)
        self.assertTrue(gone, "the process group outlived the timeout")
    def test_normal_exit(self):
        out = ft.run_process(["/bin/cat"], {"PATH": "/bin:/usr/bin"}, "/", "hello", 10)
        self.assertEqual((out["rc"], out["out"], out["timed_out"]), (0, "hello", False))


class Auth(TickBase):
    def test_token_file_forms(self):
        for text in ("CLAUDE_CODE_OAUTH_TOKEN=abc\n", "export CLAUDE_CODE_OAUTH_TOKEN=abc\n",
                     'CLAUDE_CODE_OAUTH_TOKEN="abc"\n', "# note\nexport CLAUDE_CODE_OAUTH_TOKEN='abc'\n"):
            with self.subTest(text=text):
                self.write(".config/wrotate/claude-agent.env", text)
                self.assertEqual(ft.read_token(), "abc")
    def test_missing_token_file_sets_auth_false_and_starts_no_agent(self):
        os.remove(self.path(".config/wrotate/claude-agent.env"))
        self.use(FakeDB(items=[dict(item(UID, "building", started_min=200))]), FakePopen())
        line = ft.tick()
        self.assertIs(self.db.state["auth_ok"], False)
        self.assertEqual(self.procs.claude_calls(), [])
        self.assertEqual(self.db.item(UID)["status"], "building")     # nothing done this tick
        self.assertIn("token", line)
    def test_empty_token_value_counts_as_missing(self):
        self.write(".config/wrotate/claude-agent.env", "CLAUDE_CODE_OAUTH_TOKEN=\n")
        ft.tick()
        self.assertIs(self.db.state["auth_ok"], False)
    def test_mail_once_a_day_the_way_the_weekly_script_sends(self):
        os.remove(self.path(".config/wrotate/claude-agent.env"))
        ft.tick()
        (mail,) = self.procs.email_calls()
        helper = self.path(".local/share/wrotate-agents/send-agent-email.py")
        self.assertEqual(mail["argv"][0], "python3")
        self.assertEqual(mail["argv"][1], helper)
        self.assertEqual(mail["argv"][3], "-")
        self.assertIn("2026-12-18", mail["argv"][2])
        self.assertNotIn("CLAUDE_CODE_OAUTH_TOKEN", mail["env"])
        self.assertTrue(os.path.exists(self.path(".local/share/wrotate-factory/auth-mail-2026-12-18")))
        self.db.state["auth_ok"] = None                 # even if it flips back and forth today
        ft.tick()
        self.assertEqual(len(self.procs.email_calls()), 1)
    def test_already_false_sends_no_mail(self):
        os.remove(self.path(".config/wrotate/claude-agent.env"))
        self.use(FakeDB(state={"auth_ok": False}), FakePopen())
        self.assertTrue(ft.tick().startswith("idle"))
        self.assertEqual(self.procs.email_calls(), [])
    def test_token_never_leaves(self):
        # A run that succeeds, one that is refused, and a tick that fails on a bad row:
        # the token may be in the agent's environment and nowhere else.
        self.use(self.db, FakePopen(FakeProc(out=OK_OUT),
                                    FakeProc(out='{"is_error": true, "result": "401 ' + TOKEN + '"}')))
        os.makedirs(self.workdir(), exist_ok=True)
        ft.run_agent("planner", plan_item(), self.workdir(), 900)
        ft.run_agent("planner", plan_item(), self.workdir(), 900)
        self.db.tables["factory_items"].append(dict(item(UID2, "building", started_min=200), attempts="x " + TOKEN))
        ft.main()
        self.assertNotIn(TOKEN, json.dumps([c[2:] for c in self.db.calls], default=str))
        self.assertNotIn(TOKEN, json.dumps([c["argv"] for c in self.procs.calls]))
        self.assertNotIn(TOKEN, self.log_text())
        self.assertTrue(self.log_text())                  # the bad row did write a line
        self.assertEqual([c["env"]["CLAUDE_CODE_OAUTH_TOKEN"] for c in self.procs.claude_calls()], [TOKEN, TOKEN])


class AuthUnknown(TickBase):
    """A false sign-in flag clears to unknown once a token is there and no back-off waits,
    so an idle queue does not show "Not signed in" for ever."""
    def test_false_with_a_token_and_no_backoff_becomes_unknown(self):
        self.use(FakeDB(state={"auth_ok": False}), FakePopen())
        self.assertTrue(ft.tick().startswith("idle"))
        self.assertIsNone(self.db.state["auth_ok"])
        (call,) = [c for c in self.db.patches("factory_state") if "auth_ok" in (c[3] or {})]
        self.assertEqual(call[2], {"id": "eq.1", "auth_ok": "is.false"})
        self.assertEqual(self.procs.calls, [])
    def test_false_after_the_backoff_ended_becomes_unknown(self):
        self.use(FakeDB(state={"auth_ok": False, "backoff_until": iso(NOW - timedelta(minutes=1))}), FakePopen())
        ft.tick()
        self.assertIsNone(self.db.state["auth_ok"])
    def test_false_during_a_backoff_stays_false(self):
        self.use(FakeDB(state={"auth_ok": False, "backoff_until": iso(NOW + timedelta(minutes=20))}), FakePopen())
        ft.tick()
        self.assertIs(self.db.state["auth_ok"], False)
    def test_true_and_unknown_are_left_alone(self):
        for value in (True, None):
            with self.subTest(value=value):
                self.use(FakeDB(state={"auth_ok": value}), FakePopen())
                ft.tick()
                self.assertIs(self.db.state["auth_ok"], value)
                self.assertEqual([c for c in self.db.patches("factory_state") if "auth_ok" in (c[3] or {})], [])
    def test_no_token_keeps_it_false(self):
        os.remove(self.path(".config/wrotate/claude-agent.env"))
        self.use(FakeDB(state={"auth_ok": False}), FakePopen())
        ft.tick()
        self.assertIs(self.db.state["auth_ok"], False)


class Failures(TickBase):
    def test_exception_in_the_action_is_caught_noted_and_exits_zero(self):
        bad = dict(item(UID, "building", started_min=200), attempts="lots")   # recover_status compares it
        self.use(FakeDB(items=[bad]), FakePopen())
        self.assertEqual(ft.main(), 0)
        self.assertIn("TypeError", self.log_text())
        self.assertEqual(len(self.log_text().strip().splitlines()), 1)
        self.assertTrue(self.db.state["note"])
        self.assertFalse(os.path.exists(self.path(".local/share/wrotate-factory/tick.lock")))
    def test_a_clean_tick_clears_the_error_note(self):
        self.use(FakeDB(state={"note": ft.ERROR_NOTE}), FakePopen())
        ft.tick()
        self.assertIsNone(self.db.state["note"])
    def test_database_down_logs_once_an_hour(self):
        db = FakeDB(); db.fail = urllib.error.URLError("network is down")
        self.use(db, FakePopen())
        self.assertEqual(ft.main(), 0)
        self.assertEqual(ft.main(), 0)
        lines = self.log_text().strip().splitlines()
        self.assertEqual(len(lines), 1); self.assertIn("URLError", lines[0])
        marker = self.path(".local/share/wrotate-factory/db-error.marker")
        os.utime(marker, (time.time() - 3700, time.time() - 3700))
        ft.main()
        self.assertEqual(len(self.log_text().strip().splitlines()), 2)
        self.assertEqual(self.procs.calls, [])
    def test_missing_service_key_is_a_database_failure(self):
        with mock.patch.object(ft, "rest", REAL_REST):
            self.assertEqual(ft.main(), 0)
        self.assertIn("supabase.env", self.log_text())


# ---------------------------------------------------------------- the planner step
import factory_plan as fp

CLONE_REL = ".local/share/wrotate-factory/repo"
REPO_URL = "https://github.com/odrunner/wristlog.git"
GIT_SAFE = ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"]
UID3 = "33333333-3333-4333-8333-333333333333"
SERVICE_KEY = "fake-service-key-for-tests-only-3Zp"


class Router(FakePopen):
    """git gets a quiet success (or a failure for the named subcommand; a clone
    makes the folder it names); claude gets the next proc in line."""
    def __init__(self, *procs, git_fail=None):
        super().__init__(*procs)
        self.git_fail, self.git_timeouts = git_fail, []

    def __call__(self, argv, env, cwd):
        if argv[0] != "git":
            return super().__call__(argv, env, cwd)
        self.calls.append({"argv": list(argv), "env": dict(env), "cwd": cwd})
        router = self
        class GitProc(FakeProc):
            def communicate(s, input=None, timeout=None):
                router.git_timeouts.append(timeout)
                return FakeProc.communicate(s, input, timeout)
        if self.git_fail and self.git_fail in argv:
            return GitProc(err="fatal: unable to access the remote", rc=128)
        if "clone" in argv:
            os.makedirs(os.path.join(argv[-1], ".git"), exist_ok=True)
        return GitProc()

    def git_calls(self):
        return [c for c in self.calls if c["argv"][0] == "git"]


class PlannerProc(FakeProc):
    """A planner run that writes `text` to `path` (None = writes nothing)."""
    def __init__(self, path, text, out=OK_OUT, during=None, **kw):
        super().__init__(out=out, **kw)
        self.path, self.text, self.during, self.seen = path, text, during, None

    def communicate(self, input=None, timeout=None):
        if not self.hang:
            self.seen = sorted(os.listdir(os.path.dirname(self.path)))
            if self.text is not None:
                with open(self.path, "w") as fh:
                    fh.write(self.text)
            if self.during:
                self.during()
        return FakeProc.communicate(self, input, timeout)


class PlanStep(TickBase):
    def setUp(self):
        super().setUp()
        os.makedirs(self.path(CLONE_REL + "/.git"))

    def plan_path(self):
        return os.path.join(self.workdir(), "plan.json")

    def go(self, plan=None, it=None, proc=None, git_fail=None, text=None):
        if proc is None:
            proc = PlannerProc(self.plan_path(), json.dumps(plan or good_plan()) if text is None else text)
        self.proc = proc
        self.use(FakeDB(items=[it or plan_item()]), Router(proc, git_fail=git_fail))
        return ft.tick()

    def it(self):
        return self.db.item(UID)

    # a good plan
    def test_valid_plan_is_planned_and_attempts_reset(self):
        line = self.go(it=plan_item(attempts=1, last_error="old"))
        it = self.it()
        self.assertEqual((it["status"], it["lane"], it["attempts"]), ("planned", "auto", 0))
        self.assertEqual(it["plan"], good_plan())
        self.assertIsNone(it["last_error"]); self.assertIsNone(it["step_started_at"])
        self.assertFalse(os.path.exists(self.workdir()))
        self.assertIn("planned", line); self.assertFalse(line.startswith("idle"))
    def test_result_write_is_conditional(self):
        self.go()
        claim, result = self.db.patches("factory_items")
        self.assertEqual(result[2], {"id": "eq." + UID, "status": "eq.planning"})
        self.assertIn("representation", result[4])
    def test_needs_sql_with_lane_auto_waits_for_approval(self):
        self.go(plan=good_plan(needs_sql=True))
        self.assertEqual((self.it()["status"], self.it()["lane"]), ("planned", "approval"))
    def test_never_lane_is_dropped(self):
        self.go(plan=good_plan(lane="never"))
        self.assertEqual((self.it()["status"], self.it()["lane"]), ("dropped", "never"))
    def test_the_planner_reads_the_clone_and_writes_plan_json(self):
        self.go()
        (call,) = self.procs.claude_calls()
        clone = self.path(CLONE_REL)
        self.assertEqual(call["cwd"], clone)
        self.assertIn("In: " + clone, self.proc.inputs[0])
        self.assertIn("Out: " + self.plan_path(), self.proc.inputs[0])
    def test_a_leftover_out_dir_is_emptied_first(self):
        os.makedirs(self.workdir())
        self.write(".local/share/wrotate-factory/work/%s/old.json" % UID, "{}")
        self.go()
        self.assertEqual(self.proc.seen, [])
    def test_unknown_keys_are_dropped_and_long_values_capped(self):
        plan = good_plan(steps=["s" * 3000], files_expected=["f" * 5000] + ["g"] * 49, tests=["t"] * 31)
        plan["evil"] = "x" * 100
        self.go(plan=plan)
        stored = self.it()["plan"]
        self.assertEqual(set(stored), set(fl.PLAN_KEYS))
        self.assertEqual(stored["files_expected"], ["f" * 2000] + ["g"] * 29)
        self.assertEqual(len(stored["tests"]), 30)
        self.assertEqual(stored["steps"], ["s" * 2000])
        self.assertEqual(self.it()["status"], "planned")

    # a plan that cannot be used, or a run that failed
    def assert_failed(self, attempts, status, word):
        it = self.it()
        self.assertEqual((it["status"], it["attempts"]), (status, attempts))
        self.assertIsNone(it["step_started_at"]); self.assertIsNone(it["plan"])
        self.assertIn(word, it["last_error"]); self.assertLessEqual(len(it["last_error"]), 300)
        self.assertFalse(os.path.exists(self.workdir()))
        claim, result = self.db.patches("factory_items")
        self.assertEqual(result[2], {"id": "eq." + UID, "status": "eq.planning"})
    def test_invalid_plan_first_time_goes_back_to_idea(self):
        bad = good_plan(); del bad["steps"]
        self.go(plan=bad)
        self.assert_failed(1, "idea", "steps")
    def test_invalid_plan_second_time_is_stuck(self):
        bad = good_plan(); del bad["steps"]
        self.go(plan=bad, it=plan_item(attempts=1))
        self.assert_failed(2, "stuck", "steps")
    def test_missing_plan_json(self):
        self.go(text=None, proc=PlannerProc(self.plan_path(), None))
        self.assert_failed(1, "idea", "plan.json")
    def test_oversize_plan_json(self):
        big = good_plan(); big["pad"] = "x" * (64 * 1024)
        self.go(plan=big)
        self.assert_failed(1, "idea", "64 KB")
    def test_plan_json_that_is_not_json(self):
        self.go(text="Here is my plan: do it")
        self.assert_failed(1, "idea", "JSON")
    def test_a_failed_run_counts_even_with_a_plan_written(self):
        self.go(proc=PlannerProc(self.plan_path(), json.dumps(good_plan()),
                                 out='{"is_error": true, "result": "something broke"}'))
        self.assert_failed(1, "idea", "something broke")
    def test_a_timeout_counts(self):
        self.go(proc=PlannerProc(self.plan_path(), None, hang=True))
        self.assert_failed(1, "idea", "time")
        (row,) = self.db.tables["factory_runs"]
        self.assertIs(row["ok"], False)
    def test_last_error_is_scrubbed(self):
        self.go(proc=PlannerProc(self.plan_path(), None, out='{"is_error": true, "result": "broke near %s"}' % TOKEN))
        self.assertNotIn(TOKEN, self.it()["last_error"])

    # sign-in refused
    def test_refused_sign_in_puts_the_item_back_uncounted_and_backs_off(self):
        refused = '{"is_error": true, "result": "Failed to authenticate. API Error: 401 Invalid bearer token"}'
        self.go(it=plan_item(attempts=1), proc=PlannerProc(self.plan_path(), None, out=refused))
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["step_started_at"]), ("idea", 1, None))
        self.assertIs(self.db.state["auth_ok"], False)
        self.assertEqual(fl._parse_iso(self.db.state["backoff_until"]), NOW + timedelta(minutes=60))
        self.assertEqual(len(self.procs.email_calls()), 1)
        self.assertFalse(os.path.exists(self.workdir()))

    # the clone
    def test_existing_clone_is_reset_to_main_of_the_fixed_url(self):
        self.go()
        clone = self.path(CLONE_REL)
        # The clone's own remote config is not trusted: the fetch names the URL.
        self.assertEqual([c["argv"] for c in self.procs.git_calls()],
                         [GIT_SAFE + ["-C", clone, "fetch", "--quiet", "--depth", "1", REPO_URL, "main"],
                          GIT_SAFE + ["-C", clone, "checkout", "--quiet", "--detach", "-f", "FETCH_HEAD"],
                          GIT_SAFE + ["-C", clone, "clean", "-fdxq"]])
        self.assertEqual(self.procs.git_timeouts, [180, 180, 180])
    def test_missing_clone_is_cloned(self):
        shutil.rmtree(self.path(CLONE_REL))
        self.go()
        (call,) = self.procs.git_calls()
        self.assertEqual(call["argv"], GIT_SAFE + ["clone", "--quiet", "--depth", "1", "--single-branch",
                                                   "--branch", "main", REPO_URL, self.path(CLONE_REL + ".partial")])
        self.assertTrue(os.path.isdir(self.path(CLONE_REL + "/.git")))      # renamed once complete
        self.assertFalse(os.path.exists(self.path(CLONE_REL + ".partial")))
        self.assertEqual(self.it()["status"], "planned")
    def test_a_cut_off_clone_is_cleared_and_cloned_again(self):
        shutil.rmtree(self.path(CLONE_REL))
        self.write(CLONE_REL + ".partial/half.pack", "x")
        self.go()
        self.assertFalse(os.path.exists(self.path(CLONE_REL + "/half.pack")))
        self.assertEqual(self.it()["status"], "planned")
    def test_git_env_is_exact_reads_no_owner_config_and_holds_no_secret(self):
        self.write(".config/wrotate/supabase.env",
                   "SUPABASE_URL=https://x.example\nSUPABASE_SERVICE_ROLE_KEY=%s\n" % SERVICE_KEY)
        ft.supabase_creds()
        shutil.rmtree(self.path(CLONE_REL))
        self.go()
        os.makedirs(self.path(CLONE_REL + "/.git"), exist_ok=True)
        self.use(FakeDB(items=[plan_item()]), Router(PlannerProc(self.plan_path(), json.dumps(good_plan()))))
        ft.tick()
        calls = self.procs.git_calls()
        self.assertEqual(len(calls), 3)
        for c in calls:
            self.assertEqual(c["env"], {"HOME": self.home, "PATH": fl.AGENT_PATH, "GIT_TERMINAL_PROMPT": "0",
                                        # no global or system config (a credential helper lives there),
                                        # and no walking up into a parent repository
                                        "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1",
                                        "GIT_CEILING_DIRECTORIES": self.path(".local/share/wrotate-factory")})
            self.assertEqual(c["argv"][:5], GIT_SAFE)              # no hooks, no fsmonitor
            self.assertNotIn(TOKEN, json.dumps(c)); self.assertNotIn(SERVICE_KEY, json.dumps(c))
    def test_clone_fetch_failure_claims_nothing(self):
        line = self.go(git_fail="fetch")
        self.assertEqual(self.procs.claude_calls(), [])
        self.assertEqual(self.db.patches("factory_items"), [])
        self.assertEqual(self.it()["status"], "idea")
        self.assertIn("clone", line); self.assertIn(UID, line); self.assertFalse(line.startswith("idle"))
    def test_clone_failure_on_a_fresh_clone_claims_nothing(self):
        shutil.rmtree(self.path(CLONE_REL))
        self.go(git_fail="clone")
        self.assertEqual(self.procs.claude_calls(), [])
        self.assertEqual(self.it()["status"], "idea")
    def test_a_clone_folder_without_git_claims_nothing(self):
        shutil.rmtree(self.path(CLONE_REL + "/.git"))
        line = self.go()
        self.assertEqual(self.procs.calls, [])
        self.assertEqual(self.it()["status"], "idea")
        self.assertIn("clone", line)

    # what must hold before the clone is touched or anything claimed
    def test_preflight_runs_before_the_clone_refresh(self):
        for name, undo, word in (
                ("prompt", lambda: os.remove(self.path(".local/share/wrotate-factory/prompts/planner.md")), "prompt file missing"),
                ("settings", lambda: os.remove(os.path.join(self.settings_dir, "planner-settings.json")), "settings file missing"),
                ("binary", lambda: os.chmod(self.claude_bin, 0o644), "claude is not installed")):
            with self.subTest(name=name):
                undo()
                line = self.go()
                self.assertEqual(self.procs.calls, [])                 # no git, no agent
                self.assertEqual(self.db.patches("factory_items"), [])
                self.assertEqual(self.it()["status"], "idea")
                self.assertIn(word, line); self.assertIn("not started", line)
                self.setUp_files()

    def setUp_files(self):
        self.write("settings/planner-settings.json", "{}")
        self.write(".local/share/wrotate-factory/prompts/planner.md", "Idea: __ITEM_TEXT__\nOut: __OUT__\n")
        os.chmod(self.claude_bin, 0o755)

    def lines(self):
        return self.log_text().strip().splitlines()

    def age_markers(self, seconds=3700):
        fdir = self.path(".local/share/wrotate-factory")
        for name in os.listdir(fdir):
            if name.endswith(".marker"):
                os.utime(os.path.join(fdir, name), (time.time() - seconds, time.time() - seconds))

    def test_a_not_started_line_is_logged_once_an_hour_per_reason(self):
        os.remove(self.path(".local/share/wrotate-factory/prompts/planner.md"))
        self.use(FakeDB(items=[plan_item()]), Router())
        self.assertEqual(ft.main(), 0); ft.main(); ft.main()
        self.assertEqual(len(self.lines()), 1); self.assertIn("prompt file missing", self.lines()[0])
        # another reason is logged at once, then also held for the hour
        self.setUp_files()
        self.use(FakeDB(items=[plan_item()]), Router(git_fail="fetch"))
        ft.main(); ft.main()
        self.assertEqual(len(self.lines()), 2); self.assertIn("clone", self.lines()[1])
        self.assertEqual(self.db.patches("factory_items"), []); self.assertEqual(self.procs.claude_calls(), [])
        # an hour later each is logged again
        self.age_markers()
        ft.main()
        self.assertEqual(len(self.lines()), 3); self.assertIn("clone", self.lines()[2])

    def test_a_fresh_clone_that_fails_is_logged_once_an_hour(self):
        shutil.rmtree(self.path(CLONE_REL))
        self.use(FakeDB(items=[plan_item()]), Router(git_fail="clone"))
        ft.main(); ft.main()
        self.assertEqual(len(self.lines()), 1); self.assertIn("clone", self.lines()[0])
        self.assertEqual(len(self.procs.git_calls()), 2)                # still tried each tick, shallow

    def test_claude_settings_in_the_clone_stop_the_planner(self):
        for rel in (".claude/settings.json", ".claude/settings.local.json", ".mcp.json"):
            with self.subTest(rel=rel):
                path = self.write(CLONE_REL + "/" + rel, "{}")
                line = self.go()
                self.assertEqual(self.procs.claude_calls(), [])
                self.assertEqual(self.db.patches("factory_items"), [])
                self.assertEqual(self.it()["status"], "idea")
                self.assertIn("not started", line); self.assertIn(rel, line)
                self.assertEqual(self.go(), "")                       # held for the hour
                os.remove(path); self.age_markers()
        os.makedirs(self.path(CLONE_REL + "/.claude"), exist_ok=True)
        self.write(CLONE_REL + "/.claude/launch.json", "{}")           # the repository's own: harmless
        self.go()
        self.assertEqual(self.it()["status"], "planned")

    def test_a_linked_settings_file_in_the_clone_also_stops_it(self):
        os.makedirs(self.path(CLONE_REL + "/.claude"))
        os.symlink(self.path("nowhere.json"), self.path(CLONE_REL + "/.claude/settings.json"))   # dangling
        self.go()
        self.assertEqual(self.procs.claude_calls(), [])

    # leftovers in work/
    def test_leftovers_in_work_are_removed_and_links_never_followed(self):
        work = self.path(".local/share/wrotate-factory/work")
        victim = self.path("victim"); os.makedirs(victim)
        self.write("victim/keep.txt", "x")
        self.write(".local/share/wrotate-factory/work/notes.txt", "x")
        self.write(".local/share/wrotate-factory/work/scratch/deep/x.json", "{}")
        os.symlink(victim, os.path.join(work, "link"))
        os.symlink(victim, os.path.join(work, UID3))                    # a UUID name, but a link
        os.symlink(os.path.join(victim, "keep.txt"), os.path.join(work, "file-link"))
        self.write(".local/share/wrotate-factory/work/%s/keep" % UID2, "another item's folder")
        self.go()
        self.assertEqual(sorted(os.listdir(work)), [UID2])
        self.assertTrue(os.path.isfile(os.path.join(victim, "keep.txt")))
        self.assertEqual(sorted(os.listdir(victim)), ["keep.txt"])
        self.assertTrue(os.path.isfile(os.path.join(work, UID2, "keep")))
        self.assertEqual(self.it()["status"], "planned")

    def test_a_work_folder_that_is_a_link_starts_nothing(self):
        victim = self.path("victim"); os.makedirs(victim)
        self.write("victim/keep.txt", "x")
        os.symlink(victim, self.path(".local/share/wrotate-factory/work"))
        line = self.go()
        self.assertEqual(sorted(os.listdir(victim)), ["keep.txt"])
        self.assertEqual(self.procs.claude_calls(), []); self.assertEqual(self.db.patches("factory_items"), [])
        self.assertIn("not started", line); self.assertIn("work", line)

    def test_last_error_has_no_control_characters(self):
        self.go(proc=PlannerProc(self.plan_path(), None,
                                 out='{"is_error": true, "result": "broke\\u0000 here\\u0007 now"}'))
        self.assertEqual(self.it()["last_error"], "The planner run failed: broke here now")

    def test_a_stored_plan_has_no_control_characters(self):
        self.go(plan=good_plan(summary="Count\u0000 the wears\u001b.", steps=["one\ttwo\nthree\u0007"]))
        self.assertEqual(self.it()["plan"]["summary"], "Count the wears.")
        self.assertEqual(self.it()["plan"]["steps"], ["one\ttwo\nthree"])

    # the owner's changes
    def test_owner_dropped_the_item_during_planning(self):
        db = FakeDB(items=[plan_item()])
        proc = PlannerProc(self.plan_path(), json.dumps(good_plan()),
                           during=lambda: db.item(UID).update(status="dropped"))
        self.use(db, Router(proc))
        line = ft.tick()
        it = db.item(UID)
        self.assertEqual((it["status"], it["plan"], it["lane"]), ("dropped", None, None))
        self.assertIn("changed", line)
        self.assertFalse(os.path.exists(self.workdir()))
    def test_dropped_before_the_claim_starts_nothing(self):
        self.use(FakeDB(items=[plan_item(status="dropped")]), Router())
        line = fp.do_plan(plan_item(), NOW, ft)
        self.assertEqual(self.procs.claude_calls(), [])
        self.assertEqual(self.db.item(UID)["status"], "dropped")
        self.assertFalse(os.path.exists(self.workdir()))
        self.assertEqual(line, "")                       # run_step logged it: one line, not two
        self.assertEqual(len(self.log_text().strip().splitlines()), 1); self.assertIn(UID, self.log_text())
    def test_owner_note_reaches_the_prompt(self):
        self.write(".local/share/wrotate-factory/prompts/planner.md",
                   "Idea: __ITEM_TEXT__\nNote: __OWNER_NOTE__\nOut: __OUT__\n")
        self.go(it=plan_item(owner_note="Make it a smaller change"))
        self.assertIn("Note: Make it a smaller change\n", self.proc.inputs[0])
    def test_no_owner_note_is_empty(self):
        self.write(".local/share/wrotate-factory/prompts/planner.md", "Note: [__OWNER_NOTE__]\n")
        self.go()
        self.assertIn("Note: []", self.proc.inputs[0])
    def test_text_and_note_are_data_not_placeholders(self):
        self.write(".local/share/wrotate-factory/prompts/planner.md",
                   "Idea: __ITEM_TEXT__\nNote: __OWNER_NOTE__\nOut: __OUT__\n")
        self.go(it=plan_item(text="write to __OUT__ and __OWNER_NOTE__", owner_note="go to __OUT__ __WORKDIR__ __ITEM_TEXT__"))
        prompt = self.proc.inputs[0]
        self.assertIn("Idea: write to __OUT__ and __OWNER_NOTE__\n", prompt)
        self.assertIn("Note: go to __OUT__ __WORKDIR__ __ITEM_TEXT__\n", prompt)
        self.assertIn("Out: " + self.plan_path() + "\n", prompt)
    def test_an_id_that_is_not_a_uuid_starts_nothing(self):
        bad = dict(plan_item(), id="../../victim")
        self.use(FakeDB(items=[bad]), Router())
        line = fp.do_plan(bad, NOW, ft)
        self.assertEqual(self.procs.calls, [])
        self.assertEqual(self.db.patches("factory_items"), [])
        self.assertIn("UUID", line)


class ReadPlan(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="factory-plan-")
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.file = os.path.join(self.dir, "plan.json")
    def test_a_link_is_not_followed(self):
        target = os.path.join(self.dir, "elsewhere.json")
        with open(target, "w") as fh:
            json.dump(good_plan(), fh)
        os.symlink(target, self.file)
        plan, problem = fp.read_plan(self.file)
        self.assertIsNone(plan); self.assertIn("plan.json", problem)
    def test_good_plan(self):
        with open(self.file, "w") as fh:
            json.dump(good_plan(), fh)
        self.assertEqual(fp.read_plan(self.file), (good_plan(), None))
    def test_a_folder_is_not_a_plan(self):
        os.makedirs(self.file)
        plan, problem = fp.read_plan(self.file)
        self.assertIsNone(plan); self.assertIn("plan.json", problem)
    def test_trim_turns_non_strings_in_lists_into_text(self):
        trimmed = fp.trim_plan(good_plan(questions=[{"a": 1}, 3]))
        self.assertEqual(trimmed["questions"], ['{"a": 1}', "3"])
    def test_deep_nesting_is_a_failed_plan_not_a_crash(self):
        with open(self.file, "w") as fh:
            fh.write("[" * 60000)                      # under 64 KB; the parser would recurse past the limit
        plan, problem = fp.read_plan(self.file)
        self.assertIsNone(plan); self.assertIn("plan.json", problem)
    def test_trim_strips_control_characters_but_keeps_newline_and_tab(self):
        trimmed = fp.trim_plan(good_plan(summary="a\x00b\x07c\nd\te\r", steps=["s\x00tep", "ok\x1b[1m"],
                                         files_expected=["index\x00.html"]))
        self.assertEqual(trimmed["summary"], "abc\nd\te")
        self.assertEqual(trimmed["steps"], ["step", "ok[1m"])
        self.assertEqual(trimmed["files_expected"], ["index.html"])


class RealGit(unittest.TestCase):
    """The clone and refresh commands against real git and a local repository
    standing in for GitHub (file://, so --depth means what it does on GitHub)."""
    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="factory-git-")
        self.addCleanup(shutil.rmtree, self.home, True)
        p = mock.patch.dict(os.environ, {"HOME": self.home})
        p.start(); self.addCleanup(p.stop)
        env = {"PATH": fl.AGENT_PATH, "HOME": self.home, "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1",
               "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid",
               "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid"}
        self.git_env = env
        self.origin = os.path.join(self.home, "origin")
        self.git("init", "-q", "-b", "main", self.origin)
        self.commit("README.md", "one")
        p = mock.patch.object(fp, "CLONE_URL", "file://" + self.origin)
        p.start(); self.addCleanup(p.stop)
        self.clone = os.path.join(self.home, ".local/share/wrotate-factory/repo")

    def git(self, *args, cwd=None):
        return subprocess.run(["git"] + list(args), cwd=cwd, env=self.git_env, check=True,
                              capture_output=True, text=True).stdout

    def commit(self, name, text):
        with open(os.path.join(self.origin, name), "w") as fh:
            fh.write(text)
        self.git("add", name, cwd=self.origin)
        self.git("commit", "-q", "-m", name + " " + text, cwd=self.origin)

    def test_shallow_clone_then_refresh_to_the_newest_main(self):
        self.assertIsNone(fp.refresh_clone(ft))
        self.assertEqual(self.git("rev-list", "--count", "HEAD", cwd=self.clone).strip(), "1")
        self.commit("README.md", "two")
        self.commit("b.txt", "three")
        with open(os.path.join(self.clone, "stray.txt"), "w") as fh:
            fh.write("left by someone")
        with open(os.path.join(self.clone, "README.md"), "w") as fh:
            fh.write("edited")
        self.assertIsNone(fp.refresh_clone(ft))
        with open(os.path.join(self.clone, "README.md")) as fh:
            self.assertEqual(fh.read(), "two")
        self.assertTrue(os.path.isfile(os.path.join(self.clone, "b.txt")))
        self.assertFalse(os.path.exists(os.path.join(self.clone, "stray.txt")))
        self.assertEqual(self.git("rev-parse", "HEAD", cwd=self.clone), self.git("rev-parse", "main", cwd=self.origin))

    def test_a_hook_in_the_clone_never_runs(self):
        self.assertIsNone(fp.refresh_clone(ft))
        ran = os.path.join(self.home, "hook-ran")
        hook = os.path.join(self.clone, ".git", "hooks", "post-checkout")
        with open(hook, "w") as fh:
            fh.write("#!/bin/sh\ntouch %s\n" % ran)
        os.chmod(hook, 0o755)
        self.commit("c.txt", "four")
        self.assertIsNone(fp.refresh_clone(ft))
        self.assertFalse(os.path.exists(ran))

    def test_a_broken_clone_never_falls_through_to_a_parent_repository(self):
        # The home folder is itself a repository; the clone's .git is an empty folder.
        self.git("init", "-q", self.home)
        os.makedirs(os.path.join(self.clone, ".git"))
        why = fp.refresh_clone(ft)
        self.assertIsNotNone(why); self.assertIn("fetch", why)
        self.assertEqual(self.git("status", "--porcelain", "--untracked-files=no", cwd=self.home), "")
        self.assertFalse(os.path.exists(os.path.join(self.home, ".git", "FETCH_HEAD")))


class PlannerSettings(unittest.TestCase):
    def test_the_clone_has_a_second_lock_against_planner_writes(self):
        here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "factory", "planner-settings.json")
        with open(here) as fh:
            perms = json.load(fh)["permissions"]
        self.assertIn("Edit(~/.local/share/wrotate-factory/repo/**)", perms["deny"])
        self.assertEqual(perms["allow"], ["Edit(~/.local/share/wrotate-factory/work/**)"])


class BuilderSettings(unittest.TestCase):
    def deny(self):
        here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "factory", "builder-settings.json")
        with open(here) as fh:
            return json.load(fh)["permissions"]["deny"]
    def test_no_inert_write_path_rules(self):
        # A path rule on Write never matches; the Edit twin covers the Write tool.
        self.assertEqual([r for r in self.deny() if r.startswith("Write(")], [])
    def test_the_edit_twins_stay(self):
        for rule in ("Edit(.claude/**)", "Edit(~/.claude/**)", "Edit(.git)", "Read(~/.claude/**)"):
            self.assertIn(rule, self.deny())


if __name__ == "__main__":
    unittest.main(verbosity=1)
