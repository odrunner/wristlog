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


# The tools each role is offered (--tools is the whole set, not a permission
# rule). Only the planner exists in Phase 1; an unknown role is an error.
ROLE_TOOLS = {"planner": "Read,Glob,Grep,Write"}
AGENT_MODEL = "claude-fable-5-2"


def agent_argv(role: str, claude_bin: str, settings_path: str, model: str = AGENT_MODEL) -> list:
    """The command line for one headless agent run. The prompt goes on stdin,
    never on the command line (where `ps` would show it)."""
    if role not in ROLE_TOOLS:
        raise ValueError(f"no agent role {role!r}")
    return [claude_bin, "-p", "--model", model, "--output-format", "json",
            "--tools", ROLE_TOOLS[role], "--permission-mode", "dontAsk",
            "--setting-sources", "project", "--strict-mcp-config", "--settings", settings_path]


# THE BUILDER'S START. The runner and containment-check.sh both build it here,
# so what the check proves is exactly what a builder runs with.
# --tools is the builder's whole tool set: without it a headless agent is also
# offered subagents, web tools, scheduling and more (--allowedTools only adds
# permission rules; it takes no tool away).
BUILDER_TOOLS = "Read,Edit,Write,Glob,Grep,Bash"
# The shell commands on the builder's allowlist: the test suites, the design-
# system counters, ds-stamp (run after an edit of design-system.css or
# model-page.js, or a unit test fails on a stale stamp) and the four git
# commands it needs.
# No browser tests: they need a local server and the box has no local ports
# (the pull-request job runs them).
BUILDER_COMMANDS = (
    "Bash(npm test:*)", "Bash(npm run test:coverage:*)", "Bash(npm run test:functions:*)",
    "Bash(node scripts/ds-count.mjs:*)", "Bash(node scripts/ds-buttons.mjs:*)",
    "Bash(node scripts/ds-shapes.mjs:*)", "Bash(node scripts/ds-stamp.mjs:*)",
    "Bash(git add:*)", "Bash(git commit:*)", "Bash(git status:*)", "Bash(git diff:*)")
# Denied by name as a second lock behind --tools (a subagent would run where no
# check looks; the web tools run outside the sandbox), and the owner's
# ~/.claude (settings, transcripts, memory). `~` is the agent's HOME, which
# agent_env() sets to the real home, as builder-settings.json assumes.
BUILDER_DENY_TOOLS = ("Read(~/.claude/**)", "Edit(~/.claude/**)", "Task", "Agent", "WebFetch", "WebSearch")
# A folder the rules can name safely: absolute, and no character that ends or
# widens a rule (space, comma, parentheses, glob signs, a home sign).
_PLAIN_PATH = re.compile(r"/[A-Za-z0-9._@+/-]+")


def builder_argv(worktree: str, settings_path: str, extra_allowed: tuple = (),
                 claude_bin: str = "/opt/homebrew/bin/claude", model: str = AGENT_MODEL) -> list:
    """The full `claude` command line for a builder in `worktree`, without the
    prompt (the runner writes it on stdin). Read and Edit are pinned to the
    worktree (Edit rules cover the Write tool; a path rule on Write never
    matches, so there is none). `extra_allowed` is only for the containment
    check's probes: appended to the allowlist, nothing else changes."""
    if not isinstance(worktree, str) or not _PLAIN_PATH.fullmatch(worktree):
        raise ValueError(f"not a plain absolute folder: {worktree!r}")
    parts = [p for p in worktree.split("/") if p not in ("", ".")]
    if not parts or ".." in parts:
        raise ValueError(f"not a plain absolute folder: {worktree!r}")
    # Two slashes = an absolute path in a permission rule.
    pin = "//" + "/".join(parts)
    allowed = (f"Read({pin}/**)", f"Edit({pin}/**)", "Glob", "Grep") + BUILDER_COMMANDS + tuple(extra_allowed)
    # The one hole in "edit anywhere in the worktree": with --setting-sources
    # project, <worktree>/.claude/settings*.json are read as settings (allowed
    # hosts, commands excused from the sandbox, hooks, which run unsandboxed).
    # A deny wins over the allow. --setting-sources project also keeps out the
    # allow rules of the owner's ~/.claude/settings.json; --strict-mcp-config
    # keeps out the owner's MCP servers.
    denied = (f"Edit({pin}/.claude/**)",) + BUILDER_DENY_TOOLS
    return [claude_bin, "-p", "--model", model, "--output-format", "stream-json", "--verbose",
            "--settings", settings_path, "--permission-mode", "dontAsk",
            "--setting-sources", "project", "--strict-mcp-config", "--tools", BUILDER_TOOLS,
            "--allowedTools", " ".join(allowed), "--disallowedTools", " ".join(denied)]


