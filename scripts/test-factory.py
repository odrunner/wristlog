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


if __name__ == "__main__":
    unittest.main(verbosity=1)
