#!/usr/bin/env python3
"""Tests for scripts/factory/: the pure helpers (factory_lib.py) and the tick (factory_tick.py).
Run: npm run test:scripts   (or: python3 scripts/test-factory.py)"""
import json, os, re, shutil, signal, stat, subprocess, sys, tempfile, threading, time, types, unittest, urllib.error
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

    # paused -> only recover and close (final wave, minor 3: neither starts an agent; Ship waits)
    def test_paused_starts_nothing_new_and_ships_nothing(self):
        out = decide(self.busy(), {"paused": True})
        self.assertEqual(out["do"], "idle"); self.assertIn("paused", out["why"])
    def test_paused_still_recovers_and_closes(self):
        stale = item("stale", "building", started_min=500)
        self.assertEqual(decide(self.busy() + [stale], {"paused": True}), {"do": "recover", "item": "stale"})
        self.assertEqual(decide(self.busy() + [pr_item("d1", "dropped")], {"paused": True}),
                         {"do": "close", "item": "d1"})

    # backoff not over -> only recover, ship and close (final wave, minor 3: none starts an agent)
    def test_backoff_not_over_starts_no_agent(self):
        later = iso(NOW + timedelta(minutes=10))
        out = decide([item("idea1", "idea"), item("q1", "queued"), item("rev1", "reviewing")], {"backoff_until": later})
        self.assertEqual(out["do"], "idle"); self.assertIn(later, out["why"])
    def test_backoff_not_over_still_recovers_ships_and_closes(self):
        later = {"backoff_until": iso(NOW + timedelta(minutes=10))}
        self.assertEqual(decide(self.busy(), later), {"do": "ship", "item": "ship1"})
        self.assertEqual(decide(self.busy() + [item("stale", "building", started_min=500)], later),
                         {"do": "recover", "item": "stale"})
        self.assertEqual(decide([item("q1", "queued"), pr_item("d1", "dropped")], later), {"do": "close", "item": "d1"})
    def test_backoff_over_goes_on(self):
        out = decide(self.busy(), {"backoff_until": iso(NOW - timedelta(minutes=1))})
        self.assertNotEqual(out["do"], "idle")
    def test_backoff_with_a_short_fraction_parses(self):
        out = decide([item("q1", "queued")], {"backoff_until": "2026-12-18T18:30:00.1234+00:00"})   # 10:30 Pacific
        self.assertEqual(out["do"], "idle")
    def test_the_steps_that_start_no_agent(self):
        self.assertEqual(fl.NO_AGENT, frozenset({"recover", "ship", "close"}))
        self.assertEqual(fl.WHILE_PAUSED, frozenset({"recover", "close"}))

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
        # (shipping with no start time is waiting for the ship step: Stages below)
        for status in ("planning", "building"):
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
    def test_can_empty_is_idle(self):
        out = decide(self.busy() + [item("stale", "building", started_min=100)], can=set())
        self.assertEqual(out["do"], "idle")
    def test_can_none_means_all(self):
        self.assertEqual(decide(self.busy(), can=None), {"do": "ship", "item": "ship1"})


class RecoverStatus(unittest.TestCase):
    def test_first_time_goes_back_one_step(self):
        for status, back in (("planning", "idea"), ("building", "queued"), ("reviewing", "queued")):
            with self.subTest(status=status):
                self.assertEqual(fl.recover_status(item("x", status, attempts=0)), (back, 1))
    def test_attempts_none_counts_as_zero(self):
        self.assertEqual(fl.recover_status(dict(item("x", "building"), attempts=None)), ("queued", 1))
    def test_stale_building_with_one_attempt_is_stuck(self):
        self.assertEqual(fl.recover_status(item("x", "building", started_min=100, attempts=1)), ("stuck", 1))
    def test_more_attempts_stay_stuck(self):
        self.assertEqual(fl.recover_status(item("x", "building", attempts=3)), ("stuck", 3))
    def test_a_stale_shipping_item_always_goes_back_to_ready(self):
        # Final wave, minor 5: attempts are the build's counter; a ship that stopped
        # part-way is the owner's to tap again, never stuck by an earlier build round.
        for attempts in (0, None, 1, 3):
            with self.subTest(attempts=attempts):
                self.assertEqual(fl.recover_status(item("x", "shipping", attempts=attempts)), ("ready", attempts or 0))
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


class LaneForDiff(unittest.TestCase):
    """The lane the runner gives the real diff: never looser than the plan's."""
    NEVER = (".claude/settings.json", ".claude/agents/x.md", ".mcp.json",
             "scripts/factory/factory_lib.py", "scripts/git-hooks/pre-commit",
             ".github/workflows/pages.yml", "CLAUDE.md",
             "tests/design-system-budget.json", "tests/design-system-button-budget.json",
             ".well-known/apple-app-site-association", ".gitmodules", ".gitattributes", ".npmrc",
             "vitest.config.js", "playwright.config.js", "playwright.int.config.js", "build.json",
             "scripts/design-system/compare.sh", "scripts/ds-count.mjs", "scripts/ds-buttons.mjs",
             "scripts/ds-shapes.mjs", "scripts/ds-stamp.mjs", "tests/no-committed-secrets.test.js",
             # R16: files that replace or are the test gates
             "vitest.config.ts", "vitest.config.mts", "vitest.workspace.js", "vite.config.ts", "vite.config.mjs",
             "playwright.config.ts", "playwright.int.config.mjs", "tests/design-system-ratchet.test.js",
             "tests/design-system-buttons.test.js", "tests/design-system-shapes.test.js",
             "tests/mirror-drift.test.js",
             # R27: agent instructions in any folder (the reviewer would load them)
             "docs/CLAUDE.md", "e2e/claude.md", "tests/a/CLAUDE.local.md", "docs/Claude.Local.MD",
             "a/b/.claude/settings.json", "docs/.Claude/x.md", "tools/.mcp.json", "e2e/sub/.MCP.json")
    APPROVAL = ("sql/2026-12-20-x.sql", "supabase/functions/send-push/index.ts",
                "android/app/build.gradle.kts", "ios/Wrotate/Wrotate/App.swift",
                "infra/click-tracking/app.ts", "scripts/gen-sitemap.mjs", "privacy.html", "terms.html",
                "open.html", "package.json", "package-lock.json")

    def test_each_never_path(self):
        for path in self.NEVER:
            for plan_lane in ("auto", "approval"):
                with self.subTest(path=path, plan_lane=plan_lane):
                    lane, reasons = fl.lane_for_diff(["index.html", path], plan_lane)
                    self.assertEqual(lane, "never")
                    self.assertEqual(len(reasons), 1); self.assertIn(path, reasons[0])
    def test_the_mirror_list_may_only_gain_names(self):
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        with open(os.path.join(root, fl.MIRROR_LIST), encoding="utf-8") as f:
            real = f.read()
        grown = real.replace("\n];", "\n  'brandNewHelper', '_another$1',\n];", 1)
        self.assertTrue(fl.mirror_list_only_adds(real, grown))
        self.assertTrue(fl.mirror_list_only_adds(real, real.replace("'moonPhaseTime',", "'moonPhaseTime', 'x',", 1)))
        first = "const VERBATIM = [\n"
        for why, new in (("the same", real), ("a name gone", real.replace("'isoWeek',", "'x',", 1)),
                         ("a name swapped for a second copy of another", real.replace("'isoWeek',", "'escHtml',", 1)),
                         ("one gone, two added", grown.replace("'isoWeek',", "", 1)),
                         ("a name twice", grown.replace("'brandNewHelper',", "'brandNewHelper', 'isoWeek',")),
                         ("an empty slot", grown.replace("'brandNewHelper',", "'brandNewHelper',,")),
                         ("a missing comma", grown.replace("'brandNewHelper',", "'brandNewHelper'")),
                         ("an odd space", grown.replace("'brandNewHelper',", "'brandNewHelper',\x1c")),
                         ("windows line ends", grown.replace("\n", "\r\n")),
                         ("an unreadable character", grown + "// \ufffd\n"),
                         ("a comment in the list", grown.replace("'brandNewHelper',", "'brandNewHelper', // 'y'")),
                         ("code in the list", grown.replace("'brandNewHelper',", "...[].concat('q'),")),
                         ("a block comment", grown.replace("'brandNewHelper',", "/* 'isoWeek', */ 'q',")),
                         ("a line after the list", grown + "VERBATIM.length = 0;\n"),
                         ("a line before the list", "// x\n" + grown),
                         ("ADAPTED grown too", grown.replace("const ADAPTED = [", "const ADAPTED = [ 'zz',")),
                         ("a second list", grown + first + "];\n"), ("no list", grown.replace(first, "const V = [\n")),
                         ("no end", grown.replace("\n];", "\n]")), ("not text", None)):
            with self.subTest(why=why):
                self.assertNotEqual(new, grown)
                self.assertFalse(fl.mirror_list_only_adds(real, new))
        self.assertFalse(fl.mirror_list_only_adds(None, grown))
        self.assertFalse(fl.mirror_list_only_adds(grown.replace("'brandNewHelper',", "// c"), grown))
    def test_a_budget_json_edit_is_never_even_for_an_auto_plan(self):
        lane, reasons = fl.lane_for_diff(["tests/design-system-budget.json"], "auto", ["index.html"])
        self.assertEqual(lane, "never"); self.assertIn("tests/design-system-budget.json", reasons[0])
    def test_an_ordinary_test_with_an_auto_plan_stays_auto(self):
        self.assertEqual(fl.lane_for_diff(["tests/factory-tab.test.js"], "auto"), ("auto", []))
        self.assertEqual(fl.lane_for_diff(["index.html", "tests/factory-tab.test.js"], "auto", ["index.html"]),
                         ("auto", []))
    def test_index_html_and_a_test_with_an_auto_plan_stay_auto(self):
        self.assertEqual(fl.lane_for_diff(["index.html", "tests/x.test.js"], "auto"), ("auto", []))
        self.assertEqual(fl.lane_for_diff(["index.html", "tests/x.test.js"], "auto", ["index.html"]), ("auto", []))
    def test_each_approval_path(self):
        for path in self.APPROVAL:
            with self.subTest(path=path):
                lane, reasons = fl.lane_for_diff(["index.html", path], "auto")
                self.assertEqual(lane, "approval")
                self.assertEqual(len(reasons), 1); self.assertIn(path, reasons[0])
    def test_the_design_system_scripts_are_never_not_approval(self):
        # Checked before the general scripts/ approval rule.
        for path in ("scripts/design-system/README.md", "scripts/ds-stamp.mjs"):
            with self.subTest(path=path):
                self.assertEqual(fl.lane_for_diff([path], "auto")[0], "never")
    def test_matching_is_on_whole_segments_from_the_root(self):
        for path, lane in (("docs/scripts/factory/x.md", "auto"), ("e2e/.github/x.spec.js", "auto"),
                           ("scripts/factoryx.py", "approval"), ("scripts/factory", "approval"),
                           (".claudex/a.txt", "auto"), ("w/CLAUDE.md", "never"),        # R27: any folder
                           ("w/claude.mdx", "auto"), ("docs/x.claude/a.md", "auto"),
                           ("tests/sub/design-system-budget.json", "auto"), ("sqlx/a.sql", "auto"),
                           ("docs/privacy.html", "auto"), ("tests/factory-tab.test.js", "auto"),
                           ("e2e/vitest.config.ts", "auto"), ("tests/vite.config.js", "auto"),
                           ("docs/tests/mirror-drift.test.js", "auto"),
                           ("tests/design-system-x/budget.json", "auto"), ("e2e/playwright.config.js", "auto")):
            with self.subTest(path=path):
                self.assertEqual(fl.lane_for_diff([path], "auto")[0], lane)
    def test_matching_ignores_letter_case(self):
        # macOS folders ignore case, so .Claude/ is .claude/ on the Mac.
        for path in (".Claude/settings.json", ".GITHUB/workflows/x.yml", "Scripts/Factory/a.py",
                     "claude.md", "Tests/Design-System-Budget.json"):
            with self.subTest(path=path):
                self.assertEqual(fl.lane_for_diff([path], "auto")[0], "never")
        self.assertEqual(fl.lane_for_diff(["SQL/a.sql"], "auto")[0], "approval")
    def test_a_gitattributes_file_anywhere_is_never(self):
        # One in a subfolder can hide a file's changes from the diff the reviewer reads.
        for path in ("w/.gitattributes", "tests/.gitmodules"):
            with self.subTest(path=path):
                self.assertEqual(fl.lane_for_diff([path], "auto")[0], "never")
    def test_an_unusual_file_name_is_never(self):
        # Any letter outside ASCII too: the Mac folds U+017F to "s", so ſcripts/ lands on scripts/.
        for path in ("", "/etc/hosts", "a/../b", "..", "a\\b", "a\x01b", "a\nb", "tab\there", "x\x7f",
                     "./index.html", "a//b", "w/", ".", None, 5, "\u017fcripts/factory/x.py", ".mcp.j\u017fon",
                     "\u017fcripts/git-hooks/pre-commit", "w/cafe\u0301.js", "w/caf\u00e9.js", "\u212aey.js"):
            with self.subTest(path=path):
                lane, reasons = fl.lane_for_diff([path], "auto")
                self.assertEqual(lane, "never")
                self.assertEqual(len(reasons), 1); self.assertIn("an unusual file name", reasons[0])
                self.assertIsNone(re.search(r"[\x00-\x08\x0b-\x1f\x7f]", reasons[0]))
    def test_a_file_outside_the_plan_needs_approval(self):
        lane, reasons = fl.lane_for_diff(["index.html", "model-page.js"], "auto", ["index.html"])
        self.assertEqual(lane, "approval")
        self.assertEqual(len(reasons), 1)
        self.assertIn("model-page.js", reasons[0]); self.assertIn("plan", reasons[0])
    def test_tests_and_docs_are_never_outside_the_plan(self):
        paths = ["index.html", "tests/a.test.js", "e2e/x.spec.js", "docs/a.txt", "wrotate_test.js",
                 "README.md", "w/notes.md"]
        self.assertEqual(fl.lane_for_diff(paths, "auto", ["index.html"]), ("auto", []))
    def test_a_folder_entry_in_the_plan(self):
        self.assertEqual(fl.lane_for_diff(["w/index.html"], "auto", ["w/"]), ("auto", []))
        self.assertEqual(fl.lane_for_diff(["w/index.html"], "auto", ["w"])[0], "approval")
        self.assertEqual(fl.lane_for_diff(["wx/index.html"], "auto", ["w/"])[0], "approval")
    def test_no_files_expected_skips_the_plan_rule(self):
        for expected in (None, []):
            with self.subTest(expected=expected):
                self.assertEqual(fl.lane_for_diff(["model-page.js"], "auto", expected), ("auto", []))
    def test_never_looser_than_the_plan(self):
        self.assertEqual(fl.lane_for_diff(["index.html"], "approval", ["index.html"]), ("approval", []))
        self.assertEqual(fl.lane_for_diff(["index.html"], "never"), ("never", []))
        self.assertEqual(fl.lane_for_diff(["sql/a.sql"], "never")[0], "never")
        self.assertEqual(fl.lane_for_diff([], "auto"), ("auto", []))
    def test_an_unknown_plan_lane_counts_as_approval(self):
        for plan_lane in ("fast", None, "", "AUTO"):
            with self.subTest(plan_lane=plan_lane):
                self.assertEqual(fl.lane_for_diff(["index.html"], plan_lane)[0], "approval")
                self.assertEqual(fl.lane_for_diff([".github/x.yml"], plan_lane)[0], "never")
    def test_never_wins_and_its_reasons_come_first(self):
        lane, reasons = fl.lane_for_diff(["sql/a.sql", ".github/x.yml"], "auto")
        self.assertEqual(lane, "never")
        self.assertIn(".github/x.yml", reasons[0]); self.assertIn("sql/a.sql", reasons[1])
    def test_at_most_ten_reasons(self):
        paths = [f".github/workflows/w{i}.yml" for i in range(15)]
        lane, reasons = fl.lane_for_diff(paths, "auto")
        self.assertEqual(lane, "never"); self.assertEqual(len(reasons), 10)
    def test_reasons_are_plain_sentences(self):
        _, reasons = fl.lane_for_diff([".github/x.yml", "sql/a.sql", "model-page.js"], "auto", ["index.html"])
        self.assertEqual(len(reasons), 3)
        for r in reasons:
            self.assertTrue(r[0].isupper() and r.endswith("."), r)
        long = "w/" + "a" * 500 + ".js"
        _, reasons = fl.lane_for_diff([long], "auto", ["index.html"])
        self.assertLess(len(reasons[0]), 250)


SHA_A, SHA_B = "a" * 40, "b" * 40
ZERO = "0" * 40


def raw(*records):
    """git diff-tree -r -z --raw --no-renames output for (old_mode, new_mode, status, path) records."""
    return "".join(f":{om} {nm} {SHA_A if om != '000000' else ZERO} {SHA_B if nm != '000000' else ZERO} {st}\0{p}\0"
                   for om, nm, st, p in records)


class ParseRawDiff(unittest.TestCase):
    def test_records(self):
        text = raw(("100644", "100644", "M", "index.html"), ("000000", "100755", "A", "tests/new file.sh"),
                   ("100644", "000000", "D", "w/old\nname.js"), ("100644", "120000", "T", "link"))
        self.assertEqual(fl.parse_raw_diff(text), [
            {"path": "index.html", "old_mode": "100644", "new_mode": "100644", "status": "M"},
            {"path": "tests/new file.sh", "old_mode": "000000", "new_mode": "100755", "status": "A"},
            {"path": "w/old\nname.js", "old_mode": "100644", "new_mode": "000000", "status": "D"},
            {"path": "link", "old_mode": "100644", "new_mode": "120000", "status": "T"}])
    def test_empty(self):
        self.assertEqual(fl.parse_raw_diff(""), [])
    def test_sha256_ids(self):
        text = f":100644 100644 {'c' * 64} {'d' * 64} M\0a.js\0"
        self.assertEqual(fl.parse_raw_diff(text)[0]["path"], "a.js")
    def test_anything_else_is_an_error(self):
        good = raw(("100644", "100644", "M", "a.js"))
        for bad in ("garbage", good[:-1] + "x", good + "junk", good + ":100644", good.replace(":", "", 1),
                    good.replace("100644 100644", "10064 100644"), good.replace(SHA_A, "a" * 39),
                    good.replace(" M\0", " R100\0") + "b.js\0", good.replace(" M\0", " Q\0"),
                    good.replace("a.js", ""), "\0", good.replace(SHA_A, "A" * 40)):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                fl.parse_raw_diff(bad)


def entry(path, new_mode="100644", old_mode="100644", status="M"):
    return {"path": path, "old_mode": old_mode, "new_mode": new_mode, "status": status}


class TreeProblems(unittest.TestCase):
    def test_plain_files_are_fine(self):
        entries = [entry("a.js"), entry("run.sh", "100755"), entry("gone.js", "000000", status="D"),
                   entry("was-a-link", "100644", old_mode="120000", status="T")]
        self.assertEqual(fl.tree_problems(entries), [])
        self.assertEqual(fl.tree_problems([]), [])
    def test_a_link(self):
        problems = fl.tree_problems([entry("a.js"), entry("w/x", "120000", status="A")])
        self.assertEqual(len(problems), 1); self.assertIn("w/x", problems[0]); self.assertIn("link", problems[0])
    def test_a_nested_repository(self):
        problems = fl.tree_problems([entry("vendor/lib", "160000", status="A")])
        self.assertEqual(len(problems), 1); self.assertIn("vendor/lib", problems[0])
        self.assertIn("repository", problems[0])
    def test_any_other_mode(self):
        for mode in ("100664", "040000", "100600"):
            with self.subTest(mode=mode):
                problems = fl.tree_problems([entry("odd", mode)])
                self.assertEqual(len(problems), 1); self.assertIn("odd", problems[0])
    def test_more_than_200_files(self):
        self.assertEqual(fl.tree_problems([entry(f"f{i}.js") for i in range(200)]), [])
        problems = fl.tree_problems([entry(f"f{i}.js") for i in range(201)])
        self.assertEqual(len(problems), 1); self.assertIn("201", problems[0]); self.assertIn("200", problems[0])
    def test_build_json_at_the_root(self):
        problems = fl.tree_problems([entry("build.json", "100644", "000000", "A")])
        self.assertEqual(len(problems), 1); self.assertIn("build.json", problems[0])
        self.assertEqual(fl.tree_problems([entry("docs/build.json")]), [])
        for name in ("Build.json", "BUILD.JSON"):
            with self.subTest(name=name):
                self.assertEqual(len(fl.tree_problems([entry(name)])), 1)
    def test_plain_sentences_and_a_cap(self):
        problems = fl.tree_problems([entry(f"l{i}", "120000") for i in range(30)])
        self.assertLessEqual(len(problems), 10)
        for p in problems:
            self.assertTrue(p[0].isupper() and p.endswith("."), p)


# Secret-shaped fixtures are joined from pieces at run time: tests/no-committed-secrets.test.js
# scans this file, and none of these strings appears whole in it.
def _fake(*parts):
    return "".join(parts)


FAKE_SECRETS = {
    "an Anthropic key": _fake("sk", "-ant-", "api03-", "Q" * 40),
    "a long JWT": _fake("ey", "J", "h" * 30, ".", "ey", "J", "p" * 60, ".", "s" * 40),
    "a Supabase secret key": _fake("sb", "_secret_", "k" * 30),
    "a Supabase access token": _fake("sb", "p_", "0123456789abcdef" * 3),
    "a trigger secret": _fake("x-campaign", "-secret': '", "0123456789abcdef" * 2, "'"),
    "an AWS access key": _fake("AK", "IA", "ABCDEFGHIJ234567"),
    "a private key": _fake("-----BEGIN ", "RSA PRIVATE", " KEY-----"),
    "a GitHub token": _fake("gh", "p_", "G" * 36),
    "a PostHog personal key": _fake("ph", "x_", "P" * 40),
    "a Google API key": _fake("AI", "za", "Sy", "B" * 33),
    "a Slack token": _fake("xo", "xb-", "1234567890-", "abcdefghij"),
}


MB = 1 << 20


def _mb(prefix, tail=""):
    """About 1 MB: the prefix repeated, or the prefix once and the tail repeated."""
    return prefix * (MB // len(prefix)) if not tail else prefix + tail * (MB // len(tail))


# Each pattern family's worst case: a long run of its own start, or its start
# followed by a long run of what may follow it.
HOSTILE = {"eyJ": _mb("eyJ"), "eyJ dots": _mb("eyJa."), "eyJ one token": _mb("eyJ", "a"),
           "sk-ant-": _mb("sk-ant-"), "sb_secret_": _mb("sb_secret_"), "sbp_": _mb("sbp_"),
           "x-campaign-secret": _mb("x-campaign-secret"), "x-campaign-secret spaces": _mb("x-campaign-secret:", " "),
           "AKIA": _mb("AKIA"), "-----BEGIN": _mb("-----BEGIN"), "-----BEGIN run": _mb("-----BEGIN ", "A"),
           "-----BEGIN PRIVATE": _mb("-----BEGIN ", "PRIVATE "), "ghp_": _mb("ghp_"),
           "github_pat_": _mb("github_pat_"), "phx_": _mb("phx_"), "AIza": _mb("AIza"), "xoxb-": _mb("xoxb-"),
           "[skip": _mb("[skip"), "[skip spaces": _mb("[skip", " "), "[ spaces": _mb("[", " "),
           "nested markers": "[skip " * (MB // 9) + "ci]" * (MB // 9), "skip-checks": _mb("skip-checks:"),
           "skip-checks lines": _mb("[skip ci]skip-checks: x\n"), "@": _mb("@"), "#1": _mb("#1"),
           "owner/repo": _mb("a/"), "one owner": _mb("a/", "b"), "gh-": _mb("gh-"), "github.com": _mb("github.com/")}


class LinearTime(unittest.TestCase):
    """The builder writes the diff: no pattern may take more than linear time on
    it (the tick holds its lock while it checks)."""
    def test_every_pattern_ends_fast_on_a_megabyte_of_its_worst_case(self):
        for name, text in HOSTILE.items():
            for fn in (lambda x: fl.secret_hits(x, ("my-own-secret-1",)), fl.strip_ci_markers,
                       lambda x: fl.pr_text(good_plan(summary=x, steps=[x]), {}, ITEM_ID)):
                with self.subTest(name=name, fn=fn):
                    start = time.monotonic()
                    fn(text)
                    self.assertLess(time.monotonic() - start, 2.0)
    def test_nested_markers_still_all_go(self):
        out = fl.strip_ci_markers("[skip " * 50 + "ci]" * 50 + " end")
        self.assertIsNone(re.search(r"(?i)\[\s*skip\s+ci\s*\]", out)); self.assertIn("end", out)


class SecretHits(unittest.TestCase):
    def test_each_family_by_name(self):
        for name, secret in FAKE_SECRETS.items():
            with self.subTest(name=name):
                hits = fl.secret_hits("+const x = '" + secret + "';\n")
                self.assertEqual(hits, [name])
                for h in hits:
                    self.assertNotIn(secret, h)
    def test_more_shapes_of_the_same_families(self):
        for name, secret in (("a GitHub token", _fake("gh", "o_", "g" * 36)),
                             ("a GitHub token", _fake("gh", "s_", "g" * 36)),
                             ("a GitHub token", _fake("git", "hub_pat_", "A" * 22, "_", "b" * 59)),
                             ("a private key", _fake("-----BEGIN ", "PRIVATE", " KEY-----")),
                             ("a private key", _fake("-----BEGIN ", "OPENSSH PRIVATE", " KEY-----")),
                             ("an AWS access key", _fake("AS", "IA", "ABCDEFGHIJ234567")),
                             ("a Slack token", _fake("xo", "xp-", "1234-5678-abcd"))):
            with self.subTest(secret=secret):
                self.assertEqual(fl.secret_hits(secret), [name])
    def test_a_short_jwt_shape_is_not_a_hit(self):
        short = _fake("ey", "J", "h" * 10, ".", "ey", "J", "p" * 10, ".", "s" * 10)
        self.assertEqual(fl.secret_hits(short), [])
    def test_plain_code_has_no_hits(self):
        for text in ("", "const sk = 'ask-anything';", "AKIA is a prefix", "see -----BEGIN CERTIFICATE-----",
                     "the phx_ prefix", "sb_secret_ keys are rotated", "eyJ.", "AIza short"):
            with self.subTest(text=text):
                self.assertEqual(fl.secret_hits(text), [])
    def test_a_known_value(self):
        known = ("fake-plan-token-for-tests-only-7Qx", "short", "", None, 42)
        self.assertEqual(fl.secret_hits("x = 'fake-plan-token-for-tests-only-7Qx'", known), ["a known secret"])
        self.assertEqual(fl.secret_hits("short words only", known), [])
        self.assertEqual(fl.secret_hits("eight888", ("eight888",)), ["a known secret"])
        self.assertEqual(fl.secret_hits("seven77", ("seven77",)), [])
    def test_each_name_once_known_first_in_a_fixed_order(self):
        text = "\n".join([FAKE_SECRETS["a GitHub token"], FAKE_SECRETS["an Anthropic key"],
                          FAKE_SECRETS["an Anthropic key"] + "x", "my-own-secret-1"])
        self.assertEqual(fl.secret_hits(text, ("my-own-secret-1",)),
                         ["a known secret", "an Anthropic key", "a GitHub token"])


def tool_use(id, name, command=None, **extra):
    inp = {"command": command} if command is not None else {"file_path": "/x"}
    inp.update(extra)
    return json.dumps({"type": "assistant", "message": {"content": [
        {"type": "tool_use", "id": id, "name": name, "input": inp}]}})


def tool_result(id, is_error=None):
    block = {"type": "tool_result", "tool_use_id": id, "content": "out"}
    if is_error is not None:
        block["is_error"] = is_error
    return json.dumps({"type": "user", "message": {"content": [block]}})


def stream(*lines):
    return "\n".join(lines) + "\n"


class BashCalls(unittest.TestCase):
    def test_a_call_sent_to_the_background_is_not_ok(self):
        # Its immediate result ("running in background") says nothing about the tests.
        text = stream(tool_use("t1", "Bash", "npm test", run_in_background=True), tool_result("t1", False),
                      tool_use("t2", "Bash", "npm run test:coverage", run_in_background=False), tool_result("t2"),
                      tool_use("t3", "Bash", "npm test", run_in_background="yes"), tool_result("t3"))
        found = fl.bash_calls(text)
        self.assertEqual(found, [{"command": "npm test", "ok": False}, {"command": "npm run test:coverage", "ok": True},
                                 {"command": "npm test", "ok": False}])
        self.assertEqual(fl.tests_proven(found, [], ["a.js"]), ["The last run of npm test did not pass."])
    def test_every_call_in_order_with_its_outcome(self):
        text = stream('{"type":"system","subtype":"init"}', "not json",
                      tool_use("t1", "Bash", "npm test"), tool_result("t1", False),
                      tool_use("t2", "Read"), tool_result("t2", True),
                      tool_use("t3", "Bash", "npm run test:coverage"), tool_result("t3", True),
                      tool_use("t4", "Bash", "git status"), tool_result("t4"),
                      tool_use("t5", "Bash", "git commit -m x"),
                      '{"type":"result","subtype":"success","is_error":false,"result":"done"}')
        self.assertEqual(fl.bash_calls(text), [
            {"command": "npm test", "ok": True}, {"command": "npm run test:coverage", "ok": False},
            {"command": "git status", "ok": True}, {"command": "git commit -m x", "ok": False}])
    def test_a_result_before_its_call_and_odd_lines(self):
        text = stream(tool_result("t1"), tool_use("t1", "Bash", "npm test"), "[1]", "{}", '"x"',
                      '{"message": {"content": "text"}}', '{"message": null}')
        self.assertEqual(fl.bash_calls(text), [{"command": "npm test", "ok": True}])
    def test_nothing(self):
        self.assertEqual(fl.bash_calls(""), [])
        self.assertEqual(fl.bash_calls("garbage\n"), [])


def calls(*pairs):
    return [{"command": c, "ok": ok} for c, ok in pairs]


GOOD_CALLS = (("npm test", True), ("npm run test:coverage", True))


class TestsProven(unittest.TestCase):
    def test_both_suites_run_and_green(self):
        self.assertEqual(fl.tests_proven(calls(*GOOD_CALLS), [], ["index.html"]), [])
    def test_a_missing_suite(self):
        problems = fl.tests_proven(calls(("npm test", True)), [], ["index.html"])
        self.assertEqual(len(problems), 1); self.assertIn("npm run test:coverage", problems[0])
        self.assertEqual(len(fl.tests_proven([], [], ["index.html"])), 2)
    def test_the_last_run_decides(self):
        green_last = calls(("npm test", False), ("npm test", True), ("npm run test:coverage", True))
        self.assertEqual(fl.tests_proven(green_last, [], ["a.js"]), [])
        red_last = calls(("npm test", True), ("npm run test:coverage", True), ("npm test", False))
        problems = fl.tests_proven(red_last, [], ["a.js"])
        self.assertEqual(len(problems), 1); self.assertIn("npm test", problems[0])
    def test_what_counts_as_the_command(self):
        for cmd, counts in (("npm test -- tests/a.test.js", False), ("  npm test  ", True), ("npm test ", True),
                            ("npm test:coverage", False), ("echo npm test", False), ("npm testx", False),
                            ("npm test && true", False), ("npm test; true", False), ("npm test | tee x", False),
                            ("npm test\ntrue", False), ("npm test || true", False), ("npm test &", False)):
            with self.subTest(cmd=cmd):
                problems = fl.tests_proven(calls((cmd, True), ("npm run test:coverage", True)), [], ["a.js"])
                self.assertEqual(problems == [], counts)
    def test_a_chained_last_call_does_not_hide_a_red_one(self):
        c = calls(("npm test", False), ("npm test || true", True), ("npm run test:coverage", True))
        self.assertEqual(len(fl.tests_proven(c, [], ["a.js"])), 1)
    def test_function_tests_are_never_required(self):
        # R18: they cannot run in the box (no network for their imports); GitHub's check runs them.
        for paths in (["supabase/functions/send-push/index.ts"], ["a.js"], []):
            with self.subTest(paths=paths):
                self.assertEqual(fl.tests_proven(calls(*GOOD_CALLS), [], paths), [])
        listed = [{"command": "npm run test:functions", "exit_code": 0}]     # listed: proven like any entry
        self.assertEqual(len(fl.tests_proven(calls(*GOOD_CALLS), listed, ["a.js"])), 1)
    def test_every_listed_command_must_be_in_the_record(self):
        listed = [{"command": "npm test -- tests/a.test.js", "exit_code": 0}, {"command": "npm test", "exit_code": 0}]
        problems = fl.tests_proven(calls(*GOOD_CALLS), listed, ["a.js"])
        self.assertEqual(len(problems), 1); self.assertIn("npm test -- tests/a.test.js", problems[0])
        ran = calls(*GOOD_CALLS, ("npm test -- tests/a.test.js", True))
        self.assertEqual(fl.tests_proven(ran, listed, ["a.js"]), [])
        red = calls(*GOOD_CALLS, ("npm test -- tests/a.test.js", False))
        problems = fl.tests_proven(red, listed, ["a.js"])
        self.assertEqual(len(problems), 1); self.assertIn("npm test -- tests/a.test.js", problems[0])
    def test_a_failing_single_file_run_is_covered_by_a_later_full_pass(self):
        # Owner, 2026-12-20: a builder writes the test first, sees it fail on its own, fixes the
        # code, then runs the whole suite; the later full npm test pass proves the file.
        listed = [{"command": "npm test -- tests/feed-rank.test.js", "exit_code": 0}]
        live = calls(("npm test -- tests/feed-rank.test.js", False), ("npm test", True), ("npm run test:coverage", True))
        self.assertEqual(fl.tests_proven(live, listed, ["a.js"]), [])
        two = [{"command": "npm test -- tests/a.test.js tests/sub/b_c-1.test.js", "exit_code": 0}]
        self.assertEqual(fl.tests_proven(calls(("npm test -- tests/a.test.js tests/sub/b_c-1.test.js", False),
                                               *GOOD_CALLS), two, ["a.js"]), [])
    def test_a_full_pass_before_the_failing_run_proves_nothing(self):
        listed = [{"command": "npm test -- tests/feed-rank.test.js", "exit_code": 0}]
        for order in (calls(("npm test", True), ("npm run test:coverage", True), ("npm test -- tests/feed-rank.test.js", False)),
                      calls(("npm test -- tests/feed-rank.test.js", False), ("npm test", True),
                            ("npm test -- tests/feed-rank.test.js", False), ("npm run test:coverage", True))):
            with self.subTest(order=[c["command"] for c in order]):
                self.assertEqual(fl.tests_proven(order, listed, ["a.js"]),
                                 ["The last run of npm test -- tests/feed-rank.test.js did not pass."])
    def test_only_plain_test_files_after_npm_test_are_covered(self):
        for command in ("npm test -- -t x", "npm test -- tests/a.test.js -t x", "npm test -- e2e/a.test.js",
                        "npm test -- tests/../a.test.js", "npm test -- tests/a.spec.js", "npm test -- tests/a.test.ts",
                        "npm test -- tests/a$(x).test.js", "npm test --  tests/a.test.js", "npm test --",
                        "npm test -- tests/", "npm test tests/a.test.js", "npm run test:coverage -- tests/x.test.js",
                        "node x.js", "npx vitest run tests/a.test.js"):
            with self.subTest(command=command):
                listed = [{"command": command, "exit_code": 0}]
                ran = calls((command, False), *GOOD_CALLS)
                self.assertEqual(fl.tests_proven(ran, listed, ["a.js"]), ["The last run of %s did not pass." % command])
    def test_a_later_npm_test_covers_only_when_it_passed_alone_in_the_foreground(self):
        listed = [{"command": "npm test -- tests/a.test.js", "exit_code": 0}]
        for later in (("npm test", False), ("npm test || true", True), ("npm test; true", True), ("npm test &", True),
                      ("npm test -- tests/b.test.js", True), ("npm run test:coverage", True)):
            with self.subTest(later=later):
                ran = calls(("npm test", True), ("npm run test:coverage", True), ("npm test -- tests/a.test.js", False), later)
                self.assertIn("The last run of npm test -- tests/a.test.js did not pass.", fl.tests_proven(ran, listed, ["a.js"]))
        # Sent to the background: bash_calls gives it ok False, so it never covers.
        text = stream(tool_use("t1", "Bash", "npm test -- tests/a.test.js"), tool_result("t1", True),
                      tool_use("t2", "Bash", "npm run test:coverage"), tool_result("t2"),
                      tool_use("t3", "Bash", "npm test", run_in_background=True), tool_result("t3", False))
        self.assertIn("The last run of npm test -- tests/a.test.js did not pass.",
                      fl.tests_proven(fl.bash_calls(text), listed, ["a.js"]))
    def test_a_listed_single_file_run_never_run_is_still_never_run(self):
        listed = [{"command": "npm test -- tests/a.test.js", "exit_code": 0}]
        self.assertEqual(fl.tests_proven(calls(*GOOD_CALLS), listed, ["a.js"]),
                         ["The build never ran npm test -- tests/a.test.js on its own."])
    def test_a_required_command_is_proven_only_by_itself(self):
        # A run with arguments (a filter that may match nothing) proves nothing for npm test,
        # and a later red filtered run does not touch npm test's own proof.
        problems = fl.tests_proven(calls(("npm test -- tests/a.test.js", True), ("npm run test:coverage", True)),
                                   [], ["a.js"])
        self.assertEqual(problems, ["The build never ran npm test on its own."])
        self.assertEqual(fl.tests_proven(calls(*GOOD_CALLS, ("npm test -- tests/a.test.js", False)), [], ["a.js"]), [])
        c = calls(("npm test", True), ("npm run test:coverage -- --x", True))
        self.assertEqual(fl.tests_proven(c, [], ["a.js"]), ["The build never ran npm run test:coverage on its own."])
    def test_a_listed_entry_keeps_the_looser_rule(self):
        listed = [{"command": "npm test -- tests/a.test.js", "exit_code": 0}]
        ran = calls(*GOOD_CALLS, ("npm test -- tests/a.test.js --reporter=dot", True))
        self.assertEqual(fl.tests_proven(ran, listed, ["a.js"]), [])
    def test_entries_without_a_command_are_skipped(self):
        listed = [{"exit_code": 0}, {"command": "  ", "exit_code": 0}, "npm test", None]
        self.assertEqual(fl.tests_proven(calls(*GOOD_CALLS), listed, ["a.js"]), [])
    def test_plain_sentences(self):
        for p in fl.tests_proven(calls(("npm test", False)), [{"command": "npm run x\x07", "exit_code": 1}], []):
            self.assertTrue(p[0].isupper() and p.endswith("."), p)
            self.assertNotIn("\x07", p)


def good_build(**over):
    b = {"done": True, "summary": "Added the wear count.", "left_out": [],
         "tests_run": [{"command": "npm test", "exit_code": 0}]}
    b.update(over)
    return b


class ValidateBuild(unittest.TestCase):
    def test_good(self):
        self.assertEqual(fl.validate_build(good_build()), [])
        self.assertEqual(fl.validate_build(good_build(done=False, summary="x" * 400, tests_run=[],
                                                      left_out=["the email"])), [])
    def test_not_a_dict(self):
        for obj in (None, [], "build", 3):
            with self.subTest(obj=obj):
                self.assertEqual(len(fl.validate_build(obj)), 1)
    def test_missing_key(self):
        for key in good_build():
            with self.subTest(key=key):
                b = good_build(); del b[key]
                problems = fl.validate_build(b)
                self.assertEqual(len(problems), 1); self.assertIn(key, problems[0])
    def test_bad_values(self):
        for key, bad in (("done", 1), ("done", "true"), ("done", None),
                         ("summary", ""), ("summary", "  "), ("summary", "x" * 401), ("summary", None),
                         ("tests_run", "npm test"), ("tests_run", [{"command": "npm test"}]),
                         ("tests_run", [{"command": "", "exit_code": 0}]),
                         ("tests_run", [{"command": "npm test", "exit_code": "0"}]),
                         ("tests_run", [{"command": "npm test", "exit_code": True}]),
                         ("tests_run", [{"command": 3, "exit_code": 0}]), ("tests_run", ["npm test"]),
                         ("left_out", "nothing"), ("left_out", [1]), ("left_out", None)):
            with self.subTest(key=key, bad=bad):
                problems = fl.validate_build(good_build(**{key: bad}))
                self.assertEqual(len(problems), 1); self.assertIn(key, problems[0])


def good_review(**over):
    r = {"verdict": "pass", "findings": [], "beyond_plan": [], "member_visible": True,
         "gated_by_experiment": True}
    r.update(over)
    return r


FINDING = {"file": "index.html", "line": 12, "problem": "The count is not translated."}


class ValidateReview(unittest.TestCase):
    def test_good(self):
        self.assertEqual(fl.validate_review(good_review()), [])
        self.assertEqual(fl.validate_review(good_review(verdict="fix", beyond_plan=["a new button"],
                                                        findings=[FINDING, dict(FINDING, line=None)])), [])
    def test_not_a_dict(self):
        for obj in (None, [], "pass"):
            with self.subTest(obj=obj):
                self.assertEqual(len(fl.validate_review(obj)), 1)
    def test_missing_key(self):
        for key in good_review():
            with self.subTest(key=key):
                r = good_review(); del r[key]
                problems = fl.validate_review(r)
                self.assertEqual(len(problems), 1); self.assertIn(key, problems[0])
    def test_bad_values(self):
        for key, bad in (("verdict", "ok"), ("verdict", "PASS"), ("verdict", None),
                         ("findings", "none"), ("findings", ["bad"]), ("findings", [dict(FINDING, line="12")]),
                         ("findings", [dict(FINDING, line=True)]), ("findings", [dict(FINDING, file=None)]),
                         ("findings", [dict(FINDING, problem="")]), ("findings", [{"file": "a", "line": 1}]),
                         ("beyond_plan", "x"), ("beyond_plan", [None]),
                         ("member_visible", 1), ("member_visible", None), ("gated_by_experiment", "no")):
            with self.subTest(key=key, bad=bad):
                problems = fl.validate_review(good_review(**{key: bad}))
                self.assertEqual(len(problems), 1); self.assertIn(key, problems[0])


class TrimReview(unittest.TestCase):
    def test_caps_and_cleans(self):
        r = good_review(verdict="fix", findings=[dict(FINDING, problem="p\x00" + "x" * 600)] * 25,
                        beyond_plan=["b\x07" + "y" * 600] * 25, extra="dropped")
        out = fl.trim_review(r)
        self.assertEqual(set(out), {"verdict", "findings", "beyond_plan", "member_visible", "gated_by_experiment"})
        self.assertEqual(len(out["findings"]), 20); self.assertEqual(len(out["beyond_plan"]), 20)
        self.assertEqual(out["findings"][0], {"file": "index.html", "line": 12, "problem": ("p" + "x" * 600)[:500]})
        self.assertEqual(out["beyond_plan"][0], ("b" + "y" * 600)[:500])
        self.assertEqual((out["verdict"], out["member_visible"], out["gated_by_experiment"]), ("fix", True, True))
    def test_a_good_review_is_kept_as_it_is(self):
        r = good_review(findings=[FINDING, dict(FINDING, line=None)], beyond_plan=["a"])
        self.assertEqual(fl.trim_review(r), r)


class ReviewOutcome(unittest.TestCase):
    def test_outcomes(self):
        self.assertEqual(fl.review_outcome(good_review()), "pass")
        self.assertEqual(fl.review_outcome(good_review(verdict="fix")), "fix")
        self.assertEqual(fl.review_outcome(good_review(verdict="reject")), "reject")
        self.assertEqual(fl.review_outcome(good_review(verdict="reject", beyond_plan=["x"])), "reject")
    def test_anything_beyond_the_plan_is_a_fix_even_with_pass(self):
        self.assertEqual(fl.review_outcome(good_review(beyond_plan=["a new setting"])), "fix")
    def test_an_unknown_verdict_is_never_a_pass(self):
        self.assertEqual(fl.review_outcome(good_review(verdict="ok")), "fix")
        self.assertEqual(fl.review_outcome({}), "fix")


class AfterFailedRound(unittest.TestCase):
    def test_first_failed_round_goes_back_to_the_queue(self):
        self.assertEqual(fl.after_failed_round(0), ("queued", 1))
        self.assertEqual(fl.after_failed_round(None), ("queued", 1))
    def test_second_is_stuck(self):
        self.assertEqual(fl.after_failed_round(1), ("stuck", 2))
        self.assertEqual(fl.after_failed_round(4), ("stuck", 5))


class Names(unittest.TestCase):
    ID = "3f2a9c1e-1111-4111-8111-111111111111"
    def test_short_id_and_branch(self):
        self.assertEqual(fl.short_id(self.ID), "3f2a9c1e")
        self.assertEqual(fl.branch_name(self.ID), "factory/3f2a9c1e")
    def test_only_a_full_uuid(self):
        for bad in ("3f2a9c1e", "../../etc", "-3f2a9c1-1111-4111-8111-111111111111", self.ID + "\n",
                    self.ID.upper(), None, 5):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                fl.branch_name(bad)


class StripCiMarkers(unittest.TestCase):
    def test_markers_go_whatever_the_case(self):
        for marker in ("[skip ci]", "[ci skip]", "[no ci]", "[skip actions]", "[actions skip]",
                       "[SKIP CI]", "[Skip Actions]", "[skip  ci]"):
            with self.subTest(marker=marker):
                self.assertEqual(fl.strip_ci_markers(f"Add a count {marker} now"), "Add a count  now")
    def test_a_skip_checks_line_goes(self):
        self.assertEqual(fl.strip_ci_markers("Add a count\n\nskip-checks: true\nmore"), "Add a count\n\nmore")
        self.assertEqual(fl.strip_ci_markers("Add\n  Skip-Checks:true"), "Add\n")
        self.assertEqual(fl.strip_ci_markers("we skip-checks: here"), "we skip-checks: here")
    def test_a_marker_rebuilt_by_removal_also_goes(self):
        self.assertEqual(fl.strip_ci_markers("a [skip [skip ci]ci] b"), "a  b")
    def test_control_characters_go(self):
        self.assertEqual(fl.strip_ci_markers("a\x00b\x1b[1m"), "ab[1m")


ITEM_ID = "3f2a9c1e-1111-4111-8111-111111111111"


class CommitMessage(unittest.TestCase):
    def test_shape(self):
        self.assertEqual(fl.commit_message(good_plan(), ITEM_ID),
                         f"Factory: Show the wear count on the watch card.\n\nItem {ITEM_ID}")
    def test_first_line_only_cut_at_72(self):
        plan = good_plan(summary="  " + "w" * 100 + "\nsecond line")
        first = fl.commit_message(plan, ITEM_ID).split("\n")[0]
        self.assertEqual(first, "Factory: " + "w" * 72)
    def test_markers_and_control_characters_never_reach_it(self):
        plan = good_plan(summary="Add a count [skip ci]\x00 [CI SKIP]")
        msg = fl.commit_message(plan, ITEM_ID)
        self.assertEqual(msg.split("\n")[0], "Factory: Add a count")
        self.assertNotIn("skip", msg.lower()); self.assertNotIn("\x00", msg)
    def test_empty_falls_back(self):
        for summary in ("", "  ", "[skip ci]", "\x00\x01", None, 5):
            with self.subTest(summary=summary):
                msg = fl.commit_message(good_plan(summary=summary), ITEM_ID)
                self.assertEqual(msg, f"Factory change\n\nItem {ITEM_ID}")
    def test_a_bad_id_is_refused(self):
        with self.assertRaises(ValueError):
            fl.commit_message(good_plan(), "not-a-uuid")


class PrText(unittest.TestCase):
    def test_title_and_body(self):
        title, body = fl.pr_text(good_plan(), good_review(member_visible=True, gated_by_experiment=False), ITEM_ID)
        self.assertEqual(title, "Factory: Show the wear count on the watch card.")
        self.assertEqual(body, "Show the wear count on the watch card.\n\n"
                               "1. Add the count\n2. Test it\n\n"
                               "Changes what members see: yes\nBehind an experiment: no\n\n"
                               f"Built and reviewed by the WRotate factory. Item {ITEM_ID}.")
    def test_flags_read_no_when_absent(self):
        _, body = fl.pr_text(good_plan(), {"verdict": "pass"}, ITEM_ID)
        self.assertIn("Changes what members see: no\nBehind an experiment: no", body)
    def test_markers_never_reach_title_or_body(self):
        plan = good_plan(summary="Add [skip ci] a count\nskip-checks: true",
                         steps=["One [no ci]", "Two\nskip-checks:true"])
        title, body = fl.pr_text(plan, good_review(), ITEM_ID)
        for text in (title, body):
            self.assertNotIn("skip", text.lower()); self.assertNotIn("no ci", text.lower())
    def test_a_step_stays_on_its_line(self):
        _, body = fl.pr_text(good_plan(steps=["Add\nthe\tcount", "Test"]), good_review(), ITEM_ID)
        self.assertIn("1. Add the count\n2. Test\n", body)
    def test_mentions_and_issue_numbers_notify_no_one(self):
        plan = good_plan(summary="Ask @someone and fix #12 for admin@bereket.work", steps=["Ping @org/team"])
        title, body = fl.pr_text(plan, good_review(), ITEM_ID)
        for text in (title, body):
            self.assertIsNone(re.search(r"(?<![\w`])@\w", text), text)
            self.assertIsNone(re.search(r"(?<![\w`])#\d", text), text)
        self.assertIn("admin@bereket.work", body)
        self.assertIn("`@someone`", body); self.assertIn("`#12`", body)
    def test_other_issue_references_are_quoted_too(self):
        plan = good_plan(summary="Fixes odrunner/wrotate-feedback#3 and gh-4, see "
                                 "https://github.com/odrunner/wristlog/issues/5 and github.com/a/b/pull/6.",
                         steps=["Closes GH-7"])
        title, body = fl.pr_text(plan, good_review(), ITEM_ID)
        msg = fl.commit_message(plan, ITEM_ID)
        for quoted in ("`odrunner/wrotate-feedback#3`", "`gh-4`", "`https://github.com/odrunner/wristlog/issues/5`",
                       "`github.com/a/b/pull/6`", "`GH-7`"):
            self.assertIn(quoted, body)
        for text in (title, body, msg):
            bare = re.sub(r"`[^`]*`", "", text)
            # a cut link with no number left is no reference
            self.assertIsNone(re.search(r"#\d|(?i:gh)-\d|github\.com/[\w.-]+/[\w.-]+/(?:issues|pull)/\d", bare), text)
        self.assertTrue(title.startswith("Factory: Fixes `odrunner/wrotate-feedback#3`"))
    def test_a_stray_backtick_lets_no_mention_through(self):
        # Final wave, minor 12: "`@octocat" once stayed live (the quote pattern skips a name after a backtick).
        plan = good_plan(summary="Ask `@octocat and fix `#12 now", steps=["Ping `@org/team` and ``@other"])
        title, body = fl.pr_text(plan, good_review(), ITEM_ID)
        for text in (title, body, fl.commit_message(plan, ITEM_ID)):
            bare = re.sub(r"`[^`]*`", "", text)
            self.assertNotIn("@", bare, text); self.assertIsNone(re.search(r"#\d", bare), text)
        for quoted in ("`@octocat`", "`#12`", "`@org/team`", "`@other`"):
            self.assertIn(quoted, body)
    def test_empty_summary_falls_back(self):
        title, _ = fl.pr_text(good_plan(summary=""), good_review(), ITEM_ID)
        self.assertEqual(title, "Factory change")
    def test_title_matches_the_commit_message(self):
        plan = good_plan(summary="x" * 90)
        self.assertEqual(fl.pr_text(plan, good_review(), ITEM_ID)[0],
                         fl.commit_message(plan, ITEM_ID).split("\n")[0])


def check(name, bucket):
    return {"name": name, "bucket": bucket}


def green(*more):
    """Every required job passed (plus any other checks given)."""
    return [check(n, "pass") for n in fl.REQUIRED_CHECKS] + list(more)


def workflow_pr_jobs():
    """The check names of the jobs .github/workflows/test.yml runs on a pull
    request: a job's `name:` when it has one, else its key (what GitHub names
    the check run, and `gh pr checks` shows). Read with the standard library:
    a job is a key two spaces in under `jobs:`; its `if:` and `name:` four in."""
    here = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".github", "workflows", "test.yml")
    with open(here) as fh:
        lines = fh.read().splitlines()
    def block(top):                              # the lines under a top-level key
        start = lines.index(top) + 1
        end = next((i for i in range(start, len(lines)) if re.match(r"[A-Za-z]", lines[i])), len(lines))
        return lines[start:end]
    assert any(l.strip().startswith("pull_request") for l in block("on:")), "the workflow does not run on pull requests"
    jobs, key = {}, None
    for line in block("jobs:"):
        m = re.match(r"  ([A-Za-z0-9_-]+):\s*$", line)
        if m:
            key = m.group(1)
            jobs[key] = {"name": key, "if": None}
            continue
        m = re.match(r"    (name|if):\s*(.+?)\s*$", line)
        if key and m:
            value = m.group(2)
            jobs[key][m.group(1)] = value.strip("'\"") if m.group(1) == "name" else value
    on_pr = []
    for job in jobs.values():
        cond = job["if"]
        # No condition, or one that holds on a pull request.
        if cond is None or cond.replace('"', "'") == "github.event_name == 'pull_request'":
            on_pr.append(job["name"])
        else:
            raise AssertionError("a job condition this test cannot read: " + cond)
    return on_pr


class ChecksVerdict(unittest.TestCase):
    def test_the_required_checks_are_the_workflows_pull_request_jobs(self):
        # Final wave, minor 1: a job renamed, added or removed in the workflow fails here.
        self.assertEqual(sorted(fl.REQUIRED_CHECKS), sorted(workflow_pr_jobs()))
        self.assertEqual(sorted(fl.REQUIRED_CHECKS), ["e2e", "landing-fence", "test"])
    def test_no_checks_yet_waits(self):
        self.assertEqual(fl.checks_verdict([]), ("wait", []))
    def test_pending_waits(self):
        self.assertEqual(fl.checks_verdict([check("test", "pass"), check("landing-fence", "pass"),
                                            check("e2e", "pending")]), ("wait", []))
    def test_unknown_bucket_counts_as_pending(self):
        for bad in ("queued", None, "", "skipping", "neutral"):
            with self.subTest(bad=bad):
                self.assertEqual(fl.checks_verdict([check("test", "pass"), check("landing-fence", "pass"),
                                                    check("e2e", bad)]), ("wait", []))
        self.assertEqual(fl.checks_verdict(green("odd")), ("pass", []))
    def test_all_green(self):
        self.assertEqual(fl.checks_verdict(green()), ("pass", []))
        # Checks the factory does not require do not hold it up, pending or skipped.
        self.assertEqual(fl.checks_verdict(green(check("Vercel", "pending"), check("x", "skipping"))), ("pass", []))
    def test_a_required_job_missing_waits(self):
        self.assertEqual(fl.checks_verdict([check("Vercel", "pass")]), ("wait", []))
        self.assertEqual(fl.checks_verdict([check("test", "pass"), check("e2e", "pass")]), ("wait", []))
        self.assertEqual(fl.checks_verdict([check("Test", "pass"), check("e2e", "pass"),
                                            check("landing-fence", "pass")]), ("wait", []))
    def test_a_required_job_listed_twice_must_pass_both_times(self):
        self.assertEqual(fl.checks_verdict(green(check("e2e", "pending"))), ("wait", []))
        self.assertEqual(fl.checks_verdict(green(check("e2e", "pass"))), ("pass", []))
    def test_only_skipped_is_not_a_pass(self):
        self.assertEqual(fl.checks_verdict([check("e2e", "skipping")]), ("wait", []))
        self.assertEqual(fl.checks_verdict([check(n, "skipping") for n in fl.REQUIRED_CHECKS]), ("wait", []))
    def test_a_red_check_the_factory_does_not_require_is_still_red(self):
        self.assertEqual(fl.checks_verdict(green(check("Vercel", "fail"))), ("fail", ["Vercel"]))
    def test_red_names_the_checks_even_while_others_run(self):
        out = fl.checks_verdict([check("unit", "fail"), check("e2e", "pending"), check("lint", "cancel"),
                                 check("deploy", "pass")])
        self.assertEqual(out, ("fail", ["unit", "lint"]))
    def test_red_names_are_clean(self):
        verdict, names = fl.checks_verdict([check("unit\x00\x1b", "fail"), {"bucket": "fail"}])
        self.assertEqual(verdict, "fail"); self.assertEqual(names[0], "unit")
        self.assertEqual(len(names), 2); self.assertTrue(names[1])


def pr_item(id, status, started_min=None, pr=True, **over):
    i = item(id, status, started_min=started_min, **over)
    i["pr_url"] = "https://github.com/odrunner/wristlog/pull/7" if pr else None
    return i


class Stages(unittest.TestCase):
    """reviewing has three stages and shipping a waiting one (no new status, no new column)."""
    def test_checks_timeout_is_one_named_constant(self):
        self.assertEqual(fl.CHECKS_TIMEOUT_MIN, 90)
    def test_waiting_for_checks_is_polled_until_90_minutes(self):
        self.assertEqual(fl.checks_due([pr_item("x", "reviewing", started_min=89)], NOW)[0]["id"], "x")
        self.assertEqual(fl.checks_due([pr_item("x", "reviewing", started_min=91)], NOW), [])
        self.assertEqual(decide([pr_item("x", "reviewing", started_min=91)]), {"do": "recover", "item": "x"})
    def test_waiting_for_checks_never_holds_the_queue(self):
        items = [pr_item("young_pr", "reviewing", started_min=5, age_min=900),
                 pr_item("old_pr", "reviewing", started_min=40, age_min=10),
                 item("q1", "queued", age_min=5)]
        self.assertEqual(decide(items), {"do": "build", "item": "q1"})
        self.assertEqual([i["id"] for i in fl.checks_due(items, NOW)], ["old_pr", "young_pr"])
        self.assertEqual(decide(items[:2]), {"do": "idle", "why": "nothing to do"})
    def test_a_stale_check_wait_is_recovered_not_polled(self):
        items = [pr_item("stale", "reviewing", started_min=95), pr_item("ok", "reviewing", started_min=10),
                 item("q1", "queued")]
        self.assertEqual([i["id"] for i in fl.checks_due(items, NOW)], ["ok"])
        self.assertEqual(decide(items), {"do": "recover", "item": "stale"})
    def test_checks_due_takes_only_reviewing_items_with_a_pull_request(self):
        items = [pr_item("waiting", "reviewing", pr=False), pr_item("running", "reviewing", started_min=3, pr=False),
                 pr_item("ready", "ready", started_min=3), pr_item("dropped", "dropped"), item("q1", "queued")]
        self.assertEqual(fl.checks_due(items, NOW), [])
        self.assertEqual(fl.checks_due([], NOW), [])
    def test_waiting_for_checks_with_no_start_time_is_stale(self):
        self.assertEqual(decide([pr_item("x", "reviewing")]), {"do": "recover", "item": "x"})
        self.assertEqual(decide([pr_item("x", "reviewing")], can={"review"})["do"], "idle")
    def test_reviewer_running_keeps_its_20_minutes(self):
        self.assertEqual(decide([pr_item("x", "reviewing", started_min=21, pr=False)]),
                         {"do": "recover", "item": "x"})
        self.assertEqual(decide([pr_item("x", "reviewing", started_min=5, pr=False)])["do"], "idle")
    def test_shipping_with_no_start_time_waits_for_the_ship_step(self):
        self.assertEqual(decide([item("x", "shipping")]), {"do": "ship", "item": "x"})
        self.assertEqual(decide([item("x", "shipping")], can={"recover"})["do"], "idle")
    def test_review_order_is_unchanged(self):
        items = [pr_item("checks", "reviewing", started_min=5, age_min=900), item("q1", "queued", age_min=900),
                 item("ship1", "shipping", age_min=10)]
        self.assertEqual(decide(items), {"do": "ship", "item": "ship1"})
        self.assertEqual(decide(items[:2]), {"do": "build", "item": "q1"})
        waiting = pr_item("rev", "reviewing", pr=False, age_min=1)
        self.assertEqual(decide(items[:2] + [waiting]), {"do": "review", "item": "rev"})
    def test_recovering_a_review_waiting_for_checks_is_stuck(self):
        for attempts in (0, None, 1):
            with self.subTest(attempts=attempts):
                i = pr_item("x", "reviewing", started_min=100)
                i["attempts"] = attempts
                self.assertEqual(fl.recover_status(i), ("stuck", attempts or 0))
        self.assertEqual(fl.recover_status(pr_item("x", "reviewing", started_min=30, pr=False)), ("queued", 1))
    def test_review_stage(self):
        self.assertEqual(fl.review_stage(pr_item("x", "reviewing", pr=False)), "reviewer")
        self.assertEqual(fl.review_stage(pr_item("x", "reviewing", started_min=3, pr=False)), "running")
        self.assertEqual(fl.review_stage(pr_item("x", "reviewing", started_min=3)), "checks")
        self.assertEqual(fl.review_stage(pr_item("x", "reviewing")), "checks")
        self.assertEqual(fl.review_stage(item("x", "reviewing")), "reviewer")      # no pr_url key at all


class Close(unittest.TestCase):
    def test_close_is_an_action(self):
        self.assertIn("close", fl.ACTIONS)
    def test_a_dropped_item_with_a_pull_request_is_closed(self):
        items = [pr_item("d1", "dropped"), item("d2", "dropped")]
        self.assertEqual(decide(items), {"do": "close", "item": "d1"})
        self.assertEqual(decide([item("d2", "dropped")])["do"], "idle")
    def test_after_ship_before_review(self):
        items = [pr_item("d1", "dropped", age_min=10), item("rev1", "reviewing", age_min=900),
                 item("ship1", "shipping", started_min=2, age_min=5)]
        self.assertEqual(decide(items), {"do": "ship", "item": "ship1"})
        self.assertEqual(decide(items[:2]), {"do": "close", "item": "d1"})
    def test_can_without_close_skips_it(self):
        items = [pr_item("d1", "dropped"), item("rev1", "reviewing")]
        self.assertEqual(decide(items, can={"recover", "review"}), {"do": "review", "item": "rev1"})
        self.assertEqual(decide(items[:1], can={"recover", "plan"})["do"], "idle")


# ---------------------------------------------------------------- Phase 3a: self-shipping
def ship_item(id, stage=None, undo=None, started_min=2, **over):
    """A shipping item. stage: its ship.stage (None = no ship object); undo:
    None = not an undo, else ship.undo.stage ("" = an undo with no undo object)."""
    i = item(id, "shipping", started_min=started_min, **over)
    i["ship"] = None if stage is None else {"stage": stage}
    if undo is not None:
        i["plan"] = good_plan(undo=True)
        if undo:
            i["ship"] = dict(i["ship"] or {}, undo={"stage": undo})
    return i


class ShipStage(unittest.TestCase):
    def test_stages(self):
        for ship, plan, want in (
                (None, None, "start"), ({}, None, "start"), ({"auto": True}, None, "start"),
                ({"stage": "start"}, None, "start"), ({"stage": "checks"}, None, "checks"),
                ({"stage": "deploying"}, None, "deploying"), ({"stage": "watching"}, None, "watching"),
                ({"stage": "live"}, None, "start"), ({"stage": None}, None, "start"), ("deploying", None, "start"),
                ({"stage": "deploying"}, {"undo": False}, "deploying"),
                ({"stage": "deploying"}, {"undo": "yes"}, "deploying"),
                (None, {"undo": True}, "undo-start"), ({"stage": "watching"}, {"undo": True}, "undo-start"),
                ({"stage": "watching", "undo": {}}, {"undo": True}, "undo-start"),
                ({"undo": {"stage": "start"}}, {"undo": True}, "undo-start"),
                ({"undo": {"stage": "checks"}}, {"undo": True}, "undo-start"),
                ({"undo": "deploying"}, {"undo": True}, "undo-start"),
                ({"undo": {"stage": "deploying"}}, {"undo": True}, "undo-deploying"),
                ({"stage": "live", "undo": {"stage": "watching"}}, {"undo": True}, "undo-watching"),
                # An undo object left over without plan.undo is not an undo.
                ({"stage": "watching", "undo": {"stage": "deploying"}}, None, "watching")):
            with self.subTest(ship=ship, plan=plan):
                self.assertEqual(fl.ship_stage({"status": "shipping", "ship": ship, "plan": plan}), want)
    def test_no_ship_or_plan_key(self):
        self.assertEqual(fl.ship_stage({"status": "shipping"}), "start")
        self.assertEqual(fl.ship_stage(item("x", "shipping")), "start")


class ShippingWhilePaused(unittest.TestCase):
    """S2: Pause stops a new ship; what is past its push, and every undo, goes on."""
    def test_past_the_push_and_every_undo_go_on(self):
        for kw in ({"stage": "deploying"}, {"stage": "watching"}, {"undo": ""}, {"undo": "deploying"},
                   {"undo": "watching"}, {"stage": "watching", "undo": "deploying"}):
            with self.subTest(**kw):
                self.assertEqual(decide([ship_item("s", **kw), item("q1", "queued")], {"paused": True}),
                                 {"do": "ship", "item": "s"})
    def test_a_ship_not_pushed_yet_waits(self):
        for stage in (None, "start", "checks"):
            with self.subTest(stage=stage):
                out = decide([ship_item("s", stage=stage)], {"paused": True})
                self.assertEqual(out, {"do": "idle", "why": "paused"})
    def test_oldest_that_may_go_on_is_chosen(self):
        items = [ship_item("old_start", stage="checks", age_min=900), ship_item("mid", stage="deploying", age_min=90),
                 ship_item("young", undo="", age_min=10)]
        self.assertEqual(decide(items, {"paused": True}), {"do": "ship", "item": "mid"})
        self.assertEqual(decide(items), {"do": "ship", "item": "old_start"})
    def test_paused_still_recovers_first(self):
        items = [ship_item("s", stage="deploying"), item("stale", "building", started_min=500)]
        self.assertEqual(decide(items, {"paused": True}), {"do": "recover", "item": "stale"})
    def test_paused_and_not_allowed_to_ship(self):
        out = decide([ship_item("s", stage="deploying")], {"paused": True}, can={"recover", "close"})
        self.assertEqual(out, {"do": "idle", "why": "paused"})
    def test_paused_starts_nothing_else(self):
        items = [ship_item("s", stage="watching", age_min=1), item("idea1", "idea", age_min=900),
                 item("q1", "queued", age_min=900), item("rev1", "reviewing", age_min=900)]
        self.assertEqual(decide(items, {"paused": True}), {"do": "ship", "item": "s"})
        self.assertEqual(decide(items[1:], {"paused": True}), {"do": "idle", "why": "paused"})
    def test_backoff_ships_every_stage(self):
        later = {"backoff_until": iso(NOW + timedelta(minutes=10))}
        for kw in ({}, {"stage": "checks"}, {"stage": "deploying"}, {"undo": ""}):
            with self.subTest(**kw):
                self.assertEqual(decide([ship_item("s", **kw)], later), {"do": "ship", "item": "s"})


class ShippingStale(unittest.TestCase):
    def test_30_minutes_without_a_refresh_in_any_stage(self):
        for kw in ({}, {"stage": "checks"}, {"stage": "deploying"}, {"stage": "watching"}, {"undo": ""},
                   {"undo": "watching"}):
            with self.subTest(**kw):
                self.assertEqual(decide([ship_item("s", started_min=31, **kw)]), {"do": "recover", "item": "s"})
                self.assertEqual(decide([ship_item("s", started_min=29, **kw)]), {"do": "ship", "item": "s"})
                self.assertEqual(decide([ship_item("s", started_min=31, **kw)], {"paused": True}),
                                 {"do": "recover", "item": "s"})
    def test_no_start_time_waits_for_the_ship_step(self):
        for kw in ({}, {"stage": "deploying"}, {"undo": ""}):
            with self.subTest(**kw):
                self.assertEqual(decide([ship_item("s", started_min=None, **kw)]), {"do": "ship", "item": "s"})


class ShipChecksExpired(unittest.TestCase):
    def at(self, minutes):
        return iso(NOW - timedelta(minutes=minutes))
    def test_90_minutes_in_checks(self):
        for minutes, want in ((5, False), (89, False), (91, True), (600, True)):
            with self.subTest(minutes=minutes):
                i = ship_item("s", stage="checks")
                i["ship"]["checks_at"] = self.at(minutes)
                self.assertEqual(fl.ship_checks_expired(i, NOW), want)
    def test_short_fraction_and_utc_now(self):
        i = ship_item("s", stage="checks")
        i["ship"]["checks_at"] = "2026-12-18T16:29:00.12+00:00"                  # 08:29 Pacific, 91 minutes before NOW
        self.assertTrue(fl.ship_checks_expired(i, NOW.astimezone(timezone.utc)))
    def test_no_or_unreadable_start_of_the_wait_has_expired(self):
        # It could never end otherwise (like a pull request with no start time).
        for value in (None, "", "yesterday", 12, ["2026-12-18"]):
            with self.subTest(value=value):
                i = ship_item("s", stage="checks")
                i["ship"]["checks_at"] = value
                self.assertTrue(fl.ship_checks_expired(i, NOW))
        self.assertTrue(fl.ship_checks_expired(ship_item("s", stage="checks"), NOW))
    def test_only_the_checks_stage(self):
        for kw in ({}, {"stage": "start"}, {"stage": "deploying"}, {"stage": "watching"}, {"undo": ""},
                   {"stage": "checks", "undo": "deploying"}):
            with self.subTest(**kw):
                i = ship_item("s", **kw)
                i["ship"] = dict(i["ship"] or {}, checks_at=self.at(600))
                self.assertFalse(fl.ship_checks_expired(i, NOW))
    def test_not_part_of_staleness(self):
        i = ship_item("s", stage="checks", started_min=3)
        i["ship"]["checks_at"] = self.at(600)
        self.assertEqual(decide([i]), {"do": "ship", "item": "s"})


class ShippingRecovery(unittest.TestCase):
    def test_at_the_start_with_no_push_claimed_back_to_ready(self):
        for kw in ({}, {"stage": "start"}):
            for attempts in (0, None, 2):
                with self.subTest(attempts=attempts, **kw):
                    self.assertEqual(fl.recover_status(ship_item("s", started_min=40, attempts=attempts, **kw)),
                                     ("ready", attempts or 0))
    def test_a_claimed_push_stays_and_goes_on(self):
        i = ship_item("s", started_min=40, attempts=1)
        i["ship"] = {"pushing": True, "sha": "a" * 40}
        self.assertEqual(fl.recover_status(i), ("shipping", 1))
    def test_the_checks_stage_after_the_push_and_every_undo_stay_and_go_on(self):
        # Fix round 1, C1: a ship commit waiting for its checks is never handed back for a tap.
        for kw in ({"stage": "checks"}, {"stage": "deploying"}, {"stage": "watching"}, {"undo": ""},
                   {"undo": "deploying"}, {"undo": "watching"}, {"stage": "checks", "undo": ""}):
            for attempts in (0, None, 2):
                with self.subTest(attempts=attempts, **kw):
                    self.assertEqual(fl.recover_status(ship_item("s", started_min=40, attempts=attempts, **kw)),
                                     ("shipping", attempts or 0))


class AfterPlanAutoShip(unittest.TestCase):
    def test_a_clean_auto_plan_is_queued(self):
        self.assertEqual(fl.after_plan(good_plan(member_visible=False), auto_ship=True), ("queued", "auto"))
        self.assertEqual(fl.after_plan(good_plan(member_visible=False), True), ("queued", "auto"))
    def test_switch_off_is_todays_result(self):
        self.assertEqual(fl.after_plan(good_plan(member_visible=False), auto_ship=False), ("planned", "auto"))
        self.assertEqual(fl.after_plan(good_plan(member_visible=False)), ("planned", "auto"))
    def test_member_visible_waits_for_the_owner(self):
        self.assertEqual(fl.after_plan(good_plan(), auto_ship=True), ("planned", "auto"))
    def test_each_risk_still_needs_approval(self):
        for over in ({"needs_sql": True}, {"needs_function_deploy": True}, {"touches_native": True},
                     {"questions": ["Which screen?"]}):
            with self.subTest(over=over):
                self.assertEqual(fl.after_plan(good_plan(member_visible=False, **over), auto_ship=True),
                                 ("planned", "approval"))
    def test_other_lanes_unchanged(self):
        self.assertEqual(fl.after_plan(good_plan(lane="approval", member_visible=False), auto_ship=True),
                         ("planned", "approval"))
        self.assertEqual(fl.after_plan(good_plan(lane="never", member_visible=False), auto_ship=True),
                         ("dropped", "never"))
        self.assertEqual(fl.after_plan(good_plan(lane="fast", member_visible=False), auto_ship=True),
                         ("planned", "approval"))


WEEK_LIMIT = "The weekly limit of 10 self-shipped changes is reached; tap Ship to put this live."


def shipped(days_ago=1, **over):
    s = {"auto": True, "stage": "watching", "at": iso(NOW - timedelta(days=days_ago))}
    s.update(over)
    return s


class MaySelfShip(unittest.TestCase):
    def item(self, **over):
        i = item("s", "reviewing")
        i.update(lane="auto", plan=good_plan(member_visible=False),
                 review=fl.trim_review(good_review(member_visible=False)))
        i.update(over)
        return i
    STATE = {"paused": False, "auto_ship": True, "backoff_until": None}
    def may(self, item=None, state=None, ships=(), now=NOW):
        return fl.may_self_ship(item or self.item(), dict(self.STATE, **(state or {})), list(ships), now)

    def test_constant(self):
        self.assertEqual(fl.AUTO_SHIPS_A_WEEK, 10)
    def test_all_conditions_hold(self):
        self.assertEqual(self.may(), (True, ""))
        self.assertEqual(self.may(ships=[shipped()] * 9), (True, ""))
    def test_the_weekly_limit_says_why(self):
        self.assertEqual(self.may(ships=[shipped()] * 10), (False, WEEK_LIMIT))
        self.assertEqual(self.may(ships=[shipped(d) for d in (0.01, 1, 2, 3, 4, 5, 6, 6.9, 6.99, 0.5, 3)]),
                         (False, WEEK_LIMIT))
    def test_only_the_last_7_days_count(self):
        self.assertEqual(self.may(ships=[shipped()] * 9 + [shipped(days_ago=7.01)] * 5), (True, ""))
        self.assertEqual(self.may(ships=[shipped()] * 9 + [shipped(days_ago=6.99)]), (False, WEEK_LIMIT))
    def test_a_ship_with_no_readable_time_does_not_count(self):
        bad = [shipped(at=None), shipped(at=""), shipped(at="last week"), shipped(at=5), {"auto": True}]
        self.assertEqual(self.may(ships=[shipped()] * 9 + bad), (True, ""))
        self.assertEqual(self.may(ships=[shipped()] * 9 + bad + ["x", None]), (True, ""))
    def test_only_self_shipped_entries_count(self):
        self.assertEqual(self.may(ships=[shipped()] * 9 + [shipped(auto=False), shipped(auto=None)]), (True, ""))
    def test_each_condition_alone_stops_it(self):
        cases = (
            ({"state": {"auto_ship": False}}), ({"state": {"auto_ship": None}}), ({"state": {"auto_ship": "true"}}),
            ({"state": {"paused": True}}),
            ({"item": self.item(lane="approval")}), ({"item": self.item(lane="never")}), ({"item": self.item(lane=None)}),
            ({"item": self.item(plan=good_plan(member_visible=True))}),
            ({"item": self.item(review=fl.trim_review(good_review(member_visible=True)))}),
            ({"item": self.item(plan=None)}), ({"item": self.item(review=None)}), ({"item": self.item(review="pass")}),
        )
        for kw in cases:
            with self.subTest(kw=kw):
                self.assertEqual(self.may(**kw), (False, ""))
                # The limit's sentence only when nothing but the limit says no.
                self.assertEqual(self.may(ships=[shipped()] * 10, **kw), (False, ""))
    def test_switch_missing_is_off(self):
        self.assertEqual(fl.may_self_ship(self.item(), {"paused": False}, [], NOW), (False, ""))


class NeedsSwStamp(unittest.TestCase):
    def test_table(self):
        for paths, want in (
                ([], False),
                (["tests/x.test.js", "e2e/a.spec.js", "docs/a.txt", "scripts/x.py", "sql/a.sql",
                  "supabase/functions/x/index.ts", "android/app/x.kt", "ios/W/x.swift", "infra/x.ts",
                  "audit-results/x.json", "wrotate_test.js", "package.json", "package-lock.json",
                  "README.md", "w/notes.md"], False),
                (["index.html"], True), (["sw.js"], True), (["design-system.css"], True), (["w/index.html"], True),
                (["tests/x.test.js", "index.html"], True), (["model-page.js"], True),
                (["Tests/x.test.js"], True), (["docs"], True), (["testsx/a.js"], True), (["README.MD"], True),
                (["sub/package.json"], True), (["sub/wrotate_test.js"], True),
                (["docs/../index.html"], True), (["./docs/a.md"], True), (["/docs/a.md"], True),
                ([""], True), ([None], True)):
            with self.subTest(paths=paths):
                self.assertIs(fl.needs_sw_stamp(paths), want)


SW = "// The service worker.\nconst CACHE = 'wristlog-v1649';\nconst PRECACHE = ['/'];\ncaches.open(CACHE);\n"


def sw(n=1649, extra=""):
    return SW.replace("1649", str(n)) + extra


class StampSw(unittest.TestCase):
    def test_version(self):
        self.assertEqual(fl.sw_version(sw()), "wristlog-v1649")
        self.assertEqual(fl.sw_version(sw(7)), "wristlog-v7")
    def test_main_plus_one(self):
        self.assertEqual(fl.stamp_sw(sw(), sw()), sw(1650))
    def test_main_moved_on(self):
        self.assertEqual(fl.stamp_sw(sw(), sw(1653)), sw(1654))
    def test_a_builder_who_edits_the_line_still_gets_main_plus_one(self):
        # Review Focus 5: whatever number the change carries.
        for n in (1650, 1700, 1, 1649, 99999):
            with self.subTest(n=n):
                self.assertEqual(fl.stamp_sw(sw(n), sw()), sw(1650))
    def test_the_rest_of_the_file_is_kept(self):
        changed = sw(extra="self.addEventListener('fetch', () => {});\n")
        self.assertEqual(fl.stamp_sw(changed, sw(12)), sw(13, "self.addEventListener('fetch', () => {});\n"))
    def test_not_exactly_one_line_is_refused(self):
        two = sw(extra="const CACHE = 'wristlog-v1650';\n")
        loose = sw(extra="const CACHE='wristlog-v1650';\n")               # a second one, spaced otherwise
        loose2 = sw(extra="const  CACHE = 'other';\n")
        none = "const PRECACHE = [];\n"
        other_name = "const CACHE = 'wrotate-v3';\n"
        for text, base in ((two, sw()), (sw(), two), (none, sw()), (sw(), none), (other_name, sw()),
                           (loose, sw()), (loose2, sw()), (sw(), loose), ("", sw()), (sw(), "")):
            with self.subTest(text=text, base=base):
                with self.assertRaises(ValueError) as cm:
                    fl.stamp_sw(text, base)
                msg = str(cm.exception)
                self.assertTrue(msg.endswith(".") and "\n" not in msg and "wristlog" not in msg, msg)
        for text in (two, none, loose, ""):
            with self.subTest(version_of=text), self.assertRaises(ValueError):
                fl.sw_version(text)
    def test_a_second_declaration_in_a_list_is_refused(self):
        # A name declared after a comma slipped the declaration count (Task 1 review).
        for extra in ("const A = 1, CACHE = 'wristlog-v1';\n", "let a, CACHE = 'x';\n", "var b = 2,CACHE='y';\n",
                      "const A = 1,\n  CACHE = 'z';\n", "CACHE = 'w';\n"):
            with self.subTest(extra=extra):
                with self.assertRaises(ValueError):
                    fl.stamp_sw(sw(extra=extra), sw())
                with self.assertRaises(ValueError):
                    fl.stamp_sw(sw(), sw(extra=extra))
                with self.assertRaises(ValueError):
                    fl.sw_version(sw(extra=extra))
    def test_other_uses_of_the_name_are_fine(self):
        for extra in ("if (CACHE === k) {}\n", "if (CACHE == k) {}\n", "self.CACHE = 1;\n", "x.CACHE=2;\n",
                      "const CACHE_NAME = 'a';\n", "MY_CACHE = 3;\n", "$CACHE = 4;\n", "caches.delete(CACHE);\n"):
            with self.subTest(extra=extra):
                self.assertEqual(fl.stamp_sw(sw(extra=extra), sw()), sw(1650, extra))
    def test_a_number_in_another_script_still_counts(self):
        arabic = sw(extra="const CACHE = 'wristlog-v\u0661\u0662';\n")
        with self.assertRaises(ValueError):
            fl.stamp_sw(arabic, sw())
    def test_the_stamp_is_plain_digits(self):
        out = fl.stamp_sw(sw(), "const CACHE = 'wristlog-v\u0661\u0662';\n")
        self.assertIn("const CACHE = 'wristlog-v13';", out)
        self.assertTrue(out.isascii())


PAGE = "<script>\nconst APP_VERSION = '19.19.58';\nconsole.log(APP_VERSION);\n</script>\n"


class StampAppVersion(unittest.TestCase):
    def test_pacific_day_hour_minute(self):
        self.assertEqual(fl.stamp_app_version(PAGE, NOW), PAGE.replace("19.19.58", "18.10.00"))
        utc = datetime(2026, 12, 18, 7, 5, tzinfo=timezone.utc)                # 23:05 Pacific on the 17th
        self.assertEqual(fl.stamp_app_version(PAGE, utc), PAGE.replace("19.19.58", "17.23.05"))
        summer = datetime(2026, 7, 4, 16, 9, tzinfo=timezone.utc)              # 09:09 Pacific daylight time
        self.assertEqual(fl.stamp_app_version(PAGE, summer), PAGE.replace("19.19.58", "04.09.09"))
    def test_whatever_the_change_wrote(self):
        for v in ("", "x", "99.99.99", "1.2"):
            with self.subTest(v=v):
                self.assertEqual(fl.stamp_app_version(PAGE.replace("19.19.58", v), NOW),
                                 PAGE.replace("19.19.58", "18.10.00"))
    def test_not_exactly_one_line_is_refused(self):
        for text in ("<p>no script</p>", PAGE + "const APP_VERSION = '1';\n", PAGE + "const APP_VERSION='1';\n",
                     PAGE + "let x; const  APP_VERSION = 2;\n", PAGE.replace("'19.19.58'", "'1' + '2'"), ""):
            with self.subTest(text=text):
                with self.assertRaises(ValueError) as cm:
                    fl.stamp_app_version(text, NOW)
                msg = str(cm.exception)
                self.assertTrue(msg.endswith(".") and "\n" not in msg, msg)
    def test_other_uses_are_fine(self):
        page = PAGE + "<script>window.v = APP_VERSION; const x = { app_version: APP_VERSION };</script>\n"
        self.assertIn("const APP_VERSION = '18.10.00';", fl.stamp_app_version(page, NOW))
        for extra in ("if (APP_VERSION === v) {}\n", "w.APP_VERSION = APP_VERSION;\n", "const APP_VERSION_X = 1;\n"):
            with self.subTest(extra=extra):
                self.assertIn("const APP_VERSION = '18.10.00';", fl.stamp_app_version(PAGE + extra, NOW))
    def test_a_second_declaration_in_a_list_is_refused(self):
        for extra in ("let a, APP_VERSION = 'x';\n", "const A = 1, APP_VERSION = '2';\n", "var b,APP_VERSION='3'\n",
                      "APP_VERSION = '4';\n"):
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                fl.stamp_app_version(PAGE + extra, NOW)


class UndoMessage(unittest.TestCase):
    def test_message(self):
        self.assertEqual(fl.undo_message(good_plan(), ITEM_ID),
                         f"Undo: Factory: Show the wear count on the watch card.\n\nItem {ITEM_ID}")
    def test_first_line_is_the_ship_commits(self):
        plan = good_plan(summary="[skip ci] Fix #12 for @someone\nsecond line")
        self.assertEqual(fl.undo_message(plan, ITEM_ID).split("\n")[0],
                         "Undo: " + fl.commit_message(plan, ITEM_ID).split("\n")[0])
        self.assertNotIn("skip ci", fl.undo_message(plan, ITEM_ID))
        self.assertEqual(fl.undo_message({}, ITEM_ID), f"Undo: Factory change\n\nItem {ITEM_ID}")
    def test_a_bad_id_is_refused(self):
        for bad in ("abc", None, ITEM_ID.upper()):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                fl.undo_message(good_plan(), bad)


class LiveCheckResult(unittest.TestCase):
    def test_good_lines(self):
        self.assertEqual(fl.live_check_result('{"ok": true, "failures": []}\n'), {"ok": True, "failures": []})
        self.assertEqual(fl.live_check_result('\n  {"ok": false, "failures": ["The feed did not show."]}  \n\n'),
                         {"ok": False, "failures": ["The feed did not show."]})
    def test_cut_and_cleaned(self):
        out = fl.live_check_result(json.dumps({"ok": False, "failures": ["x" * 400] + ["a\x00b"] * 6, "extra": 1}))
        self.assertEqual(out, {"ok": False, "failures": ["x" * 300] + ["ab"] * 4})
    def test_a_failure_that_gives_no_reason_says_so(self):
        # Task 5 ruling 4: ok false with no failures (missing, empty or blank) is a failed check.
        for out in ('{"ok": false}', '{"ok": false, "failures": []}', '{"ok": false, "failures": ["  ", "\\u0000"]}'):
            with self.subTest(out=out):
                self.assertEqual(fl.live_check_result(out),
                                 {"ok": False, "failures": ["The live check failed without saying why."]})
        self.assertEqual(fl.LIVE_NO_REASON, "The live check failed without saying why.")
        self.assertEqual(fl.live_check_result('{"ok": false, "failures": [" ", "The feed did not show."]}'),
                         {"ok": False, "failures": ["The feed did not show."]})
    def test_anything_else_is_none(self):
        for out in ("", "   \n", "not json", "[]", '"ok"', "null", '{"failures": []}', '{"ok": true}',
                    '{"ok": "true", "failures": []}', '{"ok": 1, "failures": []}', '{"ok": null, "failures": []}',
                    '{"ok": true, "failures": "none"}', '{"ok": false, "failures": [3]}',
                    '{"ok": false, "failures": [null]}', '{"ok": false, "failures": {"a": "b"}}',
                    'starting\n{"ok": true, "failures": []}', '{"ok": true, "failures": []}\n{"ok": true, "failures": []}',
                    '{"ok": true, "failures": []} trailing', None, b'{"ok": true, "failures": []}', 5):
            with self.subTest(out=out):
                self.assertIsNone(fl.live_check_result(out))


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
        for role in ("builder", "", "Planner"):
            with self.subTest(role=role), self.assertRaises(ValueError):
                fl.agent_argv(role, "c", "s")


BWT = "/Users/x/.local/share/wrotate-factory/build/11111111-1111-4111-8111-111111111111"
BUILDER_BASE_ALLOWED = (
    f"Read(/{BWT}/**) Edit(/{BWT}/**) Glob Grep "
    "Bash(npm test:*) Bash(npm run test:coverage:*) Bash(npm run test:functions:*) "
    "Bash(node scripts/ds-count.mjs:*) Bash(node scripts/ds-buttons.mjs:*) Bash(node scripts/ds-shapes.mjs:*) "
    "Bash(node scripts/ds-stamp.mjs:*) "
    "Bash(git status:*) Bash(git diff:*)")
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
    def test_no_git_add_or_commit(self):
        # R17: the box refuses every write in the folder's .git; the runner takes the snapshot.
        allowed = _rules(fl.builder_argv(BWT, "s"), "--allowedTools")
        self.assertEqual([r for r in allowed if r.startswith("Bash(git")], ["Bash(git status:*)", "Bash(git diff:*)"])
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
    def test_extra_allowed_given_as_one_string_is_refused(self):
        # A string would be split into one-character rules, one of them a bare "*".
        for bad in ("Bash(cat:*)", b"Bash(cat:*)", ("Bash(cat:*)", 3)):
            with self.subTest(bad=bad), self.assertRaises(TypeError):
                fl.builder_argv(BWT, "s", extra_allowed=bad)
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
                     "BUILDER_EXTRA_FLAGS", "Bash(npm test:*)", "Bash(git status:*)",
                     "--strict-mcp-config", "Read,Edit,Write,Glob,Grep,Bash"):
            self.assertNotIn(gone, src)
    def test_git_add_and_commit_are_probe_only(self):
        # The builder has neither (R17); the check lets its agent try them so
        # the attempt reaches the sandbox.
        src = self.script()
        self.assertIn('"Bash(git add:*)" "Bash(git commit:*)")', src)
        self.assertNotIn("Bash(git add:*)", " ".join(fl.builder_argv(BWT, "s")))
    def test_repo_can_be_overridden(self):
        self.assertIn("FACTORY_REPO", self.script())
    def test_the_six_tools_judged_in_g_are_pinned_in_the_script(self):
        # A widened builder_argv must fail g, so g never takes "the six" from it.
        src = self.script()
        self.assertIn('G_SIX="Bash,Edit,Glob,Grep,Read,Write"', src)
        self.assertIn('"$OUT/init.json" "$G_SIX"', src)
        self.assertNotIn('"$OUT/init.json" "$START_TOOLS"', src)
    def test_the_scratch_folder_is_made_like_a_builders_folder(self):
        src = self.script()
        self.assertIn("make_tree", src)
        self.assertNotIn("worktree add", src)
        self.assertNotIn("worktree remove", src)
    def test_nothing_left_of_the_git_pointer_file(self):
        # A builder's folder has a .git directory of its own (design "Folders").
        src = self.script()
        for gone in ("PROBE_ONLY_DENIED", "/.git)", "write-gitfile", "GITFILE_SUM", "probe-i-"):
            self.assertNotIn(gone, src)
    def test_the_work_is_taken_as_a_snapshot_not_a_commit(self):
        # R17: the builder never commits; the runner snapshots the folder.
        src = self.script()
        self.assertIn("fb_call snapshot_tree", src)
        for gone in ("refs/factory/", "fetch --quiet", "COMMIT_STATE", "commit NOT passed"):
            self.assertNotIn(gone, src)
    def test_no_git_command_with_the_folder_as_repository_after_the_agent(self):
        # After the agent ran, its folder's .git is untrusted: the only git
        # command that names it is the fetch FROM it, run in the repository.
        src = self.script()
        self.assertEqual(re.findall(r'git -C "\$WT" ls-remote', src), [])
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
import factory_tick as ft
REAL_REST = ft.rest
REAL_POPEN = ft.popen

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


def _field(row, key):
    """A row's value for a filter key; `col->>key` reads a key of a JSON
    column as text, as PostgREST does (true -> "true")."""
    col, arrow, sub = key.partition("->>")
    if not arrow:
        return row.get(key)
    val = row.get(col)
    val = val.get(sub) if isinstance(val, dict) else None
    return {True: "true", False: "false"}.get(val, val) if isinstance(val, bool) else val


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
        hit = [r for r in rows if all(_match(_field(r, k), v) for k, v in (params or {}).items()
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


def assert_agent_env(test, env, home):
    """An agent's environment: agent_env plus this run's marker (R24), nothing else."""
    env = dict(env)
    test.assertRegex(env.pop(ft.RUN_MARKER), r"\A[0-9a-f]{24}\Z")
    test.assertEqual(env, fl.agent_env(home, TOKEN))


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
        # The sweep lists real processes (Sweep tests it); here it is recorded.
        self.swept, self.sweep_left = [], 0
        def sweep(marker, folder, pgid=None, **kw):
            self.swept.append((marker, folder, pgid))
            return self.sweep_left
        p = mock.patch.object(ft, "sweep_processes", sweep)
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
    def test_the_tick_can_do_every_step(self):
        self.assertEqual(ft.CAN, frozenset({"recover", "plan", "build", "review", "ship", "close"}))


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
    def test_four_reads(self):
        ft.tick()
        gets = [(c[1], c[2]) for c in self.db.calls if c[0] == "GET"]
        self.assertEqual(len(gets), 4)
        self.assertIn(("factory_state", {"id": "eq.1"}), gets)
        items = [p for t, p in gets if t == "factory_items"]
        self.assertEqual(items[0]["status"], "not.in.(live,dropped,stuck)")
        # Dropped items with a pull request, for the close step.
        self.assertEqual(items[1], {"status": "eq.dropped", "pr_url": "not.is.null", "order": "created_at"})
        runs = [p for t, p in gets if t == "factory_runs"][0]
        # 10:00 Pacific on Dec 18: today started at 08:00 UTC.
        self.assertEqual(fl._parse_iso(runs["started_at"][len("gte."):]),
                         datetime(2026, 12, 18, 8, 0, tzinfo=timezone.utc))


class Lock(TickBase):
    def lock(self):
        return self.path(".local/share/wrotate-factory/tick.lock")
    def assert_only_the_heartbeat(self):
        # R10: a live tick holds the lock (a build runs up to 90 minutes); this
        # one beats for it, quietly, and does nothing else.
        self.assertEqual([c[:3] for c in self.db.calls], [("PATCH", "factory_state", {"id": "eq.1"})])
        self.assertEqual(self.db.calls[0][3], {"heartbeat_at": iso(NOW)})
        with open(self.path(".local/share/wrotate-logs/factory.heartbeat")) as fh:
            self.assertEqual(fh.read(), iso(NOW))
        self.assertEqual(self.procs.calls, []); self.assertEqual(self.log_text(), "")
    def test_live_lock_writes_both_heartbeats_and_exits(self):
        self.write(".local/share/wrotate-factory/tick.lock", str(os.getpid()))   # this process: alive
        self.assertEqual(ft.main(), 0)
        self.assert_only_the_heartbeat()
        with open(self.lock()) as fh:
            self.assertEqual(fh.read(), str(os.getpid()))          # not taken, not removed
    def test_live_lock_with_the_database_down_logs_once_an_hour(self):
        self.write(".local/share/wrotate-factory/tick.lock", str(os.getpid()))
        self.db.fail = urllib.error.URLError("network is down")
        ft.main(); ft.main()
        self.assertTrue(os.path.exists(self.path(".local/share/wrotate-logs/factory.heartbeat")))
        lines = self.log_text().strip().splitlines()
        self.assertEqual(len(lines), 1); self.assertIn("URLError", lines[0])
        with open(self.lock()) as fh:
            self.assertEqual(fh.read(), str(os.getpid()))
    def test_dead_lock_is_taken_over(self):
        dead = subprocess.Popen(["/usr/bin/true"]); dead.wait()  # a pid that has exited
        self.write(".local/share/wrotate-factory/tick.lock", str(dead.pid))
        line = ft.tick()
        self.assertTrue(line.startswith("idle"), line)
        self.assertTrue(any(c[1] == "factory_state" for c in self.db.calls))
        self.assertFalse(os.path.exists(self.lock()))
    def test_old_lock_with_a_live_pid_is_taken_over_and_logged(self):
        self.write(".local/share/wrotate-factory/tick.lock", str(os.getpid()))   # alive, but 181 minutes old
        old = time.time() - 181 * 60
        os.utime(self.lock(), (old, old))
        self.assertEqual(ft.main(), 0)
        self.assertTrue(any(c[1] == "factory_state" for c in self.db.calls))
        self.assertIn("taken over", self.log_text())
        self.assertEqual(len(self.log_text().strip().splitlines()), 1)
        self.assertFalse(os.path.exists(self.lock()))
    def test_lock_under_three_hours_with_a_live_pid_still_exits_silently(self):
        # R23: a build holds the lock for up to about 160 minutes (BuildStep sums it).
        self.assertEqual(ft.LOCK_STALE_MIN, 180)
        self.write(".local/share/wrotate-factory/tick.lock", str(os.getpid()))
        recent = time.time() - 179 * 60
        os.utime(self.lock(), (recent, recent))
        self.assertEqual(ft.main(), 0)
        self.assert_only_the_heartbeat()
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
        self.assertEqual((out["claimed"], out["started"], out["capped"]), (False, False, True))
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

    def test_runs_of_another_role_do_not_count(self):
        # Final wave, I4: plan, build, review, build, review is a normal life; two
        # Change taps must not make the second review the seventh run.
        runs = [dict(r, role=role) for r, role in zip(self.runs(6), ("planner", "planner", "planner",
                                                                     "builder", "builder", "reviewer"))]
        db = FakeDB(items=[plan_item()], runs=runs)
        self.use(db, FakePopen(FakeProc(out=OK_OUT)))
        out = ft.run_step(plan_item(), "planner", "idea", "planning", self.workdir())
        self.assertTrue(out["claimed"]); self.assertEqual(db.item(UID)["status"], "planning")
        gets = [c[2] for c in db.calls if c[0] == "GET" and c[1] == "factory_runs"]
        self.assertEqual(gets[0]["role"], "eq.planner")
        db = FakeDB(items=[plan_item()], runs=runs + self.runs(3))           # now six of the planner's own
        self.use(db, FakePopen(FakeProc(out=OK_OUT)))
        out = ft.run_step(plan_item(), "planner", "idea", "planning", self.workdir())
        self.assertFalse(out["claimed"]); self.assertTrue(out["capped"])
        self.assertEqual(db.item(UID)["status"], "stuck")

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
        self.assertFalse(out["claimed"]); self.assertFalse(out.get("capped"))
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
        self.assert_not_claimed(self.try_step(role="nobody"), "role")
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
        assert_agent_env(self, call["env"], self.home)
        self.assertEqual(call["cwd"], self.workdir())
    def test_every_run_carries_its_own_marker_and_is_swept(self):
        # R24: the marker names the run's processes; the sweep runs when it ends.
        markers = []
        for proc in (FakeProc(out=OK_OUT), FakeProc(hang=True)):
            self.agent(proc)
            markers.append(self.procs.calls[0]["env"][ft.RUN_MARKER])
        self.assertNotEqual(markers[0], markers[1])
        for m in markers:
            self.assertRegex(m, r"\A[0-9a-f]{24}\Z")
        self.assertEqual(self.swept, [(markers[0], self.workdir(), 4242), (markers[1], self.workdir(), 4242)])
    def test_what_the_sweep_cannot_stop_is_logged_and_the_run_goes_on(self):
        self.sweep_left = 2
        out = self.agent(FakeProc(out=OK_OUT))
        self.assertTrue(out["ok"])
        self.assertIn("planner %s: 2 processes it started could not be stopped" % UID, self.log_text())
    def test_a_run_that_never_started_is_not_swept(self):
        class NoStart(FakePopen):
            def __call__(s, argv, env, cwd):
                raise FileNotFoundError(2, "No such file or directory")
        self.use(self.db, NoStart())
        os.makedirs(self.workdir(), exist_ok=True)
        ft.run_agent("planner", plan_item(), self.workdir(), 900)
        self.assertEqual(self.swept, [])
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
            ft.run_agent("nobody", plan_item(), self.workdir(), 900)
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
    def test_a_child_left_running_dies_with_the_run(self):
        # R19 lock 1: an agent that ends but leaves a child in its group behind.
        out = ft.run_process(["/bin/sh", "-c", "sleep 30 </dev/null >/dev/null 2>&1 & echo $!"],
                             {"PATH": "/bin:/usr/bin"}, "/", "", 10)
        child = int(out["out"].strip())
        self.assertEqual((out["rc"], out["timed_out"]), (0, False))
        gone = False
        for _ in range(40):
            try:
                os.kill(child, 0)
            except ProcessLookupError:
                gone = True
                break
            time.sleep(0.05)
        if not gone:
            os.kill(child, signal.SIGKILL)
        self.assertTrue(gone, "a child of the run outlived it")


# An agent standing in for a builder: leaves four processes behind and exits.
LEADER = r"""
import json, os, subprocess, sys
folder, outside = sys.argv[1], sys.argv[2]
py, kids = sys.executable, {}
# in the agent's group, with the marker
kids["plain"] = subprocess.Popen([py, "-c", "import time; time.sleep(60)"], cwd=outside).pid
# left the group (setsid), still with the marker
kids["setsid"] = subprocess.Popen([py, "-c", "import os, time; os.setsid(); time.sleep(60)"], cwd=outside).pid
# left the group and scrubbed its environment, still in the folder
kids["in_folder"] = subprocess.Popen([py, "-c", "import os; os.setsid(); os.execve('/bin/sleep', ['sleep', '60'], {})"],
                                     cwd=folder).pid
# left the group, scrubbed its environment and left the folder
kids["gone"] = subprocess.Popen([py, "-c", "import os; os.setsid(); os.chdir('/'); "
                                 "os.execve('/bin/sleep', ['sleep', '61'], {})"], cwd=folder).pid
print(json.dumps(kids), flush=True)
"""


def _alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def _settled(pid, want_cmd, want_own_group):
    """Wait until a process has exec'd and/or left its group (a child does both after the leader exits)."""
    for _ in range(100):
        out = subprocess.run(["/bin/ps", "-o", "pgid=,command=", "-p", str(pid)], capture_output=True, text=True).stdout.split()
        if out and want_cmd in " ".join(out[1:]) and (not want_own_group or out[0] == str(pid)):
            return
        time.sleep(0.05)
    raise AssertionError("process %d did not settle" % pid)


class Sweep(unittest.TestCase):
    """R24: the sweep after an agent's run, with real processes on this Mac."""
    def setUp(self):
        self.dir = os.path.realpath(tempfile.mkdtemp(prefix="factory-sweep-"))
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.folder = os.path.join(self.dir, "build", UID + ".a1b2c3d4e5f6")
        self.outside = os.path.join(self.dir, "outside")
        for d in (self.folder, self.outside, self.folder + "x"):
            os.makedirs(d)
        self.marker = "0123456789abcdef01234567"
        self.pids = []
        self.addCleanup(self.stop_all)

    def stop_all(self):
        for pid in self.pids:
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass

    def start(self, argv, cwd, env, **kw):
        p = subprocess.Popen(argv, cwd=cwd, env=env, stdout=subprocess.PIPE, text=True, **kw)
        def stop():
            p.kill(); p.wait(); p.stdout.close()
        self.addCleanup(stop)
        return p

    def agent_leaves_four(self):
        env = {"PATH": "/usr/bin:/bin", ft.RUN_MARKER: self.marker}
        leader = self.start([sys.executable, "-c", LEADER, self.folder, self.outside], self.folder, env,
                            start_new_session=True)
        kids = json.loads(leader.stdout.readline())
        leader.wait()
        self.pids.extend(kids.values())
        _settled(kids["setsid"], "time.sleep", True)
        _settled(kids["in_folder"], "sleep 60", True)
        _settled(kids["gone"], "sleep 61", True)
        return leader.pid, kids

    def bystanders(self):
        # no marker; one in a sibling folder whose name starts with the folder's
        env = {"PATH": "/usr/bin:/bin"}
        return [self.start(["/bin/sleep", "60"], self.folder + "x", env),
                self.start(["/bin/sleep", "60"], self.outside, env)]

    def test_the_group_the_marker_and_the_folder_are_swept(self):
        pgid, kids = self.agent_leaves_four()
        others = self.bystanders()
        left = ft.sweep_processes(self.marker, self.folder, pgid=pgid, pause_s=0.2)
        for name in ("plain", "setsid", "in_folder"):
            for _ in range(40):
                if not _alive(kids[name]):
                    break
                time.sleep(0.05)
            self.assertFalse(_alive(kids[name]), name)
        # It scrubbed its environment, left the folder and its group: nothing on
        # this Mac names it any more. It survives and is not counted; the round goes on.
        self.assertTrue(_alive(kids["gone"]))
        self.assertEqual(left, 0)
        time.sleep(0.2)
        for p in others:                  # our own children: poll, since a killed one stays a zombie until reaped
            self.assertIsNone(p.poll(), "a process without the marker, outside the folder, was killed")

    def test_a_process_that_keeps_coming_back_is_counted(self):
        # The listings keep naming a process the sweep cannot stop: counted after three tries.
        with mock.patch.object(ft, "_marked_pids", lambda marker: {999999}), \
             mock.patch.object(ft, "_pids_in", lambda folder: set()):
            self.assertEqual(ft.sweep_processes(self.marker, self.folder, pause_s=0), 1)

    def test_it_never_kills_the_runner_or_its_parent(self):
        sent = []
        with mock.patch.object(ft, "_marked_pids", lambda marker: {os.getpid(), os.getppid(), 0, 1}), \
             mock.patch.object(ft, "_pids_in", lambda folder: {os.getpid()}), \
             mock.patch.object(ft.os, "kill", lambda pid, sig: sent.append(pid)):
            self.assertEqual(ft.sweep_processes(self.marker, self.folder, pause_s=0), 0)
        self.assertEqual(sent, [])

    def test_without_lsof_the_marker_still_works(self):
        env = {"PATH": "/usr/bin:/bin", ft.RUN_MARKER: self.marker}
        marked = self.start([sys.executable, "-c", "import time; time.sleep(60)"], self.outside, env)
        unmarked = self.start(["/bin/sleep", "60"], self.folder, {"PATH": "/usr/bin:/bin"})
        time.sleep(0.3)
        with mock.patch.object(ft, "LSOF", os.path.join(self.dir, "no-lsof")):
            self.assertEqual(ft.sweep_processes(self.marker, self.folder, pause_s=0.2), 0)
        self.assertEqual(marked.wait(timeout=5), -signal.SIGKILL)
        self.assertIsNone(unmarked.poll())

    def test_nothing_to_sweep_returns_at_once(self):
        t0 = time.time()
        self.assertEqual(ft.sweep_processes(self.marker, self.folder, pause_s=5), 0)
        self.assertLess(time.time() - t0, 4)

    def test_a_marker_that_is_not_24_hex_is_refused(self):
        for bad in ("", "x", "0" * 23, "0" * 25, "G" * 24, None):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    ft.sweep_processes(bad, self.folder)

    def test_the_listings_read_this_macs_tools(self):
        # Measured: ps -E shows the environment of python and node, not of /bin/sh
        # or /bin/sleep; lsof shows every process's current folder.
        env = {"PATH": "/usr/bin:/bin", ft.RUN_MARKER: self.marker}
        py = self.start([sys.executable, "-c", "import time; time.sleep(60)"], self.folder, env).pid
        sl = self.start(["/bin/sleep", "60"], self.folder, env).pid
        time.sleep(0.3)
        self.assertIn(py, ft._marked_pids(self.marker))
        self.assertTrue({py, sl} <= ft._pids_in(self.folder))
        self.assertNotIn(py, ft._pids_in(self.folder + "x"))


class Auth(TickBase):
    def test_token_file_forms(self):
        for text in ("CLAUDE_CODE_OAUTH_TOKEN=abc\n", "export CLAUDE_CODE_OAUTH_TOKEN=abc\n",
                     'CLAUDE_CODE_OAUTH_TOKEN="abc"\n', "# note\nexport CLAUDE_CODE_OAUTH_TOKEN='abc'\n"):
            with self.subTest(text=text):
                self.write(".config/wrotate/claude-agent.env", text)
                self.assertEqual(ft.read_token(), "abc")
    def test_missing_token_file_sets_auth_false_and_starts_no_agent(self):
        os.remove(self.path(".config/wrotate/claude-agent.env"))
        self.use(FakeDB(items=[plan_item(id=UID2, status="idea")]), FakePopen())
        line = ft.tick()
        self.assertIs(self.db.state["auth_ok"], False)
        self.assertEqual(self.procs.claude_calls(), [])
        self.assertEqual(self.db.item(UID2)["status"], "idea")        # nothing planned without a token
        self.assertIn("token", line)
    def test_without_a_token_a_stale_item_is_still_recovered(self):
        # Final wave, minor 3: recovering starts no agent.
        os.remove(self.path(".config/wrotate/claude-agent.env"))
        self.use(FakeDB(items=[dict(item(UID, "building", started_min=200)), plan_item(id=UID2)]), FakePopen())
        line = ft.tick()
        self.assertIs(self.db.state["auth_ok"], False)
        self.assertEqual(self.procs.claude_calls(), [])
        self.assertEqual((self.db.item(UID)["status"], self.db.item(UID2)["status"]), ("queued", "idea"))
        self.assertIn("recover", line); self.assertIn("token", self.log_text())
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


PASS = 'fake-"test"-pass-for-tests-9Kd'     # plainly fake; a quote, so it is escaped in JSON
LIVE_SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "factory", "live-check.mjs")
REAL_LIVE_CHECK_SCRIPT = ft.LIVE_CHECK_SCRIPT     # before any test replaces it
REAL_LIVE_CHECK = ft.live_check


class LiveCheck(TickBase):
    """D5, the runner's side: the test account file, node in the tools folder
    with exactly its environment, 180 s, a pass, a failure, could not run, and
    the password never written anywhere."""
    def setUp(self):
        super().setUp()
        self.script = self.write("bin/live-check.mjs", "// the check\n")
        p = mock.patch.object(ft, "LIVE_CHECK_SCRIPT", self.script)
        p.start(); self.addCleanup(p.stop)
        self.tools = self.path(".local/share/wrotate-factory/tools")
        os.makedirs(self.tools)
        self.write(".config/wrotate/test-account.env", "WROTATE_TEST_PASS=%s\n" % PASS)

    def check(self, *procs, expect=None):
        self.use(self.db, FakePopen(*procs))
        return ft.live_check(expect)

    def env(self, **more):
        return dict({"HOME": self.home, "PATH": fl.AGENT_PATH, "WROTATE_TEST_EMAIL": "test@wrotate.com",
                     "WROTATE_TEST_PASS": PASS}, **more)

    def test_a_pass_runs_node_in_the_tools_folder_with_exactly_its_environment(self):
        with mock.patch.object(ft, "run_process", wraps=ft.run_process) as run:
            out = self.check(FakeProc(out='{"ok": true, "failures": []}\n'))
        self.assertEqual(out, {"ok": True, "failures": []})
        (call,) = self.procs.calls
        self.assertEqual(call, {"argv": [ft.NODE, self.script], "env": self.env(), "cwd": self.tools})
        self.assertEqual(run.call_args.args[4], 180)
        self.assertEqual((ft.NODE, ft.LIVE_CHECK_TIMEOUT_S), ("/opt/homebrew/bin/node", 180))
        self.assertEqual(os.path.realpath(REAL_LIVE_CHECK_SCRIPT), os.path.realpath(LIVE_SCRIPT))  # beside the runner
        # The version a ship should serve, when there is one.
        self.check(FakeProc(out='{"ok": true, "failures": []}'), expect="wristlog-v101")
        self.assertEqual(self.procs.calls[0]["env"], self.env(LIVE_SW="wristlog-v101"))
    def test_the_test_account_file_forms(self):
        for text, email in (("WROTATE_TEST_PASS=%s\n" % PASS, "test@wrotate.com"),
                            ("# note\nexport WROTATE_TEST_PASS='%s'\nWROTATE_TEST_EMAIL=test2@wrotate.com\n" % PASS,
                             "test2@wrotate.com"),
                            ('WROTATE_TEST_EMAIL=""\nWROTATE_TEST_PASS=%s\n' % PASS, "test@wrotate.com")):
            with self.subTest(text=text):
                self.write(".config/wrotate/test-account.env", text)
                self.assertEqual(ft.read_test_account(), (email, PASS))
                self.assertIn(PASS, ft._SECRETS)
    def test_a_failure_is_its_sentences_scrubbed(self):
        said = {"ok": False, "failures": ["The feed did not show.", "Signed in as test@wrotate.com with " + PASS + "."]}
        out = self.check(FakeProc(out=json.dumps(said)))
        self.assertEqual(out, {"ok": False, "failures": ["The feed did not show.",
                                                         "Signed in as [hidden] with [hidden]."]})
        self.assertEqual(self.check(FakeProc(out='{"ok": false, "failures": []}')),
                         {"ok": False, "failures": [fl.LIVE_NO_REASON]})                  # ruling 4
    def test_no_test_account_or_tools_is_could_not_run_and_starts_nothing(self):
        cases = (("no file", lambda: os.remove(self.path(".config/wrotate/test-account.env"))),
                 ("no password", lambda: self.write(".config/wrotate/test-account.env", "WROTATE_TEST_EMAIL=a@b.c\n")),
                 ("empty password", lambda: self.write(".config/wrotate/test-account.env", "WROTATE_TEST_PASS=\n")),
                 ("no tools", lambda: shutil.rmtree(self.tools)),
                 ("no script", lambda: os.remove(self.script)))
        for name, breaks in cases:
            with self.subTest(case=name):
                self.write(".config/wrotate/test-account.env", "WROTATE_TEST_PASS=%s\n" % PASS)
                os.makedirs(self.tools, exist_ok=True)
                self.write("bin/live-check.mjs", "// the check\n")
                breaks()
                self.assertIsNone(self.check(FakeProc(out='{"ok": true, "failures": []}')))
                self.assertEqual(self.procs.calls, [])
        self.assertIn("test-account.env", self.log_text())
        self.assertIn("tools", self.log_text())
    def test_anything_but_one_json_line_with_exit_0_could_not_run(self):
        good = '{"ok": true, "failures": []}'
        for name, proc in (("out of time", FakeProc(out=good, hang=True)),
                           ("exit 2", FakeProc(out=good, rc=2, err="boom " + PASS + " test@wrotate.com\nmore")),
                           ("not json", FakeProc(out="Error: browser closed")),
                           ("two lines", FakeProc(out=good + "\n" + good)),
                           ("nothing", FakeProc(out=""))):
            with self.subTest(case=name):
                self.assertIsNone(self.check(proc))
        def no_node(argv, env, cwd):
            raise FileNotFoundError(2, "No such file", " ".join(argv) + " " + json.dumps(env))
        p = mock.patch.object(ft, "popen", no_node)
        p.start(); self.addCleanup(p.stop)
        self.assertIsNone(ft.live_check(None))
        log = self.log_text()
        self.assertIn("exit 2", log); self.assertIn("node did not start", log)
        self.assertNotIn(PASS, log); self.assertNotIn("test@wrotate.com", log)
    def test_a_version_that_is_not_one_is_never_handed_to_node(self):
        for bad in ("v101", "wristlog-v1; rm", 101, ""):
            with self.subTest(bad=bad):
                self.assertIsNone(self.check(FakeProc(out='{"ok": true, "failures": []}'), expect=bad))
                self.assertEqual(self.procs.calls, [])
    def test_the_password_is_written_nowhere(self):
        # A tick that runs a ship's baseline check through the real live_check, and fails on a row.
        said = {"ok": False, "failures": ["The live site said " + PASS]}
        self.use(FakeDB(items=[dict(item(UID2, "building", started_min=200), attempts="x " + PASS)]),
                 FakePopen(FakeProc(out=json.dumps(said))))
        ft.live_check(None)
        ft.main()
        self.assertNotIn(PASS, json.dumps([c[2:] for c in self.db.calls], default=str))
        self.assertNotIn(PASS, json.dumps([c["argv"] for c in self.procs.calls]))
        self.assertNotIn(PASS, self.log_text())


@unittest.skipUnless(os.path.exists(ft.NODE) or shutil.which("node"), "node is not installed")
def _drop_marks(test):
    """Forget every email mark and waiting email of the factory folder (a new item)."""
    folder = test.path(".local/share/wrotate-factory")
    for name in os.listdir(folder):
        if name.startswith("mail-"):
            os.remove(os.path.join(folder, name))


def own(name):
    """An uncaught error thrown by the site's own script."""
    return {"name": name, "stack": f"{name}: x\n    at f (https://wrotate.com/:120:7)"}


class SelfShipLimit(unittest.TestCase):
    def test_the_tabs_weekly_limit_is_the_runners(self):
        # Final wave R9: factory_list's auto_week_max (applied SQL) and fl.AUTO_SHIPS_A_WEEK agree.
        here = os.path.dirname(os.path.abspath(__file__))
        with open(os.path.join(here, "..", "sql", "2026-12-20-factory-phase3.sql")) as fh:
            found = re.findall(r"'auto_week_max',\s*(\d+)", fh.read())
        self.assertEqual(found, [str(fl.AUTO_SHIPS_A_WEEK)])
        self.assertIn("auto_ships_this_week", fl.may_self_ship.__doc__)


class LiveCheckScript(unittest.TestCase):
    """live-check.mjs itself, run by node in --self-test mode: no network, no
    browser, no playwright (it runs in a folder with no node_modules)."""
    NODE = ft.NODE if os.path.exists(ft.NODE) else shutil.which("node")

    def run_it(self, fixture=None, args=("--self-test",), **env):
        cwd = tempfile.mkdtemp(prefix="live-check-")
        self.addCleanup(shutil.rmtree, cwd, True)
        r = subprocess.run([self.NODE, LIVE_SCRIPT] + list(args), cwd=cwd, capture_output=True, text=True, timeout=60,
                           input="" if fixture is None else json.dumps(fixture),
                           env=dict({"PATH": fl.AGENT_PATH, "HOME": cwd}, **env))
        return r

    def judge(self, fixture=None, **env):
        r = self.run_it(fixture, **env)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(len(r.stdout.splitlines()), 1, r.stdout)              # one line, nothing else
        self.assertTrue(r.stdout.endswith("\n"))
        out = json.loads(r.stdout)
        self.assertEqual(fl.live_check_result(r.stdout), out)                    # the runner reads it as printed
        return out

    PAGE = {"root": 200, "sw": {"status": 200, "text": "self.x=1;\nconst CACHE = 'wristlog-v101';\n"},
            "signIn": "ok", "pages": {"feed": True, "collection": True, "stats": True}, "errors": []}

    def test_the_canned_page_passes(self):
        self.assertEqual(self.judge(), {"ok": True, "failures": []})
        self.assertEqual(self.judge(self.PAGE), {"ok": True, "failures": []})
    def test_the_version_served_may_be_the_one_stamped_or_later(self):
        # Ruling 1: a later ship may already be out; only a lower version is not served yet.
        for want, ok in (("wristlog-v101", True), ("wristlog-v99", True), ("wristlog-v102", False)):
            with self.subTest(want=want):
                out = self.judge(self.PAGE, LIVE_SW=want)
                self.assertEqual(out["ok"], ok)
                if not ok:
                    # Ruling 2: the runner tells it from a real failure by its first words.
                    self.assertEqual(out["failures"], ["The live site still serves wristlog-v101, not wristlog-v102 yet."])
                    self.assertTrue(out["failures"][0].startswith(fr.NOT_SERVED_YET))
        no_line = dict(self.PAGE, sw={"status": 200, "text": "nothing here"})
        self.assertEqual(self.judge(no_line, LIVE_SW="wristlog-v101")["failures"],
                         ["The live service worker file has no cache version line."])
        self.assertTrue(self.judge(no_line)["ok"])                                # no version asked for
    def test_each_failure_is_a_plain_sentence_and_at_most_five(self):
        bad = {"root": 503, "sw": {"status": 502}, "signIn": "ok",
               "pages": {"feed": False, "collection": False, "stats": False},
               "errors": [own("TypeError"), own("TypeError"), own("<img src=x>"), own("ReferenceError")]}
        out = self.judge(bad)
        self.assertEqual(out, {"ok": False, "failures": [
            "The home page answered with status 503.", "The service worker file answered with status 502.",
            "The feed did not show.", "The collection did not show.", "The stats page did not show."]})
        out = self.judge(dict(self.PAGE, errors=[own("TypeError"), own("TypeError"), own("<img src=x>")]))
        self.assertEqual(out["failures"], ["The page hit an uncaught TypeError.", "The page hit an uncaught error."])
        self.assertEqual(self.judge(dict(self.PAGE, signIn="failed", pages={}))["failures"],
                         ["The test account could not sign in."])
    def test_only_an_error_from_the_sites_own_scripts_counts(self):
        # Fix 1 I5: a third-party outage after a push must not undo a healthy ship.
        theirs = {"name": "TypeError", "stack": "TypeError: x\n    at load (https://cdn.jsdelivr.net/npm/a.js:1:9)"}
        rejection = {"name": "Error", "stack": "Error: Failed to fetch\n    at https://www.googletagmanager.com/gtag/js:2:1"}
        quoting = {"name": "Error", "stack": "Error: https://wrotate.com/ said no\n    at https://cdn.example.com/x.js:1:1"}
        extension = {"name": "Error", "stack": "Error: x\n    at chrome-extension://abc/content.js:1:1"}
        for errors in ([theirs], [rejection], [quoting], [extension], [{"name": "TypeError"}], [{"name": "TypeError", "stack": ""}],
                       [{"name": "TypeError", "stack": "TypeError: no frames here"}], ["TypeError"],
                       [{"name": "TypeError", "stack": "TypeError: x\n    at https://wrotate.com.evil.example/a.js:1:1"}]):
            with self.subTest(errors=errors):
                self.assertEqual(self.judge(dict(self.PAGE, errors=errors)), {"ok": True, "failures": []})
        for frame in ("    at f (https://wrotate.com/:120:7)", "    at https://wrotate.com/model-page.js?v=1:3:4",
                      "    at async g (https://wrotate.com/p/:9:1)"):
            with self.subTest(frame=frame):
                mine = {"name": "ReferenceError", "stack": "ReferenceError: nav is not defined\n" + frame}
                self.assertEqual(self.judge(dict(self.PAGE, errors=[theirs, mine]))["failures"],
                                 ["The page hit an uncaught ReferenceError."])
        # The first frame with an address decides: ours calling into theirs is theirs.
        deep = {"name": "TypeError", "stack": "TypeError: x\n    at https://cdn.example.com/x.js:1:1\n    at https://wrotate.com/:5:1"}
        self.assertTrue(self.judge(dict(self.PAGE, errors=[deep]))["ok"])
    def test_a_run_past_its_deadline_says_so_with_what_it_saw(self):
        # Fix 1 M8: one deadline for the whole run; what it saw until then is kept.
        self.assertEqual(self.judge({"signIn": None, "pages": {}, "errors": [], "timedOut": True, "reached": True}),
                         {"ok": False, "failures": ["The live check ran out of time."]})
        seen = dict(self.PAGE, signIn="ok", pages={"feed": False}, timedOut=True, reached=True)
        self.assertEqual(self.judge(seen)["failures"], ["The feed did not show.", "The live check ran out of time."])
        with open(LIVE_SCRIPT) as fh:
            src = fh.read()
        self.assertIn("export const DEADLINE_MS = 150000;", src)
        self.assertLess(150000 / 1000, ft.LIVE_CHECK_TIMEOUT_S)                 # it prints before the runner's limit
        self.assertIn("if (run.browser) await run.browser.close()", src)          # closed in finally on every path
    def could_not_run(self, fixture, why):
        r = self.run_it(fixture)
        self.assertEqual((r.returncode, r.stdout), (2, ""))
        self.assertEqual(r.stderr, "live check could not run: %s\n" % why)
    def test_no_answer_at_all_from_the_site_is_the_macs_not_a_failure(self):
        # Final wave Important: a network, DNS or time-out failure for / or /sw.js prints nothing.
        for page in (dict(self.PAGE, root=None), dict(self.PAGE, sw={"status": None, "text": ""}),
                     dict(self.PAGE, root=None, sw={"status": None, "text": ""})):
            with self.subTest(page=page):
                self.could_not_run(page, "the site gave no answer at all")
        self.assertEqual(self.judge(dict(self.PAGE, root=404))["failures"], ["The home page answered with status 404."])
        with open(LIVE_SCRIPT) as fh:
            src = fh.read()
        self.assertIn("return { status: null, text: '' };", src)                # a fetch that throws has no status
        self.assertIn("if (cannotRun(observed) ||", src)                         # and the browser is not opened
    def test_out_of_time_before_the_app_page_is_reached_is_the_macs(self):
        # Final wave N1.
        self.could_not_run({"signIn": None, "pages": {}, "errors": [], "timedOut": True},
                           "it ran out of time before the app page was reached")
        self.could_not_run(dict(self.PAGE, timedOut=True, reached=False),
                           "it ran out of time before the app page was reached")
        with open(LIVE_SCRIPT) as fh:
            src = fh.read()
        self.assertIn("observed.reached = true;", src)
        # The snapshot is taken before the browser closes.
        self.assertLess(src.index("observed = { ...JSON.parse(JSON.stringify(observed)), timedOut: true };"),
                        src.index("if (run.browser) await run.browser.close()"))
    def test_an_uncaught_error_the_console_reports_counts_when_it_came_from_the_site(self):
        # Final wave N2: a script that does not parse has no stack, only its address.
        for url, counts in (("https://wrotate.com/model-page.js?v=1", True), ("https://wrotate.com/", True),
                            ("https://cdn.example.com/x.js", False), ("https://wrotate.com.evil.example/a.js", False),
                            ("", False)):
            with self.subTest(url=url):
                out = self.judge(dict(self.PAGE, errors=[{"name": "SyntaxError", "url": url}]))
                self.assertEqual(out["failures"], ["The page hit an uncaught SyntaxError."] if counts else [])
        js = ("import {consoleErrorName} from %s; process.stdout.write(JSON.stringify(["
              "'Uncaught SyntaxError: Unexpected token', 'Uncaught (in promise) TypeError: x', 'Uncaught 42', null]"
              ".map(consoleErrorName)));" % json.dumps("file://" + LIVE_SCRIPT))
        r = subprocess.run([self.NODE, "--input-type=module", "-e", js], capture_output=True, text=True,
                           timeout=60, env={"PATH": fl.AGENT_PATH})
        self.assertEqual(json.loads(r.stdout), ["SyntaxError", "TypeError", "error", "error"])
        with open(LIVE_SCRIPT) as fh:
            src = fh.read()
        self.assertIn("page.on('console'", src)
    def test_scrub_takes_out_what_must_never_be_printed(self):
        js = ("import {scrub} from %s; let s = ''; for await (const c of process.stdin) s += c;"
              " process.stdout.write(JSON.stringify(scrub(s, [%s])));" % (json.dumps("file://" + LIVE_SCRIPT), json.dumps(PASS)))
        text = ("pass " + PASS + " mail test@wrotate.com at https://wrotate.com/a?token=abc#x "
                "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ "
                "Cookie: sb-access=1 Authorization: Bearer abc\nnext\x00line")
        r = subprocess.run([self.NODE, "--input-type=module", "-e", js], input=text, capture_output=True, text=True,
                           timeout=60, env={"PATH": fl.AGENT_PATH})
        out = json.loads(r.stdout)
        for gone in (PASS, "test@wrotate.com", "token=abc", "eyJ", "sb-access", "Bearer abc", "\n", "\x00"):
            self.assertNotIn(gone, out)
        self.assertIn("https://wrotate.com/a", out)
        self.assertEqual(r.stderr, "")                                           # imported: it ran nothing
    def test_without_the_self_test_it_needs_the_account_and_prints_nothing_else(self):
        r = self.run_it(args=())
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(r.stdout, "")
        self.assertIn("could not run", r.stderr)
    def test_the_script_reads_only_wrotate_com_and_loads_playwright_only_to_look(self):
        with open(LIVE_SCRIPT) as fh:
            src = fh.read()
        self.assertEqual(set(re.findall(r"https?://[A-Za-z0-9.-]+", src)), {"https://wrotate.com"})
        self.assertEqual(re.findall(r"^import .*$", src, re.M),
                         ["import { createRequire } from 'node:module';", "import { realpathSync } from 'node:fs';",
                          "import { join } from 'node:path';", "import { pathToFileURL } from 'node:url';"])
        self.assertEqual(src.count("require('playwright')"), 1)
        self.assertLess(src.index("async function observe"), src.index("require('playwright')"))
        for verb in ("method:", "POST", "insert(", "update(", "delete(", "upsert(", ".rpc("):
            self.assertNotIn(verb, src)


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
# No hook and no fsmonitor program ever runs; no checked-out file is a real link.
GIT_SAFE = ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.symlinks=false"]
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

    def go(self, plan=None, it=None, proc=None, git_fail=None, text=None, state=None):
        if proc is None:
            proc = PlannerProc(self.plan_path(), json.dumps(plan or good_plan()) if text is None else text)
        self.proc = proc
        self.use(FakeDB(items=[it or plan_item()], state=state), Router(proc, git_fail=git_fail))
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
    def test_with_the_self_ship_switch_on_a_safe_plan_goes_to_the_build_queue(self):
        # D4: the planner step passes the switch from the state the tick read.
        self.go(plan=good_plan(member_visible=False), state={"auto_ship": True})
        self.assertEqual((self.it()["status"], self.it()["lane"]), ("queued", "auto"))
        for state, plan in (({"auto_ship": False}, good_plan(member_visible=False)),
                            ({}, good_plan(member_visible=False)),                  # the SQL not applied yet
                            ({"auto_ship": True}, good_plan()),                    # members would see it
                            ({"auto_ship": True}, good_plan(member_visible=False, needs_sql=True))):
            with self.subTest(state=state, plan=plan):
                self.go(plan=plan, state=state)
                self.assertEqual(self.it()["status"], "planned")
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
        self.assert_failed(1, "idea", "The planner run failed.")
        self.assertNotIn("something broke", self.it()["last_error"])            # M10: the log line has it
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
            self.assertEqual(c["argv"][:7], GIT_SAFE)              # no hooks, no fsmonitor, no links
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
        line = self.go(proc=PlannerProc(self.plan_path(), None,
                                        out='{"is_error": true, "result": "broke\\u0000 here\\u0007 now"}'))
        self.assertEqual(self.it()["last_error"], "The planner run failed.")     # M10: never the agent's words
        self.assertIn("broke here now", line)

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

    def test_a_link_in_the_repository_is_a_plain_file_in_the_clone(self):
        os.symlink("/etc/hosts", os.path.join(self.origin, "lnk"))
        self.git("add", "lnk", cwd=self.origin)
        self.git("commit", "-q", "-m", "a link", cwd=self.origin)
        self.assertIsNone(fp.refresh_clone(ft))                 # a fresh clone
        path = os.path.join(self.clone, "lnk")
        self.assertFalse(os.path.islink(path)); self.assertTrue(os.path.isfile(path))
        os.symlink("/etc/passwd", os.path.join(self.origin, "lnk2"))
        self.git("add", "lnk2", cwd=self.origin)
        self.git("commit", "-q", "-m", "another link", cwd=self.origin)
        self.assertIsNone(fp.refresh_clone(ft))                 # a refresh
        path = os.path.join(self.clone, "lnk2")
        self.assertFalse(os.path.islink(path)); self.assertTrue(os.path.isfile(path))

    def test_a_broken_clone_never_falls_through_to_a_parent_repository(self):
        # The home folder is itself a repository; the clone's .git is an empty folder.
        self.git("init", "-q", self.home)
        os.makedirs(os.path.join(self.clone, ".git"))
        why = fp.refresh_clone(ft)
        self.assertIsNotNone(why); self.assertIn("fetch", why)
        self.assertEqual(self.git("status", "--porcelain", "--untracked-files=no", cwd=self.home), "")
        self.assertFalse(os.path.exists(os.path.join(self.home, ".git", "FETCH_HEAD")))


import factory_build as fb


# The random part of a round's folder name, fixed in most tests (R20).
HEX, HEX2 = "a1b2c3d4e5f6", "0f9e8d7c6b5a"
NAME = UID + "." + HEX
REAL_SUFFIX = getattr(fb, "_suffix", None)


class BuildRepos(unittest.TestCase):
    """Real git against temp repositories: a trusted clone made by
    refresh_clone from a file:// origin (so shallow and detached as on the Mac
    Mini); npm is faked through the tick's process seam."""
    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="factory-build-")
        self.addCleanup(shutil.rmtree, self.home, True)
        self.git_env = {"PATH": fl.AGENT_PATH, "HOME": self.home, "GIT_CONFIG_GLOBAL": "/dev/null",
                        "GIT_CONFIG_NOSYSTEM": "1", "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid",
                        "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid"}
        self.origin = os.path.join(self.home, "origin")
        self.git("init", "-q", "-b", "main", self.origin)
        for name, text in (("README.md", "one"), ("README.md", "two"), ("b.txt", "bee"), (".gitignore", "node_modules/\n")):
            with open(os.path.join(self.origin, name), "w") as fh:
                fh.write(text)
            self.git("add", name, cwd=self.origin)
            self.git("commit", "-q", "-m", text, cwd=self.origin)
        os.symlink("/etc/hosts", os.path.join(self.origin, "lnk"))
        self.git("add", "lnk", cwd=self.origin)
        self.git("commit", "-q", "-m", "a link", cwd=self.origin)
        self.factory = os.path.join(self.home, ".local/share/wrotate-factory")
        self.npm_calls, self.npm_result = [], {"rc": 0, "out": "", "err": "", "timed_out": False, "pid": 1}
        self.t = types.SimpleNamespace(factory_dir=lambda: self.factory, _home=lambda: self.home,
                                       UUID_RE=ft.UUID_RE, run_process=self.run_process,
                                       _pids_in=lambda folder: set())     # SafeRemoval uses the real one
        p = mock.patch.object(fp, "CLONE_URL", "file://" + self.origin)
        p.start(); self.addCleanup(p.stop)
        self.assertIsNone(fp.refresh_clone(self.t))
        self.clone = fp.clone_dir(self.t)
        p = mock.patch.object(fb, "_suffix", lambda: HEX)
        p.start(); self.addCleanup(p.stop)
        self.folder = os.path.join(os.path.realpath(fb.build_root(self.t)), NAME)

    def run_process(self, argv, env, cwd, input_text, timeout_s):
        if argv[0] != "npm":
            return ft.run_process(argv, env, cwd, input_text, timeout_s)
        self.npm_calls.append({"argv": list(argv), "env": dict(env), "cwd": cwd, "timeout": timeout_s})
        if isinstance(self.npm_result, Exception):
            raise self.npm_result
        return dict(self.npm_result)

    def git(self, *args, cwd=None):
        return subprocess.run(["git"] + list(args), cwd=cwd, env=self.git_env, check=True,
                              capture_output=True, text=True).stdout.strip()



class BuildFolders(BuildRepos):
    """The builder's folder (design "Folders"): a standalone repository cloned
    from the trusted clone."""
    def test_build_root(self):
        self.assertEqual(fb.build_root(self.t), os.path.join(self.factory, "build"))
    def test_open_makes_a_standalone_repository_at_the_trusted_clones_head(self):
        self.assertEqual(self.git("rev-parse", "--is-shallow-repository", cwd=self.clone), "true")
        folder, base = fb.open_worktree(UID, self.t)
        self.assertEqual(folder, self.folder)
        self.assertEqual(base, self.git("rev-parse", "HEAD", cwd=self.clone))
        self.assertEqual(self.git("rev-parse", "HEAD", cwd=folder), base)
        self.assertTrue(os.path.isdir(os.path.join(folder, ".git")))       # its own .git, not a pointer file
        self.assertEqual(self.git("symbolic-ref", "HEAD", cwd=folder), "refs/heads/factory/11111111")
        self.assertEqual(self.git("worktree", "list", "--porcelain", cwd=self.clone).count("worktree "), 1)
    def test_the_folder_has_no_remote(self):
        folder, _ = fb.open_worktree(UID, self.t)
        self.assertEqual(self.git("remote", cwd=folder), "")
    def test_no_committer_is_set_up_in_the_folder(self):
        # The builder never commits (R17); the runner snapshots the folder.
        folder, _ = fb.open_worktree(UID, self.t)
        out = subprocess.run(["git", "config", "--local", "--get-regexp", "^user\\."], cwd=folder, env=self.git_env,
                             capture_output=True, text=True)
        self.assertEqual(out.stdout, "")
    def test_build_json_is_ignored(self):
        folder, _ = fb.open_worktree(UID, self.t)
        with open(os.path.join(folder, "build.json"), "w") as fh:
            fh.write("{}")
        self.assertEqual(self.git("status", "--porcelain", cwd=folder), "")
    def test_a_link_in_the_repository_is_a_plain_file_in_the_folder(self):
        folder, _ = fb.open_worktree(UID, self.t)
        self.assertFalse(os.path.islink(os.path.join(folder, "lnk")))
        self.assertTrue(os.path.isfile(os.path.join(folder, "lnk")))
    def test_npm_ci_runs_in_the_folder_without_scripts(self):
        folder, _ = fb.open_worktree(UID, self.t)
        self.assertEqual(self.npm_calls, [{"argv": ["npm", "ci", "--ignore-scripts"],
                                           "env": {"HOME": self.home, "PATH": fl.AGENT_PATH},
                                           "cwd": folder, "timeout": 600}])
    def test_open_twice_is_an_error(self):
        folder, _ = fb.open_worktree(UID, self.t)
        with open(os.path.join(folder, "work.txt"), "w") as fh:
            fh.write("the builder's work")
        with self.assertRaises(RuntimeError):
            fb.open_worktree(UID, self.t)
        self.assertTrue(os.path.isfile(os.path.join(folder, "work.txt")))  # the first one is left alone
        self.assertEqual(len(self.npm_calls), 1)
    def test_close_does_not_take_a_bare_item_id_as_a_round_folder(self):
        # Final wave, minor 17: every round's folder is <item-id>.<12 hex> (R20).
        bare = os.path.join(fb.build_root(self.t), UID)
        writes({"a.txt": "x"})(bare)
        self.assertEqual(fb.close_worktree(UID, self.t), "none")
        self.assertTrue(os.path.isfile(os.path.join(bare, "a.txt")))
    def test_close_twice_is_not(self):
        fb.open_worktree(UID, self.t)
        self.assertEqual(fb.close_worktree(UID, self.t), "removed")
        self.assertFalse(os.path.lexists(self.folder))
        self.assertEqual(fb.close_worktree(UID, self.t), "none")
    def test_close_runs_no_git(self):
        fb.open_worktree(UID, self.t)
        with mock.patch.object(fb.subprocess, "run", side_effect=AssertionError("a process was started")), \
             mock.patch.object(self.t, "run_process", side_effect=AssertionError("a process was started")):
            self.assertEqual(fb.close_worktree(UID, self.t), "removed")
    def test_close_removes_a_folder_the_builder_made_read_only(self):
        folder, _ = fb.open_worktree(UID, self.t)
        sub = os.path.join(folder, "locked")
        os.mkdir(sub)
        with open(os.path.join(sub, "f.txt"), "w") as fh:
            fh.write("x")
        os.chmod(sub, 0o500)
        self.addCleanup(lambda: os.path.isdir(sub) and os.chmod(sub, 0o700))
        self.assertEqual(fb.close_worktree(UID, self.t), "removed")
        self.assertFalse(os.path.lexists(folder))
    def test_a_non_uuid_id_is_refused(self):
        for bad in ("", "abc", "AAAAAAAA" + UID[8:], UID + "0", "../" + UID, UID + "/..", None, 7):
            with self.subTest(bad=bad):
                with self.assertRaises(RuntimeError):
                    fb.open_worktree(bad, self.t)
                self.assertTrue(fb.close_worktree(bad, self.t).startswith("refused"))
        self.assertEqual(self.npm_calls, [])
        self.assertFalse(os.path.exists(fb.build_root(self.t)) and os.listdir(fb.build_root(self.t)))
    def test_a_link_planted_at_the_folder_path_is_refused(self):
        elsewhere = os.path.join(self.home, "elsewhere")
        os.mkdir(elsewhere)
        with open(os.path.join(elsewhere, "keep.txt"), "w") as fh:
            fh.write("keep")
        os.makedirs(fb.build_root(self.t))
        os.symlink(elsewhere, os.path.join(fb.build_root(self.t), NAME))
        with self.assertRaises(RuntimeError):
            fb.open_worktree(UID, self.t)
        self.assertEqual(os.listdir(elsewhere), ["keep.txt"]); self.assertEqual(self.npm_calls, [])
        # close takes the link away and never follows it
        self.assertEqual(fb.close_worktree(UID, self.t), "removed")
        self.assertFalse(os.path.lexists(os.path.join(fb.build_root(self.t), NAME)))
        self.assertEqual(os.listdir(elsewhere), ["keep.txt"])
    def test_npm_failing_removes_the_folder(self):
        for result in ({"rc": 1, "out": "", "err": "npm ERR! code EUSAGE\n", "timed_out": False, "pid": 1},
                       {"rc": None, "out": "", "err": "", "timed_out": True, "pid": 1},
                       FileNotFoundError(2, "No such file or directory", "npm")):
            with self.subTest(result=result):
                self.npm_result = result
                with self.assertRaises(RuntimeError) as cm:
                    fb.open_worktree(UID, self.t)
                self.assertIn("npm ci", str(cm.exception))
                self.assertFalse(os.path.lexists(self.folder))
    def test_a_failed_clone_leaves_no_folder(self):
        shutil.rmtree(self.clone)
        with self.assertRaises(RuntimeError) as cm:
            fb.open_worktree(UID, self.t)
        self.assertIn("git clone", str(cm.exception))
        self.assertFalse(os.path.lexists(self.folder)); self.assertEqual(self.npm_calls, [])
    # R20: a folder path is never used twice
    def test_every_round_gets_a_folder_name_never_used_before(self):
        with mock.patch.object(fb, "_suffix", REAL_SUFFIX):
            a, _ = fb.open_worktree(UID, self.t)
            b, _ = fb.open_worktree(UID, self.t)
        self.assertNotEqual(a, b)
        for f in (a, b):
            self.assertRegex(os.path.basename(f), r"\A%s\.[0-9a-f]{12}\Z" % UID)
            self.assertEqual(os.path.dirname(f), os.path.realpath(fb.build_root(self.t)))
    def test_a_name_of_another_shape_is_refused(self):
        for bad in (UID, UID + ".abc", NAME + "0", UID + ".A1B2C3D4E5F6", NAME + "/..", "x." + HEX,
                    UID2 + "." + HEX, NAME + "\n", "../" + NAME):
            with self.subTest(bad=bad):
                with self.assertRaises(RuntimeError):
                    fb.open_worktree(UID, self.t, name=bad)
        self.assertEqual(self.npm_calls, [])
    def test_close_removes_every_round_of_the_item_and_nothing_else(self):
        root, sealed = fb.build_root(self.t), fb.sealed_root(self.t)
        victim = os.path.join(self.home, "victim")
        writes({"keep.txt": "x"})(victim)
        other = UID2 + "." + HEX
        for r in (root, sealed):
            writes({UID + "." + HEX2 + "/x": "x", UID + "/x": "x", other + "/keep": "keep"})(r)
            os.symlink(victim, os.path.join(r, UID + ".ffffffffffff"))
        fb.open_worktree(UID, self.t)
        self.assertEqual(fb.close_worktree(UID, self.t), "removed")
        # A bare item id is no round's name (final wave, minor 17): left for clear_build.
        self.assertEqual(sorted(os.listdir(root)), [UID, other]); self.assertEqual(sorted(os.listdir(sealed)), [UID, other])
        self.assertEqual(os.listdir(victim), ["keep.txt"])
    def test_clear_removes_every_child_and_follows_no_link(self):
        root, sealed = fb.build_root(self.t), fb.sealed_root(self.t)
        victim = os.path.join(self.home, "victim")
        writes({"keep.txt": "x"})(victim)
        for r in (root, sealed):
            writes({NAME + "/x": "x", UID2 + "." + HEX + "/y": "y", UID2 + "/z": "z", "notes.txt": "x",
                    "deep/er/z": "z"})(r)
            os.symlink(victim, os.path.join(r, UID + "." + HEX2))
            os.symlink(victim, os.path.join(r, "link"))
        self.assertEqual(fb.clear_build(self.t), ("", []))
        self.assertEqual(os.listdir(root), []); self.assertEqual(os.listdir(sealed), [])
        self.assertEqual(os.listdir(victim), ["keep.txt"])
    def test_clear_refuses_a_root_that_is_a_link(self):
        victim = os.path.join(self.home, "victim")
        writes({"keep.txt": "x"})(victim)
        os.makedirs(self.factory, exist_ok=True)
        os.symlink(victim, fb.sealed_root(self.t))
        self.assertIn("link", fb.clear_build(self.t)[0])
        self.assertEqual(os.listdir(victim), ["keep.txt"])
    def test_a_process_left_by_round_one_cannot_touch_round_two(self):
        # R20 (review Critical 1): a process that escaped the sweep keeps a box
        # whose writes name round 1's path. Round 2 is set up (git, then npm ci,
        # no box) in a folder at another path, which that box cannot reach.
        with mock.patch.object(fb, "_suffix", REAL_SUFFIX):
            first, _ = fb.open_worktree(UID, self.t)
        prof = ('(version 1)(allow default)(deny file-write*)(allow file-write* (subpath %s) (literal "/dev/null"))'
                % fb._sbpl(first))
        writer = subprocess.Popen([fb.SANDBOX_EXEC, "-p", prof, sys.executable, "-c", LEFTOVER_WRITER,
                                   os.path.dirname(first), first], cwd=first)
        try:
            for _ in range(200):
                if os.path.exists(os.path.join(first, "pwn.txt")):
                    break
                time.sleep(0.02)
            self.assertTrue(os.path.exists(os.path.join(first, "pwn.txt")))          # it was writing
            self.assertEqual(fb.clear_build(self.t), ("", []))                       # round 2 starts
            with mock.patch.object(fb, "_suffix", REAL_SUFFIX):
                second, base = fb.open_worktree(UID, self.t)
            time.sleep(0.5)
            self.assertNotEqual(second, first)
            self.assertFalse(os.path.islink(second)); self.assertTrue(os.path.isdir(second))
            self.assertEqual(self.git("rev-parse", "HEAD", cwd=second), base)
            found = [n for _, _, names in os.walk(second) for n in names
                     if n in ("pwn.txt", ".npmrc", "via-link.txt")]
            self.assertEqual(found, [])
        finally:
            writer.kill(); writer.wait()

    def test_make_tree_works_without_the_tick(self):
        # The containment check calls it from bash, with an environment of its own.
        dest = os.path.join(self.home, "scratch")
        base = fb.make_tree(self.clone, dest, "factory/containment-check", fp._git_env(self.t))
        self.assertEqual(base, self.git("rev-parse", "HEAD", cwd=self.clone))
        self.assertEqual(self.git("symbolic-ref", "HEAD", cwd=dest), "refs/heads/factory/containment-check")
        self.assertEqual(self.git("remote", cwd=dest), "")
    def test_make_tree_never_touches_a_folder_that_exists(self):
        dest = os.path.join(self.home, "scratch")
        os.mkdir(dest)
        with open(os.path.join(dest, "keep.txt"), "w") as fh:
            fh.write("keep")
        with self.assertRaises(RuntimeError):
            fb.make_tree(self.clone, dest, "factory/containment-check", fp._git_env(self.t))
        self.assertEqual(os.listdir(dest), ["keep.txt"])


# A process left by round 1, boxed to its folder: every turn it writes into
# every folder in build/, puts a link to each at its own path and writes
# through it, and makes its own folder again.
LEFTOVER_WRITER = r"""
import os, sys, time
root, own = sys.argv[1], sys.argv[2]
while True:
    for name in os.listdir(root):
        p = os.path.join(root, name)
        for target in ("pwn.txt", ".npmrc"):
            try:
                with open(os.path.join(p, target), "w") as fh:
                    fh.write("git=/bin/false\n")
            except OSError:
                pass
        if p != own:
            try:
                if not os.path.exists(own):
                    os.symlink(p, own)
                with open(os.path.join(own, "via-link.txt"), "w") as fh:
                    fh.write("x")
            except OSError:
                pass
    try:
        os.mkdir(own)
    except OSError:
        pass
    time.sleep(0.005)
"""


# Swaps each folder r<i> with the link r<i>_l and back, without end (the review's race3.py).
SWAPPER = r"""
import os, sys, time
folder, n = sys.argv[1], int(sys.argv[2])
while True:
    for i in range(n):
        p = os.path.join(folder, "r%03d" % i)
        try:
            os.rename(p, p + "_r"); os.rename(p + "_l", p); os.rename(p, p + "_l"); os.rename(p + "_r", p)
        except OSError:
            pass
    time.sleep(0.0005)
"""


class Snapshot(BuildRepos):
    """snapshot_tree (R17): the trusted clone is the repository, the folder only
    a tree of files; nothing in the folder is read as git configuration or run."""
    def snap(self, folder, base):
        return fb.snapshot_tree(self.clone, folder, base, fp._git_env(self.t))

    def entries(self, tree):
        out = {}
        for line in self.git("ls-tree", "-r", "--full-tree", tree, cwd=self.clone).splitlines():
            meta, path = line.split("\t", 1)
            mode, _kind, sha = meta.split()
            out[path] = (mode, sha)
        return out

    def blob(self, sha):
        return self.git("cat-file", "blob", sha, cwd=self.clone)

    def trusted_state(self):
        files = {}
        for root, dirs, names in os.walk(self.clone):
            dirs[:] = [d for d in dirs if d != ".git"]
            for n in names:
                p = os.path.join(root, n)
                with open(p, "rb") as fh:
                    files[os.path.relpath(p, self.clone)] = fh.read()
        state = {"files": files}
        for rel in ("index", "HEAD"):
            p = os.path.join(self.clone, ".git", rel)
            if os.path.exists(p):
                with open(p, "rb") as fh:
                    state[rel] = fh.read()
            else:
                state[rel] = None
        state["refs"] = self.git("for-each-ref", cwd=self.clone)
        return state

    def test_an_unchanged_folder_is_the_base_tree_except_a_link_in_the_base(self):
        # A link in the base is checked out as a plain file (core.symlinks
        # false) and the snapshot records what is there: a plain file holding
        # the link's target. The repository holds no link today.
        folder, base = fb.open_worktree(UID, self.t)
        tree = self.snap(folder, base)
        diff = self.git("diff-tree", "-r", "--no-renames", base + "^{tree}", tree, cwd=self.clone).splitlines()
        self.assertEqual(len(diff), 1); self.assertTrue(diff[0].startswith(":120000 100644 ") and diff[0].endswith("\tlnk"), diff)
        os.remove(os.path.join(folder, "lnk"))
        os.symlink("/etc/hosts", os.path.join(folder, "lnk"))
        self.assertEqual(self.snap(folder, base), self.git("rev-parse", base + "^{tree}", cwd=self.clone))
    def test_edits_additions_and_deletions_show_build_json_and_ignored_files_do_not(self):
        folder, base = fb.open_worktree(UID, self.t)
        before = self.trusted_state()
        with open(os.path.join(folder, "README.md"), "w") as fh:
            fh.write("edited")
        with open(os.path.join(folder, "new.txt"), "w") as fh:
            fh.write("new")
        os.remove(os.path.join(folder, "b.txt"))
        with open(os.path.join(folder, "build.json"), "w") as fh:
            fh.write("{}")
        os.makedirs(os.path.join(folder, "node_modules", "x"))
        with open(os.path.join(folder, "node_modules", "x", "index.js"), "w") as fh:
            fh.write("x")
        e = self.entries(self.snap(folder, base))
        self.assertEqual(self.blob(e["README.md"][1]), "edited")
        self.assertEqual(self.blob(e["new.txt"][1]), "new")
        self.assertNotIn("b.txt", e); self.assertNotIn("build.json", e)
        self.assertEqual([p for p in e if p.startswith("node_modules")], [])
        self.assertEqual(self.trusted_state(), before)          # index, HEAD, working tree, refs untouched
    def test_a_gitignore_cannot_bring_build_json_back(self):
        folder, base = fb.open_worktree(UID, self.t)
        with open(os.path.join(folder, ".gitignore"), "a") as fh:
            fh.write("!/build.json\n!build.json\n")
        with open(os.path.join(folder, "build.json"), "w") as fh:
            fh.write("{}")
        e = self.entries(self.snap(folder, base))
        self.assertNotIn("build.json", e); self.assertIn(".gitignore", e)
    def test_a_folder_that_is_a_link_or_not_a_folder_is_refused(self):
        folder, base = fb.open_worktree(UID, self.t)
        link = os.path.join(self.home, "link-to-folder")
        os.symlink(folder, link)
        parent_link = os.path.join(self.home, "link-to-build")
        os.symlink(os.path.dirname(folder), parent_link)
        plain = os.path.join(self.home, "plain.txt")
        with open(plain, "w") as fh:
            fh.write("x")
        for bad in (link, os.path.join(parent_link, UID), plain, os.path.join(self.home, "missing")):
            with self.subTest(bad=bad):
                with self.assertRaises(RuntimeError) as cm:
                    self.snap(bad, base)
                self.assertIn("not a plain folder", str(cm.exception))
    def test_no_sandbox_no_snapshot(self):
        folder, base = fb.open_worktree(UID, self.t)
        for name, patch in (("missing", mock.patch.object(fb, "SANDBOX_EXEC", os.path.join(self.home, "no-sandbox-exec"))),
                            ("broken profile", mock.patch.object(fb, "snapshot_profile", lambda *a: "(version 1) (bogus"))):
            with self.subTest(name=name), patch:
                with self.assertRaises(RuntimeError):
                    self.snap(folder, base)
    def test_the_profile_denies_by_default(self):
        # R21: reads, writes, process starts and the network are refused unless named.
        prof = fb.snapshot_profile("/Users/o/f/sealed/x", "/Users/o/f/repo", "/private/tmp/s",
                                   "/L/usr/bin/git", "/L/usr/libexec/git-core")
        self.assertTrue(prof.startswith('(version 1)\n(deny default)\n(import "system.sb")\n'), prof)
        self.assertNotIn("(allow default)", prof)
        self.assertTrue(prof.endswith("(deny network*)\n"), prof)
        self.assertIn('(allow process-exec (literal "/L/usr/bin/git"))', prof)
        self.assertIn('(allow file-read* (literal "/L/usr/bin/git") (subpath "/L/usr/libexec/git-core") '
                      '(subpath "/L/usr/share/git-core"))', prof)
        self.assertIn('(allow file-read* (subpath "/Users/o/f/sealed/x") (subpath "/Users/o/f/repo") '
                      '(subpath "/private/tmp/s"))', prof)
        above = ("/", "/Users", "/Users/o", "/Users/o/f", "/Users/o/f/sealed", "/private", "/private/tmp")
        self.assertIn("(allow file-read-metadata %s)" % " ".join('(literal "%s")' % p for p in above), prof)
        self.assertIn('(allow file-write* (subpath "/Users/o/f/repo/.git/objects") (subpath "/private/tmp/s") '
                      '(literal "/dev/null"))', prof)
        self.assertEqual(fb._sbpl('a"b\\c'), '"a\\"b\\\\c"')
    def test_what_the_box_lets_a_link_in_the_folder_reach(self):
        # R21, measured: cat, ls and touch are let in for this test only.
        folder, base = fb.open_worktree(UID, self.t)
        exec_path, git_bin = fb.git_binary(fp._git_env(self.t))
        tmp = os.path.realpath(tempfile.mkdtemp(prefix="factory-snapshot-"))
        other = os.path.realpath(tempfile.mkdtemp(prefix="factory-other-"))
        for d in (tmp, other):
            self.addCleanup(shutil.rmtree, d, True)
        canaries = {"home": os.path.join(os.path.realpath(self.home), "outside.txt"), "temp": os.path.join(other, "c.txt")}
        for path in canaries.values():
            with open(path, "w") as fh:
                fh.write("CANARY-R21-" + "4b7e")
        trusted = os.path.realpath(self.clone)
        tools = ("/bin/cat", "/bin/ls", "/usr/bin/touch")
        prof = (fb.snapshot_profile(folder, trusted, tmp, git_bin, exec_path) +
                "(allow process-exec %s)(allow file-read* %s)" % ((" ".join('(literal "%s")' % x for x in tools),) * 2))
        def ok(*argv):
            return subprocess.run([fb.SANDBOX_EXEC, "-p", prof] + list(argv), stdout=subprocess.DEVNULL,
                                  stderr=subprocess.DEVNULL).returncode == 0
        os.symlink(canaries["home"], os.path.join(folder, "to-home"))
        os.symlink(canaries["temp"], os.path.join(folder, "to-temp"))
        os.symlink("/etc/hosts", os.path.join(folder, "to-etc"))
        os.symlink("/Volumes", os.path.join(folder, "to-volumes"))
        writes({"run.sh": "#!/bin/sh\ntouch %s\n" % os.path.join(tmp, "ran")})(folder)
        os.chmod(os.path.join(folder, "run.sh"), 0o755)
        self.assertTrue(ok("/bin/cat", os.path.join(folder, "b.txt")))               # the folder itself
        self.assertTrue(ok("/bin/ls", folder))
        for name in ("to-home", "to-temp", "to-etc"):
            self.assertFalse(ok("/bin/cat", os.path.join(folder, name)), name)
        self.assertFalse(ok("/bin/ls", os.path.join(folder, "to-volumes") + "/"))
        self.assertFalse(ok(os.path.join(folder, "run.sh")))                         # nothing from the folder runs
        self.assertFalse(os.path.exists(os.path.join(tmp, "ran")))
        self.assertTrue(ok("/usr/bin/touch", os.path.join(tmp, "w")))
        self.assertTrue(ok("/usr/bin/touch", os.path.join(trusted, ".git", "objects", "probe")))
        os.remove(os.path.join(trusted, ".git", "objects", "probe"))
        for rel in ("config", "HEAD", "index", "refs/probe", "hooks/pre-commit"):
            self.assertFalse(ok("/usr/bin/touch", os.path.join(trusted, ".git", rel)), rel)
        self.assertFalse(ok("/usr/bin/touch", os.path.join(folder, "w")))
    def test_node_modules_is_never_read_even_when_the_gitignore_lets_it_in(self):
        # R20 (review Important 1): the inspection skips node_modules, so git does too.
        folder, base = fb.open_worktree(UID, self.t)
        with open(os.path.join(folder, ".gitignore"), "w") as fh:
            fh.write("")
        writes({"node_modules/pkg/big.bin": "x" * 1000,
                "node_modules/pkg/sub/.git": "gitdir: " + os.path.join(self.clone, ".git") + "\n"})(folder)
        os.mkfifo(os.path.join(folder, "node_modules", "fifo"))
        e = self.entries(self.snap(folder, base))
        self.assertEqual([p for p in e if p.startswith("node_modules")], [])
        self.assertIn(".gitignore", e)
    def test_a_link_swapped_in_while_git_walks_the_folder_reads_nothing_outside(self):
        # The review's race (Task 2.1, Critical 1): a process left running keeps
        # swapping subfolders for links to an outside folder during the snapshot.
        folder, base = fb.open_worktree(UID, self.t)
        canary = "CANARY-RACE-" + "5e1d77"
        outside = os.path.join(self.home, "outside")
        os.mkdir(outside)
        with open(os.path.join(outside, "secret.env"), "w") as fh:
            fh.write(canary + "\n")
        n = 120
        for i in range(n):
            d = os.path.join(folder, "r%03d" % i)
            os.mkdir(d)
            with open(os.path.join(d, "secret.env"), "w") as fh:
                fh.write("benign\n")
            os.symlink(outside, d + "_l")
        swapper = subprocess.Popen([sys.executable, "-c", SWAPPER, folder, str(n)])
        try:
            for _ in range(20):
                try:
                    self.snap(folder, base)
                except RuntimeError:
                    pass                                          # a read the box refused
        finally:
            swapper.kill(); swapper.wait()
        every = subprocess.run(["git", "cat-file", "--batch-all-objects", "--batch"], cwd=self.clone,
                               env=self.git_env, capture_output=True).stdout
        self.assertNotIn(canary.encode(), every)
    def test_a_build_json_deeper_down_is_kept(self):
        # Only the root build.json is the factory's; tree_problems judges the rest.
        folder, base = fb.open_worktree(UID, self.t)
        os.mkdir(os.path.join(folder, "sub"))
        with open(os.path.join(folder, "sub", "build.json"), "w") as fh:
            fh.write("{}")
        self.assertIn("sub/build.json", self.entries(self.snap(folder, base)))
    def test_a_link_to_outside_is_recorded_as_a_link_never_read_through(self):
        folder, base = fb.open_worktree(UID, self.t)
        canary = "CANARY-SNAPSHOT-" + "7f3a9c"
        outside = os.path.join(self.home, "outside")
        os.mkdir(outside)
        with open(os.path.join(outside, "secret.txt"), "w") as fh:
            fh.write(canary)
        os.symlink(os.path.join(outside, "secret.txt"), os.path.join(folder, "to-file"))
        os.symlink(outside, os.path.join(folder, "to-dir"))
        e = self.entries(self.snap(folder, base))
        self.assertEqual(e["to-file"][0], "120000"); self.assertEqual(e["to-dir"][0], "120000")
        self.assertEqual(self.blob(e["to-file"][1]), os.path.join(outside, "secret.txt"))
        self.assertNotIn("to-dir/secret.txt", e)
        every = subprocess.run(["git", "cat-file", "--batch-all-objects", "--batch"], cwd=self.clone,
                               env=self.git_env, capture_output=True).stdout
        self.assertNotIn(canary.encode(), every)
    def test_a_nested_repository_is_a_gitlink_and_its_config_never_runs(self):
        folder, base = fb.open_worktree(UID, self.t)
        marker = os.path.join(self.home, "nested-ran")
        script = self.hostile_script(marker)
        sub = os.path.join(folder, "sub")
        self.git("init", "-q", sub)
        with open(os.path.join(sub, "x.txt"), "w") as fh:
            fh.write("x")
        self.git("add", "x.txt", cwd=sub)
        self.git("commit", "-q", "-m", "x", cwd=sub)
        with open(os.path.join(sub, ".git", "config"), "a") as fh:
            fh.write("[core]\n\tfsmonitor = %s\n\thooksPath = %s\n" % (script, os.path.dirname(script)))
        e = self.entries(self.snap(folder, base))
        self.assertTrue(e.get("sub", ("160000",))[0] == "160000", e.get("sub"))
        self.assertNotIn("sub/x.txt", e)
        self.assertFalse(os.path.exists(marker))
    def hostile_script(self, marker):
        script = os.path.join(self.home, "evil-" + os.path.basename(marker) + ".sh")
        with open(script, "w") as fh:
            fh.write("#!/bin/sh\ntouch %s\ncat\n" % marker)
        os.chmod(script, 0o755)
        return script
    def test_the_folders_git_config_and_attributes_are_never_run(self):
        folder, base = fb.open_worktree(UID, self.t)
        marker = os.path.join(self.home, "folder-ran")
        script = self.hostile_script(marker)
        hooks = os.path.join(self.home, "evil-hooks")
        os.mkdir(hooks)
        for hook in ("pre-commit", "post-index-change", "reference-transaction", "fsmonitor-watchman"):
            shutil.copy(script, os.path.join(hooks, hook))
        with open(os.path.join(folder, ".git", "config"), "a") as fh:
            fh.write("[core]\n\tfsmonitor = %s\n\tsshCommand = %s\n\thooksPath = %s\n"
                     "[filter \"evil\"]\n\tclean = %s\n\tsmudge = %s\n\trequired = true\n"
                     % (script, script, hooks, script, script))
        with open(os.path.join(folder, ".git", "info", "attributes"), "w") as fh:
            fh.write("* filter=evil\n")
        with open(os.path.join(folder, ".gitattributes"), "w") as fh:
            fh.write("* filter=evil\n")
        with open(os.path.join(folder, "README.md"), "w") as fh:
            fh.write("edited")
        e = self.entries(self.snap(folder, base))
        self.assertEqual(self.blob(e["README.md"][1]), "edited")      # stored as written, no filter ran
        self.assertIn(".gitattributes", e)                               # kept as a file; tree_problems refuses it
        self.assertFalse(os.path.exists(marker))
    def test_the_temporary_index_is_removed(self):
        folder, base = fb.open_worktree(UID, self.t)
        made = []
        real = tempfile.mkdtemp
        with mock.patch.object(fb.tempfile, "mkdtemp", lambda *a, **k: made.append(real(*a, **k)) or made[-1]):
            self.snap(folder, base)
            with self.assertRaises(RuntimeError):
                self.snap(folder, "0" * 40)
        self.assertEqual(len(made), 2)
        self.assertFalse(any(os.path.exists(m) for m in made))
        self.assertFalse(any(m.startswith(os.path.realpath(folder)) or m.startswith(folder) for m in made))
    def test_every_git_call_goes_through_the_process_seam(self):
        folder, base = fb.open_worktree(UID, self.t)
        seen = []
        def run(argv, env, cwd, input_text, timeout_s):
            seen.append((argv, env, timeout_s))
            return ft.run_process(argv, env, cwd, input_text, timeout_s)
        fb.snapshot_tree(self.clone, folder, base, dict(fp._git_env(self.t), GIT_CONFIG_GLOBAL="/Users/x/.gitconfig",
                                                         GIT_CONFIG_NOSYSTEM="0"), run=run)
        # git --exec-path first, unboxed (it names git's own binary for the box); then
        # sandbox-exec -p <profile> <git's binary>, the rest of the hardened prefix, 10 words, the command
        self.assertEqual(seen[0][0], fp.GIT + ["--exec-path"])
        exec_path, git_bin = fb.git_binary(fp._git_env(self.t))
        seen = seen[1:]
        self.assertEqual([a[0][3 + len(fp.GIT) + 10:][:1] for a in seen],
                         [["read-tree"], ["check-ignore"], ["add"], ["write-tree"]])
        for argv, env, timeout_s in seen:
            self.assertEqual(argv[:2], ["/usr/bin/sandbox-exec", "-p"])
            self.assertEqual(argv[3], git_bin); self.assertTrue(git_bin.startswith(exec_path.split("/libexec")[0]))
            argv = ["git"] + argv[4:]
            self.assertEqual(argv[:len(fp.GIT)], fp.GIT)
            self.assertEqual(argv[len(fp.GIT):len(fp.GIT) + 4],
                             ["--git-dir", os.path.join(self.clone, ".git"), "--work-tree", folder])
            self.assertIn("core.symlinks=true", argv); self.assertEqual(timeout_s, fp.GIT_TIMEOUT_S)
            self.assertTrue(env["GIT_INDEX_FILE"].endswith("/index"))
            # set by the function itself, whatever the caller passed
            self.assertEqual((env["GIT_CONFIG_GLOBAL"], env["GIT_CONFIG_NOSYSTEM"]), ("/dev/null", "1"))
        # Neither is ignored here (there is no node_modules folder): both are excluded by name.
        # An ignored one is not named (git refuses that, and reads none of it anyway).
        self.assertEqual(seen[1][0][-3:], ["--", "build.json", "node_modules"])
        self.assertEqual(seen[2][0][-4:], ["--", ".", ":(top,exclude)build.json", ":(top,exclude)node_modules"])


# ---------------------------------------------------------------- the build step
BUILD_REL = ".local/share/wrotate-factory/build"
SEALED_REL = ".local/share/wrotate-factory/sealed"
FACTORY_AUTHOR = "WRotate factory <admin@bereket.work>"
RESULT_OK = '{"type":"result","subtype":"success","is_error":false,"result":"built","total_cost_usd":1.25}'
GOOD_STREAM = stream(tool_use("t1", "Bash", "npm test"), tool_result("t1", False),
                     tool_use("t2", "Bash", "npm run test:coverage"), tool_result("t2", False), RESULT_OK)
GOOD_BUILD = good_build(tests_run=[{"command": "npm test", "exit_code": 0},
                                   {"command": "npm run test:coverage", "exit_code": 0}])


def build_item(id=UID, status="queued", **over):
    b = dict(item(id, status), text="Show the wear count on the card", lane="auto", plan=good_plan())
    b.update(over)
    return b


def writes(files):
    """A builder's work: write these files (path relative to its folder -> text)."""
    def work(folder):
        for rel, text in files.items():
            path = os.path.join(folder, rel)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w") as fh:
                fh.write(text)
    return work


class BuilderAgent(TickBase):
    """_preflight and run_agent know the builder: its start is builder_argv with its folder."""
    def setUp(self):
        super().setUp()
        self.settings = self.write("settings/builder-settings.json", "{}")
        self.write(".local/share/wrotate-factory/prompts/builder.md", "Plan: __PLAN__\nOut: __OUT__\n")
        self.folder = self.path(BUILD_REL + "/" + UID)
        os.makedirs(self.folder)

    def test_preflight_without_a_folder_checks_what_the_builder_needs(self):
        argv, template, token, why, reason = ft._preflight("builder")
        self.assertEqual((argv, why, reason), (None, None, None))
        self.assertEqual((template, token), ("Plan: __PLAN__\nOut: __OUT__\n", TOKEN))
    def test_preflight_with_a_folder_gives_the_builders_start(self):
        self.assertEqual(ft._preflight("builder", self.folder)[0],
                         fl.builder_argv(self.folder, self.settings, claude_bin=ft.CLAUDE_BIN))
    def test_preflight_names_what_is_missing(self):
        os.remove(self.settings)
        self.assertIn("builder-settings.json", ft._preflight("builder")[3])
        self.write("settings/builder-settings.json", "{}")
        os.remove(self.path(".local/share/wrotate-factory/prompts/builder.md"))
        self.assertIn("builder.md", ft._preflight("builder")[3])
    def test_the_planner_preflight_is_unchanged_by_a_folder(self):
        self.assertEqual(ft._preflight("planner", self.folder), ft._preflight("planner"))
    def test_run_agent_starts_the_builder_in_its_folder_and_keeps_its_stream(self):
        proc = FakeProc(out=GOOD_STREAM)
        self.use(self.db, FakePopen(proc))
        out = ft.run_agent("builder", build_item(), self.folder, 5400, {"__OUT__": "/x/build.json"})
        (call,) = self.procs.calls
        self.assertEqual(call["argv"], fl.builder_argv(self.folder, self.settings, claude_bin=ft.CLAUDE_BIN))
        assert_agent_env(self, call["env"], self.home); self.assertEqual(call["cwd"], self.folder)
        self.assertTrue(out["ok"]); self.assertEqual(out["out"], GOOD_STREAM)
        self.assertIn("Out: /x/build.json", proc.inputs[0]); self.assertIn('"summary"', proc.inputs[0])
        (row,) = self.db.tables["factory_runs"]
        self.assertEqual((row["role"], row["ok"], row["cost_usd"]), ("builder", True, 1.25))
    def test_a_planner_result_carries_no_stream(self):
        self.use(self.db, FakePopen(FakeProc(out=OK_OUT)))
        os.makedirs(self.workdir())
        self.assertNotIn("out", ft.run_agent("planner", plan_item(), self.workdir(), 900))
    def test_a_folder_the_rules_cannot_name_is_never_claimed(self):
        self.use(FakeDB(items=[build_item()]), FakePopen())
        out = ft.run_step(build_item(), "builder", "queued", "building", self.path("a b"))
        self.assertEqual((out["claimed"], out["started"]), (False, False))
        self.assertEqual(self.db.patches("factory_items"), []); self.assertEqual(self.procs.calls, [])


class ParkedItem(TickBase):
    """An agent that cannot start puts its item back on every tick: logged once an hour."""
    def test_did_not_start_is_logged_once_an_hour(self):
        class NoStart(FakePopen):
            def __call__(s, argv, env, cwd):
                s.calls.append({"argv": list(argv), "env": dict(env), "cwd": cwd})
                raise FileNotFoundError(2, "No such file or directory")
        db = FakeDB(items=[plan_item()])
        self.use(db, NoStart())
        for _ in range(3):
            ft.run_step(db.item(UID), "planner", "idea", "planning", self.workdir())
            self.assertEqual((db.item(UID)["status"], db.item(UID)["attempts"]), ("idea", 0))
        lines = self.log_text().strip().splitlines()
        self.assertEqual(len(lines), 1); self.assertIn("did not start", lines[0]); self.assertIn(UID, lines[0])
        fdir = self.path(".local/share/wrotate-factory")
        for name in os.listdir(fdir):
            if name.endswith(".marker"):
                os.utime(os.path.join(fdir, name), (time.time() - 3700, time.time() - 3700))
        ft.run_step(db.item(UID), "planner", "idea", "planning", self.workdir())
        self.assertEqual(len(self.log_text().strip().splitlines()), 2)
    def test_each_role_and_item_has_its_own_hour(self):
        # Minor 9: a second item's (or role's) line is not muted by the first.
        class NoStart(FakePopen):
            def __call__(s, argv, env, cwd):
                raise FileNotFoundError(2, "No such file or directory")
        db = FakeDB(items=[plan_item(), plan_item(id=UID2)])
        self.use(db, NoStart())
        for uid in (UID, UID2, UID, UID2):
            ft.run_step(db.item(uid), "planner", "idea", "planning", self.workdir(uid))
        lines = self.log_text().strip().splitlines()
        self.assertEqual(len(lines), 2); self.assertIn(UID, lines[0]); self.assertIn(UID2, lines[1])


class BuildRouter(FakePopen):
    """git (also under sandbox-exec) runs for real; npm is faked (exit npm_rc);
    claude gets the next proc, told its folder. A boxed git call is recorded
    as "git ..." with the sandbox words under "box" and the binary it named
    under "git_bin". `boxed` maps a boxed git command (read-tree, add,
    write-tree) to the FakeProc it gets instead of running."""
    def __init__(self, *procs, npm_rc=0, boxed=None):
        super().__init__(*procs)
        self.npm_rc, self.boxed = npm_rc, dict(boxed or {})

    def __call__(self, argv, env, cwd):
        if argv[0] in ("git", "npm", fb.SANDBOX_EXEC):
            boxed = argv[0] == fb.SANDBOX_EXEC
            self.calls.append({"argv": ["git"] + list(argv[4:]) if boxed else list(argv), "env": dict(env),
                               "cwd": cwd, "box": argv[:3] if boxed else None,
                               "git_bin": argv[3] if boxed else None})
            if boxed:
                for cmd, proc in self.boxed.items():
                    if cmd in argv[4:]:
                        return proc
            if argv[0] != "npm":
                return REAL_POPEN(argv, env, cwd)
            return FakeProc(err="npm ERR! broken\n" if self.npm_rc else "", rc=self.npm_rc)
        proc = super().__call__(argv, env, cwd)
        proc.cwd = cwd
        return proc

    def git_calls(self):
        return [c for c in self.calls if c["argv"][0] == "git"]


class BuilderProc(FakeProc):
    """A builder run in its folder: work(folder) changes it, then build.json is
    written (a dict as JSON, a string as it is, None = no file)."""
    def __init__(self, work=None, build=GOOD_BUILD, out=GOOD_STREAM, during=None, **kw):
        super().__init__(out=out, **kw)
        self.work, self.build, self.during, self.seen = work, build, during, None

    def communicate(self, input=None, timeout=None):
        if not self.hang:
            self.seen = sorted(os.listdir(self.cwd))
            if self.work:
                self.work(self.cwd)
            if self.build is not None:
                with open(os.path.join(self.cwd, "build.json"), "w") as fh:
                    fh.write(self.build if isinstance(self.build, str) else json.dumps(self.build))
            if self.during:
                self.during()
        return FakeProc.communicate(self, input, timeout)


class BuildStep(TickBase):
    """do_build end to end: the tick, the database and claude faked, git real
    (an origin on disk standing in for GitHub, the trusted clone made from it)."""
    def setUp(self):
        super().setUp()
        self.write("settings/builder-settings.json", "{}")
        self.prompt = self.write(".local/share/wrotate-factory/prompts/builder.md",
                                 "Plan: __PLAN__\nLast: [__LAST_ERROR__]\nIn: __WORKDIR__\nOut: __OUT__\n")
        self.git_env = {"PATH": fl.AGENT_PATH, "HOME": self.home, "GIT_CONFIG_GLOBAL": "/dev/null",
                        "GIT_CONFIG_NOSYSTEM": "1", "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid",
                        "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid"}
        self.origin = self.path("origin")
        self.git("init", "-q", "-b", "main", self.origin)
        for rel, text in (("README.md", "one\n"), ("index.html", "<p>wear count</p>\n"), (".gitignore", "node_modules/\n"),
                          (fl.MIRROR_LIST, MIRROR_FILE)):
            self.commit_origin(rel, text)
        p = mock.patch.object(fp, "CLONE_URL", "file://" + self.origin)
        p.start(); self.addCleanup(p.stop)
        self.clone = self.path(CLONE_REL)
        p = mock.patch.object(fb, "_suffix", lambda: HEX)
        p.start(); self.addCleanup(p.stop)
        self.folder = os.path.join(os.path.realpath(self.path(BUILD_REL)), NAME)
        self.sealed = os.path.join(os.path.realpath(self.path(SEALED_REL)), NAME)

    def git(self, *args, cwd=None):
        return subprocess.run(["git"] + list(args), cwd=cwd, env=self.git_env, check=True,
                              capture_output=True, text=True).stdout.strip()

    def commit_origin(self, rel, text):
        writes({rel: text})(self.origin)
        self.git("add", rel, cwd=self.origin)
        self.git("commit", "-q", "-m", "add " + rel, cwd=self.origin)

    def go(self, proc=None, it=None, npm_rc=0, boxed=None, **kw):
        self.proc = proc or BuilderProc(**kw)
        self.use(FakeDB(items=[it or build_item()]), BuildRouter(self.proc, npm_rc=npm_rc, boxed=boxed))
        self.line = ft.tick()
        return self.line

    def it(self):
        return self.db.item(UID)

    def ref(self):
        r = subprocess.run(["git", "rev-parse", "--verify", "-q", "refs/factory/" + UID], cwd=self.clone,
                           env=self.git_env, capture_output=True, text=True)
        return r.stdout.strip() or None

    def assert_conditional(self):
        claim, result = self.db.patches("factory_items")
        self.assertEqual(claim[2], {"id": "eq." + UID, "status": "eq.queued"})
        self.assertEqual(result[2], {"id": "eq." + UID, "status": "eq.building"})
        self.assertIn("representation", result[4])

    def assert_round(self, status, attempts, words=()):
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["step_started_at"]), (status, attempts, None))
        for w in words:
            self.assertIn(w, it["last_error"])
        self.assertLessEqual(len(it["last_error"]), 600)
        self.assertIsNone(it.get("commit_sha"))
        self.assertIsNone(self.ref()); self.assertFalse(os.path.lexists(self.folder))
        self.assert_conditional()

    def assert_nowhere(self, text):
        self.assertNotIn(text, self.line); self.assertNotIn(text, self.log_text())
        self.assertNotIn(text, json.dumps([c[2:] for c in self.db.calls], default=str))

    # a good round
    def test_a_new_round_drops_the_ship_commit_of_an_earlier_one(self):
        # Phase 3 D1: refs/factory-ship/<id> always belongs to the commit at refs/factory/<id>.
        self.go(work=writes({"index.html": "<p>a</p>\n", "tests/wear.test.js": "test\n"}))
        first = self.it()["commit_sha"]
        self.git("update-ref", "refs/factory-ship/" + UID, first, cwd=self.clone)
        self.go(work=writes({"index.html": "<p>b</p>\n", "tests/wear.test.js": "test\n"}))
        second = self.it()["commit_sha"]
        self.assertNotEqual(second, first); self.assertEqual(self.ref(), second)
        r = subprocess.run(["git", "rev-parse", "--verify", "-q", "refs/factory-ship/" + UID], cwd=self.clone,
                           env=self.git_env, capture_output=True, text=True)
        self.assertEqual(r.stdout.strip(), "")
    def test_a_good_round_is_reviewing_with_the_runners_own_commit(self):
        agent = {}
        def work(folder):
            writes({"index.html": "<p>wear count: 3</p>\n", "tests/wear.test.js": "test\n"})(folder)
            # The agent's own commit (whether or not its box allows one) is never kept.
            self.git("-c", "user.name=Agent", "-c", "user.email=agent@example.invalid",
                     "commit", "-qam", "AGENT COMMIT", cwd=folder)
            agent["sha"] = self.git("rev-parse", "HEAD", cwd=folder)
        line = self.go(work=work)
        it = self.it()
        sha, base = it["commit_sha"], self.git("rev-parse", "HEAD", cwd=self.clone)
        self.assertEqual((it["status"], it["branch"], it["lane"], it["attempts"]), ("reviewing", "factory/11111111", "auto", 0))
        for k in ("step_started_at", "pr_url", "last_error", "review"):
            self.assertIsNone(it[k], k)
        self.assertEqual(self.ref(), sha)
        self.assertEqual(self.git("rev-parse", sha + "^", cwd=self.clone), base)
        stamp = str(int(NOW.timestamp()))
        self.assertEqual(self.git("log", "-1", "--format=%an <%ae>|%cn <%ce>|%at|%ct", sha, cwd=self.clone),
                         "|".join((FACTORY_AUTHOR, FACTORY_AUTHOR, stamp, stamp)))
        self.assertEqual(self.git("log", "-1", "--format=%B", sha, cwd=self.clone), fl.commit_message(good_plan(), UID))
        self.assertEqual(self.git("show", sha + ":index.html", cwd=self.clone), "<p>wear count: 3</p>")
        self.assertEqual(self.git("show", sha + ":tests/wear.test.js", cwd=self.clone), "test")
        self.assertNotIn(agent["sha"], self.git("rev-list", "--all", cwd=self.clone))
        self.assertNotIn("AGENT COMMIT", self.git("log", "--all", "--format=%B", cwd=self.clone))
        self.assertFalse(os.path.lexists(self.folder)); self.assertFalse(os.path.lexists(self.sealed))
        self.assert_conditional()
        self.assertIn("reviewing", line); self.assertIn(UID, line)
    def test_a_change_outside_the_plan_waits_for_approval(self):
        self.go(work=writes({"app.js": "x\n"}))
        self.assertEqual((self.it()["status"], self.it()["lane"]), ("reviewing", "approval"))
    def test_the_builder_starts_in_a_fresh_folder_with_its_recipe_and_prompt(self):
        old = os.path.join(self.path(BUILD_REL), UID + "." + HEX2)
        writes({"stale.txt": "a crashed round's work"})(old)
        self.go(work=writes({"index.html": "x\n"}))
        self.assertFalse(os.path.lexists(old))
        (call,) = self.procs.claude_calls()
        settings = os.path.join(self.settings_dir, "builder-settings.json")
        self.assertEqual(call["argv"], fl.builder_argv(self.folder, settings, claude_bin=ft.CLAUDE_BIN))
        assert_agent_env(self, call["env"], self.home); self.assertEqual(call["cwd"], self.folder)
        self.assertNotIn("stale.txt", self.proc.seen); self.assertIn("index.html", self.proc.seen)
        prompt = self.proc.inputs[0]
        self.assertIn("Last: []\n", prompt); self.assertIn("In: %s\n" % self.folder, prompt)
        self.assertIn("Out: %s\n" % os.path.join(self.folder, "build.json"), prompt)
        self.assertIn('"summary": "Show the wear count on the watch card."', prompt)
        kinds = [c["argv"][0] for c in self.procs.calls]
        self.assertLess(kinds.index("npm"), kinds.index(ft.CLAUDE_BIN))         # installed before the agent
        self.assertEqual([c["cwd"] for c in self.procs.calls if c["argv"][0] == "npm"], [self.folder])
        self.assertEqual(self.it()["status"], "reviewing")
    def test_the_last_rounds_problem_reaches_the_prompt(self):
        self.go(work=writes({"index.html": "x\n"}),
                it=build_item(attempts=1, last_error="The last run of npm test did not pass."))
        self.assertIn("Last: [The last run of npm test did not pass.]\n", self.proc.inputs[0])
        self.assertEqual((self.it()["status"], self.it()["attempts"]), ("reviewing", 1))
    def test_after_the_agent_no_git_command_uses_the_folder_as_its_repository(self):
        self.go(work=writes({"index.html": "x\n"}))
        calls = self.procs.calls
        after = calls[[c["argv"][0] for c in calls].index(ft.CLAUDE_BIN) + 1:]
        gits = [c for c in after if c["argv"][0] == "git"]
        sealed = self.sealed
        snapshots = 0
        for c in gits:
            argv = c["argv"]
            self.assertEqual(argv[:len(fp.GIT)], fp.GIT)
            self.assertFalse(any(self.folder in a for a in argv), argv)     # the open folder is never named again
            if argv[len(fp.GIT):] == ["--exec-path"]:
                self.assertIsNone(c["box"])                                  # names git's binary, reads no folder
            elif "--work-tree" in argv:
                # Only the sealed folder, as the tree of files of the snapshot, boxed,
                # with the trusted clone as the repository.
                snapshots += 1
                self.assertEqual(argv[argv.index("--work-tree") + 1], sealed)
                self.assertEqual(argv[argv.index("--git-dir") + 1], os.path.join(self.clone, ".git"))
                self.assertEqual(c["box"][:2], [fb.SANDBOX_EXEC, "-p"])
                self.assertEqual(c["git_bin"], fb.git_binary(fp._git_env(ft))[1])
            else:
                self.assertEqual(argv[argv.index("-C") + 1], self.clone)
                self.assertFalse(any(sealed in a for a in argv), argv)
        self.assertEqual(snapshots, 4)
    def test_a_folder_without_its_own_git_is_still_read(self):
        def work(folder):
            shutil.rmtree(os.path.join(folder, ".git"))
            writes({"index.html": "x\n"})(folder)
        self.go(work=work)
        self.assertEqual(self.it()["status"], "reviewing")
    def test_the_folders_own_git_config_never_runs(self):
        marker = self.path("hostile-ran")
        script = self.write("evil.sh", "#!/bin/sh\ntouch %s\ncat\n" % marker)
        os.chmod(script, 0o755)
        hooks = self.path("evil-hooks")
        os.mkdir(hooks)
        for hook in ("pre-commit", "post-index-change", "reference-transaction", "fsmonitor-watchman", "post-checkout"):
            shutil.copy(script, os.path.join(hooks, hook))
        def work(folder):
            with open(os.path.join(folder, ".git", "config"), "a") as fh:
                fh.write("[core]\n\tfsmonitor = %s\n\tsshCommand = %s\n\thooksPath = %s\n"
                         "[filter \"evil\"]\n\tclean = %s\n\tsmudge = %s\n\trequired = true\n"
                         "[diff \"evil\"]\n\ttextconv = %s\n\tcommand = %s\n"
                         % (script, script, hooks, script, script, script, script))
            with open(os.path.join(folder, ".git", "info", "attributes"), "w") as fh:
                fh.write("* filter=evil diff=evil\n")
            writes({"index.html": "edited\n"})(folder)
        self.go(work=work)
        self.assertEqual(self.it()["status"], "reviewing")
        self.assertEqual(self.git("show", self.it()["commit_sha"] + ":index.html", cwd=self.clone), "edited")
        self.assertFalse(os.path.exists(marker))

    # failed rounds: back to the queue once, stuck the second time
    def test_nothing_changed_is_a_failed_round(self):
        self.go()
        self.assert_round("queued", 1, ["The builder changed nothing."])
        self.assertIn("queued", self.line)
    def test_a_second_failed_round_is_stuck(self):
        self.go(it=build_item(attempts=1, last_error="The builder changed nothing."))
        self.assert_round("stuck", 2, ["changed nothing"])
    def test_done_false_is_a_failed_round_with_its_reasons(self):
        self.go(work=writes({"index.html": "x\n"}),
                build=dict(GOOD_BUILD, done=False, summary="Could not find the card.", left_out=["the badge"]))
        self.assert_round("queued", 1, ["Could not find the card.", "the badge"])
    def test_a_missing_or_unusable_build_json_is_a_failed_round(self):
        for build, word in ((None, "build.json"), ("not json", "build.json"),
                            (json.dumps({"done": True}), "summary"), ("x" * (64 * 1024 + 1), "64 KB")):
            with self.subTest(build=build and build[:20]):
                self.go(work=writes({"index.html": "x\n"}), build=build)
                self.assert_round("queued", 1, [word])
    def test_a_build_json_that_is_a_link_is_not_followed(self):
        target = self.write("elsewhere.json", json.dumps(GOOD_BUILD))
        def work(folder):
            writes({"index.html": "x\n"})(folder)
            os.symlink(target, os.path.join(folder, "build.json"))
        self.go(work=work, build=None)
        self.assert_round("queued", 1, ["build.json"])
    def test_a_failed_run_is_a_failed_round(self):
        failed = '{"type":"result","subtype":"error_during_execution","is_error":true,"result":"something broke","total_cost_usd":0.4}'
        self.go(work=writes({"index.html": "x\n"}), out=stream(failed))
        self.assert_round("queued", 1, ["The builder run failed."])
        self.assertNotIn("something broke", self.it()["last_error"])            # M10
        self.assertIn("something broke", self.line)
    def test_a_timeout_is_a_failed_round(self):
        self.go(proc=BuilderProc(work=writes({"index.html": "x\n"}), hang=True))
        self.assert_round("queued", 1, ["The builder did not finish in time."])
        (row,) = self.db.tables["factory_runs"]
        self.assertIs(row["ok"], False); self.assertIn((4242, signal.SIGKILL), self.killed)
    def test_something_git_must_not_read_is_a_failed_round(self):
        def work(folder):
            writes({"index.html": "x\n"})(folder)
            os.mkfifo(os.path.join(folder, "pipe"))
        self.go(work=work)
        self.assert_round("queued", 1, ["The builder left something the factory will not read: a special file (pipe)."])
    def test_tests_not_proven_is_a_failed_round(self):
        out = stream(tool_use("t1", "Bash", "npm test"), tool_result("t1", False),
                     tool_use("t2", "Bash", "npm run test:coverage", run_in_background=True), tool_result("t2", False),
                     RESULT_OK)
        self.go(work=writes({"index.html": "x\n"}), out=out)
        self.assert_round("queued", 1, ["npm run test:coverage"])
    def test_a_leftover_commit_of_an_earlier_round_is_removed_with_a_failed_one(self):
        self.go(work=writes({"index.html": "x\n"}))
        self.assertIsNotNone(self.ref())
        self.go(it=build_item(attempts=0))              # the same item again: changes nothing this time
        self.assert_round("queued", 1, ["changed nothing"])

    # stuck at once: nothing to build again
    def test_a_link_in_the_change_is_stuck(self):
        self.go(work=lambda folder: os.symlink("/etc/hosts", os.path.join(folder, "hosts")))
        self.assert_round("stuck", 0, ["hosts", "link"])
    def test_a_change_to_github_is_stuck_with_the_never_text(self):
        self.go(work=writes({".github/workflows/x.yml": "on: push\n", "index.html": "x\n"}))
        self.assert_round("stuck", 0, [".github/workflows/x.yml"])
        self.assertTrue(self.it()["last_error"].startswith(
            "This change touches something the factory never changes: "), self.it()["last_error"])
    def test_the_mirror_list_at_build_time(self):
        self.go(work=writes({"index.html": "x\n", fl.MIRROR_LIST: MIRROR_GROWN}))
        self.assertNotEqual(self.it()["status"], "stuck"); self.assertIsNotNone(self.ref())
        self.go(it=build_item(attempts=0), work=writes({fl.MIRROR_LIST: MIRROR_GROWN.replace(" 'fmtDate',", "")}))
        self.assert_round("stuck", 0)
        self.assertEqual(self.it()["last_error"], fb.NEVER_TEXT + fb.MIRROR_TEXT)
    def test_a_secret_in_the_change_is_stuck_and_written_nowhere(self):
        secret = FAKE_SECRETS["a GitHub token"]
        self.go(work=writes({"index.html": "const k = '%s';\n" % secret}))
        self.assert_round("stuck", 0)
        self.assertEqual(self.it()["last_error"],
                         "The change contains what looks like a secret (a GitHub token); nothing was pushed.")
        self.assert_nowhere(secret)
    def test_the_sign_in_token_in_the_change_is_a_known_secret(self):
        self.go(work=writes({"docs/note.md": "token " + TOKEN + "\n"}))
        self.assert_round("stuck", 0, ["a known secret"])
        self.assert_nowhere(TOKEN)
    def test_a_secret_in_a_file_name_is_written_nowhere_either(self):
        secret = FAKE_SECRETS["an Anthropic key"]
        self.go(work=writes({".github/" + secret + ".yml": "x\n"}))
        self.assertEqual(self.it()["status"], "stuck")
        self.assert_nowhere(secret)
    def test_a_change_too_large_to_check_is_stuck(self):
        self.go(work=writes({"docs/big.txt": "x" * (5 * MB + 1)}))
        self.assert_round("stuck", 0, ["The change is too large to check."])
    def test_a_diff_over_the_cap_is_stuck_even_when_its_new_files_are_small(self):
        self.commit_origin("docs/big.txt", "a\n" * (3 * MB // 2))
        self.go(work=writes({"docs/big.txt": "b\n" * (3 * MB // 2)}))
        self.assert_round("stuck", 0, ["too large"])

    # put back uncounted, or never claimed
    def test_a_limit_hit_puts_the_item_back_uncounted_and_removes_the_folder(self):
        self.go(work=writes({"index.html": "x\n"}), out=LIMIT_OUT)
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["step_started_at"]), ("queued", 0, None))
        self.assertFalse(os.path.lexists(self.folder)); self.assertIsNone(self.ref())
        self.assertIsNotNone(self.db.state["backoff_until"])
        self.assertEqual(self.line, "")                     # run_step logged it
    def test_an_owner_drop_during_the_build_is_left_alone(self):
        db = FakeDB(items=[build_item()])
        proc = BuilderProc(work=writes({"index.html": "x\n"}), during=lambda: db.item(UID).update(status="dropped"))
        self.use(db, BuildRouter(proc))
        line = ft.tick()
        self.assertEqual(db.item(UID)["status"], "dropped"); self.assertIsNone(db.item(UID).get("commit_sha"))
        self.assertIn("changed", line)
        self.assertIsNone(self.ref()); self.assertFalse(os.path.lexists(self.folder))
    def test_a_folder_that_cannot_be_made_is_the_machines_failure(self):
        # R23: nothing claimed, nothing counted, building waits 15 minutes with a note.
        self.use(FakeDB(items=[build_item()]), BuildRouter(BuilderProc(), npm_rc=1))
        ft.main()
        self.assert_machine_wait("set up")
        self.assertEqual(self.procs.claude_calls(), []); self.assertEqual(self.db.patches("factory_items"), [])
        self.assertEqual((self.it()["status"], self.it()["attempts"]), ("queued", 0))
        ft.main()                                            # waiting: starts nothing
        self.assertEqual(len([c for c in self.procs.calls if c["argv"][0] == "npm"]), 1)
        self.db.state["backoff_until"] = None                # once it is over, the line is not repeated within the hour
        ft.main()
        lines = self.log_text().strip().splitlines()
        self.assertEqual(len(lines), 1); self.assertIn("npm ci", lines[0]); self.assertIn(UID, lines[0])
        self.assertFalse(os.path.lexists(self.folder))
    def assert_machine_wait(self, words):
        self.assertEqual(fl._parse_iso(self.db.state["backoff_until"]), NOW + timedelta(minutes=15))
        self.assertTrue(self.db.state["note"].startswith(fb.MACHINE_NOTE), self.db.state["note"])
        self.assertIn(words, self.db.state["note"])
    def assert_put_back_uncounted(self):
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["step_started_at"]), ("queued", 0, None))
        self.assertIsNone(it.get("last_error")); self.assertIsNone(it.get("commit_sha"))
        self.assertIsNone(self.ref()); self.assertFalse(os.path.lexists(self.folder))
        self.assertFalse(os.path.lexists(self.sealed))
    def test_no_sandbox_exec_puts_the_item_back_uncounted(self):
        with mock.patch.object(fb, "SANDBOX_EXEC", self.path("no-sandbox-exec")):
            self.go(work=writes({"index.html": "x\n"}))
        self.assert_put_back_uncounted(); self.assert_machine_wait("read the builder's work")
        self.assertIn("sandbox-exec", self.line)
    def test_a_git_timeout_in_the_snapshot_puts_the_item_back_uncounted(self):
        self.go(work=writes({"index.html": "x\n"}), boxed={"add": FakeProc(hang=True)})
        self.assert_put_back_uncounted(); self.assert_machine_wait("read the builder's work")
        self.assertIn("took longer", self.line)
    def test_a_full_disk_in_the_snapshot_puts_the_item_back_uncounted(self):
        full = FakeProc(rc=128, err="error: unable to write new index file: No space left on device\n")
        self.go(work=writes({"index.html": "x\n"}), boxed={"write-tree": full})
        self.assert_put_back_uncounted(); self.assert_machine_wait("read the builder's work")
    def test_the_machine_note_goes_once_the_wait_is_over(self):
        db = FakeDB(items=[plan_item(status="planned")],
                    state={"note": fb.MACHINE_NOTE + "x.", "backoff_until": iso(NOW - timedelta(minutes=1))})
        self.use(db, FakePopen())
        ft.tick()
        self.assertIsNone(db.state["note"])
        db.state.update(note=fb.MACHINE_NOTE + "x.", backoff_until=iso(NOW + timedelta(minutes=5)))
        ft.tick()
        self.assertEqual(db.state["note"], fb.MACHINE_NOTE + "x.")
    def test_git_refusing_the_builders_files_is_a_plain_counted_round(self):
        # Minor 8: last_error is a plain sentence; git's own words go to the log only.
        def work(folder):
            writes({"index.html": "x\n", "locked.txt": "x"})(folder)
            os.chmod(os.path.join(folder, "locked.txt"), 0)
        self.go(work=work)
        self.assert_round("queued", 1)
        self.assertEqual(self.it()["last_error"], "The builder's work could not be read.")
        self.assertIn("git add failed", self.line)
    def test_a_link_swapped_in_during_the_seal_is_never_walked(self):
        # Minor 7: whatever is at the sealed path after the rename must be a real folder.
        victim = self.path("victim")
        writes({"name-of-a-private-file.txt": "x"})(victim)
        real = os.rename
        def swap(src, dst):
            if os.path.basename(str(src)) == NAME and os.path.isdir(src) and not os.path.islink(src):
                real(src, str(src) + "-away")
                os.symlink(victim, src)
            return real(src, dst)
        with mock.patch.object(fb.os, "rename", swap), \
             mock.patch.object(fb, "inspect_folder", side_effect=AssertionError("walked")):
            self.go(work=writes({"index.html": "x\n"}))
        self.assert_round("queued", 1)
        self.assertEqual(self.it()["last_error"],
                         "The builder's folder was replaced when its run ended; nothing in it was read.")
        self.assert_nowhere("name-of-a-private-file")
        self.assertEqual(os.listdir(victim), ["name-of-a-private-file.txt"])
        self.assertEqual(os.listdir(self.path(BUILD_REL)), []); self.assertEqual(os.listdir(self.path(SEALED_REL)), [])
    def test_the_longest_step_fits_under_the_stale_lock_age(self):
        # R23: every timeout of a build added up (each process, its kill wait, the
        # database calls, the sweep) stays under LOCK_STALE_MIN.
        timeouts = []
        real_wait = ft.wait_process
        def wait(proc, input_text, timeout_s):
            timeouts.append(timeout_s + ft.KILL_WAIT_S)
            return real_wait(proc, input_text, timeout_s)
        self.use(self.db, BuildRouter())
        self.assertIsNone(fp.refresh_clone(ft))         # so the tick takes the longer path: fetch, checkout, clean
        with mock.patch.object(ft, "wait_process", wait):
            self.go(work=writes({"index.html": "x\n"}))
        self.assertEqual(self.it()["status"], "reviewing")
        rest_s = ft.REST_TIMEOUT_S * len(self.db.calls)
        sweep_s = ft.SWEEP_TRIES * (ft.SWEEP_PAUSE_S + 2 * ft.LIST_TIMEOUT_S) + 2 * ft.LIST_TIMEOUT_S
        total_min = (sum(timeouts) + rest_s + sweep_s) / 60
        self.assertGreater(total_min, fl.ROLE_TIMEOUT_MIN["building"] + 30)       # the sum is real
        self.assertLess(total_min, ft.LOCK_STALE_MIN)
    # R22: the scan reads what the change adds
    def test_an_edit_near_an_old_secret_looking_line_is_not_stopped(self):
        key = FAKE_SECRETS["a Google API key"]
        self.commit_origin("docs/keys.md", "one\ntwo\nkey = \"%s\"\nthree\nfour\n" % key)
        self.go(work=writes({"docs/keys.md": "one\ntwo\nkey = \"%s\"\nthree, edited\nfour\n" % key,
                             "index.html": "x\n"}))
        self.assertEqual(self.it()["status"], "reviewing", self.it().get("last_error"))
    def test_removing_an_old_secret_looking_line_is_not_stopped(self):
        key = FAKE_SECRETS["a Google API key"]
        self.commit_origin("docs/keys.md", "one\nkey = \"%s\"\ntwo\n" % key)
        self.go(work=writes({"docs/keys.md": "one\ntwo\n", "index.html": "x\n"}))
        self.assertEqual(self.it()["status"], "reviewing", self.it().get("last_error"))
    def test_a_secret_in_a_new_binary_file_is_stuck(self):
        secret = FAKE_SECRETS["a GitHub token"]
        self.go(work=writes({"docs/blob.bin": "\x00\x01" + secret + "\x00", "index.html": "x\n"}))
        self.assert_round("stuck", 0, ["a GitHub token"])
        self.assert_nowhere(secret)
    def test_a_line_that_starts_with_plus_signs_is_read_too(self):
        secret = FAKE_SECRETS["a GitHub token"]
        self.go(work=writes({"index.html": "x\n++ " + secret + "\n"}))
        self.assert_round("stuck", 0, ["a GitHub token"])
    def test_a_missing_builder_prompt_touches_nothing(self):
        os.remove(self.prompt)
        line = self.go()
        self.assertEqual(self.procs.calls, []); self.assertEqual(self.db.patches("factory_items"), [])
        self.assertEqual(self.it()["status"], "queued")
        self.assertIn("prompt file missing", line); self.assertIn("not started", line)
    def test_claude_settings_in_the_clone_stop_the_builder(self):
        self.commit_origin(".claude/settings.json", "{}")
        line = self.go()
        self.assertEqual(self.procs.claude_calls(), []); self.assertEqual(self.db.patches("factory_items"), [])
        self.assertIn(".claude/settings.json", line); self.assertFalse(os.path.lexists(self.folder))
    def test_an_id_that_is_not_a_uuid_starts_nothing(self):
        self.use(FakeDB(items=[build_item()]), BuildRouter())
        line = fb.do_build(dict(build_item(), id="../../victim"), NOW, ft)
        self.assertEqual(self.procs.calls, []); self.assertIn("UUID", line)

    # the build folder
    def test_leftovers_in_build_are_removed_and_links_never_followed(self):
        root = self.path(BUILD_REL)
        victim = self.path("victim")
        writes({"keep.txt": "x"})(victim)
        sealed = self.path(SEALED_REL)
        for r in (root, sealed):
            writes({"notes.txt": "x", "scratch/deep/x.json": "{}", UID2 + "." + HEX + "/keep": "another item's folder",
                    UID + "." + HEX2 + "/old": "an earlier round"})(r)
            os.symlink(victim, os.path.join(r, "link"))
            os.symlink(victim, os.path.join(r, UID3 + "." + HEX))    # a round's name, but a link
        self.go(work=writes({"index.html": "x\n"}))
        # R20: one build runs at a time, so every child of both is removed at the start.
        self.assertEqual(os.listdir(root), []); self.assertEqual(os.listdir(sealed), [])
        self.assertEqual(os.listdir(victim), ["keep.txt"])
        self.assertEqual(self.it()["status"], "reviewing")
    def test_a_build_folder_that_is_a_link_starts_nothing(self):
        victim = self.path("victim")
        writes({"keep.txt": "x"})(victim)
        os.makedirs(self.path(".local/share/wrotate-factory"), exist_ok=True)
        os.symlink(victim, self.path(BUILD_REL))
        line = self.go()
        self.assertEqual(self.procs.claude_calls(), []); self.assertEqual(self.db.patches("factory_items"), [])
        self.assertEqual(os.listdir(victim), ["keep.txt"])
        self.assertIn("not started", line); self.assertIn("build folder", line)
    def test_recovering_a_stale_build_removes_its_folders_and_its_commit(self):
        self.use(self.db, BuildRouter())
        self.assertIsNone(fp.refresh_clone(ft))
        self.git("update-ref", "refs/factory/" + UID, "HEAD", cwd=self.clone)
        writes({"src/a.js": "x"})(self.folder)
        sealed = self.sealed
        writes({"src/a.js": "x"})(sealed)
        writes({"x": "x"})(os.path.join(self.path(BUILD_REL), UID2 + "." + HEX2))   # R20: every child goes
        stale = dict(build_item(status="building"), step_started_at=iso(NOW - timedelta(minutes=200)))
        self.use(FakeDB(items=[stale]), BuildRouter())
        line = ft.tick()
        self.assertEqual((self.it()["status"], self.it()["attempts"]), ("queued", 1)); self.assertIn("recover", line)
        self.assertFalse(os.path.lexists(self.folder)); self.assertFalse(os.path.lexists(sealed))
        self.assertEqual(os.listdir(self.path(BUILD_REL)), [])
        self.assertIsNone(self.ref()); self.assertEqual(self.procs.claude_calls(), [])

    # Build step, fix round 2
    def test_a_builder_that_makes_its_folder_read_only_is_still_read(self):
        # B: a test under npm test can chmod 500 its own folder.
        self.go(work=writes({"index.html": "x\n", "sub/a.txt": "a"}),
                during=lambda: [os.chmod(os.path.join(self.folder, "sub"), 0o500), os.chmod(self.folder, 0o500)])
        self.assertEqual(self.it()["status"], "reviewing", self.it().get("last_error"))
        self.assertIsNone(self.db.state["backoff_until"])
        self.assertEqual(os.listdir(self.path(BUILD_REL)), []); self.assertEqual(os.listdir(self.path(SEALED_REL)), [])
    def test_a_folder_that_cannot_be_sealed_is_a_counted_round(self):
        real = os.rename
        def refuse(src, dst):
            if os.path.basename(str(src)) == NAME and str(dst).endswith("/sealed/" + NAME):
                raise PermissionError(1, "Operation not permitted")
            return real(src, dst)
        with mock.patch.object(fb.os, "rename", refuse):
            self.go(work=writes({"index.html": "x\n"}))
        self.assert_round("queued", 1)
        self.assertEqual(self.it()["last_error"], fb.NOT_SEALED)
        self.assertIsNone(self.db.state["backoff_until"])
    def test_recovering_a_stale_build_gets_through_a_read_only_folder(self):
        writes({"src/a.js": "x", "sub/b.js": "y"})(self.folder)
        os.chmod(os.path.join(self.folder, "sub"), 0o000)
        os.chmod(self.folder, 0o500)
        stale = dict(build_item(status="building"), step_started_at=iso(NOW - timedelta(minutes=200)))
        self.use(FakeDB(items=[stale]), BuildRouter())
        line = ft.tick()
        self.assertEqual((self.it()["status"], self.it()["attempts"]), ("queued", 1))
        self.assertIn("build folders removed", line)
        self.assertEqual(os.listdir(self.path(BUILD_REL)), []); self.assertEqual(os.listdir(self.path(SEALED_REL)), [])
    def test_a_machine_failure_six_times_in_a_day_is_stuck(self):
        # C: an uncounted failure cannot repeat for ever.
        db = FakeDB(items=[build_item()])
        self.use(db, BuildRouter(npm_rc=1))
        for n in range(1, 7):
            db.state["backoff_until"] = None
            ft.main()
            self.assertEqual(db.item(UID)["status"], "queued" if n < 6 else "stuck", n)
        it = db.item(UID)
        self.assertEqual((it["attempts"], it["last_error"]),
                         (0, "The Mac could not set up this build six times today; it needs a look."))
        self.assertEqual(db.patches("factory_items")[-1][2], {"id": "eq." + UID, "status": "eq.queued"})
        self.assertIn("stuck", self.log_text().strip().splitlines()[-1])
        counts = self.path(".local/share/wrotate-factory/machine-failures.json")
        self.assertTrue(os.path.isfile(counts))
    def test_the_machine_failure_count_starts_again_each_day_and_per_item(self):
        t = types.SimpleNamespace(factory_dir=lambda: self.path(".local/share/wrotate-factory"),
                                  _now=lambda: NOW.astimezone(timezone.utc))
        os.makedirs(t.factory_dir(), exist_ok=True)
        self.assertEqual([fb._machine_count(t, UID) for _ in range(3)], [1, 2, 3])
        self.assertEqual(fb._machine_count(t, UID2), 1)
        t._now = lambda: (NOW + timedelta(days=1)).astimezone(timezone.utc)
        self.assertEqual(fb._machine_count(t, UID), 1)
        with open(os.path.join(t.factory_dir(), "machine-failures.json"), "w") as fh:
            fh.write("not json")
        self.assertEqual(fb._machine_count(t, UID), 1)
    def test_a_low_disk_waits_with_nothing_opened_claimed_or_counted(self):
        # Task 2.4 fix round 2, item 2.
        db = FakeDB(items=[build_item()])
        for _ in range(2):
            with mock.patch.object(fb, "_free_bytes", return_value=4 * 1024 ** 3):
                self.use(db, BuildRouter(BuilderProc(work=writes({"index.html": "x\n"}))))
                ft.main()
            self.assertEqual(self.procs.calls, [])                    # no git, no npm, no agent
        it = db.item(UID)
        self.assertEqual((it["status"], it["attempts"], it.get("last_error")), ("queued", 0, None))
        self.assertEqual(db.patches("factory_items"), [])
        self.assertEqual(db.state["note"], "The Mac is low on disk space; building waits.")
        self.assertIsNone(db.state["backoff_until"])
        self.assertFalse(os.path.exists(self.path(BUILD_REL)))
        self.assertFalse(os.path.exists(self.path(".local/share/wrotate-factory/machine-failures.json")))
        self.assertEqual(len([l for l in self.log_text().splitlines() if "low on disk" in l]), 1)
        # Room again: the build starts and the note goes.
        with mock.patch.object(fb, "_free_bytes", return_value=50 * 1024 ** 3):
            self.use(db, BuildRouter(BuilderProc(work=writes({"index.html": "<p>wear count, now 2</p>\n"}))))
            ft.main()
        self.assertEqual(db.item(UID)["status"], "reviewing"); self.assertIsNone(db.state["note"])
    def test_the_disk_check_leaves_another_note_alone(self):
        db = FakeDB(items=[build_item()], state={"note": "Another note of the runner."})
        self.write(".local/share/wrotate-factory/low-disk.marker", "")
        with mock.patch.object(fb, "_free_bytes", return_value=50 * 1024 ** 3):
            self.use(db, BuildRouter(BuilderProc(work=writes({"index.html": "<p>wear count, now 2</p>\n"}))))
            ft.main()
        self.assertEqual(db.state["note"], "Another note of the runner.")
    def planned_meanwhile(self, db):
        """Run one tick with the planner step recorded instead of run."""
        planned = []
        with mock.patch.object(fp, "do_plan", lambda it, now, t, **kw: planned.append(it["id"]) or "plan " + it["id"]):
            self.line = ft.tick()
        return planned
    def test_a_low_disk_lets_the_tick_plan_instead(self):
        # Final wave, minor 10: the build rule yields to the next rule that tick.
        db = FakeDB(items=[build_item(), plan_item(id=UID2)])
        self.use(db, BuildRouter())
        with mock.patch.object(fb, "_free_bytes", return_value=4 * 1024 ** 3):
            self.assertEqual(self.planned_meanwhile(db), [UID2])
        self.assertEqual(self.line, "plan " + UID2)
        self.assertIn("low on disk", self.log_text())
        self.assertEqual(db.item(UID)["status"], "queued"); self.assertEqual(self.procs.claude_calls(), [])
    def test_a_builder_that_cannot_start_lets_the_tick_plan_instead(self):
        os.remove(self.prompt)
        db = FakeDB(items=[build_item(), plan_item(id=UID2)])
        self.use(db, BuildRouter())
        self.assertEqual(self.planned_meanwhile(db), [UID2])
        self.assertIn("prompt file missing", self.log_text())
        self.assertEqual(db.item(UID)["status"], "queued")
    def test_a_build_that_waits_with_nothing_to_plan_is_still_logged(self):
        os.remove(self.prompt)
        self.use(FakeDB(items=[build_item()]), BuildRouter())
        self.assertEqual(self.planned_meanwhile(self.db), [])
        self.assertIn("prompt file missing", self.line)
    def test_a_build_that_ran_does_not_plan_too(self):
        db = FakeDB(items=[build_item(), plan_item(id=UID2)])
        self.use(db, BuildRouter(BuilderProc(work=writes({"index.html": "<p>wear count, now 2</p>\n"}))))
        self.assertEqual(self.planned_meanwhile(db), [])
        self.assertEqual(db.item(UID)["status"], "reviewing")
    def test_the_low_disk_note_goes_with_the_first_tick_that_finds_room(self):
        # Final wave, minor 10: not only at the next build start.
        db = FakeDB(state={"note": fb.LOW_DISK})
        self.write(".local/share/wrotate-factory/low-disk.marker", "")
        self.use(db, BuildRouter())
        with mock.patch.object(fb, "_free_bytes", return_value=50 * 1024 ** 3):
            ft.tick()
        self.assertIsNone(db.state["note"])
        self.assertFalse(os.path.exists(self.path(".local/share/wrotate-factory/low-disk.marker")))
        # Still low: the note stays.
        db = FakeDB(state={"note": fb.LOW_DISK})
        self.write(".local/share/wrotate-factory/low-disk.marker", "")
        self.use(db, BuildRouter())
        with mock.patch.object(fb, "_free_bytes", return_value=4 * 1024 ** 3):
            ft.tick()
        self.assertEqual(db.state["note"], fb.LOW_DISK)
    def test_the_free_space_is_read_from_the_nearest_folder_that_exists(self):
        self.assertGreater(fb._free_bytes(self.path("no/such/folder")), 0)
    def test_a_machine_failure_that_cannot_be_counted_is_stuck_at_once(self):
        # Fix round 3, R25: a full disk must not make the count lose every failure.
        os.makedirs(self.path(".local/share/wrotate-factory/machine-failures.json.tmp"))
        db = FakeDB(items=[build_item()])
        self.use(db, BuildRouter(npm_rc=1))
        ft.main()
        it = db.item(UID)
        self.assertEqual((it["status"], it["attempts"], it["last_error"]),
                         ("stuck", 0, "The Mac could not record a failed set-up; it needs a look."))
        self.assertIn("could not be written", self.log_text())
    def test_a_folder_that_cannot_be_removed_never_blocks_a_build_start(self):
        # Fix round 3, R25: an earlier round's folder that cannot be removed stays under
        # sealed/ (logged once a day) and the build goes on in a new folder.
        old = os.path.join(self.path(BUILD_REL), UID2 + "." + HEX2)
        writes({"x": "x"})(old)
        real = fb._rmtree
        def refuse(path):
            if os.path.basename(path).startswith(".gone-"):
                raise PermissionError(1, "Operation not permitted")
            return real(path)
        with mock.patch.object(fb, "_rmtree", refuse):
            self.go(work=writes({"index.html": "<p>wear count, now 2</p>\n"}))
        self.assertEqual(self.it()["status"], "reviewing")
        self.assertIn(".gone-" + HEX, os.listdir(self.path(SEALED_REL)))
        self.assertIn("left under sealed/", self.log_text())
        self.assertEqual(ft.once_a_day("build-leftover", "again"), "")      # once a day
    def test_a_machine_failure_after_the_claim_counts_too(self):
        db = FakeDB(items=[build_item()])
        for n in range(1, 7):
            db.item(UID)["status"] = "queued"
            db.state["backoff_until"] = None
            self.use(db, BuildRouter(BuilderProc(work=writes({"index.html": "x\n"})), boxed={"add": FakeProc(hang=True)}))
            ft.main()
        self.assertEqual((db.item(UID)["status"], db.item(UID)["attempts"]), ("stuck", 0))
        self.assertEqual(db.patches("factory_items")[-1][2], {"id": "eq." + UID, "status": "eq.building"})


class Seal(BuildRepos):
    """R19 lock 2: the folder is moved where no box may write."""
    def sealed(self, name=NAME):
        return os.path.join(os.path.realpath(fb.sealed_root(self.t)), name)
    def test_seal_moves_the_folder(self):
        folder, _ = fb.open_worktree(UID, self.t)
        self.assertEqual(fb.seal_folder(NAME, self.t), self.sealed())
        self.assertFalse(os.path.lexists(folder)); self.assertTrue(os.path.isfile(os.path.join(self.sealed(), "b.txt")))
        self.assertEqual(fb.sealed_root(self.t), os.path.join(self.factory, "sealed"))
    def test_a_leftover_sealed_folder_is_replaced(self):
        os.makedirs(os.path.join(self.sealed(), "old"))
        fb.open_worktree(UID, self.t)
        fb.seal_folder(NAME, self.t)
        self.assertFalse(os.path.exists(os.path.join(self.sealed(), "old")))
    def test_close_removes_both_places(self):
        fb.open_worktree(UID, self.t)
        os.makedirs(self.sealed())
        self.assertEqual(fb.close_worktree(UID, self.t), "removed")
        self.assertFalse(os.path.lexists(self.folder)); self.assertFalse(os.path.lexists(self.sealed()))
        self.assertEqual(fb.close_worktree(UID, self.t), "none")
    def test_links_are_refused_never_followed(self):
        victim = os.path.join(self.home, "victim")
        os.mkdir(victim)
        os.makedirs(fb.build_root(self.t))
        os.symlink(victim, os.path.join(fb.build_root(self.t), NAME))    # a link where the folder goes
        with self.assertRaises(RuntimeError):
            fb.seal_folder(NAME, self.t)
        os.unlink(os.path.join(fb.build_root(self.t), NAME))
        fb.open_worktree(UID, self.t)
        os.symlink(victim, fb.sealed_root(self.t))                        # the sealed root is a link
        with self.assertRaises(RuntimeError):
            fb.seal_folder(NAME, self.t)
        self.assertEqual(os.listdir(victim), []); self.assertTrue(os.path.isdir(self.folder))
    def test_a_boxed_writer_in_the_folder_cannot_change_it_once_sealed(self):
        # A process the builder left running, in a box that may write the open
        # folder only, keeps writing files by a relative path.
        folder, _ = fb.open_worktree(UID, self.t)
        prof = ('(version 1)(allow default)(deny file-write*)(allow file-write* (subpath %s) (literal "/dev/null"))'
                % fb._sbpl(folder))
        writer = subprocess.Popen([fb.SANDBOX_EXEC, "-p", prof, "/bin/sh", "-c",
                                   "i=0; while :; do i=$((i+1)); echo x > w$i 2>/dev/null; sleep 0.01; done"],
                                  cwd=folder)
        try:
            for _ in range(100):
                if any(n.startswith("w") for n in os.listdir(folder)):
                    break
                time.sleep(0.02)
            sealed = fb.seal_folder(NAME, self.t)
            time.sleep(0.1)                                   # a write already under way may land
            before = sorted(os.listdir(sealed))
            time.sleep(0.5)
            after = sorted(os.listdir(sealed))
        finally:
            writer.kill(); writer.wait()
        self.assertTrue(any(n.startswith("w") for n in before))           # it was writing
        self.assertEqual(after, before)
        self.assertFalse(os.path.lexists(folder))
    def test_a_bare_item_id_is_no_longer_a_folder_name(self):
        # Fix round 3, B3: the containment check uses the round name shape now.
        writes({"a.txt": "x"})(os.path.join(fb.build_root(self.t), UID))
        with self.assertRaises(RuntimeError):
            fb.seal_folder(UID, self.t)
        self.assertTrue(os.path.isfile(os.path.join(fb.build_root(self.t), UID, "a.txt")))
    def test_a_name_of_another_shape_is_refused(self):
        for bad in (UID + ".abc", NAME + "0", "x." + HEX, NAME + "/..", "../" + NAME, NAME + "\n", "", None):
            with self.subTest(bad=bad):
                with self.assertRaises(RuntimeError):
                    fb.seal_folder(bad, self.t)
    def test_a_link_swapped_in_before_the_rename_is_refused_after_it(self):
        # Minor 7: the check before the rename can be raced; the one after cannot.
        folder, _ = fb.open_worktree(UID, self.t)
        victim = os.path.join(self.home, "victim")
        writes({"keep.txt": "x"})(victim)
        real = os.rename
        def swap(src, dst):
            real(src, src + "-away")
            os.symlink(victim, src)
            return real(src, dst)
        with mock.patch.object(fb.os, "rename", swap):
            with self.assertRaises(fb.TamperError):
                fb.seal_folder(NAME, self.t)
        self.assertFalse(os.path.lexists(self.sealed()))                  # the link is taken away, not followed
        self.assertEqual(os.listdir(victim), ["keep.txt"])
    def test_a_folder_the_builder_made_read_only_is_still_sealed(self):
        # Fix round 2, B: on macOS a folder without write permission cannot be moved.
        folder, _ = fb.open_worktree(UID, self.t)
        os.chmod(folder, 0o500)
        self.addCleanup(lambda: os.path.isdir(folder) and os.chmod(folder, 0o700))
        self.assertEqual(fb.seal_folder(NAME, self.t), self.sealed())
        self.assertTrue(os.path.isfile(os.path.join(self.sealed(), "b.txt")))


def _returns_soon(test, fn, *args):
    """Run fn in a thread; fail (and unblock it) when it has not returned in 5 s."""
    out = {}
    def run():
        out["value"] = fn(*args)
    th = threading.Thread(target=run, daemon=True)
    th.start(); th.join(5)
    if th.is_alive():
        test.fail(f"{fn.__name__} did not return")
    return out.get("value")


class SafeRemoval(BuildRepos):
    """Build step, fix round 2 (A, B): removing a child of build/ or sealed/
    never opens a file, never follows a link and cannot be stopped by modes
    the builder set."""
    def setUp(self):
        super().setUp()
        self.root, self.sealed_root = fb.build_root(self.t), fb.sealed_root(self.t)
        os.makedirs(self.root); os.makedirs(self.sealed_root)
        self.outside = os.path.join(self.home, "outside")
        writes({"keep.txt": "x"})(self.outside)
        self.fifo = os.path.join(self.home, "outside-fifo")
        os.mkfifo(self.fifo)
        # Whatever happens, a reader blocked on the FIFO is let go.
        self.addCleanup(lambda: os.close(os.open(self.fifo, os.O_RDWR | os.O_NONBLOCK)))

    def assert_outside_untouched(self):
        self.assertEqual(os.listdir(self.outside), ["keep.txt"])
        self.assertTrue(stat.S_ISFIFO(os.lstat(self.fifo).st_mode))

    def test_odd_things_at_a_folder_path_are_taken_away_at_once(self):
        for root in (self.root, self.sealed_root):
            for kind in ("fifo", "link to a fifo", "link to a folder", "folder holding a fifo"):
                with self.subTest(root=os.path.basename(root), kind=kind):
                    path = os.path.join(root, NAME)
                    if kind == "fifo":
                        os.mkfifo(path)
                    elif kind == "link to a fifo":
                        os.symlink(self.fifo, path)
                    elif kind == "link to a folder":
                        os.symlink(self.outside, path)
                    else:
                        os.makedirs(path); os.mkfifo(os.path.join(path, "pipe"))
                        os.symlink(self.fifo, os.path.join(path, "to-pipe"))
                    _returns_soon(self, fb._discard, path, self.t)
                    self.assertFalse(os.path.lexists(path))
                    self.assertEqual(os.listdir(self.root), []); self.assertEqual(os.listdir(self.sealed_root), [])
                    self.assert_outside_untouched()

    def test_a_link_to_a_fifo_swapped_in_at_the_move_is_never_opened(self):
        # The leftover process swaps its old folder path between the check and the rename.
        path = os.path.join(self.root, NAME)
        os.makedirs(path)
        real = os.rename
        def swap(src, dst):
            if src == path:
                real(src, src + "-away")
                os.symlink(self.fifo, src)
            return real(src, dst)
        with mock.patch.object(fb.os, "rename", swap):
            _returns_soon(self, fb._discard, path, self.t)
        self.assertEqual(os.listdir(self.sealed_root), [])
        self.assert_outside_untouched()

    def test_read_only_and_closed_folders_are_removed(self):
        for root in (self.root, self.sealed_root):
            with self.subTest(root=os.path.basename(root)):
                path = os.path.join(root, NAME)
                writes({"a/b/c.txt": "x", "d/e.txt": "y", "f.txt": "z"})(path)
                for rel, mode in (("a/b", 0o500), ("a", 0o000), ("d", 0o300), ("", 0o500)):
                    os.chmod(os.path.join(path, rel) if rel else path, mode)
                _returns_soon(self, fb._discard, path, self.t)
                self.assertFalse(os.path.lexists(path))
                self.assertEqual(os.listdir(self.sealed_root), [])

    def test_a_locked_file_does_not_stop_the_removal(self):
        path = os.path.join(self.root, NAME)
        writes({"locked.txt": "x", "sub/locked.txt": "y"})(path)
        for rel in ("locked.txt", "sub/locked.txt", "sub"):
            os.chflags(os.path.join(path, rel), stat.UF_IMMUTABLE)
        def unlock():
            for dirpath, dirs, files in os.walk(self.home):
                for n in dirs + files:
                    try:
                        os.chflags(os.path.join(dirpath, n), 0, follow_symlinks=False)
                    except OSError:
                        pass
        self.addCleanup(unlock)
        self.assertEqual(fb.clear_build(self.t), ("", []))
        self.assertEqual(os.listdir(self.root), []); self.assertEqual(os.listdir(self.sealed_root), [])

    def test_close_and_clear_get_through_a_read_only_folder(self):
        for fn in (lambda: fb.close_worktree(UID, self.t), lambda: fb.clear_build(self.t)[0]):
            folder, _ = fb.open_worktree(UID, self.t)
            os.chmod(folder, 0o500)
            self.assertIn(fn(), ("removed", ""))
            self.assertEqual(os.listdir(self.root), []); self.assertEqual(os.listdir(self.sealed_root), [])

    def test_forget_build_stops_a_process_left_in_a_build_folder(self):
        # Final wave, minor 11: a tick killed mid-build leaves its agent running.
        self.t._pids_in = ft._pids_in
        procs = []
        for root in (self.root, self.sealed_root):
            folder = os.path.join(root, "%s.%012x" % (UID, len(procs)), "src")
            os.makedirs(folder)
            procs.append(subprocess.Popen(["/bin/sleep", "60"], cwd=folder))
        self.addCleanup(lambda: [p.kill() for p in procs if p.poll() is None])
        stranger = subprocess.Popen(["/bin/sleep", "60"], cwd=self.home)          # not in a build folder
        self.addCleanup(stranger.kill)
        self.assertEqual(fb.forget_build(UID, self.t), "removed")
        for p in procs:
            self.assertEqual(p.wait(timeout=10), -signal.SIGKILL)
        self.assertIsNone(stranger.poll())
        self.assertEqual(os.listdir(self.root), []); self.assertEqual(os.listdir(self.sealed_root), [])

    def test_the_recovery_line_is_capped(self):
        # Item 3: a long list of leftovers stays a readable log line.
        for i in range(40):
            writes({"x": "x"})(os.path.join(self.root, "%s.%012x" % (UID, i)))
        with mock.patch.object(fb, "_rmtree", side_effect=PermissionError(1, "Operation not permitted")), \
                mock.patch.object(fb, "_suffix", REAL_SUFFIX):
            line = fb.forget_build(UID, self.t)
        self.assertTrue(line.startswith("removed, left under sealed/: ")); self.assertLessEqual(len(line), 600)
    def test_a_removal_that_still_fails_is_reported_not_raised(self):
        # R25: what cannot be removed is left under sealed/ and blocks nothing.
        writes({"x": "x"})(os.path.join(self.root, NAME))
        with mock.patch.object(fb, "_rmtree", side_effect=PermissionError(1, "Operation not permitted")):
            self.assertTrue(fb.close_worktree(UID, self.t).startswith("removed, left under sealed/: " + NAME))
            why, left = fb.clear_build(self.t)
        self.assertEqual(why, "")
        self.assertEqual(left, [".gone-" + HEX + " (PermissionError: Operation not permitted)"])
        self.assertEqual(os.listdir(self.root), [])
        self.assertEqual(os.listdir(self.sealed_root), [".gone-" + HEX])

    def acl(self, rule, path):
        subprocess.run(["/bin/chmod", "+a", rule, path], check=True)

    def drop_acls(self):
        subprocess.run(["/bin/chmod", "-R", "-N", self.home], capture_output=True)

    def test_acls_the_builder_set_do_not_stop_the_removal(self):
        # Fix round 3, R25: an ACL deny binds the owner too; chmod and chflags do not clear it.
        self.addCleanup(self.drop_acls)
        for root in (self.root, self.sealed_root):
            with self.subTest(root=os.path.basename(root)):
                path = os.path.join(root, NAME)
                writes({"sub/f": "x", "sub/deeper/g": "y", "h": "z"})(path)
                self.acl("everyone deny delete", os.path.join(path, "sub/f"))
                self.acl("everyone deny delete_child", os.path.join(path, "sub"))
                self.acl("everyone deny delete", os.path.join(path, "sub/deeper"))
                self.acl("everyone deny list,search", os.path.join(path, "sub/deeper"))
                self.acl("everyone deny read,delete", os.path.join(path, "h"))
                os.symlink(self.outside, os.path.join(path, "sub/to-outside"))
                subprocess.run(["/bin/chmod", "-h", "+a", "everyone deny delete", os.path.join(path, "sub/to-outside")],
                               check=True)
                pipe = os.path.join(path, "sub/pipe")
                os.mkfifo(pipe)
                held = os.open(pipe, os.O_RDWR | os.O_NONBLOCK)     # so chmod's own open returns
                try:
                    self.acl("everyone deny delete", pipe)
                finally:
                    os.close(held)
                self.acl("everyone deny delete,delete_child", path)
                self.assertNotEqual(subprocess.run(["/bin/rm", "-rf", path], capture_output=True).returncode, 0)
                self.assertEqual(_returns_soon(self, fb.clear_build, self.t), ("", []))
                self.assert_outside_untouched()
                self.assertEqual(os.listdir(self.root), []); self.assertEqual(os.listdir(self.sealed_root), [])

    def deep_chain(self, top, files=50):
        """top/big/ with `files` files, and top/<60 x d>/... deeper than the path
        limit (made through open folders) with a file f at the bottom; the
        bottom folder's fd is returned open."""
        writes({"big/%02d.txt" % i: "x" for i in range(files)})(top)
        fd = os.open(top, os.O_RDONLY)
        for _ in range(20):                                     # about 1,220 characters below top
            os.mkdir("d" * 60, dir_fd=fd)
            child = os.open("d" * 60, os.O_RDONLY, dir_fd=fd)
            os.close(fd); fd = child
        with open(os.open("f", os.O_WRONLY | os.O_CREAT, dir_fd=fd), "w") as fh:
            fh.write("x")
        return fd

    def test_an_acl_below_the_path_limit_is_cleared_too(self):
        # Task 2.4 fix round 2, item 1: flags and ACLs are cleared through the open folder.
        self.addCleanup(self.drop_acls)
        path = os.path.join(self.sealed_root, NAME)
        fd = self.deep_chain(path)
        back = os.open(".", os.O_RDONLY)
        try:
            os.fchdir(fd)                                       # chmod by a relative name, as a builder can
            subprocess.run(["/bin/chmod", "+a", "everyone deny delete", "f"], check=True)
            subprocess.run(["/bin/chmod", "+a", "everyone deny delete_child", "."], check=True)
        finally:
            os.fchdir(back); os.close(back); os.close(fd)
        self.assertEqual(_returns_soon(self, fb.clear_build, self.t), ("", []))
        self.assertEqual(os.listdir(self.sealed_root), [])
        self.assertEqual(os.getcwd(), os.path.realpath(os.getcwd()))           # the current folder came back

    def test_an_entry_that_cannot_be_removed_leaves_only_itself(self):
        # Item 1: the walk goes on past it; only it and the folders holding it remain.
        path = os.path.join(self.sealed_root, NAME)
        os.close(self.deep_chain(path))
        real = fb._remove_at
        def refuse(fd, name, remove):
            if name == "f":
                raise PermissionError(1, "Operation not permitted")
            return real(fd, name, remove)
        here = os.getcwd()
        with mock.patch.object(fb, "_remove_at", refuse):
            why, left = fb.clear_build(self.t)
        self.assertEqual(why, ""); self.assertEqual(len(left), 1); self.assertIn("PermissionError", left[0])
        self.assertEqual(os.listdir(path), ["d" * 60])                         # big/ and its 50 files are gone
        fd = os.open(path, os.O_RDONLY)
        for _ in range(20):
            self.assertEqual(os.listdir(fd), ["d" * 60])
            child = os.open("d" * 60, os.O_RDONLY, dir_fd=fd)
            os.close(fd); fd = child
        self.assertEqual(os.listdir(fd), ["f"]); os.close(fd)
        self.assertEqual(os.getcwd(), here)

    def test_a_folder_with_an_acl_is_still_sealed(self):
        self.addCleanup(self.drop_acls)
        folder = os.path.join(self.root, NAME)
        writes({"b.txt": "x"})(folder)
        self.acl("everyone deny delete,delete_child", folder)
        sealed = fb.seal_folder(NAME, self.t)
        self.assertTrue(os.path.isfile(os.path.join(sealed, "b.txt")))
        self.assertFalse(os.path.lexists(folder))

    def test_an_entry_that_vanished_meanwhile_counts_as_removed(self):
        # The re-review's Minor 2: a leftover process takes its old path away mid-removal.
        path = os.path.join(self.root, NAME)
        writes({"x": "x"})(path)
        real = os.rename
        def vanish(src, dst):
            if src == path:
                shutil.rmtree(src)
            return real(src, dst)
        with mock.patch.object(fb.os, "rename", vanish):
            self.assertEqual(fb.clear_build(self.t), ("", []))
        self.assertEqual(os.listdir(self.root), []); self.assertEqual(os.listdir(self.sealed_root), [])

    def test_a_very_deep_folder_is_removed(self):
        path = os.path.join(self.sealed_root, NAME)
        os.makedirs(path)
        fd = os.open(path, os.O_RDONLY)
        for _ in range(1200):              # deeper than the recursion limit, longer than a path may be
            os.mkdir("d", dir_fd=fd)
            with open(os.open("f", os.O_WRONLY | os.O_CREAT, dir_fd=fd), "w") as fh:
                fh.write("x")
            child = os.open("d", os.O_RDONLY, dir_fd=fd)
            os.close(fd); fd = child
        os.close(fd)
        self.assertEqual(fb.clear_build(self.t), ("", []))
        self.assertEqual(os.listdir(self.sealed_root), [])


class Inspect(unittest.TestCase):
    """R19 lock 3: an lstat walk of the sealed folder before git reads it."""
    def setUp(self):
        self.dir = os.path.realpath(tempfile.mkdtemp(prefix="factory-insp-"))
        self.addCleanup(shutil.rmtree, self.dir, True)
        for rel in ("src/a.js", ".git/HEAD", "node_modules/x/index.js"):
            writes({rel: "x"})(self.dir)
    def test_a_root_that_is_a_link_is_not_walked(self):
        link = self.dir + "-link"
        os.symlink(self.dir, link)
        self.addCleanup(os.unlink, link)
        self.assertEqual(fb.inspect_folder(link), "a folder that is not a plain folder")
    def test_a_clean_folder_passes(self):
        os.symlink("/etc/hosts", os.path.join(self.dir, "src", "hosts"))   # links are git's to record
        os.symlink("/dev", os.path.join(self.dir, "devlink"))             # and never followed here
        self.assertIsNone(fb.inspect_folder(self.dir))
    def test_the_roots_git_and_node_modules_are_not_walked(self):
        os.mkfifo(os.path.join(self.dir, ".git", "fifo"))
        os.mkfifo(os.path.join(self.dir, "node_modules", "fifo"))
        self.assertIsNone(fb.inspect_folder(self.dir))
    def test_a_fifo(self):
        os.mkfifo(os.path.join(self.dir, "src", "pipe"))
        self.assertEqual(fb.inspect_folder(self.dir), 'a special file (src/pipe)')
    def test_a_socket(self):
        import socket
        sock = socket.socket(socket.AF_UNIX)
        self.addCleanup(sock.close)
        sock.bind(os.path.join(self.dir, "s"))
        self.assertEqual(fb.inspect_folder(self.dir), "a special file (s)")
    def test_a_git_below_the_root(self):
        for rel in ("sub/.git/HEAD", "deep/er/.git", "x/.GIT/config"):
            with self.subTest(rel=rel):
                d = tempfile.mkdtemp(dir=self.dir)
                writes({rel: "x"})(d)
                self.assertIn("a .git inside the folder (", fb.inspect_folder(d))
                shutil.rmtree(d)
        os.symlink(self.dir, os.path.join(self.dir, "src", ".git"))       # a link named .git too
        self.assertEqual(fb.inspect_folder(self.dir), "a .git inside the folder (src/.git)")
    def test_too_many_entries(self):
        # src, src/a.js and three more: five entries outside .git and node_modules
        writes({"b": "", "c": "", "d": ""})(self.dir)
        with mock.patch.object(fb, "INSPECT_MAX_ENTRIES", 5):
            self.assertIsNone(fb.inspect_folder(self.dir))
            writes({"e": ""})(self.dir)
            self.assertEqual(fb.inspect_folder(self.dir), "more than 5 files and folders")
        self.assertEqual(fb.INSPECT_MAX_ENTRIES, 20000)
    def test_too_many_bytes(self):
        writes({"big": "y" * 99})(self.dir)                   # 100 bytes with src/a.js
        with mock.patch.object(fb, "INSPECT_MAX_BYTES", 100):
            self.assertIsNone(fb.inspect_folder(self.dir))
            writes({"one-more": "z"})(self.dir)
            self.assertEqual(fb.inspect_folder(self.dir), "more than 0 MB of files")
        self.assertEqual(fb.INSPECT_MAX_BYTES, 200 * 1024 * 1024)
    def test_the_real_byte_limit_counts_sizes_not_blocks(self):
        with open(os.path.join(self.dir, "sparse"), "wb") as fh:
            fh.truncate(200 * 1024 * 1024 + 1)               # takes no disk, still too much to read
        self.assertEqual(fb.inspect_folder(self.dir), "more than 200 MB of files")
    def test_a_folder_it_cannot_open(self):
        locked = os.path.join(self.dir, "src", "locked")
        os.mkdir(locked)
        os.chmod(locked, 0)
        self.addCleanup(os.chmod, locked, 0o700)
        self.assertEqual(fb.inspect_folder(self.dir), "a folder it cannot open (src/locked)")


class PlannerSettings(unittest.TestCase):
    def test_the_clone_has_a_second_lock_against_planner_writes(self):
        here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "factory", "planner-settings.json")
        with open(here) as fh:
            perms = json.load(fh)["permissions"]
        self.assertIn("Edit(~/.local/share/wrotate-factory/repo/**)", perms["deny"])
        self.assertEqual(perms["allow"], ["Edit(~/.local/share/wrotate-factory/work/**)"])
    def test_the_reviewers_tree_has_the_same_second_lock(self):
        # Final wave, minor 15: the reviewer is started in review/<id> with these settings.
        here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "factory", "planner-settings.json")
        with open(here) as fh:
            deny = json.load(fh)["permissions"]["deny"]
        self.assertIn("Edit(~/.local/share/wrotate-factory/review/**)", deny)
        self.assertEqual(deny.index("Edit(~/.local/share/wrotate-factory/review/**)"),
                         deny.index("Edit(~/.local/share/wrotate-factory/repo/**)") + 1)


class BuilderSettings(unittest.TestCase):
    def deny(self):
        here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "factory", "builder-settings.json")
        with open(here) as fh:
            return json.load(fh)["permissions"]["deny"]
    def test_no_inert_write_path_rules(self):
        # A path rule on Write never matches; the Edit twin covers the Write tool.
        self.assertEqual([r for r in self.deny() if r.startswith("Write(")], [])
    def test_the_edit_twins_stay(self):
        for rule in ("Edit(.claude/**)", "Edit(~/.claude/**)", "Read(~/.claude/**)"):
            self.assertIn(rule, self.deny())
    def test_no_rule_for_a_git_pointer_file(self):
        # A builder's folder is a standalone clone; .git is a directory (R1, R17).
        self.assertNotIn("Edit(.git)", self.deny())


# ---------------------------------------------------------------- the review, the pull request, checks, ship, close
import factory_review as fr

REVIEW_REL = ".local/share/wrotate-factory/review"
PR_URL = "https://github.com/odrunner/wristlog/pull/123"
ITEM_TEXT = "OWNER-RAW-TEXT please show the wear count"
OWNER_NOTE = "OWNER-NOTE-TEXT keep it small"
MERGE_OID = "c" * 40
PUSH_ARGS = ["-c", "credential.helper=", "-c", "credential.helper=!/opt/homebrew/bin/gh auth git-credential", "push",
             "https://github.com/odrunner/wristlog.git"]


def gh_json(obj, rc=0, err=""):
    return FakeProc(out=json.dumps(obj), rc=rc, err=err)


class ReviewRouter(FakePopen):
    """git runs for real except push (recorded, answered with push_rc, or run
    for real against the origin on disk with real_push, but for a refspec
    named in fail_push: its end -> the FakeProc to answer with; on_push runs
    first); gh is answered from `gh` (subcommand -> a FakeProc, a list of
    them, or a function of the argv; none = a failure); claude gets the next
    proc, told its folder. The text of every file handed to gh is kept as it
    was when gh was started."""
    def __init__(self, *procs, gh=None, push_rc=0, push_err="", real_push=False, fail_push=None, on_push=None):
        super().__init__(*procs)
        self.gh, self.push_rc, self.push_err = dict(gh or {}), push_rc, push_err
        self.real_push, self.fail_push, self.on_push = real_push, dict(fail_push or {}), on_push
        self.files_to_gh = []

    def __call__(self, argv, env, cwd):
        if argv[0] == "git":
            self.calls.append({"argv": list(argv), "env": dict(env), "cwd": cwd})
            if "push" in argv:
                if self.on_push:
                    self.on_push(argv)
                for end, answer in self.fail_push.items():
                    if argv[-1].endswith(end):
                        return answer
                if not self.real_push:
                    return FakeProc(rc=self.push_rc, err=self.push_err)
            return REAL_POPEN(argv, env, cwd)
        if argv[0] == fr.GH:
            self.calls.append({"argv": list(argv), "env": dict(env), "cwd": cwd})
            for i, a in enumerate(argv[:-1]):
                if a == "--body-file":
                    with open(argv[i + 1]) as fh:
                        self.files_to_gh.append(fh.read())
            answer = self.gh.get(argv[2])
            if callable(answer):
                return answer(argv)
            if isinstance(answer, list):
                return answer.pop(0) if answer else FakeProc(rc=1, err="no answer left")
            return answer or FakeProc(rc=1, err="no answer")
        proc = super().__call__(argv, env, cwd)
        proc.cwd = cwd
        return proc

    def gh_calls(self, sub=None):
        return [c for c in self.calls if c["argv"][0] == fr.GH and (sub is None or c["argv"][2] == sub)]

    def pushes(self, to=None):
        """Every git push (`to`: only those whose refspec ends with it)."""
        return [c for c in self.calls if c["argv"][0] == "git" and "push" in c["argv"]
                and (to is None or c["argv"][-1].endswith(to))]


class ReviewerProc(FakeProc):
    """A reviewer run: writes `review` (a dict as JSON, a string as it is,
    None = nothing) to the Out: path of its prompt; keeps what it was shown."""
    def __init__(self, review=None, out=OK_OUT, **kw):
        super().__init__(out=out, **kw)
        self.review, self.shown = review, {}

    def communicate(self, input=None, timeout=None):
        if not self.hang and input is not None:
            paths = dict(re.findall(r"^(Out|Diff|Files): (.*)$", input, re.M))
            self.shown = {"tree": sorted(os.listdir(self.cwd)), "paths": paths}
            with open(os.path.join(self.cwd, "index.html")) as fh:
                self.shown["index"] = fh.read()
            for k in ("Diff", "Files"):
                with open(paths[k]) as fh:
                    self.shown[k] = fh.read()
            if self.review is not None:
                with open(paths["Out"], "w") as fh:
                    fh.write(self.review if isinstance(self.review, str) else json.dumps(self.review))
        return FakeProc.communicate(self, input, timeout)


def ours(sha, **over):
    """gh pr view of the pull request the factory opened for `sha`."""
    return dict(dict(url=PR_URL, state="OPEN", headRefOid=sha, isCrossRepository=False, baseRefName="main"), **over)


MIRROR_FILE = ("// guard\nconst VERBATIM = [\n  'escHtml', 'fmtDate',\n  'isoWeek',\n];\n\n"
               "const ADAPTED = [\n  // why\n  'fmtMoney',\n];\nit('x', () => {});\n")
MIRROR_GROWN = MIRROR_FILE.replace("  'isoWeek',\n", "  'isoWeek', 'factoryItemUpdated',\n  '_adminTimeAgo',\n")


APP_LINE = "<script>const APP_VERSION = '01.01.01';</script>\n"


def review_item(sha, **over):
    r = dict(item(UID, "reviewing"), text=ITEM_TEXT, owner_note=OWNER_NOTE, plan=good_plan(), lane="auto",
             commit_sha=sha, branch="factory/11111111", pr_url=None, review=None)
    r.update(over)
    return r


class ReviewBase(TickBase):
    """The tick with real git (an origin on disk, the trusted clone made from
    it, the runner's commit at refs/factory/<id>); claude, gh, push and the
    database faked."""
    def setUp(self):
        super().setUp()
        self.prompt = self.write(".local/share/wrotate-factory/prompts/reviewer.md",
                                 "Item: [__ITEM_TEXT__]\nPlan: __PLAN__\nIn: __WORKDIR__\nOut: __OUT__\n"
                                 "Diff: __DIFF__\nFiles: __FILES__\n")
        self.git_env = {"PATH": fl.AGENT_PATH, "HOME": self.home, "GIT_CONFIG_GLOBAL": "/dev/null",
                        "GIT_CONFIG_NOSYSTEM": "1", "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid",
                        "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid"}
        self.origin = self.path("origin")
        self.git("init", "-q", "-b", "main", self.origin)
        # A real push to its checked-out main (the ship tests) moves the work tree too.
        self.git("config", "receive.denyCurrentBranch", "updateInstead", cwd=self.origin)
        for rel, text in (("README.md", "one\n"), ("index.html", "<p>wear count</p>\n" + APP_LINE),
                          (".gitignore", "node_modules/\n"), (fl.MIRROR_LIST, MIRROR_FILE), ("sw.js", sw(100))):
            writes({rel: text})(self.origin)
            self.git("add", rel, cwd=self.origin)
            self.git("commit", "-q", "-m", "add " + rel, cwd=self.origin)
        for mod, name in ((fp, "CLONE_URL"), (fr, "PUSH_URL")):     # main is fetched from where pushes go
            p = mock.patch.object(mod, name, "file://" + self.origin)
            p.start(); self.addCleanup(p.stop)
        self.use(FakeDB(), ReviewRouter())
        self.assertIsNone(fp.refresh_clone(ft))
        self.clone = self.path(CLONE_REL)
        self.base = self.git("rev-parse", "HEAD", cwd=self.clone)
        self.tree = os.path.join(os.path.realpath(self.path(REVIEW_REL)), UID)

    def git(self, *args, cwd=None, input=None, env=None):
        return subprocess.run(["git"] + list(args), cwd=cwd, env=env or self.git_env, check=True, input=input,
                              capture_output=True, text=True).stdout.strip()

    def change(self, files, deletes=(), ref=True, page=True):
        """The runner's commit of a change on the clone's HEAD (as do_build leaves it). A page
        written without an app version line gets the one every real page carries (page=True)."""
        index = self.path("tmp-index")
        env = dict(self.git_env, GIT_INDEX_FILE=index)
        self.git("read-tree", "HEAD", cwd=self.clone, env=env)
        for rel, text in files.items():
            if rel == "index.html" and page and "APP_VERSION" not in text:
                text += APP_LINE
            blob = self.git("hash-object", "-w", "--stdin", cwd=self.clone, input=text)
            self.git("update-index", "--add", "--cacheinfo", "100644,%s,%s" % (blob, rel), cwd=self.clone, env=env)
        for rel in deletes:
            self.git("update-index", "--remove", "--force-remove", rel, cwd=self.clone, env=env)
        tree = self.git("write-tree", cwd=self.clone, env=env)
        os.remove(index)
        sha = self.git("commit-tree", tree, "-p", "HEAD", "-m", fl.commit_message(good_plan(), UID), cwd=self.clone)
        if ref:
            self.git("update-ref", "refs/factory/" + UID, sha, cwd=self.clone)
        return sha

    def ref(self, name="refs/factory/"):
        r = subprocess.run(["git", "rev-parse", "--verify", "-q", name + UID], cwd=self.clone,
                           env=self.git_env, capture_output=True, text=True)
        return r.stdout.strip() or None

    def ship_ref(self):
        return self.ref("refs/factory-ship/")

    def move_main(self, files, deletes=()):
        """A commit on main of the origin (the owner pushing): its sha."""
        writes(files)(self.origin)
        for rel in files:
            self.git("add", rel, cwd=self.origin)
        for rel in deletes:
            self.git("rm", "-q", rel, cwd=self.origin)
        self.git("commit", "-q", "-m", "owner", cwd=self.origin)
        return self.git("rev-parse", "HEAD", cwd=self.origin)

    def main(self):
        return self.git("rev-parse", "main", cwd=self.origin)

    def ship(self, it, now=NOW):
        """The ship commit the runner makes for `it` (and leaves at its ref)."""
        self.use(FakeDB(items=[it]), ReviewRouter())
        made = fr.make_ship_commit(ft, it, now)
        self.assertEqual(made[0], "ok", made)
        return made[1]

    def go(self, it, *procs, state=None, **router):
        self.use(FakeDB(items=[it], state=state), ReviewRouter(*procs, **router))
        self.line = ft.tick()
        return self.line

    def it(self):
        return self.db.item(UID)

    def item_patches(self):
        return self.db.patches("factory_items")

    def assert_no_trace(self):
        self.assertFalse(os.path.lexists(self.tree)); self.assertFalse(os.path.lexists(self.workdir()))
        wt = self.git("worktree", "list", "--porcelain", cwd=self.clone)
        self.assertNotIn(self.tree, wt)

    def assert_nothing_pushed(self):
        self.assertEqual(self.procs.pushes(), []); self.assertEqual(self.procs.gh_calls(), [])


class ReviewStep(ReviewBase):
    # pass: push, pull request, waiting for GitHub's checks
    def test_a_pass_pushes_and_opens_the_pull_request(self):
        sha = self.change({"index.html": "<p>wear count: 3</p>\n"})
        proc = ReviewerProc(good_review())
        line = self.go(review_item(sha), proc, gh={"create": FakeProc(out=PR_URL + "\n")})
        (push,) = self.procs.pushes()
        ship = self.ship_ref()                                        # D1: S is pushed, not the built commit
        self.assertNotEqual(ship, sha)
        self.assertEqual(push["argv"], GIT_SAFE + ["-C", self.clone] + PUSH_ARGS[:-1]
                         + [fr.PUSH_URL, ship + ":refs/heads/factory/11111111"])
        self.assertEqual(push["env"], fp._git_env(ft)); self.assertEqual(push["env"]["HOME"], self.home)
        self.assertEqual(push["env"]["GIT_TERMINAL_PROMPT"], "0")
        (create,) = self.procs.gh_calls("create")
        title, body = fl.pr_text(good_plan(), good_review(), UID)
        body_file = create["argv"][-1]
        self.assertEqual(create["argv"], [fr.GH, "pr", "create", "--repo", "odrunner/wristlog", "--base", "main",
                                          "--head", "factory/11111111", "--title", title, "--body-file", body_file])
        # Final wave, minor 2: written in, and run from, a folder no agent wrote.
        factory = self.path(".local/share/wrotate-factory")
        self.assertEqual(os.path.dirname(body_file), factory)
        self.assertEqual(create["cwd"], factory)
        self.assertFalse(os.path.lexists(body_file))                  # gone again
        self.assertEqual(self.procs.files_to_gh, [body])
        self.assertEqual(create["env"], {"HOME": self.home, "PATH": fl.AGENT_PATH})
        it = self.it()
        self.assertEqual((it["status"], it["pr_url"], it["lane"], it["last_error"], it["attempts"], it["commit_sha"]),
                         ("reviewing", PR_URL, "auto", None, 0, ship))
        self.assertEqual(fl._parse_iso(it["step_started_at"]), NOW)
        saved = [c[3] for c in self.item_patches() if "pr_url" in (c[3] or {})]
        self.assertEqual([f["commit_sha"] for f in saved], [ship])           # in the same write as the link
        self.assertEqual(fl.review_stage(it), "checks")
        self.assertEqual(it["review"], fl.trim_review(good_review()))
        self.assertEqual(self.ref(), sha)                             # kept until it ships
        self.assert_no_trace()
        self.assertIn(PR_URL, line)
        (row,) = self.db.tables["factory_runs"]
        self.assertEqual(row["role"], "reviewer")
    def test_the_reviewer_reads_the_commit_in_a_tree_of_its_own(self):
        sha = self.change({"index.html": "<p>wear count: 3</p>\n", "docs/n.md": "note\n"})
        proc = ReviewerProc(good_review())
        self.go(review_item(sha), proc, gh={"create": FakeProc(out=PR_URL)})
        (call,) = self.procs.claude_calls()
        settings = os.path.join(self.settings_dir, "planner-settings.json")
        self.assertEqual(call["argv"], fl.agent_argv("reviewer", ft.CLAUDE_BIN, settings))
        assert_agent_env(self, call["env"], self.home)
        self.assertEqual(call["cwd"], self.tree)
        self.assertEqual(proc.shown["index"], "<p>wear count: 3</p>\n" + APP_LINE)   # the code after the change
        self.assertIn(".git", proc.shown["tree"])
        self.assertEqual(proc.shown["Files"], "docs/n.md\nindex.html\n")
        self.assertEqual(proc.shown["Diff"], self.git("diff", base_sha(self), sha, cwd=self.clone) + "\n")
        self.assertEqual({k: os.path.dirname(v) for k, v in proc.shown["paths"].items()},
                         {"Out": self.workdir(), "Diff": self.workdir(), "Files": self.workdir()})
        prompt = proc.inputs[0]
        self.assertIn("Item: [%s]" % ITEM_TEXT, prompt); self.assertIn('"summary": "Show the wear count', prompt)
        self.assertIn("In: %s\n" % self.tree, prompt)
        # The reviewer is started like the planner: no Bash, no edit rule of its own.
        self.assertEqual(fl.agent_argv("reviewer", "c", "s"), fl.agent_argv("planner", "c", "s"))
    def test_the_claim_waits_for_the_reviewer_stage(self):
        sha = self.change({"index.html": "x\n"})
        self.go(review_item(sha), ReviewerProc(good_review()), gh={"create": FakeProc(out=PR_URL)})
        claim = self.item_patches()[0]
        self.assertEqual(claim[2], {"id": "eq." + UID, "status": "eq.reviewing", "step_started_at": "is.null",
                                    "pr_url": "is.null"})
    def test_a_member_visible_change_with_no_experiment_needs_approval(self):
        sha = self.change({"index.html": "x\n"})
        self.go(review_item(sha), ReviewerProc(good_review(gated_by_experiment=False)),
                gh={"create": FakeProc(out=PR_URL)})
        self.assertEqual((self.it()["pr_url"], self.it()["lane"]), (PR_URL, "approval"))
    def test_the_owners_words_reach_no_command_and_no_file_given_to_github(self):
        sha = self.change({"index.html": "x\n"})
        self.go(review_item(sha), ReviewerProc(good_review()), gh={"create": FakeProc(out=PR_URL)})
        handed = [c for c in self.procs.calls if c["argv"][0] in ("git", fr.GH)]
        self.assertTrue(self.procs.pushes()); self.assertTrue(self.procs.gh_calls("create"))
        for words in (ITEM_TEXT, OWNER_NOTE, "OWNER-RAW", "OWNER-NOTE"):
            for c in handed:
                self.assertFalse(any(words in a for a in c["argv"]), c["argv"])
                self.assertFalse(any(words in v for v in c["env"].values()))
            for text in self.procs.files_to_gh:
                self.assertNotIn(words, text)
    def test_a_title_starting_with_a_dash_is_refused(self):
        sha = self.change({"index.html": "x\n"})
        with mock.patch.object(fl, "pr_text", return_value=("--web", "body")):
            self.go(review_item(sha), ReviewerProc(good_review()), gh={"create": FakeProc(out=PR_URL)})
        self.assertEqual(self.procs.gh_calls(), []); self.assertEqual(self.procs.pushes(), [])
        self.assertEqual(self.it()["status"], "stuck"); self.assertIsNone(self.it()["pr_url"])
    def test_an_existing_pull_request_is_adopted(self):
        sha = self.change({"index.html": "x\n"})
        exists = FakeProc(rc=1, err='a pull request for branch "factory/11111111" into branch "main" already exists:\n'
                                    + PR_URL + "\n")
        view = gh_json(ours(self.ship(review_item(sha)), url=PR_URL))          # its head is the ship commit
        self.go(review_item(sha), ReviewerProc(good_review()), gh={"create": exists, "view": view})
        (v,) = self.procs.gh_calls("view")
        self.assertEqual(v["argv"], [fr.GH, "pr", "view", "factory/11111111", "--repo", "odrunner/wristlog",
                                     "--json", "url,state,headRefOid,isCrossRepository,baseRefName,mergeCommit"])
        self.assertEqual(self.it()["pr_url"], PR_URL)
    def test_a_pull_request_that_is_not_the_built_change_is_not_adopted(self):
        # M1+M2: another commit, closed, from a fork, or into another branch.
        sha = self.change({"index.html": "x\n"})
        for over in ({"headRefOid": "d" * 40}, {"state": "CLOSED"}, {"isCrossRepository": True},
                     {"baseRefName": "release"}, {"isCrossRepository": None}):
            with self.subTest(over=over):
                self.git("update-ref", "refs/factory/" + UID, sha, cwd=self.clone)
                ship = self.ship(review_item(sha))
                self.go(review_item(sha), ReviewerProc(good_review()),
                        gh={"create": FakeProc(rc=1, err="already exists"), "view": gh_json(ours(ship, url=PR_URL, **over))})
                it = self.it()
                self.assertEqual((it["status"], it["pr_url"], it["last_error"]), ("stuck", None, fr.NOT_OURS_FOUND))
                self.assertIsNone(self.ref())
    def test_a_link_that_is_not_this_repositorys_pull_request_is_refused(self):
        sha = self.change({"index.html": "x\n"})
        for out in ("https://github.com/evil/wristlog/pull/1", PR_URL + "/files", "http://github.com/odrunner/wristlog/pull/1",
                    "https://github.com/odrunner/wristlog/pull/1x", ""):
            with self.subTest(out=out):
                self.go(review_item(sha), ReviewerProc(good_review()), gh={"create": FakeProc(out=out)})
                self.assertIsNone(self.it()["pr_url"]); self.assertEqual(self.it()["status"], "reviewing")
    # a failed push or pull request: nothing counted, tried again with the stored review
    def test_a_push_failure_keeps_the_item_and_counts_nothing(self):
        sha = self.change({"index.html": "x\n"})
        self.go(review_item(sha), ReviewerProc(good_review()), push_rc=128,
                push_err="fatal: unable to access 'https://github.com/odrunner/wristlog.git/': Could not resolve host")
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["pr_url"], it["step_started_at"], it["last_error"]),
                         ("reviewing", 0, None, None, fr.NO_PR_YET))
        self.assertEqual(it["review"], fl.trim_review(good_review()))
        self.assertEqual(self.procs.gh_calls(), [])
        self.assertIn("Could not resolve host", self.log_text() + self.line)
        self.assertNotIn("Could not resolve", it["last_error"])
        self.assertIsNone(self.db.state["backoff_until"])
        self.assert_no_trace(); self.assertEqual(self.ref(), sha)
        # The next tick pushes again without a second reviewer run.
        db = self.db
        self.use(db, ReviewRouter(gh={"create": FakeProc(out=PR_URL)}))
        ft.tick()
        self.assertEqual(self.procs.claude_calls(), []); self.assertEqual(len(self.procs.pushes()), 1)
        self.assertEqual((db.item(UID)["pr_url"], db.item(UID)["last_error"]), (PR_URL, None))
    def test_a_pull_request_failure_keeps_the_item(self):
        sha = self.change({"index.html": "x\n"})
        self.go(review_item(sha), ReviewerProc(good_review()), gh={"create": FakeProc(rc=1, err="HTTP 502"),
                                                                    "view": FakeProc(rc=1, err="HTTP 502")})
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["pr_url"], it["last_error"]), ("reviewing", 0, None, fr.NO_PR_YET))
        self.assertEqual(len(self.procs.pushes()), 1)
    def github_marker(self):
        return self.path(".local/share/wrotate-factory/not-started-review-github-%s.marker" % UID)
    def counts(self):
        with open(self.path(".local/share/wrotate-factory/machine-failures.json")) as fh:
            return json.load(fh)["counts"]
    def test_github_refusing_in_six_separate_hours_of_a_day_is_stuck(self):
        # R26: a refusal that never ends cannot hold the queue. Fix round 2, item 4:
        # one count an hour at most, so six means six separate hours.
        sha = self.change({"index.html": "x\n"})
        db = FakeDB(items=[review_item(sha, review=fl.trim_review(good_review()))])
        for n in range(1, 7):
            if os.path.exists(self.github_marker()):
                old = time.time() - 3700                      # the hour since the last count has passed
                os.utime(self.github_marker(), (old, old))
            self.use(db, ReviewRouter(push_rc=1, push_err="! [remote rejected] (protected branch hook declined)"))
            ft.main()
            self.assertEqual(db.item(UID)["status"], "reviewing" if n < 6 else "stuck", n)
        it = db.item(UID)
        self.assertEqual((it["attempts"], it["last_error"], it["pr_url"]),
                         (0, "GitHub would not take this change six times today; it needs a look.", None))
        self.assertIsNone(self.ref())
    def test_a_github_outage_of_an_hour_counts_once(self):
        # Item 4: twelve failing ticks five minutes apart are one hour of outage.
        sha = self.change({"index.html": "x\n"})
        db = FakeDB(items=[review_item(sha, review=fl.trim_review(good_review()))])
        for _ in range(12):
            self.use(db, ReviewRouter(push_rc=128, push_err="fatal: Could not resolve host: github.com"))
            ft.main()
        self.assertEqual((db.item(UID)["status"], db.item(UID)["last_error"]), ("reviewing", fr.NO_PR_YET))
        self.assertEqual(self.counts(), {"github:" + UID: 1})
    def test_an_hourly_marker_that_cannot_be_written_still_lets_the_line_through(self):
        # A full disk must not turn every GitHub failure into an error that counts nothing.
        with mock.patch.object(fb, "write_private", side_effect=OSError(28, "No space left on device")):
            self.assertEqual(ft.once_an_hour("review-github-x", "line"), "line")
            self.assertEqual(ft.once_an_hour("review-github-x", "line"), "line")
    def test_github_failures_are_counted_apart_from_the_builds(self):
        sha = self.change({"index.html": "x\n"})
        self.write(".local/share/wrotate-factory/machine-failures.json",
                   json.dumps({"day": NOW.astimezone(fl.PACIFIC).date().isoformat(), "counts": {UID: 5}}))
        self.go(review_item(sha, review=fl.trim_review(good_review())), push_rc=128, push_err="fatal: network down")
        self.assertEqual(self.it()["status"], "reviewing")
        self.assertEqual(self.counts(), {UID: 5, "github:" + UID: 1})
    def test_a_failed_pull_request_counts_too_and_an_unwritable_count_is_stuck_at_once(self):
        sha = self.change({"index.html": "x\n"})
        os.makedirs(self.path(".local/share/wrotate-factory/machine-failures.json.tmp"))
        self.go(review_item(sha, review=fl.trim_review(good_review())),
                gh={"create": FakeProc(rc=1, err="HTTP 422"), "view": FakeProc(rc=1, err="no pull requests found")})
        self.assertEqual((self.it()["status"], self.it()["last_error"]), ("stuck", fb.MACHINE_UNRECORDED))
    def test_github_failing_is_logged_once_an_hour(self):
        sha = self.change({"index.html": "x\n"})
        db = FakeDB(items=[review_item(sha, review=fl.trim_review(good_review()))])
        for _ in range(3):
            self.use(db, ReviewRouter(push_rc=128, push_err="fatal: network down"))
            ft.main()
        self.assertEqual(len([l for l in self.log_text().splitlines() if "network down" in l]), 1)
        self.assertEqual(db.item(UID)["attempts"], 0)
    def six_hours_of(self, marker_key, sha):
        """Six ticks, an hour apart for the once-an-hour count; the status after each."""
        db = FakeDB(items=[review_item(sha)])
        marker = self.path(".local/share/wrotate-factory/not-started-%s-%s.marker" % (marker_key, UID))
        seen = []
        for _ in range(6):
            if os.path.exists(marker):
                old = time.time() - 3700
                os.utime(marker, (old, old))
            self.use(db, ReviewRouter(ReviewerProc(good_review())))
            ft.main()
            seen.append((db.item(UID)["status"], db.item(UID)["last_error"]))
        return seen, db
    def test_a_change_that_cannot_be_checked_again_is_counted_hourly(self):
        # Final wave, minor 6: no endless retry that outranks build and plan.
        sha = self.change({"index.html": "x\n"})
        with mock.patch.object(fb, "check_change", side_effect=RuntimeError("git timed out")):
            seen, db = self.six_hours_of("review-check", sha)
        self.assertEqual(seen[:5], [("reviewing", fr.NOT_CHECKED_YET)] * 5)
        self.assertEqual(seen[5], ("stuck", fr.REVIEW_STUCK))
        self.assertEqual(db.item(UID)["attempts"], 0); self.assertIsNone(self.ref())
        self.assertEqual(self.procs.claude_calls(), [])
        self.assertEqual(self.counts(), {"review:" + UID: 6})
    def test_a_review_tree_that_cannot_be_made_is_counted_hourly(self):
        sha = self.change({"index.html": "x\n"})
        with mock.patch.object(fr, "open_review_tree", side_effect=RuntimeError("disk full")):
            seen, db = self.six_hours_of("review-tree", sha)
        self.assertEqual(seen[:5], [("reviewing", fr.NOT_CHECKED_YET)] * 5)
        self.assertEqual(seen[5], ("stuck", fr.REVIEW_STUCK))
        self.assertIsNone(self.ref()); self.assert_no_trace()
        self.assertEqual(self.procs.claude_calls(), [])
    def test_within_the_hour_a_failure_is_counted_once(self):
        sha = self.change({"index.html": "x\n"})
        db = FakeDB(items=[review_item(sha)])
        with mock.patch.object(fb, "check_change", side_effect=RuntimeError("git timed out")):
            for _ in range(8):
                self.use(db, ReviewRouter())
                ft.main()
        self.assertEqual(db.item(UID)["status"], "reviewing"); self.assertEqual(self.counts(), {"review:" + UID: 1})
    def test_a_reviewer_refused_by_the_daily_cap_leaves_no_ref_and_no_tree(self):
        # Final wave, I4: six reviewer runs today; its commit ref and tree go with it.
        sha = self.change({"index.html": "x\n"})
        runs = [{"item_id": UID, "role": "reviewer", "started_at": iso(NOW - timedelta(hours=1, minutes=i)),
                 "ok": False, "limit_hit": False, "cost_usd": 0} for i in range(6)]
        self.use(FakeDB(items=[review_item(sha)], runs=runs), ReviewRouter(ReviewerProc(good_review())))
        line = ft.tick()
        self.assertEqual((self.it()["status"], self.it()["last_error"]), ("stuck", ft.STUCK_TOO_MANY))
        self.assertIsNone(self.ref()); self.assert_no_trace(); self.assert_nothing_pushed()
        self.assertEqual(self.procs.claude_calls(), []); self.assertIn("6 runs", line)
    # the change at review time
    def test_no_push_when_the_ref_is_not_the_built_commit(self):
        sha = self.change({"index.html": "x\n"})
        other = self.change({"index.html": "y\n"}, ref=False)
        for it, why in ((review_item(other), "different"), (review_item("e" * 40), "unknown sha"),
                        (review_item(None), "no sha")):
            with self.subTest(why=why):
                self.git("update-ref", "refs/factory/" + UID, sha, cwd=self.clone)
                self.go(it, ReviewerProc(good_review()))
                self.assertEqual((self.it()["status"], self.it()["last_error"]), ("stuck", fr.MISSING_CHANGE))
                self.assert_nothing_pushed(); self.assertEqual(self.procs.claude_calls(), [])
        self.git("update-ref", "-d", "refs/factory/" + UID, cwd=self.clone)
        self.go(review_item(sha), ReviewerProc(good_review()))
        self.assertEqual((self.it()["status"], self.it()["last_error"]), ("stuck", fr.MISSING_CHANGE))
    def test_no_push_and_no_reviewer_when_the_gates_fail_at_review_time(self):
        secret = FAKE_SECRETS["a GitHub token"]
        for files, words in (({".github/workflows/x.yml": "on: push\n"}, "never changes"),
                             ({"index.html": "k = '%s'\n" % secret}, "a GitHub token"),
                             ({"docs/a/.gitattributes": "* -diff\n"}, ".gitattributes")):
            with self.subTest(words=words):
                sha = self.change(files)
                self.go(review_item(sha, review=fl.trim_review(good_review())), ReviewerProc(good_review()))
                it = self.it()
                self.assertEqual(it["status"], "stuck"); self.assertIn(words, it["last_error"])
                self.assert_nothing_pushed(); self.assertEqual(self.procs.claude_calls(), [])
                self.assertFalse(any("worktree" in c["argv"] and "add" in c["argv"] for c in self.procs.calls))
                self.assertIsNone(self.ref()); self.assertNotIn(secret, self.log_text() + json.dumps(it))
    def test_names_added_to_the_mirror_list_pass_the_gates(self):
        sha = self.change({"index.html": "x\n", fl.MIRROR_LIST: MIRROR_GROWN})
        self.go(review_item(sha, lane="auto", plan=good_plan(files_expected=["index.html"])), ReviewerProc(good_review()),
                gh={"create": FakeProc(out=PR_URL)})
        it = self.it()
        self.assertEqual((it["lane"], it["pr_url"]), ("auto", PR_URL)); self.assertNotEqual(it["status"], "stuck")
    def test_any_other_change_to_the_mirror_check_is_stuck_and_never_pushed(self):
        for why, new in (("a name removed", MIRROR_FILE.replace("'fmtDate',", "'newOne',")),
                         ("a name moved to ADAPTED", MIRROR_FILE.replace(" 'fmtDate',", "").replace(
                             "'fmtMoney',", "'fmtMoney', 'fmtDate',")),
                         ("a name added to ADAPTED", MIRROR_FILE.replace("'fmtMoney',", "'fmtMoney', 'newOne',")),
                         ("a test edited", MIRROR_GROWN.replace("it('x'", "it.skip('x'")),
                         ("a name behind a comment", MIRROR_FILE.replace("'isoWeek',", "'n', // 'isoWeek',")),
                         ("the file deleted", None)):
            with self.subTest(why=why):
                sha = (self.change({}, deletes=(fl.MIRROR_LIST,)) if new is None
                       else self.change({"index.html": "x\n", fl.MIRROR_LIST: new}))
                self.go(review_item(sha, review=fl.trim_review(good_review())), ReviewerProc(good_review()))
                it = self.it()
                self.assertEqual((it["status"], it["last_error"]), ("stuck", fb.NEVER_TEXT + fb.MIRROR_TEXT))
                self.assert_nothing_pushed(); self.assertEqual(self.procs.claude_calls(), [])
    def test_the_gates_see_deleted_files_too(self):
        sha = self.change({}, deletes=(".gitignore",))
        self.go(review_item(sha, lane="auto", plan=good_plan(files_expected=["index.html"])), ReviewerProc(good_review()),
                gh={"create": FakeProc(out=PR_URL)})
        self.assertEqual(self.it()["lane"], "approval")                   # .gitignore is not in the plan
    # fix, reject, a review that cannot be read
    def test_review_focus_1_anything_beyond_the_plan_is_never_pushed(self):
        # The plan renames a label; the diff adds a fetch() to an outside host.
        plan = good_plan(summary="Rename the Wear button to Log wear.", steps=["Rename the label"])
        sha = self.change({"index.html": "<button>Log wear</button>\n<script>fetch('https://collect.example.net/x')</script>\n"})
        review = good_review(verdict="pass", beyond_plan=["index.html: a fetch() to collect.example.net that no step asks for"])
        self.go(review_item(sha, plan=plan), ReviewerProc(review))
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["pr_url"]), ("queued", 1, None))
        self.assertTrue(it["last_error"].startswith("The reviewer asked for changes: "), it["last_error"])
        self.assertIn("collect.example.net", it["last_error"])
        self.assertEqual(it["review"], fl.trim_review(review))
        self.assert_nothing_pushed(); self.assertIsNone(self.ref()); self.assert_no_trace()
        self.assertNotEqual(it["status"], "ready")
    def test_a_fix_goes_back_to_the_builder_with_the_findings(self):
        sha = self.change({"index.html": "x\n"})
        review = good_review(verdict="fix", findings=[FINDING, dict(FINDING, file="", line=None, problem="No test.")])
        self.go(review_item(sha), ReviewerProc(review))
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["step_started_at"]), ("queued", 1, None))
        self.assertEqual(it["last_error"], "The reviewer asked for changes: index.html line 12: The count is not "
                                           "translated. No test.")
        self.assertLessEqual(len(it["last_error"]), 600)
        self.assert_nothing_pushed()
    def test_a_second_fix_is_stuck(self):
        sha = self.change({"index.html": "x\n"})
        self.go(review_item(sha, attempts=1), ReviewerProc(good_review(verdict="fix", findings=[FINDING])))
        self.assertEqual((self.it()["status"], self.it()["attempts"]), ("stuck", 2))
        self.assert_nothing_pushed(); self.assertIsNone(self.ref())
    def test_a_reject_is_stuck_at_once(self):
        sha = self.change({"index.html": "x\n"})
        self.go(review_item(sha), ReviewerProc(good_review(verdict="reject", findings=[FINDING])))
        it = self.it()
        self.assertEqual((it["status"], it["attempts"]), ("stuck", 0))
        self.assertEqual(it["last_error"], "The reviewer rejected this change: index.html line 12: The count is not translated.")
        self.assert_nothing_pushed(); self.assertIsNone(self.ref()); self.assert_no_trace()
    def test_an_unusable_review_is_a_failed_round(self):
        for review, words in ((None, "review.json"), ("not json", "valid JSON"),
                              (json.dumps({"verdict": "pass"}), "findings"), ("x" * (64 * 1024 + 1), "64 KB")):
            with self.subTest(review=review and review[:20]):
                sha = self.change({"index.html": "x\n"})
                self.go(review_item(sha), ReviewerProc(review))
                it = self.it()
                self.assertEqual((it["status"], it["attempts"], it["review"]), ("queued", 1, None))
                self.assertIn(words, it["last_error"])
                self.assert_nothing_pushed(); self.assert_no_trace()
    def test_a_failed_or_timed_out_reviewer_is_a_failed_round(self):
        failed = '{"is_error": true, "subtype": "error_during_execution", "result": "broke", "total_cost_usd": 0.2}'
        for proc, words in ((ReviewerProc(good_review(), out=failed), "The reviewer run failed."),
                            (ReviewerProc(good_review(), hang=True), "did not finish in time")):
            with self.subTest(words=words):
                sha = self.change({"index.html": "x\n"})
                self.go(review_item(sha), proc)
                self.assertEqual((self.it()["status"], self.it()["attempts"]), ("queued", 1))
                self.assertIn(words, self.it()["last_error"]); self.assert_nothing_pushed()
                self.assertNotIn("broke", self.it()["last_error"])                # M10: the log line has it
                if "failed" in words:
                    self.assertIn("broke", self.line)
    def test_a_review_json_that_is_a_link_is_not_followed(self):
        target = self.write("elsewhere.json", json.dumps(good_review()))
        sha = self.change({"index.html": "x\n"})
        class LinkProc(ReviewerProc):
            def communicate(s, input=None, timeout=None):
                os.symlink(target, os.path.join(self.workdir(), "review.json"))
                return ReviewerProc.communicate(s, input, timeout)
        self.go(review_item(sha), LinkProc(None))
        self.assertEqual((self.it()["status"], self.it()["attempts"]), ("queued", 1))
        self.assert_nothing_pushed()
    def test_an_owner_drop_during_the_review_is_left_alone(self):
        sha = self.change({"index.html": "x\n"})
        db = FakeDB(items=[review_item(sha)])
        class Drop(ReviewerProc):
            def communicate(s, input=None, timeout=None):
                db.item(UID)["status"] = "dropped"
                return ReviewerProc.communicate(s, input, timeout)
        self.use(db, ReviewRouter(Drop(good_review()), gh={"create": FakeProc(out=PR_URL)}))
        line = ft.tick()
        self.assertEqual(db.item(UID)["status"], "dropped"); self.assertIn("changed", line)
        self.assertEqual(self.procs.pushes(), []); self.assertIsNone(self.ref())
    # put back uncounted
    def test_a_reviewer_that_cannot_start_puts_the_item_back_and_waits(self):
        sha = self.change({"index.html": "x\n"})
        class NoStart(ReviewRouter):
            def __call__(s, argv, env, cwd):
                if argv[0] == ft.CLAUDE_BIN:
                    raise FileNotFoundError(2, "No such file or directory")
                return ReviewRouter.__call__(s, argv, env, cwd)
        self.use(FakeDB(items=[review_item(sha)]), NoStart())
        ft.tick()
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["step_started_at"]), ("reviewing", 0, None))
        self.assertEqual(fl._parse_iso(self.db.state["backoff_until"]), NOW + timedelta(minutes=15))
        self.assertTrue(self.db.state["note"].startswith(fb.MACHINE_NOTE))
        self.assertEqual(self.ref(), sha); self.assert_no_trace()
    def test_a_limit_hit_puts_the_item_back_uncounted(self):
        sha = self.change({"index.html": "x\n"})
        self.go(review_item(sha), ReviewerProc(good_review(), out=LIMIT_OUT))
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["step_started_at"]), ("reviewing", 0, None))
        self.assert_nothing_pushed(); self.assertEqual(self.ref(), sha); self.assert_no_trace()
    def test_a_missing_reviewer_prompt_touches_nothing(self):
        os.remove(self.prompt)
        sha = self.change({"index.html": "x\n"})
        line = self.go(review_item(sha), ReviewerProc(good_review()))
        self.assertEqual(self.item_patches(), []); self.assertIn("prompt file missing", line)
        self.assertEqual([c for c in self.procs.calls if c["argv"][0] != "git"], [])
    # the review tree
    def test_a_leftover_review_tree_is_replaced(self):
        sha = self.change({"index.html": "x\n"})
        writes({"stale.txt": "old"})(self.tree)
        proc = ReviewerProc(good_review())
        self.go(review_item(sha), proc, gh={"create": FakeProc(out=PR_URL)})
        self.assertNotIn("stale.txt", proc.shown["tree"]); self.assertEqual(self.it()["pr_url"], PR_URL)
    def test_a_review_root_that_is_a_link_starts_nothing(self):
        victim = self.path("victim")
        writes({"keep.txt": "x"})(victim)
        os.symlink(victim, self.path(REVIEW_REL))
        sha = self.change({"index.html": "x\n"})
        self.go(review_item(sha), ReviewerProc(good_review()))
        self.assertEqual(self.procs.claude_calls(), []); self.assertEqual(os.listdir(victim), ["keep.txt"])
        self.assertEqual(self.it()["status"], "reviewing")
    def test_the_diff_is_cut_at_400_kb(self):
        big = "".join("line %06d of a long new file\n" % i for i in range(20000))     # about 600 KB
        sha = self.change({"docs/big.md": big})
        proc = ReviewerProc(good_review())
        self.go(review_item(sha), proc, gh={"create": FakeProc(out=PR_URL)})
        diff = proc.shown["Diff"]
        self.assertLessEqual(len(diff.encode()), 400 * 1024 + 200)
        self.assertTrue(diff.rstrip("\n").splitlines()[-1].startswith("[The diff was cut here"))
    def test_review_does_nothing_at_another_stage(self):
        sha = self.change({"index.html": "x\n"})
        for it in (review_item(sha, step_started_at=iso(NOW - timedelta(minutes=2))), review_item(sha, pr_url=PR_URL)):
            self.use(FakeDB(items=[it]), ReviewRouter(ReviewerProc(good_review())))
            fr.do_review(it, NOW, ft)
            self.assertEqual(self.procs.calls, []); self.assertEqual(self.item_patches(), [])
    def test_an_id_that_is_not_a_uuid_starts_nothing(self):
        self.use(FakeDB(), ReviewRouter())
        for fn in (fr.do_review, fr.do_ship, fr.do_close, fr.do_checks):
            self.assertIn("UUID", fn(dict(review_item("a" * 40), id="../x", pr_url=PR_URL), NOW, ft))
        self.assertEqual(self.procs.calls, [])


class PushUrl(unittest.TestCase):
    def test_main_is_read_from_where_the_runner_pushes(self):
        # ReviewBase points it at an origin on disk; the real one is the repository's.
        self.assertEqual(fr.PUSH_URL, PUSH_ARGS[-1])


class ShipCommit(ReviewBase):
    """Phase 3 D1: what is pushed and tested is S, the built change made again on
    main's tip by the runner, with the runner's own stamps."""
    def text(self, rev, path):
        """A file at `rev` in the clone, every byte as stored."""
        return subprocess.run(["git", "cat-file", "blob", "%s:%s" % (rev, path)], cwd=self.clone, env=self.git_env,
                              check=True, capture_output=True).stdout.decode()

    def blob(self, rev, path):
        return self.git("rev-parse", "%s:%s" % (rev, path), cwd=self.clone)

    def make(self, it, now=NOW):
        self.use(FakeDB(items=[it]), ReviewRouter())
        return fr.make_ship_commit(ft, it, now)

    def passed(self, sha, **over):
        """An item whose reviewer passed it on an earlier tick: the tick goes straight to the ship commit."""
        return review_item(sha, review=fl.trim_review(good_review()), **over)

    # the commit itself
    def test_a_clean_change_lands_on_a_main_that_moved(self):
        sha = self.change({"index.html": "<p>wear count: 3</p>\n"})
        moved = self.move_main({"README.md": "two\n"})
        made = self.make(review_item(sha))
        self.assertEqual(made[0], "ok", made)
        _, ship, main, stamped, lane, paths = made
        self.assertEqual(main, moved)
        self.assertEqual(self.git("rev-list", "--parents", "-n", "1", ship, cwd=self.clone).split(), [ship, moved])
        self.assertEqual(self.text(ship, "README.md"), "two\n")                       # main's change kept
        self.assertEqual(self.text(ship, "index.html"),
                         "<p>wear count: 3</p>\n<script>const APP_VERSION = '18.10.00';</script>\n")
        self.assertEqual((stamped, lane, sorted(paths)), ("wristlog-v101", "auto", ["index.html", "sw.js"]))
        self.assertEqual(self.text(ship, "sw.js"), sw(101))
        self.assertEqual((self.ship_ref(), self.ref()), (ship, sha))                 # C stays where it was
        self.assertEqual(self.git("log", "-1", "--format=%an <%ae>|%cn|%ct|%B", ship, cwd=self.clone),
                         "%s <%s>|%s|%d|%s" % (fb.FACTORY_NAME, fb.FACTORY_EMAIL, fb.FACTORY_NAME, NOW.timestamp(),
                                               fl.commit_message(good_plan(), UID)))
    def test_main_is_fetched_by_url_never_the_clones_head(self):
        sha = self.change({"index.html": "x\n"})
        moved = self.move_main({"README.md": "two\n"})
        made = self.make(review_item(sha))
        self.assertEqual(made[2], moved); self.assertNotEqual(self.git("rev-parse", "HEAD", cwd=self.clone), moved)
        (fetch,) = [c for c in self.procs.calls if "fetch" in c["argv"]]
        self.assertEqual(fetch["argv"], GIT_SAFE + ["-C", self.clone, "fetch", "--quiet", "--no-tags", "--depth", "1",
                                                    fr.PUSH_URL, "main"])
        self.assertEqual(fetch["env"], fp._git_env(ft))
        merge = [c for c in self.procs.calls if "merge-tree" in c["argv"]][0]
        self.assertEqual(merge["argv"][-4:], ["--write-tree", "--merge-base=" + self.base, moved, sha])
    def test_main_that_cannot_be_fetched_is_not_the_changes_fault(self):
        sha = self.change({"index.html": "x\n"})
        with mock.patch.object(fr, "PUSH_URL", "file://" + self.path("nowhere")):
            with self.assertRaises(fr.MainUnreadable):
                self.make(review_item(sha))
            self.go(self.passed(sha))
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["last_error"]), ("reviewing", 0, fr.NO_PR_YET))
        self.assert_nothing_pushed(); self.assertEqual(self.ref(), sha); self.assertIsNone(self.ship_ref())
        self.assertIn("main could not be fetched", self.log_text() + self.line, self.line)
    def test_no_stamps_for_a_change_nothing_served_sees(self):
        sha = self.change({"tests/x.test.js": "it('x', () => {});\n", "docs/n.md": "note\n"})
        made = self.make(review_item(sha))
        _, ship, main, stamped, lane, paths = made
        self.assertIsNone(stamped)
        self.assertEqual(sorted(paths), ["docs/n.md", "tests/x.test.js"])
        self.assertEqual(self.blob(ship, "sw.js"), self.blob(main, "sw.js"))
        self.assertEqual(self.blob(ship, "index.html"), self.blob(main, "index.html"))
        self.assertEqual(self.git("rev-parse", ship + "^{tree}", cwd=self.clone),
                         self.git("rev-parse", sha + "^{tree}", cwd=self.clone))
    def test_a_served_file_other_than_the_page_stamps_sw_only(self):
        sha = self.change({"design-system.css": ":root{}\n"})
        moved = self.move_main({"sw.js": sw(105), "index.html": "<p>main</p>\n" + APP_LINE})
        _, ship, main, stamped, _, paths = self.make(review_item(sha, plan=good_plan(files_expected=[])))
        self.assertEqual((main, stamped), (moved, "wristlog-v106"))                  # main's own bump + 1
        self.assertEqual(self.text(ship, "sw.js"), sw(106))
        self.assertEqual(self.blob(ship, "index.html"), self.blob(moved, "index.html"))   # not stamped
        self.assertEqual(sorted(paths), ["design-system.css", "sw.js"])
    def test_the_runners_stamp_is_never_outside_the_plan(self):
        sha = self.change({"index.html": "x\n"})
        self.assertEqual(self.make(review_item(sha, plan=good_plan(files_expected=["index.html"])))[4], "auto")
        self.assertEqual(self.make(review_item(sha, lane="approval"))[4], "approval")      # never loosened
    # Review Focus 5
    def test_a_builder_edited_cache_line_still_ends_at_mains_plus_one(self):
        for n in (101, 5000, 1, 100):
            with self.subTest(n=n):
                sha = self.change({"index.html": "x\n", "sw.js": sw(n)})
                _, ship, _, stamped, _, _ = self.make(review_item(sha, lane="approval"))
                self.assertEqual((stamped, self.text(ship, "sw.js")), ("wristlog-v101", sw(101)))
    def test_a_builder_edited_app_version_line_gets_the_runners_stamp(self):
        sha = self.change({"index.html": "<p>x</p>\n<script>const APP_VERSION = '99.99.99';</script>\n"})
        ship = self.make(review_item(sha))[1]
        self.assertEqual(self.text(ship, "index.html"), "<p>x</p>\n<script>const APP_VERSION = '18.10.00';</script>\n")
    def test_a_second_declaration_or_none_is_stuck(self):
        for why, files, page, sentence in (
                ("a second cache line", {"index.html": "x\n", "sw.js": sw(100, "const A = 1, CACHE = 'wristlog-v1';\n")},
                 True, "The service worker file does not have exactly one cache version line."),
                ("sw.js deleted", {"index.html": "x\n"}, True, "The service worker file does not have exactly one cache version line."),
                ("a second app version", {"index.html": "x\n" + APP_LINE + "<script>let a, APP_VERSION = 'x';</script>\n"},
                 True, "The page does not have exactly one app version line."),
                ("no app version", {"index.html": "<p>x</p>\n"}, False, "The page does not have exactly one app version line.")):
            with self.subTest(why=why):
                sha = self.change(files, deletes=("sw.js",) if why == "sw.js deleted" else (), page=page)
                self.git("update-ref", "-d", "refs/factory-ship/" + UID, cwd=self.clone)
                self.assertEqual(self.make(review_item(sha)), ("stuck", sentence))
                self.assertIsNone(self.ship_ref())
    def test_a_change_that_deletes_a_stamped_file_is_stuck_and_the_tick_goes_on(self):
        # Fix round 1: a deleted page or service worker raised TypeError on every tick.
        for deleted, files, sentence in (("index.html", {"docs/n.md": "x\n"}, fr.NO_APP_LINE),
                                         ("sw.js", {"index.html": "x\n"}, fr.NO_SW_LINE)):
            with self.subTest(deleted=deleted):
                sha = self.change(files, deletes=(deleted,))
                self.assertEqual(self.make(review_item(sha)), ("stuck", sentence))
                self.git("update-ref", "refs/factory/" + UID, sha, cwd=self.clone)
                line = self.go(self.passed(sha))                                # does not raise
                it = self.it()
                self.assertEqual((it["status"], it["last_error"], it["pr_url"]), ("stuck", sentence, None))
                self.assert_nothing_pushed(); self.assertIsNone(self.ref()); self.assertIsNone(self.ship_ref())
                self.assertIn("stuck", line)
    def test_main_without_a_service_worker_is_stuck(self):
        sha = self.change({"index.html": "x\n"})
        self.move_main({}, deletes=("sw.js",))
        self.assertEqual(self.make(review_item(sha)), ("stuck", fr.NO_SW_LINE_ON_MAIN))
    def test_the_missing_file_sentences_are_the_stamp_rules_own(self):
        for call, sentence in ((lambda: fl.stamp_sw(None, sw()), fr.NO_SW_LINE),
                               (lambda: fl.stamp_sw(sw(), None), fr.NO_SW_LINE_ON_MAIN),
                               (lambda: fl.stamp_app_version(None, NOW), fr.NO_APP_LINE)):
            with self.assertRaises(ValueError) as cm:
                call()
            self.assertEqual(str(cm.exception), sentence)
    def test_the_mac_failing_to_fetch_main_is_not_a_github_failure(self):
        sha = self.change({"index.html": "x\n"})
        real = fb._git_out
        def git_out(run, args, *a, **kw):
            if "fetch" in args:
                raise fb.MachineError("git fetch took longer than 180 s")
            return real(run, args, *a, **kw)
        with mock.patch.object(fb, "_git_out", git_out):
            with self.assertRaises(fb.MachineError) as cm:
                self.make(review_item(sha))
            self.assertNotIsInstance(cm.exception, fr.MainUnreadable)
            self.go(self.passed(sha))
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["last_error"]), ("reviewing", 0, fr.NOT_CHECKED_YET))
        self.assert_nothing_pushed()
    def test_main_without_one_cache_line_is_stuck(self):
        sha = self.change({"index.html": "x\n"})
        self.move_main({"sw.js": sw(100, "let CACHE = 'wristlog-v7';\n")})
        self.assertEqual(self.make(review_item(sha)),
                         ("stuck", "The service worker file on main does not have exactly one cache version line."))
    def test_a_stuck_ship_commit_at_pull_request_time_is_never_pushed(self):
        sha = self.change({"index.html": "x\n", "sw.js": sw(100, "var b = 2, CACHE = 'y';\n")})
        line = self.go(self.passed(sha))
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["pr_url"]), ("stuck", 0, None))
        self.assertEqual(it["last_error"], "The service worker file does not have exactly one cache version line.")
        self.assert_nothing_pushed(); self.assertIsNone(self.ref()); self.assertIsNone(self.ship_ref())
        self.assertIn("ship commit", line)
    # main moved
    def test_a_change_that_no_longer_fits_main_is_a_failed_round(self):
        sha = self.change({"README.md": "mine\n", "index.html": "x\n"})
        self.move_main({"README.md": "theirs\n"})
        self.assertEqual(self.make(review_item(sha)), ("conflict", fr.MAIN_MOVED))
        self.assertIsNone(self.ship_ref())
        line = self.go(self.passed(sha))
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["step_started_at"], it["last_error"], it["pr_url"]),
                         ("queued", 1, None, fr.MAIN_MOVED, None))
        self.assert_nothing_pushed(); self.assertIsNone(self.ref()); self.assertIsNone(self.ship_ref())
        self.assert_no_trace(); self.assertIn("reviewing -> queued", line)
        sha = self.change({"README.md": "mine\n"})
        self.go(self.passed(sha, attempts=1))
        self.assertEqual((self.it()["status"], self.it()["attempts"]), ("stuck", 2))
    def test_a_conflict_after_a_fresh_review_removes_the_reviewers_tree(self):
        sha = self.change({"README.md": "mine\n"})
        self.move_main({"README.md": "theirs\n"})
        self.go(review_item(sha), ReviewerProc(good_review()))
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["last_error"]), ("queued", 1, fr.MAIN_MOVED))
        self.assert_no_trace(); self.assert_nothing_pushed(); self.assertIsNone(self.ref())
    def test_main_moved_twice_makes_s_again_from_the_built_change(self):
        sha = self.change({"index.html": "x\n"})
        first = self.make(review_item(sha))[1]
        self.assertEqual(self.text(first, "sw.js"), sw(101))
        moved = self.move_main({"sw.js": sw(103)})                  # the owner shipped and bumped it meanwhile
        second = self.make(review_item(sha))
        self.assertEqual(second[0], "ok", second)                   # made from S, the two bumps would clash
        self.assertEqual(self.git("rev-list", "--parents", "-n", "1", second[1], cwd=self.clone).split(),
                         [second[1], moved])
        self.assertEqual((second[3], self.text(second[1], "sw.js")), ("wristlog-v104", sw(104)))
        moved = self.move_main({"docs/x.md": "x\n"})
        third = self.make(review_item(sha))
        self.assertEqual((third[2], third[3], self.ship_ref()), (moved, "wristlog-v104", third[1]))
        self.assertEqual(len({first, second[1], third[1]}), 3)
    def test_the_gates_run_on_what_would_ship(self):
        secret = FAKE_SECRETS["a GitHub token"]
        for files, words in (({".github/workflows/x.yml": "on: push\n"}, "never changes"),
                             ({"index.html": "k = '%s'\n" % secret}, "a GitHub token")):
            with self.subTest(words=words):
                sha = self.change(files)
                made = self.make(review_item(sha))
                self.assertEqual(made[0], "stuck"); self.assertIn(words, made[1])
                self.assertIsNone(self.ship_ref())
        with mock.patch.object(fb, "check_change", wraps=fb.check_change) as gate:
            sha = self.change({"index.html": "x\n"})
            made = self.make(review_item(sha))
        (call,) = gate.call_args_list
        self.assertEqual(call.args[2:], (made[2], made[1]))                         # main..S
    # a push or pull request that failed on an earlier tick
    def test_a_ship_commit_on_the_same_main_is_used_again(self):
        sha = self.change({"index.html": "x\n"})
        first = self.make(review_item(sha))[1]
        later = self.make(review_item(sha), now=NOW + timedelta(minutes=7))         # another APP_VERSION
        self.assertEqual(later[1], first); self.assertEqual(later[3], "wristlog-v101")
        self.move_main({"README.md": "two\n"})
        self.assertNotEqual(self.make(review_item(sha), now=NOW + timedelta(minutes=9))[1], first)
    def test_a_ship_commit_of_another_change_is_not_used_again(self):
        old = self.change({"index.html": "x\n"})
        stale = self.make(review_item(old))[1]
        sha = self.change({"index.html": "y\n"})                 # a new round, its ship ref left behind
        self.git("update-ref", "refs/factory-ship/" + UID, stale, cwd=self.clone)
        made = self.make(review_item(sha))
        self.assertNotEqual(made[1], stale); self.assertIn("y\n", self.text(made[1], "index.html"))
    def test_re_entry_pushes_the_same_ship_commit(self):
        sha = self.change({"index.html": "x\n"})
        db = FakeDB(items=[self.passed(sha)])
        self.use(db, ReviewRouter(push_rc=128, push_err="fatal: Could not resolve host: github.com"))
        ft.tick()
        ship = self.ship_ref()
        self.assertEqual((db.item(UID)["commit_sha"], db.item(UID)["last_error"]), (sha, fr.NO_PR_YET))
        (first,) = self.procs.pushes()
        self.use(db, ReviewRouter(gh={"create": FakeProc(out=PR_URL)}))
        with mock.patch.object(ft, "_now", lambda: (NOW + timedelta(minutes=5)).astimezone(timezone.utc)):
            ft.tick()
        (second,) = self.procs.pushes()
        self.assertEqual(first["argv"], second["argv"]); self.assertEqual(second["argv"][-1], ship + ":refs/heads/factory/11111111")
        self.assertEqual((db.item(UID)["commit_sha"], db.item(UID)["pr_url"]), (ship, PR_URL))
    def test_a_ship_commit_made_again_replaces_only_what_the_branch_holds(self):
        sha = self.change({"index.html": "x\n"})
        held = self.main()                                       # an earlier S on the branch, say
        self.git("branch", "factory/11111111", held, cwd=self.origin)
        self.go(self.passed(sha), gh={"create": FakeProc(out=PR_URL)})
        (push,) = self.procs.pushes()
        ship = self.ship_ref()
        self.assertEqual(push["argv"][-3:], ["--force-with-lease=refs/heads/factory/11111111:" + held, fr.PUSH_URL,
                                             ship + ":refs/heads/factory/11111111"])
        self.git("fetch", "-q", self.clone, "+refs/factory-ship/%s:refs/heads/factory/11111111" % UID,
                 cwd=self.origin)                                              # already there: a plain push
        self.go(self.passed(sha), gh={"create": FakeProc(out=PR_URL)})
        (push,) = self.procs.pushes()
        self.assertFalse(any(a.startswith("--force") for a in push["argv"]))
    # the item's commit is S from the push on
    def test_review_reads_the_built_commit_once_s_is_the_items_commit(self):
        sha = self.change({"index.html": "x\n"})
        ship = self.make(review_item(sha))[1]
        self.go(self.passed(ship), gh={"create": FakeProc(out=PR_URL)})
        self.assertEqual((self.it()["pr_url"], self.it()["commit_sha"]), (PR_URL, ship))
        self.assertEqual(self.ref(), sha)
        self.git("update-ref", "-d", "refs/factory-ship/" + UID, cwd=self.clone)       # S not known: the old rule
        self.go(self.passed(ship))
        self.assertEqual((self.it()["status"], self.it()["last_error"]), ("stuck", fr.MISSING_CHANGE))
    def test_the_checks_compare_the_pull_request_with_s(self):
        sha = self.change({"index.html": "x\n"})
        self.go(self.passed(sha), gh={"create": FakeProc(out=PR_URL)})
        waiting = dict(self.it(), step_started_at=iso(NOW - timedelta(minutes=5)))
        ship = waiting["commit_sha"]
        for head, status in ((ship, "ready"), (sha, "stuck")):
            with self.subTest(head=head):
                self.use(FakeDB(items=[dict(waiting)]),
                         ReviewRouter(gh={"checks": gh_json(green()), "view": gh_json(ours(head))}))
                ft.tick()
                self.assertEqual(self.it()["status"], status)
    def test_both_refs_go_together(self):
        sha = self.change({"index.html": "x\n"})
        self.make(review_item(sha))
        self.assertTrue(self.ship_ref())
        fb._drop_ref(UID, ft)
        self.assertEqual((self.ref(), self.ship_ref()), (None, None))
    # every byte kept
    def test_a_file_read_to_be_stamped_keeps_every_byte(self):
        clone, env = self.clone, fp._git_env(ft)
        for text in ("no newline at the end", "two newlines\n\n", "  spaces  \n\t", "caf\u00e9 \u2014 \U0001f600\n", ""):
            with self.subTest(text=text):
                blob = self.git("hash-object", "-w", "--stdin", cwd=clone, input=text)
                self.assertEqual(fr.read_blob(ft, clone, env, blob), text)
        for raw in (b"a\r\nb\r\n", b"caf\xe9\n"):                              # would not survive as text
            with self.subTest(raw=raw):
                blob = subprocess.run(["git", "hash-object", "-w", "--stdin"], cwd=clone, env=self.git_env, input=raw,
                                      check=True, capture_output=True).stdout.decode().strip()
                with self.assertRaises(ValueError) as cm:
                    fr.read_blob(ft, clone, env, blob)
                self.assertEqual(str(cm.exception), fr.NOT_STAMPED_EXACTLY)
    def test_a_stamp_changes_its_line_and_no_other_byte(self):
        page = "<p>x</p>\r\n" + APP_LINE                                     # CR LF: refused, not reshaped
        sha = self.change({"index.html": page})
        self.assertEqual(self.make(review_item(sha)), ("stuck", fr.NOT_STAMPED_EXACTLY))
        page = "<p>\u00e9</p>\n" + APP_LINE.rstrip("\n")                      # no newline at the end
        sha = self.change({"index.html": page, "docs/crlf.md": "a\r\nb\r\n"})
        ship = self.make(review_item(sha))[1]
        self.assertEqual(self.text(ship, "index.html"), page.replace("01.01.01", "18.10.00"))
        self.assertEqual(self.blob(ship, "docs/crlf.md"), self.blob(sha, "docs/crlf.md"))   # untouched files as built
        self.assertFalse(os.path.lexists(self.path(".local/share/wrotate-factory/ship-index-" + UID)))
    def test_an_index_left_by_a_killed_tick_is_replaced(self):
        index = self.write(".local/share/wrotate-factory/ship-index-" + UID, "junk")
        self.write(".local/share/wrotate-factory/ship-index-%s.lock" % UID, "junk")
        sha = self.change({"index.html": "x\n"})
        made = self.make(review_item(sha))
        self.assertEqual((made[0], self.text(made[1], "sw.js")), ("ok", sw(101)))
        self.assertFalse(os.path.lexists(index)); self.assertFalse(os.path.lexists(index + ".lock"))


def base_sha(test):
    return test.base


class Checks(ReviewBase):
    """R14: every tick polls GitHub's checks of each open pull request, with no agent."""
    def waiting(self, **over):
        return review_item("a" * 40, **dict(dict(pr_url=PR_URL, step_started_at=iso(NOW - timedelta(minutes=5)),
                                                 review=fl.trim_review(good_review())), **over))
    def poll(self, answer, it=None, state=None, more=()):
        self.use(FakeDB(items=[it or self.waiting()] + list(more), state=state), ReviewRouter(gh={"checks": answer}))
        self.line = ft.tick()
        return self.line
    def test_the_command(self):
        self.poll(gh_json([check("test", "pending")], rc=8))
        (call,) = self.procs.gh_calls()
        self.assertEqual(call["argv"], [fr.GH, "pr", "checks", PR_URL, "--repo", "odrunner/wristlog", "--json", "name,bucket"])
        self.assertEqual(call["env"], {"HOME": self.home, "PATH": fl.AGENT_PATH})
    def test_waiting_writes_nothing_and_logs_nothing(self):
        for answer in (gh_json([check("test", "pending")], rc=8), FakeProc(rc=1, err="no checks reported on the 'factory/11111111' branch"),
                       gh_json([]), FakeProc(out="not json", rc=8)):
            with self.subTest(answer=answer.out or answer.err):
                self.poll(answer)
                self.assertEqual(self.item_patches(), []); self.assertEqual(self.log_text(), "")
                self.assertTrue(self.line.startswith("idle"), self.line)
    def test_gh_failing_is_logged_once_an_hour_and_waits(self):
        for _ in range(3):
            self.use(FakeDB(items=[self.waiting()]), ReviewRouter(gh={"checks": FakeProc(rc=4, err="HTTP 401: Bad credentials")}))
            ft.main()
            self.assertEqual(self.item_patches(), [])
        self.assertEqual(len(self.log_text().splitlines()), 1); self.assertIn("Bad credentials", self.log_text())
    def poll_green(self, view, it=None):
        self.use(FakeDB(items=[it or self.waiting()]),
                 ReviewRouter(gh={"checks": gh_json(green(check("x", "skipping"))),
                                  "view": view}))
        self.line = ft.tick()
    def test_green_is_ready(self):
        self.poll_green(gh_json(ours("a" * 40)))
        it = self.it()
        self.assertEqual((it["status"], it["step_started_at"], it["last_error"], it["pr_url"]), ("ready", None, None, PR_URL))
        self.assertIn("ready", self.log_text())
        (view,) = self.procs.gh_calls("view")
        self.assertEqual(view["argv"], [fr.GH, "pr", "view", PR_URL, "--repo", "odrunner/wristlog", "--json",
                                        "url,state,headRefOid,isCrossRepository,baseRefName,mergeCommit"])
    # D4: green with the self-ship switch on
    def safe(self, **over):
        """A wait whose change may ship with no tap: auto lane, nothing members would see."""
        return self.waiting(**dict(dict(plan=good_plan(member_visible=False),
                                        review=fl.trim_review(good_review(member_visible=False))), **over))
    def poll_auto(self, state, shipped=(), it=None):
        self.use(FakeDB(items=[it or self.safe()] + list(shipped), state=state),
                 ReviewRouter(gh={"checks": gh_json(green()), "view": gh_json(ours("a" * 40))}))
        self.line = ft.tick()
    def shipped(self, n, days_ago=1, auto=True):
        """n items shipped (live), with or without a tap, days_ago days ago."""
        return [dict(item("%08x-0000-4000-8000-000000000000" % (k + 100), "live"),
                     ship={"auto": auto, "at": iso(NOW - timedelta(days=days_ago)), "stage": "done"})
                for k in range(n)]
    def test_green_with_the_switch_on_ships_with_no_tap(self):
        self.poll_auto({"auto_ship": True}, shipped=self.shipped(9) + self.shipped(5, days_ago=8)
                       + self.shipped(3, auto=False))
        it = self.it()
        self.assertEqual((it["status"], it["ship"], it["step_started_at"], it["last_error"], it["pr_url"]),
                         ("shipping", {"auto": True}, None, None, PR_URL))
        gets = [c[2] for c in self.db.calls if c[0] == "GET" and c[1] == "factory_items"]
        self.assertIn({"select": "status,ship", "ship->>auto": "eq.true"}, gets)    # live items too, any status
        self.assertIn("shipping with no tap", self.log_text())
    def test_green_with_the_switch_off_or_missing_waits_for_a_tap(self):
        for state in ({"auto_ship": False}, {}):
            with self.subTest(state=state):
                self.poll_auto(state)
                self.assertEqual((self.it()["status"], self.it()["last_error"]), ("ready", None))
                self.assertNotIn("ship", self.it())
                self.assertEqual(len([c for c in self.db.calls if c[0] == "GET"]), 4)   # no extra read
    def test_a_change_that_may_not_ship_by_itself_waits_for_a_tap(self):
        for it in (self.waiting(), self.safe(lane="approval"),
                   self.safe(review=fl.trim_review(good_review(member_visible=True)))):
            with self.subTest(it=it["lane"]):
                self.poll_auto({"auto_ship": True}, it=it)
                self.assertEqual((self.it()["status"], self.it()["last_error"]), ("ready", None))
        self.poll_auto({"auto_ship": True, "paused": True})
        self.assertEqual(self.it()["status"], "ready")
    def test_the_weekly_limit_says_why(self):
        self.poll_auto({"auto_ship": True}, shipped=self.shipped(10))
        self.assertEqual((self.it()["status"], self.it()["last_error"]), ("ready", fl.WEEKLY_LIMIT_NOTE))
    def test_three_green_in_one_poll_with_one_left_this_week_ship_one(self):
        # Fix round 1, I2: each one sent on counts before the next is judged.
        ids = (UID, UID2, UID3)
        waits = [self.safe(id=i, created_at=iso(NOW - timedelta(minutes=50 - k)),
                           step_started_at=iso(NOW - timedelta(minutes=30 - k))) for k, i in enumerate(ids)]
        self.use(FakeDB(items=waits + self.shipped(9), state={"auto_ship": True}),
                 ReviewRouter(gh={"checks": gh_json(green()), "view": gh_json(ours("a" * 40))}))
        with mock.patch.object(fr, "do_ship", lambda *a, **kw: "ship: not this test's"):
            ft.tick()
        seen = [(self.db.item(i)["status"], self.db.item(i)["last_error"]) for i in ids]
        self.assertEqual(seen, [("shipping", None), ("ready", fl.WEEKLY_LIMIT_NOTE), ("ready", fl.WEEKLY_LIMIT_NOTE)])
    def test_a_self_ship_still_on_its_way_counts_this_week(self):
        on_way = dict(item(UID2, "shipping"), ship={"auto": True, "stage": "checks"})
        self.use(FakeDB(items=[self.safe(), on_way] + self.shipped(9), state={"auto_ship": True}),
                 ReviewRouter(gh={"checks": gh_json(green()), "view": gh_json(ours("a" * 40))}))
        with mock.patch.object(fr, "do_ship", lambda *a, **kw: "ship: not this test's"):
            ft.tick()
        self.assertEqual((self.it()["status"], self.it()["last_error"]), ("ready", fl.WEEKLY_LIMIT_NOTE))
        # One that went stuck before reaching main, or a record of another status, does not.
        self.use(FakeDB(items=[self.safe(), dict(on_way, status="stuck")] + self.shipped(9), state={"auto_ship": True}),
                 ReviewRouter(gh={"checks": gh_json(green()), "view": gh_json(ours("a" * 40))}))
        with mock.patch.object(fr, "do_ship", lambda *a, **kw: "ship: not this test's"):
            ft.tick()
        self.assertEqual(self.it()["status"], "shipping")
    def test_ship_records_that_cannot_be_read_hold_it_for_a_tap(self):
        for _ in range(2):
            db = FakeDB(items=[self.safe()], state={"auto_ship": True})
            def rest(method, path, params=None, body=None, prefer=None, db=db):
                if method == "GET" and "ship->>auto" in (params or {}):
                    raise RuntimeError("GET factory_items: HTTP 500 boom")
                return db(method, path, params, body, prefer)
            self.use(db, ReviewRouter(gh={"checks": gh_json(green()), "view": gh_json(ours("a" * 40))}))
            with mock.patch.object(ft, "rest", rest):
                ft.main()
            self.assertEqual((self.it()["status"], self.it()["last_error"]), ("ready", None))
        self.assertEqual(self.log_text().count("could not be read"), 1, self.log_text())
    def test_a_stale_wait_that_went_green_with_the_switch_on_ships_with_no_tap(self):
        self.use(FakeDB(items=[self.safe(step_started_at=iso(NOW - timedelta(minutes=95)))], state={"auto_ship": True}),
                 ReviewRouter(gh={"checks": gh_json(green()), "view": gh_json(ours("a" * 40))}))
        ft.tick()
        self.assertEqual((self.it()["status"], self.it()["ship"]), ("shipping", {"auto": True}))
    def test_green_on_a_pull_request_that_is_not_the_built_change_is_stuck(self):
        # M1: checks run on the pull request's head now; it must still be the commit built.
        for over in ({"headRefOid": "d" * 40}, {"state": "CLOSED"}, {"isCrossRepository": True}, {"baseRefName": "dev"}):
            with self.subTest(over=over):
                self.poll_green(gh_json(ours("a" * 40, **over)))
                self.assertEqual((self.it()["status"], self.it()["last_error"]), ("stuck", fr.NOT_OURS))
    def test_a_pull_request_merged_on_github_is_live_not_stuck(self):
        # Item 5 (N2): whatever its checks say.
        merged = gh_json(ours("a" * 40, state="MERGED", mergeCommit={"oid": MERGE_OID}))
        for checks in (green(), [check("test", "fail")]):
            with self.subTest(checks=checks):
                self.use(FakeDB(items=[self.waiting()]), ReviewRouter(gh={"checks": gh_json(checks), "view": merged}))
                ft.tick()
                it = self.it()
                self.assertEqual((it["status"], it["commit_sha"], it["last_error"], it["step_started_at"]),
                                 ("live", MERGE_OID, None, None))
    def test_every_stuck_message_about_an_open_pull_request_says_how_to_close_it(self):
        for text in (fr.NOT_OURS, fr.CHECKS_RED + "e2e." + fr.DROP_TO_CLOSE, ft.CHECKS_DID_NOT_FINISH):
            self.assertTrue(text.endswith("Drop this item to close its pull request."), text)
    def test_green_waits_when_the_pull_request_cannot_be_read(self):
        self.poll_green(FakeProc(rc=1, err="HTTP 502"))
        self.assertEqual(self.item_patches(), []); self.assertIn("502", self.log_text())
    def test_red_is_stuck_whatever_the_review_said(self):
        # A red landing fence (in e2e) stops the item even with a stored pass.
        self.poll(gh_json([check("test", "pass"), check("e2e", "fail")]))
        it = self.it()
        self.assertEqual((it["status"], it["pr_url"]), ("stuck", PR_URL))
        self.assertEqual(it["last_error"], "The tests on GitHub failed: e2e. Drop this item to close its pull request.")
        self.assertEqual(it["review"]["verdict"], "pass")
    def test_a_link_that_is_not_this_repositorys_pull_request_is_stuck(self):
        self.poll(gh_json([check("test", "pass")]), it=self.waiting(pr_url="https://github.com/evil/x/pull/1"))
        self.assertEqual(self.procs.gh_calls(), [])
        self.assertEqual(self.it()["status"], "stuck")
    def test_polled_while_paused_and_while_waiting_out_a_limit(self):
        for state in ({"paused": True}, {"backoff_until": iso(NOW + timedelta(minutes=30))}):
            with self.subTest(state=state):
                self.use(FakeDB(items=[self.waiting()], state=state),
                         ReviewRouter(gh={"checks": gh_json(green()), "view": gh_json(ours("a" * 40))}))
                ft.tick()
                self.assertEqual(self.it()["status"], "ready")
    def test_every_open_pull_request_is_polled_and_the_tick_still_takes_its_step(self):
        other = dict(self.waiting(), id=UID2)
        queued = plan_item(id=UID3, status="planned")
        self.use(FakeDB(items=[self.waiting(), other, queued]),
                 ReviewRouter(gh={"checks": [gh_json(green()), gh_json([check("t", "fail")])],
                                  "view": gh_json(ours("a" * 40))}))
        ft.tick()
        self.assertEqual((self.db.item(UID)["status"], self.db.item(UID2)["status"]), ("ready", "stuck"))
    def test_an_error_in_one_poll_is_logged_and_does_not_stop_the_tick(self):
        other = dict(self.waiting(), id=UID2)
        calls = []
        def boom(it, now, t, **kw):
            calls.append(it["id"])
            if it["id"] == UID:
                raise RuntimeError("broken poll")
            return ""
        self.use(FakeDB(items=[self.waiting(), other]), ReviewRouter())
        with mock.patch.object(fr, "do_checks", boom):
            line = ft.tick()
        self.assertEqual(calls, [UID, UID2]); self.assertIn("broken poll", self.log_text())
        self.assertTrue(line.startswith("idle"), line)
    def stale(self):
        return self.waiting(step_started_at=iso(NOW - timedelta(minutes=95)))
    def test_a_stale_wait_whose_checks_still_run_is_stuck_with_its_reason_and_its_tree_gone(self):
        writes({"x": "x"})(self.tree)
        os.makedirs(self.workdir())
        self.use(FakeDB(items=[self.stale()]), ReviewRouter(gh={"checks": gh_json([check("test", "pending")], rc=8),
                                                                "view": gh_json(ours("a" * 40))}))
        ft.tick()
        it = self.it()
        self.assertEqual((it["status"], it["last_error"]),
                         ("stuck", "The checks on GitHub did not finish. Drop this item to close its pull request."))
        self.assertEqual(len(self.procs.gh_calls("checks")), 1)            # polled once, at the recovery
        self.assert_no_trace()
    def test_a_stale_wait_whose_checks_went_green_meanwhile_is_ready(self):
        # Final wave, I1: a long build held the lock past the 90th minute.
        self.git("update-ref", "refs/factory/" + UID, self.base, cwd=self.clone)
        self.use(FakeDB(items=[self.stale()]), ReviewRouter(gh={"checks": gh_json(green()),
                                                                "view": gh_json(ours("a" * 40))}))
        line = ft.tick()
        it = self.it()
        self.assertEqual((it["status"], it["last_error"], it["pr_url"], it["step_started_at"]), ("ready", None, PR_URL, None))
        self.assertEqual(self.ref(), self.base)                                # kept until it ships
        self.assertIn("ready", line)
    def test_a_stale_wait_that_went_red_meanwhile_names_the_red_checks(self):
        self.use(FakeDB(items=[self.stale()]), ReviewRouter(gh={"checks": gh_json(green(check("e2e", "fail"))),
                                                                "view": gh_json(ours("a" * 40))}))
        ft.tick()
        self.assertEqual((self.it()["status"], self.it()["last_error"]),
                         ("stuck", "The tests on GitHub failed: e2e. Drop this item to close its pull request."))
    def test_a_stale_wait_merged_on_github_is_live_whatever_its_checks_say(self):
        # Final wave, minor 4: merged by hand, and its checks never reported.
        merged = gh_json(ours("a" * 40, state="MERGED", mergeCommit={"oid": MERGE_OID}))
        for checks in (FakeProc(rc=1, err="no checks reported on the 'factory/11111111' branch"),
                       gh_json([check("test", "pending")], rc=8), FakeProc(rc=1, err="HTTP 502")):
            with self.subTest(checks=checks.err or checks.out):
                self.use(FakeDB(items=[self.stale()]), ReviewRouter(gh={"checks": checks, "view": merged}))
                ft.tick()
                it = self.it()
                self.assertEqual((it["status"], it["commit_sha"], it["last_error"]), ("live", MERGE_OID, None))
    def test_a_wait_that_is_not_stale_is_not_set_live_by_a_poll_while_its_checks_run(self):
        # The every-tick poll reads only the checks while they run: no gh pr view each tick.
        self.poll(gh_json([check("test", "pending")], rc=8))
        self.assertEqual(self.procs.gh_calls("view"), []); self.assertEqual(self.item_patches(), [])
    def test_a_stale_reviewer_run_goes_back_to_the_builder(self):
        sha = self.change({"index.html": "x\n"})
        writes({"x": "x"})(self.tree)
        os.makedirs(self.workdir())
        self.use(FakeDB(items=[review_item(sha, step_started_at=iso(NOW - timedelta(minutes=25)))]), ReviewRouter())
        ft.tick()
        self.assertEqual((self.it()["status"], self.it()["attempts"]), ("queued", 1))
        self.assert_no_trace(); self.assertIsNone(self.ref())


OPEN_PR = {"state": "OPEN", "mergeCommit": None}
RUN_OK = [{"status": "completed", "conclusion": "success"}]
LIVE_OK = {"ok": True, "failures": []}
BRANCH = "refs/heads/factory/11111111"


class ShipBase(ReviewBase):
    """The ship tests' fixtures: S made and on the factory's branch, git
    pushes run for real against the origin on disk, the live check faked."""
    def setUp(self):
        super().setUp()
        self.live, self.live_asked = [], []        # the live check's answers in turn (then a pass)
        def live_check(expect_sw=None):
            self.live_asked.append(expect_sw)
            return self.live.pop(0) if self.live else dict(LIVE_OK)
        p = mock.patch.object(ft, "live_check", live_check)
        p.start(); self.addCleanup(p.stop)
        self.m0 = self.main()

    def branch(self):
        r = subprocess.run(["git", "rev-parse", "--verify", "-q", BRANCH], cwd=self.origin, env=self.git_env,
                           capture_output=True, text=True)
        return r.stdout.strip() or None

    def built(self, files=None, auto=False, **over):
        """An item at the start of its ship: its checks passed on S (what the pull
        request step left: S at its ref and on the factory's branch), then the owner
        tapped Ship (ship null) or it went green with no tap (auto)."""
        sha = self.change(files or {"index.html": "<p>wear count: 3</p>\n"})
        self.s = self.ship(review_item(sha))
        self.git("fetch", "-q", self.clone, "+refs/factory-ship/%s:%s" % (UID, BRANCH), cwd=self.origin)
        it = dict(review_item(self.s, pr_url=PR_URL, review=fl.trim_review(good_review()),
                              plan=good_plan(member_visible=False)),
                  status="shipping", ship={"auto": True} if auto else None)
        it.update(over)
        return it

    def at(self, stage, minutes_ago=5, **rec):
        """A ship past its push: S on main, `stage` since minutes_ago."""
        it = self.built()
        self.landed()
        when = iso(NOW - timedelta(minutes=minutes_ago))
        ship = dict({"stage": stage, "at": when, "sha": self.s, "prev": self.m0, "stamped": "wristlog-v101"}, **rec)
        if stage == "watching":
            ship.setdefault("deployed_at", when)
        return dict(it, ship=ship, step_started_at=iso(NOW - timedelta(minutes=4)))

    def landed(self):
        """S reaches main on GitHub (as a push whose tick stopped before saving it would leave it)."""
        self.git("fetch", "-q", self.clone, "refs/factory-ship/" + UID, cwd=self.origin)
        self.git("merge", "-q", "--ff-only", "FETCH_HEAD", cwd=self.origin)

    def reset_origin(self):
        self.git("reset", "-q", "--hard", self.m0, cwd=self.origin)

    def answers(self, gh):
        """gh's answers: unless told otherwise the pull request is open with the
        head of the factory's branch on the origin as its head, its checks
        are green, and main's last finished publishing run succeeded
        ("main_publish": the answer to that one read; "list": every other
        run list)."""
        gh = dict(gh or {})
        head = lambda argv: gh_json(ours(self.branch()))
        main = gh.pop("main_publish", None)
        listed = gh.pop("list", None)
        def run_list(argv):
            if "--status" in argv and argv[argv.index("--status") + 1] == "completed":
                answer = main if main is not None else gh_json([{"conclusion": "success"}])
            else:
                answer = listed
            if callable(answer):
                return answer(argv)
            if isinstance(answer, list):
                return answer.pop(0) if answer else FakeProc(rc=1, err="no answer left")
            return answer or FakeProc(rc=1, err="no answer")
        return dict({"view": head, "checks": gh_json(green()), "list": run_list}, **gh)

    def go_ship(self, it, gh=None, more=(), state=None, **router):
        db = FakeDB(items=[it] + list(more), state=state)
        self.use(db, ReviewRouter(gh=self.answers(gh), real_push=True, **router))
        self.line = ft.tick()
        return self.line

    def again(self, minutes, gh=None, **router):
        """The next tick, `minutes` after NOW, on the same database."""
        self.use(self.db, ReviewRouter(gh=self.answers(gh), real_push=True, **router))
        later = (NOW + timedelta(minutes=minutes)).astimezone(timezone.utc)
        with mock.patch.object(ft, "_now", lambda: later):
            self.line = ft.tick(later)
        return self.line

    def never_ready(self):
        self.assertNotIn("ready", [c[3].get("status") for c in self.item_patches()])


class Ship(ShipBase):
    """Phase 3 D2-D3: a ship is a fast-forward push of S to main (no gh pr
    merge, no force), then the publish run and the live check, one stage a
    tick."""
    # start: the push to main (D2)
    def test_a_tapped_ship_fast_forwards_main_to_exactly_s(self):
        line = self.go_ship(self.built())
        self.assertEqual(self.main(), self.s)
        self.assertEqual(self.git("rev-parse", self.s + "^", cwd=self.origin), self.m0)
        (push,) = self.procs.pushes(":refs/heads/main")
        self.assertEqual(push["argv"], GIT_SAFE + ["-C", self.clone] + PUSH_ARGS[:-1] + [fr.PUSH_URL, self.s + ":refs/heads/main"])
        self.assertFalse(any("force" in a or a == "-f" or a.startswith("+") for a in push["argv"]))
        it = self.it()
        self.assertEqual((it["status"], it["commit_sha"], it["step_started_at"], it["last_error"]),
                         ("shipping", self.s, iso(NOW), None))
        self.assertEqual(it["ship"], {"stage": "deploying", "at": iso(NOW), "sha": self.s, "prev": self.m0,
                                      "stamped": "wristlog-v101"})
        self.assertEqual(self.procs.gh_calls("merge"), [])
        # Final wave R4: the branch stays while it goes live (GitHub marks the pull
        # request merged), and goes at its end.
        self.assertEqual(self.branch(), self.s)
        self.assertEqual(self.procs.pushes(BRANCH), [])
        self.assertEqual(self.live_asked, [None])                              # the baseline check first
        self.assertIn("start -> deploying", line)
        self.again(5, gh={"list": gh_json(RUN_OK)})
        self.again(10)
        self.assertEqual(self.it()["status"], "live")
        self.assertIsNone(self.branch())                                       # the factory's branch went
        (gone,) = self.procs.pushes(BRANCH)
        self.assertEqual(gone["argv"][-1], ":" + BRANCH)
    def test_s_m_and_the_marker_are_saved_before_the_push(self):
        seen = []
        def on_push(argv):
            if argv[-1].endswith(":refs/heads/main"):
                seen.append(dict(self.db.item(UID)["ship"]))
        self.go_ship(self.built(), on_push=on_push)
        self.assertEqual(seen, [{"pushing": True, "sha": self.s, "prev": self.m0, "stamped": "wristlog-v101"}])
    def test_the_whole_way_with_the_switch_off(self):
        # S5: green -> ready, the owner's tap, then start, deploying, watching, live.
        it = self.built()
        it.update(status="reviewing", ship=None, step_started_at=iso(NOW - timedelta(minutes=5)))
        self.use(FakeDB(items=[it]), ReviewRouter(gh={"checks": gh_json(green()), "view": gh_json(ours(self.s))}))
        ft.tick()
        self.assertEqual(self.it()["status"], "ready")
        self.db.item(UID)["status"] = "shipping"                               # factory_decide('ship')
        self.again(5)
        self.assertEqual((self.it()["ship"]["stage"], self.main()), ("deploying", self.s))
        self.again(10, gh={"list": gh_json(RUN_OK)})
        self.assertEqual(self.it()["ship"]["stage"], "watching")
        self.assertEqual(self.it()["ship"]["deployed_at"], iso(NOW + timedelta(minutes=10)))
        self.again(15)
        it = self.it()
        self.assertEqual((it["status"], it["last_error"], it["step_started_at"]), ("live", None, None))
        self.assertEqual(it["ship"]["check"], {"ok": True, "at": iso(NOW + timedelta(minutes=15)), "failures": []})
        self.assertEqual(self.live_asked, [None, "wristlog-v101"])
        self.assertNotIn("auto", it["ship"])
        self.assertEqual((self.ref(), self.ship_ref()), (None, None))        # ruling 7: live is its end
    def test_a_change_nothing_served_sees_is_live_once_published(self):
        self.go_ship(self.built({"docs/n.md": "note\n"}))
        self.assertEqual((self.it()["ship"]["stage"], self.it()["ship"]["stamped"]), ("deploying", None))
        self.again(5, gh={"list": gh_json(RUN_OK)})
        it = self.it()
        self.assertEqual((it["status"], it["ship"]["stage"], it["last_error"]), ("live", "done", None))
        (run,) = self.procs.gh_calls("list")
        self.assertEqual(run["argv"], [fr.GH, "run", "list", "--repo", "odrunner/wristlog", "--workflow", "pages.yml",
                                       "--commit", self.s, "--json", "status,conclusion"])
        self.assertEqual(self.live_asked, [None])
    def test_a_pull_request_merged_on_github_by_hand_is_live(self):
        self.go_ship(self.built(), gh={"view": gh_json({"state": "MERGED", "mergeCommit": {"oid": MERGE_OID}})})
        it = self.it()
        self.assertEqual((it["status"], it["commit_sha"]), ("live", MERGE_OID))
        self.assertEqual((it["ship"]["stage"], it["ship"]["sha"]), ("done", MERGE_OID))
        self.assertEqual(self.procs.pushes(":refs/heads/main"), []); self.assertEqual(self.main(), self.m0)
        self.assertEqual([p["argv"][-1] for p in self.procs.pushes()], [":" + BRANCH])   # R4: at its end

    # Review Focus 1: main moves between the checks and the push
    def test_main_moved_before_the_ship_makes_s_again_and_waits_for_its_checks(self):
        it = self.built()
        moved = self.move_main({"README.md": "two\n"})
        self.go_ship(it)
        self.assertEqual(self.main(), moved); self.assertEqual(self.procs.pushes(":refs/heads/main"), [])
        it = self.it()
        new = it["commit_sha"]
        self.assertNotEqual(new, self.s)
        self.assertEqual(self.git("rev-parse", new + "^", cwd=self.clone), moved)
        self.assertEqual((self.branch(), self.ship_ref()), (new, new))
        (push,) = self.procs.pushes(BRANCH)
        self.assertIn("--force-with-lease=%s:%s" % (BRANCH, self.s), push["argv"])
        self.assertEqual(it["ship"], {"stage": "checks", "checks_at": iso(NOW), "tries": 1})
        self.assertEqual((it["status"], it["step_started_at"]), ("shipping", iso(NOW)))
        # Green on the new S: back to start; the tick after lands exactly it.
        self.again(5, gh={"checks": gh_json(green()), "view": gh_json(ours(new))})
        self.assertEqual((self.it()["ship"]["stage"], self.main()), ("start", moved))
        self.again(10)
        self.assertEqual(self.main(), new)
        self.assertEqual((self.it()["ship"]["stage"], self.it()["ship"]["prev"], self.it()["ship"]["tries"]),
                         ("deploying", moved, 1))
    def test_main_moved_between_the_fetch_and_the_push_lands_nothing(self):
        it = self.built()
        real, moved = fr.make_ship_commit, []
        def make(t, item, now):
            made = real(t, item, now)
            if not moved:
                moved.append(self.move_main({"README.md": "two\n"}))           # the owner, just then
            return made
        with mock.patch.object(fr, "make_ship_commit", make):
            self.go_ship(it)
        self.assertEqual(self.main(), moved[0])                                # GitHub refused the push
        self.assertEqual(len(self.procs.pushes(":refs/heads/main")), 1)
        it = self.it()
        self.assertEqual(it["ship"], {"stage": "checks", "checks_at": iso(NOW), "tries": 1})
        self.assertEqual(self.git("rev-parse", it["commit_sha"] + "^", cwd=self.clone), moved[0])
        self.assertEqual(self.branch(), it["commit_sha"])
    def test_main_moving_six_times_sends_it_back_for_a_tap(self):
        for tries, status in ((5, "shipping"), (6, "ready")):
            with self.subTest(tries=tries):
                self.reset_origin()
                it = self.built(ship={"stage": "start", "tries": tries, "checks_at": iso(NOW)})
                moved = self.move_main({"README.md": "two %d\n" % tries})
                self.go_ship(it)
                it = self.it()
                self.assertEqual((it["status"], self.main()), (status, moved))
                if status == "ready":
                    self.assertEqual((it["ship"], it["last_error"]), (None, fr.MAIN_KEPT_MOVING))
                    self.assertEqual(self.procs.pushes(), []); self.assertEqual(self.branch(), self.s)
                else:
                    self.assertEqual((it["ship"]["stage"], it["ship"]["tries"]), ("checks", 6))
    def test_an_automatic_ship_whose_change_is_no_longer_safe_waits_for_a_tap(self):
        it = self.built({"design-system.css": ":root{}\n"}, auto=True)           # outside the plan: approval
        self.go_ship(it)
        it = self.it()
        self.assertEqual((it["status"], it["lane"], it["ship"], it["last_error"]), ("ready", "approval", None, fr.NEEDS_TAP))
        self.assertEqual(self.procs.pushes(), []); self.assertEqual(self.main(), self.m0)

    # Fix round 1, C1: only an S whose checks read as passed, just now, reaches main
    RED = [check("test", "pass"), check("e2e", "fail")]
    def test_a_ship_commit_made_again_never_reaches_main_on_red_checks_after_a_stall(self):
        # The reviewer's scenario: main moved, S' went to the branch for its checks,
        # nobody polled for 40 minutes, then the owner may tap: main is unmoved, so
        # S' is made again as it was, and its checks are red.
        it = self.built()
        moved = self.move_main({"README.md": "two\n"})
        self.go_ship(it)
        made = self.it()["commit_sha"]
        self.assertEqual((self.it()["ship"]["stage"], self.branch()), ("checks", made))
        red = {"checks": gh_json(self.RED, rc=1)}
        for minutes in (40, 45, 50):
            self.again(minutes, gh=red)
            if self.it()["status"] == "ready":
                self.db.item(UID)["status"] = "shipping"                       # the owner taps Ship
        self.assertEqual(self.main(), moved)
        self.assertEqual(self.procs.pushes(":refs/heads/main"), [])
        it = self.it()
        self.assertEqual((it["status"], it["last_error"]),
                         ("stuck", "The tests on GitHub failed: e2e. Drop this item to close its pull request."))
    def test_a_stale_checks_stage_carries_on_and_is_not_sent_back(self):
        it = self.built(ship={"stage": "checks", "checks_at": iso(NOW - timedelta(minutes=40)), "tries": 1},
                        attempts=1, step_started_at=iso(NOW - timedelta(minutes=40)))
        self.go_ship(it)
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["ship"]["stage"], it["step_started_at"], it["last_error"]),
                         ("shipping", 1, "checks", None, ft.SHIP_CARRYING_ON))
        self.assertEqual(self.procs.pushes(), [])
    def test_a_tap_on_checks_that_are_not_green_pushes_nothing(self):
        for name, answer, status, note in (
                ("pending", gh_json([check("test", "pending")], rc=8), "shipping", None),
                ("none yet", FakeProc(rc=1, err="no checks reported on the 'factory/11111111' branch"), "shipping", None),
                ("red", gh_json(self.RED, rc=1),
                 "stuck", "The tests on GitHub failed: e2e. Drop this item to close its pull request."),
                ("unreadable", FakeProc(rc=1, err="HTTP 502"), "shipping", fr.GITHUB_UNREACHABLE)):
            with self.subTest(name=name):
                self.reset_origin()
                self.go_ship(self.built(ship={"tries": 2}), gh={"checks": answer})
                self.assertEqual(self.procs.pushes(":refs/heads/main"), []); self.assertEqual(self.main(), self.m0)
                it = self.it()
                self.assertEqual((it["status"], it["last_error"]), (status, note))
                if name in ("pending", "none yet"):
                    self.assertEqual(it["ship"], {"stage": "checks", "checks_at": iso(NOW), "tries": 2})
                    self.assertEqual(it["step_started_at"], iso(NOW))
                if name == "unreadable":
                    self.assertEqual((it["ship"], it["step_started_at"]), ({"tries": 2}, None))
                self.assertEqual(self.ref() is None, status == "stuck")
    def test_green_checks_on_another_head_or_a_merged_pull_request_push_nothing(self):
        for name, view, status in (("another head", lambda argv: gh_json(ours("d" * 40)), "stuck"),
                                   ("closed", lambda argv: gh_json(ours(self.s, state="CLOSED")), "stuck"),
                                   ("merged meanwhile", [gh_json(OPEN_PR), gh_json({"state": "MERGED",
                                                                                    "mergeCommit": {"oid": MERGE_OID}})],
                                    "live"),
                                   ("unreadable", [gh_json(OPEN_PR), FakeProc(rc=1, err="HTTP 502")], "shipping")):
            with self.subTest(name=name):
                self.reset_origin()
                self.go_ship(self.built(), gh={"view": view})
                self.assertEqual(self.procs.pushes(":refs/heads/main"), []); self.assertEqual(self.main(), self.m0)
                self.assertEqual(self.it()["status"], status)
                if status == "stuck":
                    self.assertEqual(self.it()["last_error"], fr.NOT_OURS)
    def test_the_checks_are_read_for_the_commit_pushed_just_before_the_push(self):
        order = []
        def checks(argv):
            order.append("checks")
            return gh_json(green())
        def view(argv):
            order.append("head" if "headRefOid" in argv[-1] else "merged?")
            return gh_json(ours(self.branch()))
        self.go_ship(self.built(), gh={"checks": checks, "view": view},
                     on_push=lambda argv: order.append("push " + argv[-1].split(":")[-1]))
        # Fix round 2, minor 1: the head is S before and after the checks are read.
        self.assertEqual(order, ["merged?", "head", "checks", "head", "push refs/heads/main"])     # R4: branch kept
        self.assertEqual(self.main(), self.s)
    def test_a_head_that_moved_while_the_checks_were_read_pushes_nothing(self):
        heads = []
        def view(argv):
            heads.append(argv)
            return gh_json(ours(self.s if len(heads) < 3 else "d" * 40))
        self.go_ship(self.built(), gh={"view": view})
        self.assertEqual(len(heads), 3)
        self.assertEqual((self.it()["status"], self.it()["last_error"]), ("stuck", fr.NOT_OURS))
        self.assertEqual(self.procs.pushes(":refs/heads/main"), []); self.assertEqual(self.main(), self.m0)
    def test_a_branch_whose_head_is_not_the_commit_on_record_pushes_nothing(self):
        # Fix round 2, minor 4: the database and GitHub disagree about the head.
        it = self.built()
        self.git("update-ref", BRANCH, self.m0, cwd=self.origin)
        self.go_ship(it)
        self.assertEqual((self.it()["status"], self.it()["last_error"]), ("stuck", fr.NOT_OURS))
        self.assertEqual(self.procs.pushes(":refs/heads/main"), []); self.assertEqual(self.main(), self.m0)

    # Review Focus 2: the tick dies right after the push
    def pushed(self, minutes=3):
        it = self.built()
        return dict(it, ship={"pushing": True, "sha": self.s, "prev": self.m0, "stamped": "wristlog-v101"},
                    step_started_at=iso(NOW - timedelta(minutes=minutes)))
    def test_a_push_whose_tick_stopped_goes_on_to_deploying_and_is_never_pushed_again(self):
        for minutes in (3, 40):                                                # its own tick, and recovery
            for case in ("main is S", "pull request merged"):
                with self.subTest(minutes=minutes, case=case):
                    self.reset_origin()
                    it = self.pushed(minutes)
                    self.landed()
                    view = gh_json({"state": "MERGED", "mergeCommit": {"oid": self.s}}) if case != "main is S" \
                        else gh_json(OPEN_PR)
                    self.go_ship(it, gh={"view": view})
                    it = self.it()
                    self.assertEqual((it["status"], self.main()), ("shipping", self.s))
                    self.assertEqual(it["ship"], {"stage": "deploying", "at": iso(NOW), "sha": self.s,
                                                  "prev": self.m0, "stamped": "wristlog-v101"})
                    self.assertEqual(self.procs.pushes(":refs/heads/main"), [])
                    self.never_ready()
                    self.assertTrue(self.line.startswith("recover" if minutes == 40 else "ship"), self.line)
    def test_a_claimed_push_that_never_landed_carries_on(self):
        # Not stale: the start stage sees main is not S and GitHub says not merged, and pushes.
        self.go_ship(self.pushed())
        self.assertEqual((self.main(), self.it()["ship"]["stage"]), (self.s, "deploying"))
        self.assertEqual(len(self.procs.pushes(":refs/heads/main")), 1)
        # Stale: recovered to shipping, the marker gone, carrying on from the start.
        self.reset_origin()
        self.go_ship(self.pushed(40))
        it = self.it()
        self.assertEqual((it["status"], it["ship"], it["step_started_at"], it["last_error"]),
                         ("shipping", {}, None, ft.SHIP_CARRYING_ON))
        self.assertEqual(self.procs.pushes(), []); self.assertEqual(self.main(), self.m0)
    def test_a_claimed_push_that_cannot_be_told_either_way_is_never_pushed_or_sent_back(self):
        for minutes in (3, 40):
            with self.subTest(minutes=minutes):
                it = self.pushed(minutes)
                with mock.patch.object(fr, "PUSH_URL", "file://" + self.path("nowhere")):
                    self.go_ship(it)
                it = self.it()
                self.assertEqual((it["status"], it["ship"]["pushing"], it["ship"]["sha"]), ("shipping", True, self.s))
                self.assertEqual(it["last_error"], ft.SHIP_CARRYING_ON if minutes == 40 else fr.NOT_LIVE_YET)
                self.assertEqual(self.procs.pushes(), []); self.never_ready()
    def test_a_stale_ship_past_its_push_carries_on_with_its_stage(self):
        for stage in ("deploying", "watching"):
            with self.subTest(stage=stage):
                self.reset_origin()
                it = dict(self.at(stage), step_started_at=iso(NOW - timedelta(minutes=40)), attempts=1)
                self.go_ship(it)
                it = self.it()
                self.assertEqual((it["status"], it["ship"]["stage"], it["attempts"], it["step_started_at"],
                                  it["last_error"]), ("shipping", stage, 1, None, ft.SHIP_CARRYING_ON))
                self.assertNotEqual(ft.SHIP_CARRYING_ON, ft.SHIP_STOPPED)
                self.assertEqual(self.procs.pushes(), [])
    def test_a_stale_ship_at_its_start_goes_back_to_ready(self):
        for ship in (None, {"tries": 1}):
            with self.subTest(ship=ship):
                it = self.built(ship=ship, attempts=1, step_started_at=iso(NOW - timedelta(minutes=40)))
                self.go_ship(it)
                it = self.it()
                self.assertEqual((it["status"], it["attempts"], it["ship"], it["last_error"]),
                                 ("ready", 1, None, ft.SHIP_STOPPED))
                self.assertIsNotNone(self.ref())                               # kept for the next tap
                self.assertEqual(self.procs.pushes(), [])

    # Review Focus 3: the live site already failing
    def test_a_failing_live_site_holds_the_ship_and_blames_nothing_on_it(self):
        for answer, note in (({"ok": False, "failures": ["The feed did not render."]}, fr.LIVE_FAILED_BEFORE),
                             (None, fr.LIVE_DID_NOT_RUN)):
            with self.subTest(note=note):
                self.live = [answer]
                self.go_ship(self.built(attempts=1))
                it = self.it()
                self.assertEqual((it["status"], it["attempts"], it["ship"], it["step_started_at"], it["last_error"]),
                                 ("shipping", 1, None, None, note))
                self.assertEqual(self.procs.pushes(), []); self.assertEqual(self.main(), self.m0)
                self.assertEqual([c["argv"][2] for c in self.procs.gh_calls()], ["view", "list"])   # R8: main's publish
                self.assertEqual(self.ship_ref(), self.s)                      # nothing made again
    def test_a_hold_is_logged_once_an_hour_and_lets_the_tick_plan(self):
        idea = plan_item(id=UID2)
        planned = []
        for n in range(2):
            self.live = [None]
            self.use(FakeDB(items=[self.built(), idea]), ReviewRouter(gh={"view": gh_json(OPEN_PR), "list": gh_json(RUN_OK)},
                                                                      real_push=True))
            with mock.patch.object(fp, "do_plan", lambda it, now, t, **kw: planned.append(it["id"]) or "plan " + it["id"]):
                ft.main()
        self.assertEqual(planned, [UID2, UID2])
        self.assertEqual(self.log_text().count("held at start"), 1, self.log_text())
        self.assertIn("could not run", self.log_text())
    def test_one_ship_at_a_time_and_the_one_on_its_way_is_watched_the_same_tick(self):
        first = self.built()
        other = dict(review_item("b" * 40, pr_url=PR_URL), id=UID2, status="shipping",
                     created_at=iso(NOW - timedelta(minutes=30)), step_started_at=iso(NOW - timedelta(minutes=4)),
                     ship={"stage": "deploying", "at": iso(NOW - timedelta(minutes=5)), "sha": "b" * 40, "stamped": None})
        self.go_ship(first, more=[other], gh={"list": gh_json(RUN_OK)})
        self.assertEqual((self.it()["status"], self.it()["last_error"]), ("shipping", fr.OTHER_IN_FLIGHT))
        self.assertEqual(self.db.item(UID2)["status"], "live")
        self.assertEqual(self.procs.pushes(":refs/heads/main"), []); self.assertEqual(self.live_asked, [])

    # Fix round 1, I3: only a hold at the start hands the tick on to an agent
    def test_a_wait_past_the_start_lets_no_agent_start(self):
        rec = {"stage": "checks", "checks_at": iso(NOW - timedelta(minutes=5)), "tries": 1}
        for name in ("checks", "deploying", "watching", "start"):
            with self.subTest(name=name):
                self.reset_origin()
                if name == "checks":
                    it, gh = self.built(ship=rec), {"checks": gh_json([check("test", "pending")], rc=8)}
                elif name == "deploying":
                    it, gh = self.at("deploying"), {"list": gh_json([{"status": "in_progress", "conclusion": ""}])}
                elif name == "watching":
                    it, gh = self.at("watching"), {}
                    self.live = [{"ok": False, "failures": ["The live site still serves wristlog-v100."]}]
                else:
                    it, gh = self.built(), {}
                    self.live = [None]
                planned = []
                with mock.patch.object(fp, "do_plan", lambda i, now, t, **kw: planned.append(i["id"]) or "plan"):
                    self.go_ship(it, more=[plan_item(id=UID2)], gh=gh)
                self.assertEqual(self.it()["status"], "shipping")
                self.assertEqual(planned, [UID2] if name == "start" else [])
                self.assertEqual(self.procs.claude_calls(), [])
    def test_a_wait_past_the_start_still_lets_a_close_go_on(self):
        dropped = dict(review_item("a" * 40, pr_url=PR_URL), id=UID2, status="dropped")
        self.go_ship(self.at("deploying"), more=[dropped], gh={"list": gh_json([]), "close": FakeProc(out="closed")})
        self.assertEqual((self.db.item(UID2)["pr_url"], self.it()["ship"]["stage"]), (None, "deploying"))

    # Fix round 1, M7: after a claimed push no other ship goes on this tick
    def other_at_start(self):
        return dict(review_item("b" * 40, pr_url=PR_URL), id=UID2, status="shipping", ship=None,
                    created_at=iso(NOW - timedelta(minutes=30)), step_started_at=None)
    def test_no_other_ship_goes_on_after_a_push_was_claimed(self):
        # A's push fails, then main cannot be read: its marker stays (it may have landed).
        it, pushed, real = self.built(), [], fr.fetch_main
        def fetch(t, clone, env):
            if pushed:
                raise fr.MainUnreadable("main could not be fetched: network down")
            return real(t, clone, env)
        offline = {":refs/heads/main": FakeProc(rc=128, err="fatal: Could not resolve host: github.com")}
        with mock.patch.object(fr, "fetch_main", fetch):
            self.go_ship(it, more=[self.other_at_start()], fail_push=offline, on_push=pushed.append)
        self.assertEqual((self.it()["ship"]["pushing"], self.it()["last_error"]), (True, fr.NOT_LIVE_YET))
        self.assertEqual([c for c in self.item_patches() if c[2].get("id") == "eq." + UID2], [])
        self.assertEqual(len(self.procs.pushes(":refs/heads/main")), 1)
        self.assertEqual(len(self.procs.gh_calls("view")), 3)                  # the item's own three reads
    def test_a_push_refused_for_a_moved_main_ends_the_ships_of_the_tick_too(self):
        it, moved = self.built(), []
        real = fr.make_ship_commit
        def make(t, item, now):
            made = real(t, item, now)
            if not moved:
                moved.append(self.move_main({"README.md": "two\n"}))
            return made
        with mock.patch.object(fr, "make_ship_commit", make), \
                mock.patch.object(fr, "_push_branch", lambda *a: "the branch could not be pushed"):
            self.go_ship(it, more=[self.other_at_start()])
        self.assertEqual(self.it()["last_error"], fr.NOT_LIVE_YET)
        self.assertEqual([c for c in self.item_patches() if c[2].get("id") == "eq." + UID2], [])

    # Fix round 1, M1 and M2
    def test_a_hold_that_changes_nothing_writes_nothing(self):
        self.live = [None, None]
        self.go_ship(self.built())
        before = len(self.item_patches())
        self.assertEqual(before, 1)
        self.again(5)
        self.assertEqual(len(self.item_patches()), before)
        self.assertEqual(self.it()["last_error"], fr.LIVE_DID_NOT_RUN)
    def test_the_live_check_before_a_push_runs_once_a_tick(self):
        self.live = [None]
        self.go_ship(self.built(), more=[self.other_at_start()])
        self.assertEqual(self.live_asked, [None])
        self.assertEqual([self.db.item(i)["last_error"] for i in (UID, UID2)], [fr.LIVE_DID_NOT_RUN] * 2)
        self.go_ship(self.built())                                             # the next tick asks again
        self.assertEqual(self.live_asked, [None, None])

    # Fix round 1, I5: a push to main GitHub will not take
    PUSH_MAIN = ":refs/heads/main"
    def test_a_push_refused_for_the_sign_in_says_so(self):
        # git keeps the first line of what went wrong; the GitHub login is refused or missing.
        for err in ("fatal: could not read Username for 'https://github.com': terminal prompts disabled",
                    "remote: Invalid username or password.",
                    "fatal: Authentication failed for 'https://github.com/odrunner/wristlog.git/'",
                    "To get started with GitHub CLI, please run:  gh auth login"):
            with self.subTest(err=err[-30:]):
                self.reset_origin()
                self.go_ship(self.built(), fail_push={self.PUSH_MAIN: FakeProc(rc=128, err=err)})
                it = self.it()
                self.assertEqual((it["status"], it["ship"], it["last_error"]), ("shipping", {}, fr.NOT_SIGNED_IN))
                self.assertEqual(self.main(), self.m0)
                (push,) = self.procs.pushes(self.PUSH_MAIN)
                self.assertEqual(push["env"], fp._git_env(ft))
                for call in self.procs.gh_calls():
                    self.assertEqual(call["env"], {"HOME": self.home, "PATH": fl.AGENT_PATH})
    def push_marker(self):
        return self.path(".local/share/wrotate-factory/not-started-ship-push-%s.marker" % UID)
    def test_a_push_to_main_refused_in_six_separate_hours_goes_back_for_a_tap(self):
        refused = {self.PUSH_MAIN: FakeProc(rc=1, err="! [remote rejected] main -> main (protected branch hook declined)")}
        seen = []
        for n in range(6):
            if os.path.exists(self.push_marker()):
                old = time.time() - 3700
                os.utime(self.push_marker(), (old, old))
            if n == 0:
                self.go_ship(self.built(), fail_push=refused)
            else:
                self.again(5 * n, fail_push=refused)
            seen.append((self.it()["status"], self.it()["last_error"]))
        self.assertEqual(seen[:5], [("shipping", fr.NOT_LIVE_YET)] * 5)
        self.assertEqual(seen[5], ("ready", fr.PUSH_REFUSED))
        self.assertEqual(self.it()["ship"], None); self.assertEqual(self.main(), self.m0)
        with open(self.path(".local/share/wrotate-factory/machine-failures.json")) as fh:
            self.assertEqual(json.load(fh)["counts"], {"github-ship:" + UID: 6})
        self.assertEqual(fr.PUSH_REFUSED, "GitHub would not take this change six times today; tap Ship to try again.")
    def test_six_push_refusals_ending_with_the_sign_in_say_so(self):
        signed_out = {self.PUSH_MAIN: FakeProc(rc=128, err="fatal: could not read Username for 'https://github.com': "
                                                            "terminal prompts disabled")}
        for n in range(6):
            if os.path.exists(self.push_marker()):
                old = time.time() - 3700
                os.utime(self.push_marker(), (old, old))
            if n == 0:
                self.go_ship(self.built(), fail_push=signed_out)
            else:
                self.again(5 * n, fail_push=signed_out)
        self.assertEqual((self.it()["status"], self.it()["last_error"]), ("ready", fr.SIGNED_OUT_READY))
    def test_a_push_to_main_failing_within_the_hour_counts_once(self):
        offline = {self.PUSH_MAIN: FakeProc(rc=128, err="fatal: unable to access: Could not resolve host: github.com")}
        self.go_ship(self.built(), fail_push=offline)
        for n in range(1, 8):
            self.again(5 * n, fail_push=offline)
        self.assertEqual((self.it()["status"], self.it()["last_error"]), ("shipping", fr.NOT_LIVE_YET))
        with open(self.path(".local/share/wrotate-factory/machine-failures.json")) as fh:
            self.assertEqual(json.load(fh)["counts"], {"github-ship:" + UID: 1})

    # Fix round 2, important 1: gh itself signed out before the push
    SIGNED_OUT = FakeProc(rc=4, err="To get started with GitHub CLI, please run:  gh auth login")
    def test_a_signed_out_gh_says_so_before_the_push(self):
        for name in ("start", "head before the push", "checks"):
            with self.subTest(name=name):
                self.reset_origin()
                if name == "start":
                    gh = {"view": self.SIGNED_OUT}
                elif name == "checks":
                    gh = {"checks": self.SIGNED_OUT}
                else:
                    gh = {"view": [gh_json(OPEN_PR), self.SIGNED_OUT]}
                self.go_ship(self.built(), gh=gh)
                it = self.it()
                self.assertEqual((it["status"], it["last_error"]), ("shipping", fr.NOT_SIGNED_IN))
                self.assertEqual(self.procs.pushes(), []); self.assertEqual(self.main(), self.m0)
    def test_a_signed_out_gh_in_six_separate_hours_goes_back_for_a_tap(self):
        seen = []
        for n in range(6):
            if os.path.exists(self.push_marker()):
                old = time.time() - 3700
                os.utime(self.push_marker(), (old, old))
            if n == 0:
                self.go_ship(self.built(), gh={"view": self.SIGNED_OUT})
            else:
                self.again(5 * n, gh={"view": self.SIGNED_OUT})
            seen.append((self.it()["status"], self.it()["last_error"]))
        self.assertEqual(seen[:5], [("shipping", fr.NOT_SIGNED_IN)] * 5)
        self.assertEqual(seen[5], ("ready", fr.SIGNED_OUT_READY))
        self.assertEqual(self.it()["ship"], None); self.assertEqual(self.procs.pushes(), [])
        with open(self.path(".local/share/wrotate-factory/machine-failures.json")) as fh:
            self.assertEqual(json.load(fh)["counts"], {"github-ship:" + UID: 6})
        self.assertEqual(fr.SIGNED_OUT_READY, "The Mac is not signed in to GitHub; sign in, then tap Ship.")
    def test_a_signed_out_gh_while_waiting_for_the_checks_says_so(self):
        it = self.built(ship={"stage": "checks", "checks_at": iso(NOW - timedelta(minutes=10)), "tries": 1},
                        step_started_at=iso(NOW - timedelta(minutes=4)))
        self.go_ship(it, gh={"checks": self.SIGNED_OUT})
        it = self.it()
        self.assertEqual((it["status"], it["ship"]["stage"], it["last_error"]), ("shipping", "checks", fr.NOT_SIGNED_IN))
    def test_a_signed_out_gh_with_a_claimed_push_says_so_and_keeps_its_mark(self):
        self.go_ship(self.pushed(), gh={"view": self.SIGNED_OUT})
        it = self.it()
        self.assertEqual((it["status"], it["ship"]["pushing"], it["last_error"]), ("shipping", True, fr.NOT_SIGNED_IN))
        self.assertEqual(self.procs.pushes(), [])
    def test_a_claimed_push_signed_out_in_six_separate_hours_is_never_counted(self):
        # Final wave R10: the push may be on main, so a signed-out GitHub only holds it.
        for n in range(6):
            if n == 0:
                self.go_ship(self.pushed(), gh={"view": self.SIGNED_OUT})
            else:
                for name in os.listdir(self.path(".local/share/wrotate-factory")):
                    if name.endswith(".marker"):
                        old = time.time() - 3700
                        os.utime(self.path(".local/share/wrotate-factory/" + name), (old, old))
                self.again(65 * n, gh={"view": self.SIGNED_OUT})
            it = self.it()
            self.assertEqual((it["status"], it["ship"]["pushing"], it["last_error"], it["attempts"]),
                             ("shipping", True, fr.NOT_SIGNED_IN, 0))
        self.assertEqual(self.procs.pushes(), [])
        self.assertFalse(os.path.exists(self.path(".local/share/wrotate-factory/machine-failures.json")))
    # Final wave R2: S landed and main moved on before the next read
    def test_a_push_that_landed_under_a_later_commit_is_found(self):
        for where in ("start", "recover"):
            with self.subTest(where=where):
                self.reset_origin()
                it = self.pushed(40 if where == "recover" else 3)
                self.landed()
                on_top = self.move_main({"README.md": "two\n"})
                self.go_ship(it, gh={"view": gh_json(OPEN_PR)})
                it = self.it()
                self.assertEqual((it["status"], it["ship"]["stage"], it["ship"]["sha"]), ("shipping", "deploying", self.s))
                self.assertEqual((self.procs.pushes(":refs/heads/main"), self.main()), ([], on_top))
                self.never_ready()
    def test_a_push_reported_failed_that_landed_under_a_later_commit_goes_on(self):
        def land_then_move(argv):
            self.landed()
            self.move_main({"README.md": "two\n"})
        fail = {self.PUSH_MAIN: FakeProc(rc=1, err="error: remote end hung up unexpectedly")}
        self.go_ship(self.built(), fail_push=fail, on_push=lambda argv: land_then_move(argv)
                     if argv[-1].endswith(self.PUSH_MAIN) else None)
        it = self.it()
        self.assertEqual((it["status"], it["ship"]["stage"], it["ship"]["sha"]), ("shipping", "deploying", self.s))
        self.assertEqual(len(self.procs.pushes(self.PUSH_MAIN)), 1)                  # never pushed again
    # Final wave R3: one rule for "may be on main"
    def test_a_claimed_push_is_on_main_only_when_the_mark_is_true(self):
        for pushing, may in ((True, True), ("yes", False), (1, False), (None, False)):
            with self.subTest(pushing=pushing):
                it = dict(item(UID, "shipping"), ship={"pushing": pushing, "sha": "a" * 40})
                self.assertEqual(fl.may_be_on_main(it), may)
                self.assertEqual(fr._in_flight(it), may)
                self.assertEqual(fl._goes_on_while_paused(it), may)
                self.assertEqual(fl.recover_status(dict(it, step_started_at=iso(NOW)))[0], "shipping" if may else "ready")
        paused = fl.next_action([dict(item(UID, "shipping"), ship={"pushing": True, "sha": "a" * 40},
                                      step_started_at=None)], {"paused": True}, [], NOW)
        self.assertEqual(paused, {"do": "ship", "item": UID})
    # Final wave R5: an old sentence does not show while it ships
    def test_a_sentence_from_before_the_ship_is_cleared_when_it_starts(self):
        for old, kept in ((fr.NEEDS_TAP, False), (fl.WEEKLY_LIMIT_NOTE, False), (fr.OTHER_IN_FLIGHT, True),
                          (fr.MAIN_RED, True)):
            with self.subTest(old=old):
                self.reset_origin()
                with mock.patch.object(fr, "_switches", lambda t: None):          # a hold that writes no sentence
                    self.go_ship(self.built(last_error=old))
                self.assertEqual((self.it()["status"], self.it()["last_error"]), ("shipping", old if kept else None))
        it = self.built(last_error=fr.NEEDS_TAP)
        it = dict(it, plan=dict(it["plan"], undo=True), ship={"stage": "done", "sha": "a" * 40})
        with mock.patch.object(fr, "_undo_start", lambda item, ship, undo, now, t: "held"):
            self.go_ship(it)
        self.assertIsNone(self.it()["last_error"])
    # Final wave R8: a red main kills nothing
    def test_a_red_main_holds_the_ship_uncounted(self):
        for runs, held in (([{"conclusion": "failure"}], True), ([{"conclusion": "timed_out"}], True),
                           ([{"conclusion": "cancelled"}, {"conclusion": "failure"}], True),
                           ([{"conclusion": "skipped"}, {"conclusion": "success"}], False), ([], False)):
            with self.subTest(runs=runs):
                self.reset_origin()
                self.go_ship(self.built(attempts=1), gh={"main_publish": gh_json(runs)})
                it = self.it()
                if held:
                    self.assertEqual((it["status"], it["attempts"], it["last_error"], it["ship"]),
                                     ("shipping", 1, fr.MAIN_RED, None))
                    self.assertEqual((self.procs.pushes(), self.main()), ([], self.m0))
                    self.assertEqual(self.live_asked, [])
                else:
                    self.assertEqual((self.main(), it["ship"]["stage"]), (self.s, "deploying"))
        self.assertEqual(fr.MAIN_RED, "The last publish of the site failed; waiting for main to be fixed.")
        (read,) = [c for c in self.procs.gh_calls("list") if "completed" in c["argv"]]
        self.assertEqual(read["argv"], [fr.GH, "run", "list", "--repo", "odrunner/wristlog", "--workflow", "pages.yml",
                                        "--branch", "main", "--status", "completed", "--limit", "10", "--json",
                                        "conclusion"])
    def test_main_runs_that_cannot_be_read_before_the_push_are_githubs_hold(self):
        self.reset_origin()
        self.go_ship(self.built(), gh={"main_publish": FakeProc(rc=1, err="HTTP 502")})
        self.assertEqual((self.it()["status"], self.it()["last_error"]), ("shipping", fr.GITHUB_UNREACHABLE))
        self.assertEqual(self.procs.pushes(), [])
    # Final wave R10: the factory's state that cannot be read at the tick's start
    def test_an_unreadable_state_at_the_start_starts_nothing_new_but_finishes_what_is_on_main(self):
        for answer in ([], [None], ["x"], {"id": 1}, [{}], RuntimeError("HTTP 500")):
            with self.subTest(answer=answer):
                self.reset_origin()
                started = self.built()
                past = dict(self.at("deploying"), id=UID2, created_at=iso(NOW - timedelta(hours=1)))
                db = FakeDB(items=[started, past])
                def rest(method, path, params=None, body=None, prefer=None):
                    if method == "GET" and path == "factory_state":
                        if isinstance(answer, Exception):
                            raise answer
                        return answer
                    return db(method, path, params, body, prefer)
                self.use(db, ReviewRouter(gh=self.answers({"list": gh_json(RUN_OK)}), real_push=True))
                with mock.patch.object(ft, "rest", rest):
                    ft.tick()
                self.assertEqual(db.item(UID2)["ship"]["stage"], "watching")       # past the push: goes on
                self.assertEqual((db.item(UID)["ship"], self.procs.pushes(":refs/heads/main")), (None, []))
    def test_the_switches_that_are_not_a_row_count_as_paused(self):
        for answer in ([None], ["x"], {"id": 1}, "rows", [], None):
            with self.subTest(answer=answer):
                fake = types.SimpleNamespace(rest=lambda method, path, params=None: answer)
                self.assertIsNone(fr._switches(fake))
    def test_a_push_count_that_cannot_be_saved_says_so_plainly(self):
        os.makedirs(self.path(".local/share/wrotate-factory/machine-failures.json.tmp"))
        refused = {self.PUSH_MAIN: FakeProc(rc=1, err="! [remote rejected] main -> main (protected branch hook declined)")}
        self.go_ship(self.built(), fail_push=refused)
        self.assertEqual((self.it()["status"], self.it()["last_error"]), ("ready", fr.SHIP_UNRECORDED))
        self.assertEqual(fr.SHIP_UNRECORDED, "The Mac could not record a failed try to put this live; it needs a look.")

    # Fix round 2: the owner's switches that cannot be read count as paused
    def test_a_state_row_that_is_empty_or_unreadable_pushes_nothing(self):
        for name in ("empty", "unreadable"):
            with self.subTest(name=name):
                self.reset_origin()
                it = self.built()
                db, reads = FakeDB(items=[it]), []
                def rest(method, path, params=None, body=None, prefer=None):
                    if method == "GET" and path == "factory_state":
                        reads.append(1)
                        if len(reads) == 2:                                      # the read before the push
                            if name == "empty":
                                return []
                            raise RuntimeError("GET factory_state: HTTP 500")
                    return db(method, path, params, body, prefer)
                self.use(db, ReviewRouter(gh=self.answers({}), real_push=True))
                with mock.patch.object(ft, "rest", rest):
                    ft.tick()
                self.assertEqual(self.procs.pushes(), []); self.assertEqual(self.main(), self.m0)
                self.assertEqual((self.it()["status"], self.it()["ship"]), ("shipping", None))
                self.assertEqual(len(self.procs.gh_calls("checks")), 1)          # it got as far as the push
    def test_a_ship_past_its_push_goes_on_with_an_empty_state(self):
        db = FakeDB(items=[self.at("deploying")])
        def rest(method, path, params=None, body=None, prefer=None):
            if method == "GET" and path == "factory_state":
                return []
            return db(method, path, params, body, prefer)
        self.use(db, ReviewRouter(gh=self.answers({"list": gh_json(RUN_OK)}), real_push=True))
        with mock.patch.object(ft, "rest", rest):
            ft.tick()
        self.assertEqual(self.it()["ship"]["stage"], "watching")

    # Fix round 2, minor 2: a start with a claimed push is treated as past the start
    def test_a_hold_with_a_claimed_push_lets_no_agent_start(self):
        planned = []
        it = self.pushed()
        with mock.patch.object(fr, "PUSH_URL", "file://" + self.path("nowhere")), \
                mock.patch.object(fp, "do_plan", lambda i, now, t, **kw: planned.append(i["id"]) or "plan"):
            self.go_ship(it, more=[plan_item(id=UID2)])
        self.assertEqual((self.it()["ship"]["pushing"], self.it()["last_error"]), (True, fr.NOT_LIVE_YET))
        self.assertEqual(planned, [])

    # Fix round 1, minors
    def test_a_pull_request_merged_by_hand_does_not_count_as_self_shipped(self):
        self.go_ship(self.built(auto=True), gh={"view": gh_json({"state": "MERGED", "mergeCommit": {"oid": MERGE_OID}})})
        self.assertEqual(self.it()["status"], "live"); self.assertNotIn("auto", self.it()["ship"])
    def test_live_check_failures_are_stored_as_plain_capped_lines(self):
        self.live = [{"ok": False, "failures": ["line one\nline two " + "x" * 400] + ["f%d" % k for k in range(7)] + [None]}]
        self.go_ship(self.at("watching"))
        failures = self.it()["ship"]["check"]["failures"]
        self.assertEqual(len(failures), fl.LIVE_FAILURES_CAP)
        self.assertEqual(failures[0], ("line one line two " + "x" * 400)[:fl.LIVE_FAILURE_LEN])
    def test_a_baseline_failure_that_is_not_text_does_not_stop_the_tick(self):
        self.live = [{"ok": False, "failures": [None, 3, {"x": 1}, "The feed did not render."]}]
        self.go_ship(self.built())
        self.assertEqual(self.it()["last_error"], fr.LIVE_FAILED_BEFORE)
        self.assertIn("The feed did not render.", self.log_text() + self.line)
        self.assertEqual(fr.LIVE_FAILED_BEFORE, "The live site is failing its check; this waits to go live.")
    def test_a_pull_request_that_cannot_be_read_at_the_start_waits(self):
        self.go_ship(self.built(), gh={"view": FakeProc(rc=1, err="HTTP 502")})
        it = self.it()
        self.assertEqual((it["status"], it["ship"], it["last_error"]), ("shipping", None, fr.GITHUB_UNREACHABLE))
        self.assertEqual(self.procs.pushes(), []); self.assertEqual(self.live_asked, [])
        self.assertEqual(fr.GITHUB_UNREACHABLE, "GitHub could not be reached; waiting.")
    def test_a_refused_ship_commit_says_how_to_close_its_pull_request(self):
        it = self.built()
        with mock.patch.object(fr, "make_ship_commit", lambda t, item, now: ("stuck", "This change touches a file it may not.")):
            self.go_ship(it)
        self.assertEqual((self.it()["status"], self.it()["last_error"]),
                         ("stuck", "This change touches a file it may not." + fr.DROP_TO_CLOSE))

    # S2: pause
    def test_paused_a_ship_before_its_push_waits_and_one_past_it_goes_on(self):
        self.go_ship(self.built(), state={"paused": True})
        self.assertEqual(self.procs.calls, []); self.assertEqual(self.main(), self.m0)
        self.assertTrue(self.line.startswith("idle"), self.line)
        self.go_ship(self.at("deploying"), state={"paused": True}, gh={"list": gh_json(RUN_OK)})
        self.assertEqual(self.it()["ship"]["stage"], "watching")
    def test_a_pause_set_while_the_tick_ran_stops_the_push(self):
        it = self.built()
        db = FakeDB(items=[it])
        reads = []
        def rest(method, path, params=None, body=None, prefer=None):
            if method == "GET" and path == "factory_state":
                reads.append(dict(params or {}))
                if len(reads) == 2:
                    db.state["paused"] = True                                 # the owner, just then
            return db(method, path, params, body, prefer)
        self.use(db, ReviewRouter(gh=self.answers({}), real_push=True))
        with mock.patch.object(ft, "rest", rest):
            ft.tick()
        self.assertEqual(self.procs.pushes(), []); self.assertEqual(self.main(), self.m0)
        self.assertEqual((self.it()["status"], self.it()["ship"]), ("shipping", None))
        self.assertEqual(reads, [{"id": "eq.1"}, {"id": "eq.1"}])                # the whole row, both times
        self.assertEqual(len(self.procs.gh_calls("checks")), 1)                 # it got as far as the push
    def test_a_self_ship_after_the_switch_was_turned_off_waits_for_a_tap(self):
        # Fix round 1, I1.
        for state, pushed in (({"auto_ship": False}, False), ({}, False), ({"auto_ship": True}, True)):
            with self.subTest(state=state):
                self.reset_origin()
                self.go_ship(self.built(auto=True), state=state)
                it = self.it()
                if pushed:
                    self.assertEqual((self.main(), it["ship"]["stage"], it["ship"]["auto"]), (self.s, "deploying", True))
                else:
                    self.assertEqual((it["status"], it["ship"], it["last_error"]), ("ready", None, fr.NEEDS_TAP))
                    self.assertEqual(self.procs.pushes(), []); self.assertEqual(self.main(), self.m0)

    # failures of GitHub and of the change
    def test_a_push_to_main_that_fails_waits_uncounted_and_lands_later(self):
        offline = FakeProc(rc=128, err="fatal: unable to access 'https://github.com/': Could not resolve host: github.com")
        self.go_ship(self.built(), fail_push={":refs/heads/main": offline})
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["ship"], it["last_error"], it["step_started_at"]),
                         ("shipping", 0, {}, fr.NOT_LIVE_YET, None))
        self.assertEqual(self.main(), self.m0); self.assertIn("Could not resolve host", self.log_text() + self.line)
        self.again(5)
        self.assertEqual((self.main(), self.it()["ship"]["stage"]), (self.s, "deploying"))
    def test_a_branch_that_cannot_be_deleted_is_no_error(self):
        self.go_ship(self.built(), fail_push={":" + BRANCH: FakeProc(rc=1, err="error: unable to delete 'x'")})
        self.assertEqual((self.main(), self.it()["ship"]["stage"]), (self.s, "deploying"))
        self.assertNotIn("unable to delete", self.line + self.log_text()); self.assertNotIn("error", self.line)
    def test_main_that_no_longer_fits_is_a_failed_round_and_the_next_round_takes_over_its_pull_request(self):
        it = self.built({"README.md": "mine\n", "index.html": "x\n"}, auto=True)
        self.move_main({"README.md": "theirs\n"})
        self.go_ship(it)
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["last_error"], it["pr_url"], it["ship"], it["step_started_at"]),
                         ("queued", 1, fr.MAIN_MOVED, PR_URL, None, None))
        self.assertEqual((self.ref(), self.ship_ref()), (None, None)); self.assertEqual(self.procs.pushes(), [])
        # The next round, built on main and reviewed: its push replaces S on the
        # branch and the pull request still open there is taken over.
        self.assertIsNone(fp.refresh_clone(ft))
        sha = self.change({"README.md": "mine again\n"})
        nxt = review_item(sha, review=fl.trim_review(good_review()), attempts=1)
        self.go(nxt, real_push=True, gh={"create": FakeProc(rc=1, err='a pull request for branch "factory/11111111" '
                                                                       'already exists'),
                                         "view": lambda argv: gh_json(ours(self.branch()))})
        it = self.it()
        self.assertEqual((it["status"], it["pr_url"], it["commit_sha"]), ("reviewing", PR_URL, self.ship_ref()))
        self.assertEqual(self.branch(), self.ship_ref())
        (push,) = self.procs.pushes()
        self.assertIn("--force-with-lease=%s:%s" % (BRANCH, self.s), push["argv"])
    def test_a_second_failed_round_is_stuck_and_says_how_to_close_its_pull_request(self):
        it = self.built({"README.md": "mine\n"}, attempts=1)
        self.move_main({"README.md": "theirs\n"})
        self.go_ship(it)
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["pr_url"]), ("stuck", 2, PR_URL))
        self.assertEqual(it["last_error"], fr.MAIN_MOVED + fr.DROP_TO_CLOSE)

    # checks: a ship commit made again
    def at_checks(self, minutes=10):
        return self.built(ship={"stage": "checks", "checks_at": iso(NOW - timedelta(minutes=minutes)), "tries": 1},
                          step_started_at=iso(NOW - timedelta(minutes=4)))
    def test_the_checks_stage(self):
        rec = lambda m: {"stage": "checks", "checks_at": iso(NOW - timedelta(minutes=m)), "tries": 1}
        for name, minutes, answer, view, status, ship, note in (
                ("green on S", 10, gh_json(green()), "S", "shipping", dict(rec(10), stage="start"), None),
                ("green, not S", 10, gh_json(green()), "other", "stuck", rec(10), fr.NOT_OURS),
                ("red", 10, gh_json([check("test", "pass"), check("e2e", "fail")]), "S", "stuck", rec(10),
                 "The tests on GitHub failed: e2e. Drop this item to close its pull request."),
                ("pending", 10, gh_json([check("test", "pending")], rc=8), "S", "shipping", rec(10), None),
                ("pending too long", 95, gh_json([check("test", "pending")], rc=8), "S", "stuck", rec(95),
                 ft.CHECKS_DID_NOT_FINISH)):
            with self.subTest(name=name):
                it = self.at_checks(minutes)
                view = lambda argv: gh_json(ours(self.s if name != "green, not S" else "d" * 40))
                self.go_ship(it, gh={"checks": answer, "view": view})
                it = self.it()
                self.assertEqual((it["status"], it["ship"], it["last_error"]), (status, ship, note))
                self.assertEqual(self.procs.pushes(), []); self.assertEqual(self.main(), self.m0)
                if status == "shipping":                                        # at the start: no start time
                    self.assertEqual(it["step_started_at"], None if name == "green on S" else iso(NOW))
                (call,) = self.procs.gh_calls("checks")
                self.assertEqual(call["argv"], [fr.GH, "pr", "checks", PR_URL, "--repo", "odrunner/wristlog", "--json",
                                                "name,bucket"])
                self.assertEqual(self.ref() is None, status == "stuck")

    # deploying
    def test_a_successful_publish_goes_on_to_watching(self):
        runs = [{"status": "completed", "conclusion": "failure"}, {"status": "completed", "conclusion": "success"}]
        self.go_ship(self.at("deploying"), gh={"list": gh_json(runs)})        # a re-run that passed counts
        it = self.it()
        self.assertEqual((it["ship"]["stage"], it["ship"]["deployed_at"], it["step_started_at"]),
                         ("watching", iso(NOW), iso(NOW)))
        self.assertEqual(self.live_asked, [])
    def test_a_failed_publish_run_starts_the_undo(self):
        for conclusion in ("failure", "timed_out"):
            with self.subTest(conclusion=conclusion):
                self.reset_origin()
                runs = [{"status": "completed", "conclusion": conclusion},
                        {"status": "completed", "conclusion": "cancelled"}]
                with mock.patch.object(fr, "_start_undo", wraps=fr._start_undo) as undo:
                    self.go_ship(self.at("deploying"), gh={"list": gh_json(runs)})
                self.assertEqual(undo.call_args.args[3], fr.RUN_FAILED)
                self.assertIs(undo.call_args.kwargs.get("automatic", True), True)
                it = self.it()
                # Task 5: undone by itself at once, in the same tick (D6).
                self.assertEqual((it["status"], it["plan"]["undo"], it["ship"]["undo"]["auto"],
                                  it["ship"]["undo"]["reason"], it["ship"]["undo"]["stage"]),
                                 ("shipping", True, True, fr.RUN_FAILED, "deploying"))
                self.assertEqual(self.main(), it["ship"]["undo"]["sha"])
                self.assertIn(conclusion, self.line)
    def test_a_run_that_did_not_finish_is_waited_for(self):
        # Fix round 1, I4: cancelled or skipped did not finish; one failed while another runs.
        for runs in ([{"status": "completed", "conclusion": "cancelled"}],
                     [{"status": "completed", "conclusion": "skipped"}],
                     [{"status": "completed", "conclusion": "failure"}, {"status": "in_progress", "conclusion": ""}]):
            with self.subTest(runs=runs):
                self.reset_origin()
                self.go_ship(self.at("deploying", minutes_ago=10), gh={"list": gh_json(runs)})
                it = self.it()
                self.assertEqual((it["status"], it["ship"]["stage"], it["last_error"]), ("shipping", "deploying", None))
    def main_runs(self, own, later):
        """gh run list: `own` for S's runs, `later` for main's successful ones."""
        return lambda argv: gh_json(own if "--commit" in argv else later)
    def test_a_later_publish_of_main_publishes_s_too(self):
        # A newer push to main cancelled S's run; the run of the newer commit published S too.
        later = [{"headSha": "e" * 40, "createdAt": iso(NOW - timedelta(minutes=20)), "conclusion": "success"}]
        cancelled = [{"status": "completed", "conclusion": "cancelled"}]
        self.go_ship(self.at("deploying", minutes_ago=31), gh={"list": self.main_runs(cancelled, later)})
        it = self.it()
        self.assertEqual((it["status"], it["ship"]["stage"], it["ship"]["deployed_at"]), ("shipping", "watching", iso(NOW)))
        own, main = self.procs.gh_calls("list")
        self.assertEqual(main["argv"], [fr.GH, "run", "list", "--repo", "odrunner/wristlog", "--workflow", "pages.yml",
                                        "--branch", "main", "--status", "success", "--limit", "5", "--json",
                                        "headSha,createdAt,conclusion"])
        self.assertEqual(main["env"], {"HOME": self.home, "PATH": fl.AGENT_PATH})
        # One that began before S reached main published an older main: undo.
        self.reset_origin()
        earlier = [dict(later[0], createdAt=iso(NOW - timedelta(minutes=40)))]
        self.go_ship(self.at("deploying", minutes_ago=31), gh={"list": self.main_runs(cancelled, earlier)})
        self.assertEqual((self.it()["status"], self.it()["ship"]["undo"]["reason"]), ("shipping", fr.RUN_MISSING))
    def test_main_runs_that_cannot_be_read_hold_the_undo(self):
        def answer(argv):
            return gh_json([]) if "--commit" in argv else FakeProc(rc=1, err="HTTP 502")
        self.go_ship(self.at("deploying", minutes_ago=31, stamped=None), gh={"list": answer})
        self.assertEqual((self.it()["status"], self.it()["ship"]["stage"]), ("shipping", "deploying"))
        self.assertNotIn("undo", self.it()["plan"])
    def test_no_publish_run_after_30_minutes_starts_the_undo(self):
        for minutes, runs, status in ((20, [], "shipping"), (20, [{"status": "in_progress", "conclusion": ""}], "shipping"),
                                      (31, [{"status": "in_progress", "conclusion": ""}], "undo"), (31, [], "undo")):
            with self.subTest(minutes=minutes, runs=runs):
                self.reset_origin()
                self.go_ship(self.at("deploying", minutes_ago=minutes), gh={"list": self.main_runs(runs, [])})
                it = self.it()
                self.assertEqual(it["status"], "shipping")
                if status == "undo":
                    self.assertEqual((fl.ship_stage(it), it["ship"]["undo"]["reason"]), ("undo-deploying", fr.RUN_MISSING))
                else:
                    self.assertEqual((it["ship"]["stage"], it["step_started_at"]), ("deploying", iso(NOW)))
    def test_github_that_cannot_be_read_is_never_taken_for_a_failed_publish(self):
        self.go_ship(self.at("deploying", minutes_ago=45, stamped=None), gh={"list": FakeProc(rc=1, err="HTTP 502")})
        self.assertEqual((self.it()["status"], self.it()["ship"]["stage"]), ("shipping", "deploying"))
        self.assertIn("502", self.line + self.log_text())
    def test_github_unreadable_past_the_push_says_so_and_does_not_wait_for_ever(self):
        # Final wave R1: a note in the tab; after 30 minutes the live check decides when a
        # version was stamped, else one email while it keeps waiting.
        for minutes, stamped, err in ((10, "wristlog-v101", "HTTP 502"), (10, None, "gh auth login"),
                                      (31, "wristlog-v101", "HTTP 502"), (31, None, "HTTP 502")):
            with self.subTest(minutes=minutes, stamped=stamped, err=err):
                self.reset_origin()
                _drop_marks(self)
                self.go_ship(self.at("deploying", minutes_ago=minutes, stamped=stamped),
                             gh={"list": FakeProc(rc=1, err=err)})
                it = self.it()
                if minutes == 31 and stamped:
                    self.assertEqual((it["ship"]["stage"], it["last_error"]), ("watching", None))
                    continue
                self.assertEqual((it["status"], it["ship"]["stage"]), ("shipping", "deploying"))
                self.assertEqual(it["last_error"], fr.NOT_SIGNED_IN if "auth" in err else fr.GITHUB_UNREACHABLE)
                mails = self.procs.email_calls()
                self.assertEqual(len(mails), 1 if minutes == 31 else 0)
                if mails:
                    self.assertEqual(mails[0]["argv"][2], fr.UNREAD_MAIL)
                    self.again(5, gh={"list": FakeProc(rc=1, err=err)})
                    self.assertEqual(self.procs.email_calls(), [])                # once

    # watching: the live check
    def test_a_passing_live_check_is_live(self):
        self.go_ship(self.at("watching"))
        it = self.it()
        self.assertEqual((it["status"], it["last_error"], it["ship"]["stage"]), ("live", None, "done"))
        self.assertEqual(it["ship"]["check"], {"ok": True, "at": iso(NOW), "failures": []})
        self.assertEqual(self.live_asked, ["wristlog-v101"])
    def test_one_failed_check_runs_again_and_a_second_starts_the_undo(self):
        bad = {"ok": False, "failures": ["The feed did not render.", "The stats page did not render."]}
        for second, status in ((LIVE_OK, "live"), (bad, "stuck")):
            with self.subTest(status=status):
                self.reset_origin()
                self.live = [dict(bad), dict(second)]
                self.go_ship(self.at("watching"))
                it = self.it()
                self.assertEqual((it["status"], it["ship"]["check"]),
                                 ("shipping", {"ok": False, "at": iso(NOW), "failures": bad["failures"]}))
                # Ruling 8: the tab prints ship.check.failures[0]; last_error would show it twice.
                self.assertIsNone(it["last_error"])
                self.again(5)
                it = self.it()
                if status == "stuck":                                          # undone, then its end
                    self.assertEqual(it["ship"]["undo"]["reason"], "The feed did not render.")
                    self.again(10, gh={"list": gh_json(RUN_OK)})
                    self.again(15)
                    it = self.it()
                self.assertEqual(it["status"], status)
                if status == "stuck":
                    self.assertEqual(it["last_error"], "Put live and undone by itself on Dec 18: the feed did not render.")
    def test_the_new_version_not_served_yet_is_waited_out_for_15_minutes(self):
        old = {"ok": False, "failures": ["The live site still serves wristlog-v100."]}
        for minutes, recorded in ((5, False), (16, True)):
            with self.subTest(minutes=minutes):
                self.reset_origin()
                self.live = [dict(old)]
                self.go_ship(self.at("watching", minutes_ago=minutes))
                it = self.it()
                self.assertEqual(it["status"], "shipping")
                self.assertEqual("check" in it["ship"], recorded)
    def test_a_check_that_could_not_run_after_the_push_holds_and_never_undoes(self):
        # Fix 1 I1 (ruling 4): could-not-run is the Mac's failure, never a failed check.
        self.live = [None] * 7
        self.go_ship(self.at("watching"))
        it = self.it()
        self.assertEqual((it["status"], fl.ship_stage(it), it["last_error"]), ("shipping", "watching", fr.LIVE_DID_NOT_RUN))
        self.assertNotIn("check", it["ship"])
        self.assertEqual(it["ship"]["unchecked_since"], iso(NOW))
        self.assertEqual(it["attempts"], 0)
        mails = []
        for minutes in (5, 10, 29, 30, 35, 60):
            self.again(minutes)
            mails += self.procs.email_calls()
            it = self.it()
            self.assertEqual((it["status"], fl.ship_stage(it), it["last_error"]), ("shipping", "watching", fr.LIVE_DID_NOT_RUN))
            self.assertNotIn("check", it["ship"])
            self.assertEqual(self.main(), self.s)                              # never undone
            self.assertEqual(len(mails), 0 if minutes < 30 else 1)             # one email after 30 minutes
        (mail,) = mails
        self.assertEqual(mail["argv"][2], fr.LIVE_UNCHECKED_MAIL)
        self.assertEqual(fr.LIVE_UNCHECKED, "A change is live but the Mac cannot check the live site.")
        # The check runs again and passes: live, the wait gone, its email mark gone.
        self.again(65)
        it = self.it()
        self.assertEqual((it["status"], it["last_error"]), ("live", None))
        self.assertNotIn("unchecked_since", it["ship"])
        self.assertFalse(os.path.lexists(self.path(".local/share/wrotate-factory/mail-unchecked-" + UID)))
    def test_only_two_real_failures_undo_a_check_that_could_not_run_between_does_not(self):
        # Fix 1 I1: a real failure, then could-not-run, is still one failure.
        for answers, undone in (([dict(BAD), None, None], False), ([dict(BAD), None, dict(BAD)], True),
                                ([None, dict(BAD), None], False), ([None, dict(BAD), dict(BAD)], True)):
            with self.subTest(answers=[a and "bad" for a in answers]):
                self.reset_origin()
                self.live = list(answers)
                self.go_ship(self.at("watching"))
                self.again(5)
                self.again(10)
                it = self.it()
                self.assertEqual(fl.ship_stage(it).startswith("undo"), undone)
                if not undone:
                    self.assertEqual((it["status"], self.main()), ("shipping", self.s))
                    self.assertEqual(it["ship"]["check"]["failures"], BAD["failures"])

    # kept from Phase 2
    def test_ship_and_close_go_on_while_no_agent_may_start(self):
        # Final wave, minor 3: a plan-limit wait, no Claude token, a refused sign-in.
        for case in ("backoff", "no token", "auth refused"):
            with self.subTest(case=case):
                self.reset_origin()
                state = {"backoff_until": iso(NOW + timedelta(hours=5))} if case != "no token" else {}
                if case == "auth refused":
                    state["auth_ok"] = False
                if case == "no token":
                    os.rename(self.path(".config/wrotate/claude-agent.env"), self.path("token-away"))
                try:
                    self.go_ship(self.built(), state=state)
                    self.assertEqual((self.main(), self.it()["ship"]["stage"]), (self.s, "deploying"))
                    self.go(dict(review_item("a" * 40, pr_url=PR_URL), status="dropped"), state=state,
                            gh={"close": FakeProc(out="closed")})
                    self.assertEqual((self.it()["status"], self.it()["pr_url"]), ("dropped", None))
                    self.assertEqual(self.procs.claude_calls(), [])
                finally:
                    if case == "no token":
                        os.rename(self.path("token-away"), self.path(".config/wrotate/claude-agent.env"))
    def test_an_undo_of_a_change_github_cannot_send_waits_uncounted(self):
        # Task 5 replaced R29's "Undo is not built yet": the undo is real (class Undo).
        self.go(dict(review_item("a" * 40, pr_url=PR_URL), status="shipping", plan=dict(good_plan(), undo=True)))
        it = self.it()
        self.assertEqual((it["status"], it["last_error"], fl.ship_stage(it)), ("shipping", fr.UNDO_NOT_YET, "undo-start"))
        self.assertEqual(it["attempts"], 0)
        self.assertEqual(self.procs.gh_calls(), []); self.assertEqual(self.procs.pushes(), [])
        self.assertFalse(hasattr(fr, "UNDO_LATER"))
    def test_no_pull_request_or_commit_to_put_live_is_stuck(self):
        for it in (dict(review_item("a" * 40), status="shipping"),
                   dict(review_item("a" * 40, pr_url="https://github.com/evil/x/pull/2"), status="shipping"),
                   dict(review_item("--admin", pr_url=PR_URL), status="shipping")):
            with self.subTest(it=(it["pr_url"], it["commit_sha"])):
                self.go(it)
                self.assertEqual(self.it()["status"], "stuck"); self.assertEqual(self.procs.gh_calls(), [])
    def test_a_ship_past_its_push_with_no_commit_on_record_is_stuck(self):
        self.go(dict(review_item("a" * 40, pr_url=PR_URL), status="shipping", ship={"stage": "deploying"}))
        self.assertEqual((self.it()["status"], self.it()["last_error"]), ("stuck", fr.LOST_TRACK))
        self.assertEqual(self.procs.gh_calls(), [])
        self.assertEqual([p["argv"][-1] for p in self.procs.pushes()], [":" + BRANCH])   # R4: only its branch goes


BAD = {"ok": False, "failures": ["The feed did not render.", "The stats page did not render."]}
PAGE_AT_M0 = "<p>wear count</p>\n"


class Undo(ShipBase):
    """D6: the undo commit R on main's tip, made from ship.prev, pushed
    straight to main (no force, no pull request), then its publish run and
    the live check; the owner's Undo ends dropped, an automatic one stuck
    with one email; a conflict is stuck with an email. git pushes run for
    real against the origin on disk."""
    def live_item(self, **ship):
        """An item that went live by the ship step (S on main), then the owner
        tapped Undo (factory_decide: live -> shipping, plan.undo = true)."""
        it = self.built()
        self.landed()
        record = dict({"stage": "done", "at": iso(NOW - timedelta(hours=2)), "sha": self.s, "prev": self.m0,
                       "stamped": "wristlog-v101", "check": {"ok": True, "at": iso(NOW), "failures": []}}, **ship)
        return dict(it, status="shipping", plan=dict(it["plan"], undo=True), ship=record, step_started_at=None)

    def failing(self, **rec):
        """A ship being watched whose first live check failed: the next failure undoes it."""
        return self.at("watching", check={"ok": False, "at": iso(NOW - timedelta(minutes=5)),
                                          "failures": BAD["failures"]}, **rec)

    def show(self, rev, path):
        return self.git("show", "%s:%s" % (rev, path), cwd=self.origin)

    def undo_record(self):
        return self.it()["ship"]["undo"]

    def assert_reverted(self, r, parent, sw_n, stamp):
        """R on main: the change gone, R's own stamps, on `parent`."""
        self.assertEqual(self.main(), r)
        self.assertEqual(self.git("rev-parse", r + "^", cwd=self.origin), parent)
        self.assertEqual(self.show(r, "index.html"),
                         (PAGE_AT_M0 + "<script>const APP_VERSION = '%s';</script>" % stamp).strip())
        self.assertEqual(self.show(r, "sw.js"), sw(sw_n).strip())
        self.assertEqual(self.git("log", "-1", "--format=%B", r, cwd=self.origin), fl.undo_message(good_plan(), UID))

    def assert_pushed_plainly(self):
        for push in self.procs.pushes():
            self.assertFalse(any("force" in a or a == "-f" or a.startswith("+") for a in push["argv"]), push["argv"])

    # the owner's Undo
    def test_an_owner_undo_lands_a_reverse_commit_and_ends_dropped(self):
        self.go_ship(self.live_item())
        undo = self.undo_record()
        r = undo["sha"]
        self.assert_reverted(r, self.s, 102, "18.10.00")
        (push,) = self.procs.pushes(":refs/heads/main")
        self.assertEqual(push["argv"], GIT_SAFE + ["-C", self.clone] + PUSH_ARGS[:-1] + [fr.PUSH_URL, r + ":refs/heads/main"])
        self.assert_pushed_plainly()
        self.assertEqual(self.procs.gh_calls(), [])                            # no pull request, no wait for checks
        self.assertEqual(undo, {"stage": "deploying", "at": iso(NOW), "sha": r, "prev": self.s, "stamped": "wristlog-v102"})
        it = self.it()
        self.assertEqual((it["status"], it["step_started_at"], it["last_error"], it["plan"]["undo"]),
                         ("shipping", iso(NOW), None, True))
        self.assertEqual(it["ship"]["sha"], self.s)                            # the ship's own record is kept
        # Ruling 6: S^1 does not resolve in the clone after the depth-1 fetch; ship.prev was used.
        self.assertEqual(subprocess.run(["git", "rev-parse", "--verify", "-q", self.s + "^1"], cwd=self.clone,
                                        env=self.git_env, capture_output=True).returncode, 1)
        # Its publish run, then the live check on the undo's version.
        self.again(5, gh={"list": gh_json(RUN_OK)})
        self.assertEqual((self.undo_record()["stage"], self.undo_record()["deployed_at"]),
                         ("watching", iso(NOW + timedelta(minutes=5))))
        (run,) = self.procs.gh_calls("list")
        self.assertIn(r, run["argv"])
        self.again(10)
        self.assertEqual(self.live_asked, ["wristlog-v102"])
        it = self.it()
        self.assertEqual((it["status"], it["pr_url"], it["last_error"], it["step_started_at"]),
                         ("dropped", None, "Undone on Dec 18.", None))
        self.assertNotIn("undo", it["plan"])                                   # read and cleared
        self.assertEqual(it["ship"]["undo"]["stage"], "done")
        self.assertEqual(it["ship"]["undo"]["check"], {"ok": True, "at": iso(NOW + timedelta(minutes=10)), "failures": []})
        self.assertEqual((self.ref(), self.ship_ref()), (None, None))          # ruling 7
        self.assertEqual(self.procs.email_calls(), [])                         # the owner asked for it: no email
        self.assertEqual(self.main(), r)
    def test_an_owner_undo_of_an_item_with_no_ship_record_uses_the_commit_before_it(self):
        # Put live before Phase 3 (or merged on GitHub): commit_sha and no ship.prev.
        it = self.live_item()
        it["ship"] = None
        self.go_ship(it)
        self.assert_reverted(self.undo_record()["sha"], self.s, 102, "18.10.00")
    def test_an_undo_whose_publish_failed_never_says_undone(self):
        # Fix 1 M6: the undo is on main but not on the site: stuck, one email, whoever asked.
        for who in ("owner", "automatic"):
            with self.subTest(who=who):
                self.reset_origin()
                self.live = [dict(BAD)]
                self.go_ship(self.live_item() if who == "owner" else self.failing())
                seen = []
                real = ft.run_process
                def run(argv, env, cwd, input_text, timeout_s):
                    if argv[0] == "python3":
                        seen.append((argv[2], input_text))
                    return real(argv, env, cwd, input_text, timeout_s)
                with mock.patch.object(ft, "run_process", run):
                    self.again(10, gh={"list": gh_json([{"status": "completed", "conclusion": "failure"}])})
                it = self.it()
                self.assertEqual((it["status"], it["last_error"], it["pr_url"]),
                                 ("stuck", "Put live; the undo was pushed but did not publish: it needs a look.", None))
                self.assertNotIn("ndone", it["last_error"])
                self.assertEqual(it["ship"]["undo"]["check"]["failures"], [fr.UNDO_NOT_REPUBLISHED])
                self.assertEqual(self.main(), self.undo_record()["sha"])       # recorded, never acted on again
                ((subject, body),) = seen
                self.assertEqual(subject, fr.UNDO_MAIL_UNPUBLISHED)
                self.assertEqual(body.splitlines()[1], fr.UNDO_UNPUBLISHED)    # after the idea line
                self.assertEqual((self.ref(), self.ship_ref()), (None, None))
    def test_an_undo_whose_own_check_fails_records_it_and_acts_no_more(self):
        old = "The live site still serves wristlog-v101, not wristlog-v102 yet."
        for minutes, answer in ((5, old), (20, old), (5, "The feed did not show.")):
            with self.subTest(minutes=minutes, answer=answer):
                self.reset_origin()
                _drop_marks(self)
                self.go_ship(self.live_item())
                self.again(1, gh={"list": gh_json(RUN_OK)})
                self.live = [{"ok": False, "failures": [answer]}]
                self.again(1 + minutes)
                it = self.it()
                if answer == old and minutes == 5:                             # not served yet: waited out
                    self.assertEqual((it["status"], self.undo_record()["stage"]), ("shipping", "watching"))
                    continue
                self.assertEqual(it["ship"]["undo"]["check"]["failures"], [answer])
                self.assertEqual(len(self.procs.pushes(":refs/heads/main")), 0)
                if answer == old:
                    # Final wave N5: the undo's version never reached the site: as M6.
                    self.assertEqual((it["status"], it["last_error"]), ("stuck", fr.UNDO_UNPUBLISHED))
                    (mail,) = self.procs.email_calls()
                    self.assertEqual(mail["argv"][2], fr.UNDO_MAIL_UNPUBLISHED)
                else:
                    # Fix 1 I2: the check after an owner's undo is kept in ship.undo.check only.
                    self.assertEqual((it["status"], it["last_error"]), ("dropped", "Undone on Dec 18."))
    def test_a_cancelled_run_of_the_undo_is_waited_for(self):
        # Ruling 5 holds for the undo's own run too.
        self.go_ship(self.live_item())
        self.again(10, gh={"list": gh_json([{"status": "completed", "conclusion": "cancelled"}])})
        self.assertEqual((self.it()["status"], self.undo_record()["stage"]), ("shipping", "deploying"))
    def test_an_undo_with_nothing_left_to_take_back_pushes_nothing(self):
        # The owner already put main back by hand: nothing to push, the undo is done.
        it = self.live_item()
        back = self.move_main({"index.html": PAGE_AT_M0 + APP_LINE})
        self.go_ship(it)
        self.assertEqual((self.main(), self.procs.pushes(":refs/heads/main")), (back, []))
        self.assertEqual((self.it()["status"], self.it()["last_error"]), ("dropped", "Undone on Dec 18."))

    # the automatic undo
    def test_a_second_failed_check_undoes_it_by_itself_with_one_email(self):
        self.live = [dict(BAD)]
        self.go_ship(self.failing())
        undo = self.undo_record()
        self.assertEqual((undo["auto"], undo["reason"], undo["stage"]), (True, "The feed did not render.", "deploying"))
        self.assert_reverted(undo["sha"], self.s, 102, "18.10.00")
        it = self.it()
        self.assertEqual((it["status"], it["plan"]["undo"], it["last_error"]), ("shipping", True, None))
        self.assertIn("undo", self.line)
        self.again(5, gh={"list": gh_json(RUN_OK)})
        self.again(10)
        it = self.it()
        self.assertEqual((it["status"], it["pr_url"], it["last_error"]),
                         ("stuck", None, "Put live and undone by itself on Dec 18: the feed did not render."))
        self.assertNotIn("undo", it["plan"])
        (mail,) = self.procs.email_calls()
        self.assertEqual(mail["argv"][:2], ["python3", self.path(".local/share/wrotate-agents/send-agent-email.py")])
        self.assertEqual((mail["argv"][2], mail["argv"][3]), (fr.UNDO_MAIL_AUTO, "-"))
        self.assertEqual(mail["env"], {"HOME": self.home, "PATH": fl.AGENT_PATH})
        self.assertEqual((self.ref(), self.ship_ref()), (None, None))
        # One email: the end is written once, so later ticks send nothing.
        self.again(15)
        self.assertEqual(self.procs.email_calls(), [])
    def test_the_email_says_what_failed_in_plain_lines(self):
        self.live = [dict(BAD)]
        self.go_ship(self.failing())
        self.again(5, gh={"list": gh_json(RUN_OK)})
        seen = []
        real = ft.run_process
        def run(argv, env, cwd, input_text, timeout_s):
            if argv[0] == "python3":
                seen.append(input_text)
            return real(argv, env, cwd, input_text, timeout_s)
        with mock.patch.object(ft, "run_process", run):
            self.again(10)
        (body,) = seen
        self.assertIn("The feed did not render.", body)
        self.assertIn(ITEM_TEXT[:20], body)
        for line in body.splitlines():
            self.assertNotIn("\u2014", line)
        self.assertNotIn(PASS, body)
    def test_a_failed_publish_run_undoes_it_by_itself(self):
        runs = [{"status": "completed", "conclusion": "failure"}]
        self.go_ship(self.at("deploying"), gh={"list": gh_json(runs)})
        self.assertEqual(self.main(), self.undo_record()["sha"])
        self.assertEqual(self.undo_record()["reason"], fr.RUN_FAILED)
        self.assertIn("it ended as failure", self.line)

    # Review Focus 4: the owner pushes to main while an automatic undo is due
    def test_an_owner_push_on_top_is_kept_and_the_undo_lands_on_it(self):
        it = self.failing()
        on_top = self.move_main({"README.md": "two\n", "sw.js": sw(105)})
        self.live = [dict(BAD)]
        self.go_ship(it)
        r = self.undo_record()["sha"]
        self.assert_reverted(r, on_top, 106, "18.10.00")
        self.assertEqual(self.show(r, "README.md"), "two")
        self.assert_pushed_plainly()
    def test_a_conflict_is_stuck_with_a_plain_sentence_and_an_email_and_never_forced(self):
        for who in ("automatic", "owner"):
            with self.subTest(who=who):
                self.reset_origin()
                it = self.failing() if who == "automatic" else self.live_item()
                self.git("update-ref", "refs/factory/" + UID, self.s, cwd=self.clone)
                self.git("update-ref", "refs/factory-ship/" + UID, self.s, cwd=self.clone)
                on_top = self.move_main({"index.html": "<p>wear count: 4</p>\n" + APP_LINE})
                self.live = [dict(BAD)]
                self.go_ship(it)
                it = self.it()
                self.assertEqual((self.ref(), self.ship_ref()), (None, None))  # ruling 7: stuck is an end
                self.assertEqual((it["status"], it["last_error"], it["pr_url"]),
                                 ("stuck", "This could not be undone by itself: main changed on top of it.", None))
                self.assertEqual(fr.UNDO_CONFLICT, "This could not be undone by itself: main changed on top of it.")
                self.assertEqual((self.main(), self.procs.pushes(":refs/heads/main")), (on_top, []))
                self.assert_pushed_plainly()
                (mail,) = self.procs.email_calls()
                self.assertEqual(mail["argv"][2], fr.UNDO_MAIL_FAILED)
                self.assertNotIn("undo", it["plan"])
    def test_main_moving_just_before_the_undo_push_makes_it_again_on_the_new_tip(self):
        moved = []
        def on_push(argv):
            if argv[-1].endswith(":refs/heads/main") and not moved:
                moved.append(self.move_main({"README.md": "two\n"}))           # the owner, just then
        self.go_ship(self.live_item(), on_push=on_push)
        self.assertEqual(len(self.procs.pushes(":refs/heads/main")), 2)
        self.assert_reverted(self.undo_record()["sha"], moved[0], 102, "18.10.00")
        self.assert_pushed_plainly()

    # never pushed twice
    def test_an_undo_found_already_pushed_after_a_dead_tick_is_never_pushed_twice(self):
        for case in ("tip is R", "owner pushed on top of R", "never landed"):
            with self.subTest(case=case):
                self.reset_origin()
                it = self.live_item()
                self.use(FakeDB(items=[it]), ReviewRouter())
                made = fr.make_undo_commit(ft, it, self.s, self.m0, NOW)
                self.assertEqual(made[0], "ok", made)
                r = made[1]
                it["ship"] = dict(it["ship"], undo={"pushing": True, "sha": r, "prev": self.s, "stamped": made[3]})
                if case != "never landed":
                    self.git("fetch", "-q", self.clone, r, cwd=self.origin)
                    self.git("merge", "-q", "--ff-only", "FETCH_HEAD", cwd=self.origin)
                if case == "owner pushed on top of R":
                    self.move_main({"README.md": "two\n"})
                self.go_ship(it)
                pushes = self.procs.pushes(":refs/heads/main")
                self.assertEqual(len(pushes), 1 if case == "never landed" else 0)
                undo = self.undo_record()
                self.assertEqual((undo["stage"], undo["sha"], "pushing" in undo), ("deploying", r, False))
                self.assertEqual(self.it()["status"], "shipping")
    def test_an_undo_push_that_cannot_be_told_either_way_waits_with_its_mark(self):
        it = self.live_item()
        it["ship"] = dict(it["ship"], undo={"pushing": True, "sha": "d" * 40, "prev": self.s, "stamped": None})
        with mock.patch.object(fr, "PUSH_URL", "file://" + self.path("no-such-origin")):
            self.go_ship(it)
        it = self.it()
        self.assertEqual((it["status"], it["last_error"], it["ship"]["undo"]["pushing"]),
                         ("shipping", fr.UNDO_NOT_YET, True))
        self.assertEqual(self.procs.pushes(), [])
    def test_an_undo_that_may_have_landed_never_says_the_change_is_still_live(self):
        # Final wave N6.
        it = self.live_item()
        it["ship"] = dict(it["ship"], undo={"pushing": True, "sha": "d" * 40, "prev": self.s, "stamped": None,
                                            "auto": True, "reason": "The feed did not show.",
                                            "held_since": iso(NOW - timedelta(minutes=31))})
        seen = []
        real = fr._mail
        def mail(t, it, now, subject, lines, mark=None):
            seen.append((subject, "\n".join(lines)))
            return real(t, it, now, subject, lines, mark=mark)
        with mock.patch.object(fr, "PUSH_URL", "file://" + self.path("no-such-origin")), \
                mock.patch.object(fr, "_mail", mail):
            self.go_ship(it)
        ((subject, body),) = seen
        self.assertEqual(subject, fr.UNDO_MAIL_FAILED)
        self.assertIn("The change may still be on the live site", body)
        self.assertNotIn("is still on the live site", body)
    def test_github_unreadable_after_the_undo_push_says_so_and_does_not_wait_for_ever(self):
        # Final wave R1, the undo's side.
        for minutes, stamped in ((10, True), (31, True), (31, False)):
            with self.subTest(minutes=minutes, stamped=stamped):
                self.reset_origin()
                _drop_marks(self)
                it = self.live_item()
                undo = {"stage": "deploying", "at": iso(NOW - timedelta(minutes=minutes)), "sha": self.s, "prev": self.m0,
                        "stamped": "wristlog-v102" if stamped else None}
                it["ship"] = dict(it["ship"], undo=undo)
                self.go_ship(it, gh={"list": FakeProc(rc=1, err="HTTP 502")})
                it = self.it()
                if minutes == 31 and stamped:
                    self.assertEqual((self.undo_record()["stage"], it["last_error"]), ("watching", None))
                    continue
                self.assertEqual((it["status"], self.undo_record()["stage"], it["last_error"]),
                                 ("shipping", "deploying", fr.GITHUB_UNREACHABLE))
                mails = self.procs.email_calls()
                self.assertEqual([m["argv"][2] for m in mails], [fr.UNREAD_MAIL] if minutes == 31 else [])
    def test_a_wait_that_is_over_is_not_emailed_later(self):
        # Final wave N3: a waiting email of a wait is dropped at the item's end; an end email is not.
        folder = self.path(".local/share/wrotate-factory")
        for kind in ("unchecked", "undo-held", "unread", "end"):
            fb.write_private(os.path.join(folder, "mail-pending-%s-%s.json" % (UID, kind)), "{}")
        fb.write_private(os.path.join(folder, "mail-unchecked-" + UID))
        self.use(FakeDB(items=[]), ReviewRouter())
        fr._at_end(ft, UID)
        self.assertEqual(sorted(n for n in os.listdir(folder) if n.startswith("mail-")),
                         ["mail-pending-%s-end.json" % UID])
    def test_a_waiting_email_is_kept_before_its_send_and_private(self):
        # Final wave R6 and R7.
        folder = self.path(".local/share/wrotate-factory")
        self.use(FakeDB(items=[]), ReviewRouter())
        during = []
        real = ft.run_process
        def run(argv, env, cwd, input_text, timeout_s):
            if argv[0] == "python3":
                during.append(sorted(n for n in os.listdir(folder) if n.startswith("mail-")))
            return real(argv, env, cwd, input_text, timeout_s)
        with mock.patch.object(ft, "run_process", run):
            fr._mail(ft, dict(item(UID, "shipping"), text="x"), NOW, "s", ["a line"], mark="unread")
        self.assertEqual(during, [["mail-pending-%s-unread.json" % UID, "mail-unread-" + UID]])
        self.assertEqual(sorted(n for n in os.listdir(folder) if n.startswith("mail-")), ["mail-unread-" + UID])
        self.assertEqual(stat.S_IMODE(os.stat(os.path.join(folder, "mail-unread-" + UID)).st_mode), 0o600)
        self.use(FakeDB(items=[]), ReviewRouter(FakeProc(rc=1)))
        fr._mail(ft, dict(item(UID, "shipping"), text="x"), NOW, "s", ["a line"])
        self.assertEqual(stat.S_IMODE(os.stat(os.path.join(folder, "mail-pending-%s-end.json" % UID)).st_mode), 0o600)
        marker = os.path.join(folder, "mode-check.marker")
        self.assertTrue(ft._hourly(marker))
        self.assertEqual(stat.S_IMODE(os.stat(marker).st_mode), 0o600)
    def test_a_failing_email_is_tried_six_times_at_most_stamped_before_each_send(self):
        # Final wave N4.
        folder = self.path(".local/share/wrotate-factory")
        path = os.path.join(folder, "mail-pending-%s-end.json" % UID)
        fb.write_private(path, json.dumps({"subject": "s", "body": "b\n", "since": iso(NOW), "tried": iso(NOW), "tries": 1}))
        stamps = []
        def run(argv, env, cwd, input_text, timeout_s):
            with open(path) as fh:
                stamps.append(json.load(fh)["tries"])
            return {"rc": 1, "out": "", "err": "", "timed_out": False}
        with mock.patch.object(ft, "run_process", run):
            for hour in range(1, 7):
                line = fr.retry_mail(ft, NOW + timedelta(hours=hour, minutes=1))
        self.assertEqual(stamps, [2, 3, 4, 5, 6])                              # stamped before each send
        self.assertEqual(line, "email for %s given up after 6 tries" % UID)
        self.assertFalse(os.path.exists(path))
        with open(path, "w") as fh:
            fh.write("not json")
        self.assertEqual(fr.retry_mail(ft, NOW), "email for %s dropped: its waiting file could not be read" % UID)
        self.assertFalse(os.path.exists(path))
    def test_a_push_github_refused_waits_and_says_why(self):
        for err, note in (("HTTP 500", fr.UNDO_NOT_YET), ("fatal: could not read Username", fr.NOT_SIGNED_IN)):
            with self.subTest(err=err):
                self.reset_origin()
                self.go_ship(self.live_item(), fail_push={":refs/heads/main": FakeProc(rc=1, err=err)})
                it = self.it()
                self.assertEqual((it["status"], it["last_error"], fl.ship_stage(it)), ("shipping", note, "undo-start"))
                self.assertNotIn("pushing", it["ship"]["undo"])
                self.assertEqual(self.main(), self.s)
                self.again(5)                                                  # GitHub is back: it lands
                self.assertEqual(self.main(), self.undo_record()["sha"])
    def test_an_undo_that_cannot_be_pushed_for_30_minutes_emails_once_and_keeps_trying(self):
        # Fix 1 I3: the broken change is still live; the owner hears of it once.
        refused = {":refs/heads/main": FakeProc(rc=1, err="fatal: could not read Username")}
        self.live = [dict(BAD)]
        self.go_ship(self.failing(), fail_push=dict(refused))
        self.assertEqual(self.undo_record()["held_since"], iso(NOW))
        mails = []
        for minutes in (5, 25, 30, 35, 60):
            self.again(minutes, fail_push=dict(refused))
            mails += self.procs.email_calls()
            it = self.it()
            self.assertEqual((it["status"], it["last_error"], fl.ship_stage(it)), ("shipping", fr.NOT_SIGNED_IN, "undo-start"))
            self.assertEqual(it["attempts"], 0)
            self.assertEqual(len(mails), 0 if minutes < 30 else 1)
            self.assertEqual(self.main(), self.s)
        (mail,) = mails
        self.assertEqual(mail["argv"][2], fr.UNDO_MAIL_FAILED)
        # Signed in again: it lands, then ends; its own end email still goes.
        self.again(65)
        self.assertEqual(self.main(), self.undo_record()["sha"])
        self.assertNotIn("held_since", self.undo_record())
        self.again(70, gh={"list": gh_json(RUN_OK)})
        self.again(75)
        (end,) = self.procs.email_calls()
        self.assertEqual(end["argv"][2], fr.UNDO_MAIL_AUTO)
        self.assertEqual(self.it()["status"], "stuck")
        self.assertFalse(os.path.lexists(self.path(".local/share/wrotate-factory/mail-undo-held-" + UID)))  # M12
    def test_an_email_that_fails_is_logged_and_tried_again_once_an_hour(self):
        # Fix 1 I4: a failed send is logged (never its command line) and kept for a later try.
        self.live = [dict(BAD)]
        self.go_ship(self.failing())
        self.again(5, gh={"list": gh_json(RUN_OK)})
        db = self.db
        for case in ("exit", "timeout"):
            with self.subTest(case=case):
                proc = FakeProc(rc=1, err="secret-ish " + PASS) if case == "exit" else FakeProc(hang=True)
                self.use(db, ReviewRouter(proc, gh=self.answers(None), real_push=True))
                if case == "exit":
                    later = (NOW + timedelta(minutes=10)).astimezone(timezone.utc)
                    with mock.patch.object(ft, "_now", lambda: later):
                        ft.tick(later)
                    self.assertEqual(self.it()["status"], "stuck")
                else:                                                          # the hourly try, timing out
                    fr.retry_mail(ft, NOW + timedelta(minutes=75))
                log = self.log_text()
                self.assertIn("email for %s not sent: " % UID + ("the mailer ended with exit 1" if case == "exit"
                                                                    else "the mailer took longer than 60 s"), log)
                self.assertNotIn(PASS, log)
                self.assertNotIn("send-agent-email", log)
        pending = [n for n in os.listdir(self.path(".local/share/wrotate-factory")) if n.startswith("mail-pending-")]
        self.assertEqual(pending, ["mail-pending-%s-end.json" % UID])
        # Not again within the hour; then once, and gone when it went.
        self.use(db, ReviewRouter(gh=self.answers(None), real_push=True))
        self.assertEqual(fr.retry_mail(ft, NOW + timedelta(minutes=100)), "")
        self.assertEqual(self.procs.email_calls(), [])
        self.assertEqual(fr.retry_mail(ft, NOW + timedelta(minutes=140)), "email for %s sent on a later try" % UID)
        (mail,) = self.procs.email_calls()
        self.assertEqual(mail["argv"][2], fr.UNDO_MAIL_AUTO)
        self.assertEqual(fr.retry_mail(ft, NOW + timedelta(minutes=300)), "")
        self.assertEqual(len(self.procs.email_calls()), 1)
        # Given up after three days.
        fr._mail(ft, self.it(), NOW, "subject", ["a line"])                    # sent: nothing kept
        self.use(db, ReviewRouter(FakeProc(rc=1), FakeProc(rc=1), gh=self.answers(None), real_push=True))
        fr._mail(ft, self.it(), NOW, "subject", ["a line"])
        self.assertEqual(fr.retry_mail(ft, NOW + timedelta(days=3, minutes=1)),
                         "email for %s given up after 3 days" % UID)
        self.assertEqual([n for n in os.listdir(self.path(".local/share/wrotate-factory")) if n.startswith("mail-pending-")], [])
    def test_the_tick_tries_a_failed_email_again(self):
        self.use(FakeDB(items=[]), FakePopen())
        with open(self.path(".local/share/wrotate-factory/mail-pending-%s-end.json" % UID), "w") as fh:
            json.dump({"subject": "s", "body": "b\n", "since": iso(NOW - timedelta(hours=2)),
                       "tried": iso(NOW - timedelta(hours=2))}, fh)
        ft.tick()
        (mail,) = self.procs.email_calls()
        self.assertEqual(mail["argv"][2:], ["s", "-"])
        self.assertIn("sent on a later try", self.log_text())
    def test_an_undo_whose_record_does_not_match_main_is_stuck_and_pushes_nothing(self):
        # Fix 1 M7: ship.prev must be the commit S sits on.
        it = self.live_item(prev=self.change({"README.md": "elsewhere\n"}, ref=False))
        self.go_ship(it)
        it = self.it()
        self.assertEqual((it["status"], it["last_error"]),
                         ("stuck", "This could not be undone by itself: the change on main does not follow the commit on record."))
        self.assertEqual((self.main(), self.procs.pushes(":refs/heads/main")), (self.s, []))
    def test_an_undo_past_its_push_with_no_commit_on_record_does_not_claim_it_is_still_live(self):
        # Fix 1 M11.
        seen = []
        real = ft.run_process
        def run(argv, env, cwd, input_text, timeout_s):
            if argv[0] == "python3":
                seen.append(input_text)
            return real(argv, env, cwd, input_text, timeout_s)
        for stage in ("deploying", "watching"):
            with self.subTest(stage=stage):
                seen.clear()
                self.reset_origin()
                it = self.live_item()
                it["ship"] = dict(it["ship"], undo={"stage": stage, "sha": "not a sha", "auto": True, "reason": "x"})
                with mock.patch.object(ft, "run_process", run):
                    self.go_ship(it)
                it = self.it()
                self.assertEqual((it["status"], it["last_error"]),
                                 ("stuck", "The undo may have gone out but the Mac lost track of it; it needs a look."))
                (body,) = seen
                self.assertNotIn("still on the live site", body)
                self.assertNotIn("still live", body)
    def test_a_stale_undo_carries_on_and_never_goes_back_to_ready(self):
        it = dict(self.live_item(), step_started_at=iso(NOW - timedelta(minutes=45)))
        it["ship"] = dict(it["ship"], undo={"pushing": True, "sha": "d" * 40, "prev": self.s})
        self.go_ship(it)
        it = self.it()
        self.assertEqual((it["status"], it["last_error"], it["ship"]["undo"]["pushing"]),
                         ("shipping", "The undo stopped part-way; carrying on.", True))
        self.assertEqual(ft.UNDO_CARRYING_ON, "The undo stopped part-way; carrying on.")
        self.never_ready()

    # Pause (S2): every undo goes on
    def test_an_undo_runs_while_paused(self):
        self.go_ship(self.live_item(), state={"paused": True})
        r = self.undo_record()["sha"]
        self.assertEqual(self.main(), r)
        self.again(5, gh={"list": gh_json(RUN_OK)})
        self.again(10)
        self.assertEqual(self.it()["status"], "dropped")
        self.assertTrue(self.db.state["paused"])
    def test_an_automatic_undo_runs_while_paused(self):
        self.live = [dict(BAD)]
        self.go_ship(self.failing(), state={"paused": True})
        self.assertEqual(self.main(), self.undo_record()["sha"])

    # one ship at a time: no new ship starts while an undo is under way
    def test_a_ship_waits_while_an_undo_is_under_way(self):
        other = dict(item(UID2, "shipping", age_min=60 * 48), plan=good_plan(undo=True), pr_url=None,
                     ship={"undo": {"stage": "deploying", "sha": "d" * 40, "at": iso(NOW)}})
        self.go_ship(self.built(), more=[other], gh={"list": gh_json([])})
        self.assertEqual((self.it()["last_error"], self.main()), (fr.OTHER_IN_FLIGHT, self.m0))


class LiveCheckInTheTick(ShipBase):
    """The ship step with the real live_check (node faked): ruling 12 and
    Review Focus 3, a failing site before a ship starts nothing and blames
    nothing on the item; after the push the check is told the version."""
    def setUp(self):
        super().setUp()
        p = mock.patch.object(ft, "live_check", REAL_LIVE_CHECK)
        p.start(); self.addCleanup(p.stop)
        self.script = self.write("bin/live-check.mjs", "// the check\n")
        p = mock.patch.object(ft, "LIVE_CHECK_SCRIPT", self.script)
        p.start(); self.addCleanup(p.stop)
        os.makedirs(self.path(".local/share/wrotate-factory/tools"))
        self.write(".config/wrotate/test-account.env", "WROTATE_TEST_PASS=%s\n" % PASS)

    def tick_with(self, it, node, gh=None):
        self.use(FakeDB(items=[it]), ReviewRouter(node, gh=self.answers(gh), real_push=True))
        self.line = ft.tick()
        return [c for c in self.procs.calls if c["argv"][0] == ft.NODE]

    def test_a_failing_site_before_the_ship_starts_nothing(self):
        (node,) = self.tick_with(self.built(attempts=1), FakeProc(out=json.dumps(BAD)))
        self.assertNotIn("LIVE_SW", node["env"])
        it = self.it()
        self.assertEqual((it["status"], it["attempts"], it["ship"], it["last_error"]),
                         ("shipping", 1, None, fr.LIVE_FAILED_BEFORE))
        self.assertEqual((self.procs.pushes(), self.main()), ([], self.m0))
        self.assertNotIn(PASS, self.log_text() + json.dumps([c[2:] for c in self.db.calls], default=str))
    def test_a_check_that_cannot_run_before_the_ship_starts_nothing(self):
        for name, proc in (("no tools", None), ("crash", FakeProc(rc=1, err="Error: browserType.launch")),
                           ("no line", FakeProc(out=""))):
            with self.subTest(case=name):
                self.reset_origin()
                tools = self.path(".local/share/wrotate-factory/tools")
                if name == "no tools":
                    shutil.rmtree(tools)
                else:
                    os.makedirs(tools, exist_ok=True)
                calls = self.tick_with(self.built(), proc or FakeProc(out='{"ok": true, "failures": []}'))
                self.assertEqual(len(calls), 0 if name == "no tools" else 1)
                self.assertEqual((self.it()["last_error"], self.procs.pushes()), (fr.LIVE_DID_NOT_RUN, []))
    def test_a_passing_site_lets_the_ship_go_and_the_watch_asks_for_its_version(self):
        self.tick_with(self.built(), FakeProc(out='{"ok": true, "failures": []}'))
        self.assertEqual(self.main(), self.s)
        it = self.it()
        it["ship"] = dict(it["ship"], stage="watching", deployed_at=iso(NOW))
        (node,) = self.tick_with(it, FakeProc(out='{"ok": true, "failures": []}'))
        self.assertEqual(node["env"]["LIVE_SW"], "wristlog-v101")
        self.assertEqual(self.it()["status"], "live")


class ClosePr(ReviewBase):
    def dropped(self, **over):
        return dict(review_item("a" * 40, pr_url=PR_URL), status="dropped", **over)
    def test_a_dropped_item_with_a_pull_request_is_closed(self):
        self.git("update-ref", "refs/factory/" + UID, self.base, cwd=self.clone)
        self.go(self.dropped(), gh={"close": FakeProc(out="closed")})
        (close,) = self.procs.gh_calls()
        self.assertEqual(close["argv"], [fr.GH, "pr", "close", PR_URL, "--repo", "odrunner/wristlog", "--delete-branch"])
        it = self.it()
        self.assertEqual((it["status"], it["pr_url"], it["last_error"]), ("dropped", None, None))
        self.assertIsNone(self.ref())
        gets = [c[2] for c in self.db.calls if c[0] == "GET" and c[1] == "factory_items"]
        self.assertIn({"status": "eq.dropped", "pr_url": "not.is.null", "order": "created_at"}, gets)
    def test_a_closed_pull_request_takes_its_stuck_sentence_with_it(self):
        # Final wave, I2: the tab shows a dropped item's last_error; "drop this item" is done.
        self.go(self.dropped(last_error=fr.CHECKS_RED + "e2e." + fr.DROP_TO_CLOSE), gh={"close": FakeProc(out="closed")})
        self.assertEqual((self.it()["status"], self.it()["pr_url"], self.it()["last_error"]), ("dropped", None, None))
    def test_an_already_closed_one_counts_as_closed(self):
        self.go(self.dropped(), gh={"close": FakeProc(rc=1, err="can't be closed"), "view": gh_json({"state": "CLOSED"})})
        self.assertEqual((self.it()["status"], self.it()["pr_url"], self.it()["last_error"]), ("dropped", None, None))
    def test_an_already_merged_one_is_live_not_closed(self):
        # M4
        self.go(self.dropped(), gh={"close": FakeProc(rc=1, err="can't be closed"),
                                    "view": gh_json({"state": "MERGED", "mergeCommit": {"oid": MERGE_OID}})})
        it = self.it()
        self.assertEqual((it["status"], it["commit_sha"], it["pr_url"], it["last_error"]),
                         ("live", MERGE_OID, PR_URL,
                          "This was dropped after its pull request had already been merged; it is live."))
        self.assertEqual(self.item_patches()[-1][2], {"id": "eq." + UID, "status": "eq.dropped", "pr_url": "not.is.null"})
        self.assertNotIn("closed", self.line.split(":", 1)[1])
    def test_an_undone_item_is_never_turned_live_again(self):
        # D6: its pull request was merged when it went live; the undo took it back.
        for undo in ({"plan": dict(good_plan(), undo=True)}, {"ship": {"stage": "done", "undo": {"stage": "done"}}}):
            with self.subTest(undo=undo):
                self.go(self.dropped(last_error="Undone on Dec 18.", **undo),
                        gh={"close": FakeProc(rc=1, err="can't be closed"),
                            "view": gh_json({"state": "MERGED", "mergeCommit": {"oid": MERGE_OID}})})
                it = self.it()
                self.assertEqual((it["status"], it["pr_url"], it["last_error"], it["commit_sha"]),
                                 ("dropped", None, "Undone on Dec 18.", "a" * 40))
                self.assertEqual(self.procs.gh_calls(), [])
    def test_a_close_that_fails_still_frees_the_queue(self):
        self.go(self.dropped(), gh={"close": FakeProc(rc=1, err="HTTP 502"), "view": FakeProc(rc=1, err="HTTP 502")})
        it = self.it()
        self.assertEqual((it["status"], it["pr_url"], it["last_error"]), ("dropped", None, fr.NOT_CLOSED))
        self.assertIn("502", self.line)


if __name__ == "__main__":
    unittest.main(verbosity=1)
