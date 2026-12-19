"""Pure helpers for the AI factory job: no IO, no network, no subprocess.
Tests: scripts/test-factory.py"""
from __future__ import annotations

import json
import re
from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

PACIFIC = ZoneInfo("America/Los_Angeles")
AGENT_PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"


def agent_env(home: str, token: str) -> dict[str, str]:
    """The whole environment an agent gets. Built from nothing, never from
    os.environ, so an ANTHROPIC_API_KEY can never reach `claude` and bill."""
    return {"HOME": home, "PATH": AGENT_PATH, "CLAUDE_CODE_OAUTH_TOKEN": token}


def _pacific_day(iso: str):
    if iso.endswith("Z"):
        iso = iso[:-1] + "+00:00"
    # Postgres drops trailing zeros; Python 3.9 parses only 3 or 6 fraction digits.
    iso = re.sub(r"\.(\d{1,6})", lambda m: "." + m.group(1).ljust(6, "0"), iso)
    t = datetime.fromisoformat(iso)
    if t.tzinfo is None:
        t = t.replace(tzinfo=timezone.utc)
    return t.astimezone(PACIFIC).date()


def budget_ok(runs_today: list[dict], now: datetime, max_builds: int | None = None) -> tuple[bool, str]:
    """May another builder start? Counts builder runs on today's Pacific day.
    max_builds None = no cap (the plan cannot bill; there is no dollar cap)."""
    if max_builds is None:
        return True, ""
    today = now.astimezone(PACIFIC).date()
    builds = sum(1 for r in runs_today
                 if r.get("role") == "builder" and _pacific_day(r["started_at"]) == today)
    if builds >= max_builds:
        return False, f"{builds} builds today already reach the limit of {max_builds} a day (Pacific time)"
    return True, ""


def parse_agent_result(stdout: str) -> dict:
    """Read what `claude -p` printed: one JSON object (--output-format json)
    or one JSON event per line (--output-format stream-json --verbose, which
    builders use), where the last line of type "result" is that same object.
    Anything else, or a stream with no result line, is a failed run."""
    data = None
    try:
        data = json.loads(stdout)
    except ValueError:
        for line in stdout.splitlines():
            try:
                event = json.loads(line)
            except ValueError:
                continue
            if isinstance(event, dict) and event.get("type") == "result":
                data = event
    if not isinstance(data, dict):
        return {"ok": False, "cost_usd": 0.0, "limit_hit": False, "text": stdout.strip()}
    text = str(data.get("result") or "")
    is_error = bool(data.get("is_error"))
    try:
        cost = float(data.get("total_cost_usd") or 0.0)
    except (TypeError, ValueError):
        cost = 0.0
    # A run that stopped for another reason than finishing (error_max_turns,
    # error_during_execution) is not ok even when is_error is false.
    return {"ok": not is_error and data.get("subtype") in (None, "success"),
            "cost_usd": cost,
            # Until a real refusal's text is captured: an error that mentions a limit.
            "limit_hit": is_error and "limit" in text.lower(),
            "text": text}


def backoff_until(limit_hits_today: int, now: datetime) -> datetime:
    """When to try again after a usage-limit refusal: 30 min after the first,
    60 min after the second, the next Pacific midnight after that."""
    if limit_hits_today <= 1:
        return now + timedelta(minutes=30)
    if limit_hits_today == 2:
        return now + timedelta(minutes=60)
    tomorrow = now.astimezone(PACIFIC).date() + timedelta(days=1)
    return datetime.combine(tomorrow, time(0, 0), tzinfo=PACIFIC)