def _parse_iso(iso: str) -> datetime:
    """A database timestamp as an aware datetime (no zone = UTC)."""
    if iso.endswith("Z"):
        iso = iso[:-1] + "+00:00"
    # Postgres drops trailing zeros; Python 3.9 parses only 3 or 6 fraction digits.
    iso = re.sub(r"\.(\d{1,6})", lambda m: "." + m.group(1).ljust(6, "0"), iso)
    t = datetime.fromisoformat(iso)
    if t.tzinfo is None:
        t = t.replace(tzinfo=timezone.utc)
    return t


def _pacific_day(iso: str):
    return _parse_iso(iso).astimezone(PACIFIC).date()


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
            # Until a real refusal's text is captured: an error that mentions a
            # limit and cost nothing (a refusal for the plan limit is not billed;
            # a run that was billed did work and failed for its own reasons).
            "limit_hit": is_error and cost == 0 and "limit" in text.lower(),
            "text": text}


# A refused sign-in puts the item back uncounted and is retried an hour later,
# so only these phrases count, only in the result text (never stderr), and only
# for a run that cost nothing. "Failed to authenticate. API Error: 401 Invalid
# bearer token" is a real refusal (a bad token, captured 2026-12-19); the other
# phrases are a best guess until an expired or revoked token's refusal is captured.
SIGN_IN_REFUSED = re.compile(
    r"\b401\b"
    r"|failed to authenticate"
    r"|invalid api key"
    r"|oauth token\b[^.\n]{0,40}?\b(?:expired|invalid|revoked)\b"
    r"|\b(?:expired|invalid|revoked) oauth token\b"
    r"|please run /login",
    re.IGNORECASE)


def sign_in_refused(result: dict) -> bool:
    """Was this parsed run (parse_agent_result) a refused sign-in?"""
    return result.get("cost_usd") == 0 and bool(SIGN_IN_REFUSED.search(str(result.get("text") or "")))


# Control characters except newline and tab (Postgres refuses \u0000 in text).
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")


def clean_text(text: str) -> str:
    """Agent-written text as it may be stored: no NUL or other control characters."""
    return _CONTROL.sub("", text)


def backoff_until(limit_hits_today: int, now: datetime) -> datetime:
    """When to try again after a usage-limit refusal: 30 min after the first,
    60 min after the second, the next Pacific midnight after that."""
    if limit_hits_today <= 1:
        return now + timedelta(minutes=30)
    if limit_hits_today == 2:
        return now + timedelta(minutes=60)
    tomorrow = now.astimezone(PACIFIC).date() + timedelta(days=1)
    return datetime.combine(tomorrow, time(0, 0), tzinfo=PACIFIC)


# How long each in-step status may run before the item counts as stale (minutes).
ROLE_TIMEOUT_MIN = {"planning": 15, "building": 90, "reviewing": 20, "shipping": 30}
# Where a stale item goes back to on its first recovery.
PRE_STEP_STATUS = {"planning": "idea", "building": "queued", "reviewing": "queued", "shipping": "ready"}
ACTIONS = frozenset({"recover", "plan", "build", "review", "ship"})
LANES = ("auto", "approval", "never")
PLAN_FLAGS = ("member_visible", "needs_sql", "needs_function_deploy", "touches_native")
PLAN_LISTS = ("files_expected", "questions", "tests")
PLAN_KEYS = ("summary", "steps", "lane") + PLAN_FLAGS + PLAN_LISTS


def _is_stale(item: dict, now: datetime) -> bool:
    status = item.get("status")
    if status not in ROLE_TIMEOUT_MIN:
        return False
    started = item.get("step_started_at")
    if started is None:
        # A reviewing item with no start time is waiting for its reviewer
        # (next_action's review rule), not stale. Any other in-step item with
        # no start time can never finish, so it is stale.
        return status != "reviewing"
    return now - _parse_iso(started) > timedelta(minutes=ROLE_TIMEOUT_MIN[status])


def _oldest(items: list[dict], keep) -> dict | None:
    found = [i for i in items if keep(i)]
    return min(found, key=lambda i: _parse_iso(i["created_at"])) if found else None


def next_action(items: list[dict], state: dict, runs_today: list[dict], now: datetime,
                can=None) -> dict:
    """The ONE next step, first match wins: paused, backoff, recover a stale
    item, ship, review, build (if the build limit allows), plan, else idle.
    `can` = the actions the caller may start now (None = all); an action not
    in it is skipped and the search goes on down the list."""
    allowed = ACTIONS if can is None else frozenset(can)
    if state.get("paused"):
        return {"do": "idle", "why": "paused"}
    until = state.get("backoff_until")
    if until and now < _parse_iso(until):
        return {"do": "idle", "why": f"waiting out the plan limit until {until}"}

    build_ok, build_why = budget_ok(runs_today, now, state.get("max_builds"))
    rules = (
        ("recover", lambda i: _is_stale(i, now)),
        # Shipping runs over several ticks, each one checks on it; a stale one
        # is only ever recovered, even when the caller may not recover now.
        ("ship", lambda i: i.get("status") == "shipping" and not _is_stale(i, now)),
        ("review", lambda i: i.get("status") == "reviewing" and i.get("step_started_at") is None),
        ("build", lambda i: build_ok and i.get("status") == "queued"),
        ("plan", lambda i: i.get("status") == "idea"),
    )
    for do, keep in rules:
        found = _oldest(items, keep) if do in allowed else None
        if found:
            return {"do": do, "item": found["id"]}
    if not build_ok and "build" in allowed and any(i.get("status") == "queued" for i in items):
        return {"do": "idle", "why": build_why}
    return {"do": "idle", "why": "nothing to do"}


def recover_status(item: dict) -> tuple[str, int]:
    """Where a stale item goes and its new attempts count: back one step the
    first time, stuck after that."""
    status = item.get("status")
    if status not in PRE_STEP_STATUS:
        raise ValueError(f"{status!r} is not a step that can be recovered")
    attempts = item.get("attempts") or 0
    if attempts >= 1:
        return "stuck", attempts
    return PRE_STEP_STATUS[status], 1


def after_plan(plan: dict) -> tuple[str, str]:
    """(status, lane) after a plan. The runner tightens the planner's lane,
    never loosens it. Until Phase 3 every kept plan waits for the owner."""
    lane = plan.get("lane")
    if lane == "never":
        return "dropped", "never"
    if lane != "auto" or any(plan.get(k) for k in ("needs_sql", "needs_function_deploy",
                                                  "touches_native", "questions")):
        lane = "approval"
    return "planned", lane


def validate_plan(obj) -> list[str]:
    """What is wrong with a planner's plan; [] when it is usable."""
    if not isinstance(obj, dict):
        return ["The plan is not a JSON object."]
    problems = [f"{k} is missing." for k in PLAN_KEYS if k not in obj]
    if "summary" in obj:
        summary = obj["summary"]
        if not isinstance(summary, str) or not summary.strip():
            problems.append("summary must be a non-empty string.")
        elif len(summary) > 400:
            problems.append(f"summary has {len(summary)} characters; the limit is 400.")
    if "steps" in obj:
        steps = obj["steps"]
        if not isinstance(steps, list):
            problems.append("steps must be a list.")
        elif not 1 <= len(steps) <= 12:
            problems.append(f"steps has {len(steps)} items; it must have 1 to 12.")
        elif not all(isinstance(s, str) and s.strip() for s in steps):
            problems.append("every item in steps must be a non-empty string.")
    if "lane" in obj and obj["lane"] not in LANES:
        problems.append("lane must be auto, approval or never.")
    problems += [f"{k} must be true or false." for k in PLAN_FLAGS
                 if k in obj and not isinstance(obj[k], bool)]
    problems += [f"{k} must be a list." for k in PLAN_LISTS
                 if k in obj and not isinstance(obj[k], list)]
    return problems
