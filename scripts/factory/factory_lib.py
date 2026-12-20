"""Pure helpers for the AI factory job: no IO, no network, no subprocess.
Tests: scripts/test-factory.py"""
from __future__ import annotations

import fnmatch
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
# rule); an unknown role is an error. The reviewer is started exactly like
# the planner (design R7: no Bash); the builder has builder_argv below.
ROLE_TOOLS = {"planner": "Read,Glob,Grep,Write", "reviewer": "Read,Glob,Grep,Write"}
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
# model-page.js, or a unit test fails on a stale stamp) and two git commands
# that only read. No git add or commit: the box refuses every write in the
# folder's .git, and the runner takes the snapshot itself (design R17).
# No browser tests: they need a local server and the box has no local ports
# (the pull-request job runs them).
BUILDER_COMMANDS = (
    "Bash(npm test:*)", "Bash(npm run test:coverage:*)", "Bash(npm run test:functions:*)",
    "Bash(node scripts/ds-count.mjs:*)", "Bash(node scripts/ds-buttons.mjs:*)",
    "Bash(node scripts/ds-shapes.mjs:*)", "Bash(node scripts/ds-stamp.mjs:*)",
    "Bash(git status:*)", "Bash(git diff:*)")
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
    # One string would be split into one-character rules, one of them a bare "*".
    if isinstance(extra_allowed, (str, bytes)) or not all(isinstance(r, str) for r in extra_allowed):
        raise TypeError("extra_allowed must be a sequence of rule strings")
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
# How long a reviewing item with a pull request may wait for GitHub's checks.
CHECKS_TIMEOUT_MIN = 90
# Where a stale item goes back to on its first recovery.
PRE_STEP_STATUS = {"planning": "idea", "building": "queued", "reviewing": "queued", "shipping": "ready"}
ACTIONS = frozenset({"recover", "plan", "build", "review", "ship", "close"})
# The steps that start no agent: they go on while a plan-limit or machine wait
# runs, without a Claude token and while sign-in is refused. A paused factory
# still recovers and closes, but starts no new ship (Pause keeps its Phase 1
# meaning: nothing new is started, and a push to main is a new start of
# something live). A ship already past its push to main, and every undo, goes
# on while paused (_goes_on_while_paused): stopping half-way would leave the
# live site unchecked, and an undo only removes.
NO_AGENT = frozenset({"recover", "ship", "close"})
WHILE_PAUSED = frozenset({"recover", "close"})
# The stages of `shipping` (ship_stage). Before the push: start, checks.
SHIP_STAGES = ("checks", "deploying", "watching")
UNDO_STAGES = ("deploying", "watching")
PAST_THE_PUSH = ("deploying", "watching", "undo-start", "undo-deploying", "undo-watching")
LANES = ("auto", "approval", "never")
PLAN_FLAGS = ("member_visible", "needs_sql", "needs_function_deploy", "touches_native")
PLAN_LISTS = ("files_expected", "questions", "tests")
PLAN_KEYS = ("summary", "steps", "lane") + PLAN_FLAGS + PLAN_LISTS


def _is_stale(item: dict, now: datetime) -> bool:
    status = item.get("status")
    if status not in ROLE_TIMEOUT_MIN:
        return False
    started = item.get("step_started_at")
    if status == "reviewing" and item.get("pr_url"):
        # Waiting for GitHub's checks: step_started_at is when the pull request
        # was opened. Without it the wait can never end.
        return started is None or now - _parse_iso(started) > timedelta(minutes=CHECKS_TIMEOUT_MIN)
    if started is None:
        # A reviewing item with no start time is waiting for its reviewer, a
        # shipping one for the ship step (next_action's rules), not stale. Any
        # other in-step item with no start time can never finish, so it is stale.
        return status not in ("reviewing", "shipping")
    return now - _parse_iso(started) > timedelta(minutes=ROLE_TIMEOUT_MIN[status])


def ship_stage(item: dict) -> str:
    """Where a `shipping` item is, from plan.undo and the `ship` object: "start",
    "checks", "deploying" or "watching"; for an undo (plan.undo is true)
    "undo-start", "undo-deploying" or "undo-watching". A missing or unknown
    stage is the stage's start."""
    ship = item.get("ship")
    ship = ship if isinstance(ship, dict) else {}
    plan = item.get("plan")
    if isinstance(plan, dict) and plan.get("undo") is True:
        undo = ship.get("undo")
        stage = undo.get("stage") if isinstance(undo, dict) else None
        return f"undo-{stage}" if stage in UNDO_STAGES else "undo-start"
    stage = ship.get("stage")
    return stage if stage in SHIP_STAGES else "start"


def may_be_on_main(item: dict) -> bool:
    """The one test of "this change may be on main" (final wave R3): past its
    push (or in an undo), or a push to main claimed (ship.pushing is True)."""
    ship = item.get("ship") if isinstance(item.get("ship"), dict) else {}
    return ship_stage(item) in PAST_THE_PUSH or ship.get("pushing") is True


def _goes_on_while_paused(item: dict) -> bool:
    """Pause (S2) stops a new ship; a ship that may be on main (past its push,
    a push claimed) and every undo go on."""
    return may_be_on_main(item)


def ship_checks_expired(item: dict, now: datetime) -> bool:
    """Has a ship waited more than 90 minutes in its `checks` stage? Measured
    from ship.checks_at, which the runner writes on entering the stage. A wait
    with no readable start has expired: it could never end otherwise."""
    if ship_stage(item) != "checks":
        return False
    at = _readable_time((item.get("ship") or {}).get("checks_at"))
    return at is None or now - at > timedelta(minutes=CHECKS_TIMEOUT_MIN)


def _readable_time(value) -> datetime | None:
    """A stored ISO time as a datetime, or None when it is missing or unreadable."""
    if not isinstance(value, str) or not value:
        return None
    try:
        return _parse_iso(value)
    except ValueError:
        return None


def _oldest(items: list[dict], keep) -> dict | None:
    found = [i for i in items if keep(i)]
    return min(found, key=lambda i: _parse_iso(i["created_at"])) if found else None


def next_action(items: list[dict], state: dict, runs_today: list[dict], now: datetime,
                can=None) -> dict:
    """The ONE next step, first match wins: recover a stale item, ship, close,
    review, build (if the build limit allows), plan, else idle. Paused: only
    recover and close (WHILE_PAUSED), and ship for a ship past its push to
    main or an undo (S2); a wait not over yet (backoff_until): only the steps
    that start no agent (NO_AGENT).
    `can` = the actions the caller may start now (None = all); an action not
    in it is skipped and the search goes on down the list."""
    allowed = ACTIONS if can is None else frozenset(can)
    held = ""
    until = state.get("backoff_until")
    paused = bool(state.get("paused"))
    if paused:
        allowed, held = allowed & (WHILE_PAUSED | {"ship"}), "paused"
    elif until and now < _parse_iso(until):
        allowed, held = allowed & NO_AGENT, f"waiting out the plan limit until {until}"

    build_ok, build_why = budget_ok(runs_today, now, state.get("max_builds"))
    rules = (
        ("recover", lambda i: _is_stale(i, now)),
        # Shipping runs over several ticks, each one checks on it; a stale one
        # is only ever recovered, even when the caller may not recover now.
        ("ship", lambda i: i.get("status") == "shipping" and not _is_stale(i, now)
         and (not paused or _goes_on_while_paused(i))),
        # The owner dropped an item that already has a pull request: close it.
        ("close", lambda i: i.get("status") == "dropped" and bool(i.get("pr_url"))),
        # Waiting for its reviewer. One waiting for GitHub's checks is polled by
        # the runner before its next step (checks_due), never as the step.
        ("review", lambda i: i.get("status") == "reviewing" and review_stage(i) == "reviewer"),
        ("build", lambda i: build_ok and i.get("status") == "queued"),
        ("plan", lambda i: i.get("status") == "idea"),
    )
    for do, keep in rules:
        found = _oldest(items, keep) if do in allowed else None
        if found:
            return {"do": do, "item": found["id"]}
    if held:
        return {"do": "idle", "why": held}
    if not build_ok and "build" in allowed and any(i.get("status") == "queued" for i in items):
        return {"do": "idle", "why": build_why}
    return {"do": "idle", "why": "nothing to do"}


def checks_due(items: list[dict], now: datetime) -> list[dict]:
    """Every reviewing item waiting for GitHub's checks that is not stale,
    oldest pull request first (by step_started_at). The runner polls all of
    them at the start of every tick, with no agent, then still takes its one
    next step. Pause and backoff do not stop it: polling costs nothing."""
    due = [i for i in items if i.get("status") == "reviewing" and review_stage(i) == "checks"
           and not _is_stale(i, now)]
    return sorted(due, key=lambda i: _parse_iso(i["step_started_at"]))


def recover_status(item: dict) -> tuple[str, int]:
    """Where a stale item goes and its new attempts count: back one step the
    first time, stuck after that. A ship that stopped at its start, with no
    push to main claimed, goes back to ready, its attempts untouched: they
    count the build's rounds, and the owner may tap Ship again. Anywhere else
    (its checks stage, past the push, every undo) it stays `shipping` and goes
    on with its stage: a ship commit waiting for its checks is never handed
    back for a tap (the checks stage ends it within 90 minutes), and once the
    change is on main it never goes back to ready."""
    status = item.get("status")
    if status not in PRE_STEP_STATUS:
        raise ValueError(f"{status!r} is not a step that can be recovered")
    attempts = item.get("attempts") or 0
    if status == "shipping":
        ship = item.get("ship") if isinstance(item.get("ship"), dict) else {}
        back = ship_stage(item) == "start" and ship.get("pushing") is not True
        return ("ready" if back else "shipping"), attempts
    # A pull request whose checks never finished is not built again by itself.
    if attempts >= 1 or (status == "reviewing" and item.get("pr_url")):
        return "stuck", attempts
    return PRE_STEP_STATUS[status], 1


def review_stage(item: dict) -> str:
    """Which of the three stages of `reviewing` an item is in: "reviewer"
    (waiting for its reviewer), "running" (a reviewer is at work) or "checks"
    (a pull request is open, waiting for GitHub's checks)."""
    if item.get("pr_url"):
        return "checks"
    return "reviewer" if item.get("step_started_at") is None else "running"


def after_plan(plan: dict, auto_ship: bool = False) -> tuple[str, str]:
    """(status, lane) after a plan. The runner tightens the planner's lane,
    never loosens it. With the self-ship switch off every kept plan waits for
    the owner; with it on (D4), an `auto` plan with no risk that members would
    not see goes straight to the build queue."""
    lane = plan.get("lane")
    if lane == "never":
        return "dropped", "never"
    if lane != "auto" or any(plan.get(k) for k in ("needs_sql", "needs_function_deploy",
                                                  "touches_native", "questions")):
        lane = "approval"
    if auto_ship is True and lane == "auto" and not plan.get("member_visible"):
        return "queued", lane
    return "planned", lane


# D4: at most this many changes go live without a tap in any 7 days.
AUTO_SHIPS_A_WEEK = 10
WEEKLY_LIMIT_NOTE = (f"The weekly limit of {AUTO_SHIPS_A_WEEK} self-shipped changes is reached; "
                     "tap Ship to put this live.")


def may_self_ship(item: dict, state: dict, auto_ships: list, now: datetime) -> tuple[bool, str]:
    """May this item (its checks just went green) go live with no tap? (D4)
    All of: the owner's switch (factory_state.auto_ship) is on, the factory is
    not paused, the item's lane is auto, neither its plan nor its review says
    members would see it, and fewer than AUTO_SHIPS_A_WEEK self-shipped
    changes reached main in the last 7 days. `auto_ships` are the `ship`
    objects of items shipped without a tap, live ones included; the tick
    (auto_ships_this_week) gives one still on its way to main `at` = now, so it
    counts as this week's; any other with no readable `at` does not count. The
    same limit is the Factory tab's (factory_list's auto_week_max). (True, "") when it may; (False, the owner's sentence) when only the
    weekly limit says no; else (False, "")."""
    plan, review = item.get("plan"), item.get("review")
    if not (state.get("auto_ship") is True and not state.get("paused") and item.get("lane") == "auto"
            and isinstance(plan, dict) and not plan.get("member_visible")
            and isinstance(review, dict) and not review.get("member_visible")):
        return False, ""
    week = timedelta(days=7)
    recent = 0
    for ship in auto_ships or []:
        if not isinstance(ship, dict) or ship.get("auto") is not True:
            continue
        at = _readable_time(ship.get("at"))
        if at is not None and now - at < week:
            recent += 1
    if recent >= AUTO_SHIPS_A_WEEK:
        return False, WEEKLY_LIMIT_NOTE
    return True, ""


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


# ---------------------------------------------------------------- Phase 2: the builder's change
LANE_ORDER = {"auto": 0, "approval": 1, "never": 2}
MAX_REASONS = 10
# Paths a factory change may never touch, matched on whole segments from the
# root, letter case ignored (macOS folders ignore it). A folder ends in "/"; a
# glob's "*" stays inside one file name.
# They are the factory itself, the agents' settings, the test gates (CI, the
# hooks, the design ratchets and the landing fence, the secret scan, the mirror
# check, which alone may gain names in its list: MIRROR_LIST below) and the
# files that replace them (a vitest.config.ts is read before a
# .js one), and files that change what git or npm do.
NEVER_PATHS = (".claude/", ".mcp.json", "scripts/factory/", "scripts/git-hooks/", ".github/",
               "claude.md", ".well-known/", ".npmrc", "build.json",
               "scripts/design-system/", "scripts/ds-count.mjs", "scripts/ds-buttons.mjs",
               "scripts/ds-shapes.mjs", "scripts/ds-stamp.mjs", "tests/no-committed-secrets.test.js",
               "tests/mirror-drift.test.js")
NEVER_GLOBS = ("tests/design-system-*", "vitest.config.*", "vitest.workspace.*", "vite.config.*",
               "playwright*.config.*")
# Never in any folder: a .gitattributes there can hide a file's changes from
# the diff the reviewer and the secret check read; and agent instructions or
# settings (R27), which an agent started in the change's folder (the reviewer)
# would load as its own instructions, not as data.
NEVER_NAMES = (".gitattributes", ".gitmodules", "claude.md", "claude.local.md", ".mcp.json")
# Never as any segment of a path (R27): an agent's settings folder.
NEVER_SEGMENTS = (".claude",)
# Paths that need the owner's approval (checked after the never paths).
APPROVAL_PATHS = ("sql/", "supabase/", "android/", "ios/", "infra/", "scripts/",
                  "privacy.html", "terms.html", "open.html", "package.json", "package-lock.json")
# Tests and docs never count as outside the plan.
TESTS_AND_DOCS = ("tests/", "e2e/", "docs/", "wrotate_test.js")
_PATH_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f]")
# The one never-path with an exception: the mirror check's VERBATIM list. A
# page change that adds a helper has to add its name there, so the runner lets
# a change to this file through when mirror_list_only_adds() says it did only
# that (same spelling only; any other letter case stays never).
MIRROR_LIST = "tests/mirror-drift.test.js"
_MIRROR_OPEN = "const VERBATIM = [\n"
_MIRROR_NAME = re.compile(r"'[A-Za-z_$][A-Za-z0-9_$]*'")


def _mirror_parts(text):
    """(the text before the VERBATIM list, its names, the text after), or None
    when there is not exactly one list or it holds anything but quoted names,
    commas and blank space (a comment could hide a name)."""
    if not isinstance(text, str) or text.count(_MIRROR_OPEN) != 1 or "\ufffd" in text:
        return None
    head, rest = text.split(_MIRROR_OPEN)
    end = rest.find("\n];")
    if end < 0:
        return None
    block = rest[:end]
    # Plain spaces, tabs and line ends only, and one comma after each name.
    if not re.fullmatch(r"[ \t\n]*(?:N[ \t]*,[ \t\n]*)*(?:N[ \t\n]*)?", _MIRROR_NAME.sub("N", block)):
        return None
    return head, [n[1:-1] for n in _MIRROR_NAME.findall(block)], rest[end:]


def mirror_list_only_adds(old, new) -> bool:
    """True when `new` (the mirror check after a change) differs from `old`
    only by names added to its VERBATIM list: every old name is still there,
    at least one is new, none is there twice, and every character outside the list
    is the same (so nothing moves to ADAPTED, which is not compared)."""
    a, b = _mirror_parts(old), _mirror_parts(new)
    if not a or not b or a[0] != b[0] or a[2] != b[2] or len(b[1]) <= len(a[1]):
        return False
    # No name twice (the check itself fails on one), and no old name gone.
    return len(set(b[1])) == len(b[1]) and set(a[1]) <= set(b[1])


def _matches(path: str, rule: str) -> bool:
    return path.startswith(rule) if rule.endswith("/") else path == rule


def _shown(path) -> str:
    """A file name as it may go in a sentence: control characters escaped, cut."""
    text = json.dumps(path)[1:-1] if isinstance(path, str) else str(path)
    return text if len(text) <= 120 else text[:117] + "..."


def _unusual(path) -> bool:
    if not isinstance(path, str) or not path or path.startswith("/") or "\\" in path:
        return True
    # Any character outside ASCII: the Mac's file system folds letters such as
    # U+017F (long s) to plain ones, so "\u017fcripts/factory/x" would land on
    # scripts/factory/ after a pull. No file in the repository needs one.
    if _PATH_CONTROL.search(path) or not path.isascii():
        return True
    # "." and empty segments too: git never writes them, and "./.github/x"
    # would slip past matching on segments.
    return any(seg in ("", ".", "..") for seg in path.split("/"))


def _path_lane(path, files_expected) -> tuple[str, str]:
    """(lane, reason) for one changed path; ("auto", "") when it adds nothing."""
    if _unusual(path):
        return "never", f"It changes a file with an unusual file name ({_shown(path)})."
    low = path.lower()
    name = low.rsplit("/", 1)[-1]
    if (any(_matches(low, r) for r in NEVER_PATHS) or name in NEVER_NAMES
            or any(seg in NEVER_SEGMENTS for seg in low.split("/"))
            or any(low.count("/") == g.count("/") and fnmatch.fnmatchcase(low, g) for g in NEVER_GLOBS)):
        return "never", f"It changes {_shown(path)}, which the factory may never change."
    if any(_matches(low, r) for r in APPROVAL_PATHS):
        return "approval", f"It changes {_shown(path)}, which needs your approval."
    if files_expected and not (any(_matches(path, r) for r in TESTS_AND_DOCS) or path.endswith(".md")):
        expected = [e for e in files_expected if isinstance(e, str) and e]
        if not any(path == e or (e.endswith("/") and path.startswith(e)) for e in expected):
            return "approval", f"It changes {_shown(path)}, which is not in the plan."
    return "auto", ""


def lane_for_diff(paths: list, plan_lane: str, files_expected=None) -> tuple[str, list[str]]:
    """The lane of the real change, from the paths it touches: never looser
    than the plan's lane (an unknown plan lane counts as approval). Returns
    the lane and up to 10 plain sentences, the never ones first."""
    lane = plan_lane if plan_lane in LANE_ORDER else "approval"
    found = {"never": [], "approval": []}
    for path in paths:
        path_lane, reason = _path_lane(path, files_expected)
        if path_lane != "auto":
            found[path_lane].append(reason)
            if LANE_ORDER[path_lane] > LANE_ORDER[lane]:
                lane = path_lane
    return lane, (found["never"] + found["approval"])[:MAX_REASONS]


_RAW_HEADER = re.compile(r":([0-7]{6}) ([0-7]{6}) ([0-9a-f]{40}(?:[0-9a-f]{24})?) "
                         r"([0-9a-f]{40}(?:[0-9a-f]{24})?) ([ADMTUX])")


def parse_raw_diff(text: str) -> list[dict]:
    """Read `git diff-tree -r -z --raw --no-renames <base> <sha>`: records of
    ":<oldmode> <newmode> <oldsha> <newsha> <status>" NUL "<path>" NUL.
    Raises ValueError on anything else (a rename, a cut record, extra text)."""
    if text == "":
        return []
    if not text.endswith("\0"):
        raise ValueError("the raw diff does not end with a NUL")
    fields = text[:-1].split("\0")
    if len(fields) % 2:
        raise ValueError("the raw diff has a header without a path")
    out = []
    for header, path in zip(fields[0::2], fields[1::2]):
        m = _RAW_HEADER.fullmatch(header)
        if not m or not path:
            raise ValueError(f"not a raw diff record: {header[:80]!r}")
        out.append({"path": path, "old_mode": m.group(1), "new_mode": m.group(2), "status": m.group(5)})
    return out


MAX_CHANGED_FILES = 200
PLAIN_MODES = ("100644", "100755", "000000")


def tree_problems(entries: list[dict]) -> list[str]:
    """What in the changed files' types stops a change (by their new mode):
    a link, a repository inside the repository, any other unusual type, more
    than 200 files, build.json at the root. [] when fine."""
    problems = []
    if len(entries) > MAX_CHANGED_FILES:
        problems.append(f"It changes {len(entries)} files; the limit is {MAX_CHANGED_FILES}.")
    for e in entries:
        path, mode = _shown(e.get("path")), e.get("new_mode")
        if mode == "120000":
            problems.append(f"The file {path} is a link to another file.")
        elif mode == "160000":
            problems.append(f"The folder {path} is another repository inside this one.")
        elif mode not in PLAIN_MODES:
            problems.append(f"The file {path} is an unusual kind of file ({_shown(mode)}).")
        if str(e.get("path")).lower() == "build.json":
            problems.append("It adds build.json to the repository, a file kept for the factory's own notes.")
    return problems[:MAX_REASONS]


# What a secret looks like, by name. The names are what a caller may store or
# show; the matched text never leaves secret_hits. Covers at least what
# tests/no-committed-secrets.test.js scans for. The builder writes the text, so
# every pattern must run in linear time on it (tests: LinearTime).
SECRET_PATTERNS = (
    ("an Anthropic key", re.compile(r"sk-ant-[A-Za-z0-9_-]{20,}")),
    # The left boundary keeps it linear: without it, a long run of "eyJ" is
    # tried from every "eyJ" inside it (16.9 s for 240 KB).
    ("a long JWT", re.compile(r"(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*")),
    ("a Supabase secret key", re.compile(r"sb_secret_[A-Za-z0-9_-]{16,}")),
    ("a Supabase access token", re.compile(r"sbp_[0-9a-f]{30,}")),
    ("a trigger secret", re.compile(r"x-campaign-secret['\"]?\s*[:,]\s*['\"][0-9a-f]{24,}", re.IGNORECASE)),
    ("an AWS access key", re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b")),
    ("a private key", re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")),
    ("a GitHub token", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}")),
    ("a PostHog personal key", re.compile(r"\bphx_[A-Za-z0-9]{20,}")),
    ("a Google API key", re.compile(r"AIza[0-9A-Za-z_-]{35}")),
    ("a Slack token", re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}")),
)
MIN_JWT = 100
MIN_KNOWN_SECRET = 8


def secret_hits(text: str, known_values=()) -> list[str]:
    """The names of the secrets found in `text` ("a known secret" when one of
    `known_values` of 8 or more characters occurs), each once; never the text."""
    hits = []
    if any(isinstance(v, str) and len(v) >= MIN_KNOWN_SECRET and v in text for v in known_values):
        hits.append("a known secret")
    for name, pattern in SECRET_PATTERNS:
        if name == "a long JWT":
            found = any(len(m.group(0)) >= MIN_JWT for m in pattern.finditer(text))
        else:
            found = pattern.search(text) is not None
        if found:
            hits.append(name)
    return hits


def bash_calls(stream_text: str) -> list[dict]:
    """Every Bash call in a builder's stream record (`--output-format
    stream-json --verbose`), in order: {"command", "ok"}. ok = its result came
    back and was not an error; a call with no result is not ok."""
    uses, errors = [], {}
    for line in stream_text.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        message = event.get("message") if isinstance(event, dict) else None
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, list):
            continue
        for block in content:
            if not isinstance(block, dict):
                continue
            if block.get("type") == "tool_use" and block.get("name") == "Bash":
                inp = block.get("input") if isinstance(block.get("input"), dict) else {}
                command = inp.get("command")
                # A call sent to the background comes back at once ("running in
                # background"): its result says nothing about how it ended.
                uses.append((block.get("id"), command if isinstance(command, str) else "",
                             bool(inp.get("run_in_background"))))
            elif block.get("type") == "tool_result":
                errors[block.get("tool_use_id")] = block.get("is_error") is True
    return [{"command": command, "ok": not background and id in errors and not errors[id]}
            for id, command, background in uses]


# npm run test:functions is not required: it cannot run in the box (no network
# for its imports); GitHub's check runs it (design R18).
REQUIRED_TESTS = ("npm test", "npm run test:coverage")
# A call chained to another (or sent to the background) proves nothing about
# its own exit: `npm test || true` always ends well.
_CHAINED = re.compile(r"[;&|\n\r]")


def _proof(calls: list[dict], command: str, exact: bool):
    """None = never run on its own; else (index of its last such run in
    `calls`, whether that run was ok). exact: only the command itself counts,
    no arguments after it."""
    last = None
    for i, call in enumerate(calls):
        cmd = str(call.get("command") or "").strip()
        if _CHAINED.search(cmd):
            continue
        if cmd == command or (not exact and cmd.startswith(command + " ")):
            last = (i, bool(call.get("ok")))
    return last


# A plain test file after `npm test --`: under tests/, ending .test.js, no
# flag, no "..", nothing but letters, digits and _ . / -.
_TEST_FILE = re.compile(r"tests/[A-Za-z0-9_./-]*\.test\.js")


def _single_files(command: str) -> bool:
    """Is `command` exactly `npm test -- <test file> [<test file> ...]`?"""
    if not command.startswith("npm test -- "):
        return False
    args = command[len("npm test -- "):].split(" ")
    return bool(args) and all(_TEST_FILE.fullmatch(a) and ".." not in a for a in args)


def _full_pass_after(calls: list[dict], index: int) -> bool:
    """Did a call of exactly `npm test`, on its own (not chained) and in the
    foreground, pass after calls[index]? A background call is never ok."""
    return any(str(c.get("command") or "").strip() == "npm test" and c.get("ok") is True
               for c in calls[index + 1:] if not _CHAINED.search(str(c.get("command") or "").strip()))


def tests_proven(calls: list[dict], tests_run: list, paths: list) -> list[str]:
    """What the stream record does not prove about the build's tests; [] when
    proven. npm test and npm run test:coverage, each by a call of exactly that
    command whose last run passed (with arguments it could be a filter that
    runs nothing). Every command build.json says it ran: by a call of it,
    arguments after it allowed, whose last run passed; or, for a listed
    `npm test -- <test files>` (plain paths under tests/ ending .test.js) whose
    last run failed, by a later passing call of exactly `npm test` (alone, in
    the foreground): a builder that writes the test first sees it fail on its
    own, fixes the code, then runs the whole suite (owner, 2026-12-20). A full
    pass before the failed run proves nothing; a listed command never run on
    its own is never proven.
    `paths` is not used any more (it once required the function tests); it stays
    so callers need not change.
    It cannot see a rewritten node_modules (the builder can edit it, and it is
    never in the diff): GitHub's checks on a fresh install are the binding gate."""
    needed = [(c, True) for c in REQUIRED_TESTS]
    for entry in tests_run or []:
        command = entry.get("command") if isinstance(entry, dict) else None
        if isinstance(command, str) and command.strip():
            needed.append((command.strip(), False))
    problems, seen = [], set()
    for command, exact in needed:
        if command in seen:          # a required command listed again keeps its stricter proof
            continue
        seen.add(command)
        proof = _proof(calls, command, exact)
        shown = clean_text(command).replace("\n", " ").replace("\t", " ")[:200]
        if proof is None:
            problems.append(f"The build never ran {shown} on its own.")
        elif not proof[1] and not (not exact and _single_files(command) and _full_pass_after(calls, proof[0])):
            problems.append(f"The last run of {shown} did not pass.")
    return problems[:MAX_REASONS]


def _is_int(v) -> bool:
    return isinstance(v, int) and not isinstance(v, bool)


def _is_text(v) -> bool:
    return isinstance(v, str) and bool(v.strip())


BUILD_KEYS = ("done", "summary", "tests_run", "left_out")


def validate_build(obj) -> list[str]:
    """What is wrong with a builder's build.json; [] when it is usable."""
    if not isinstance(obj, dict):
        return ["build.json is not a JSON object."]
    problems = [f"{k} is missing." for k in BUILD_KEYS if k not in obj]
    if "done" in obj and not isinstance(obj["done"], bool):
        problems.append("done must be true or false.")
    if "summary" in obj:
        summary = obj["summary"]
        if not _is_text(summary):
            problems.append("summary must be a non-empty string.")
        elif len(summary) > 400:
            problems.append(f"summary has {len(summary)} characters; the limit is 400.")
    if "tests_run" in obj:
        runs = obj["tests_run"]
        if not isinstance(runs, list) or not all(
                isinstance(r, dict) and _is_text(r.get("command")) and _is_int(r.get("exit_code")) for r in runs):
            problems.append("tests_run must be a list of {command (text), exit_code (a whole number)}.")
    if "left_out" in obj:
        left = obj["left_out"]
        if not isinstance(left, list) or not all(isinstance(s, str) for s in left):
            problems.append("left_out must be a list of strings.")
    return problems


VERDICTS = ("pass", "fix", "reject")
REVIEW_FLAGS = ("member_visible", "gated_by_experiment")
REVIEW_KEYS = ("verdict", "findings", "beyond_plan") + REVIEW_FLAGS


def _good_finding(f) -> bool:
    return (isinstance(f, dict) and isinstance(f.get("file"), str) and _is_text(f.get("problem"))
            and (f.get("line") is None or _is_int(f.get("line"))) and "line" in f)


def validate_review(obj) -> list[str]:
    """What is wrong with a reviewer's review.json; [] when it is usable."""
    if not isinstance(obj, dict):
        return ["review.json is not a JSON object."]
    problems = [f"{k} is missing." for k in REVIEW_KEYS if k not in obj]
    if "verdict" in obj and obj["verdict"] not in VERDICTS:
        problems.append("verdict must be pass, fix or reject.")
    if "findings" in obj:
        findings = obj["findings"]
        if not isinstance(findings, list) or not all(_good_finding(f) for f in findings):
            problems.append("findings must be a list of {file (text), line (a number or null), problem (text)}.")
    if "beyond_plan" in obj:
        beyond = obj["beyond_plan"]
        if not isinstance(beyond, list) or not all(isinstance(s, str) for s in beyond):
            problems.append("beyond_plan must be a list of strings.")
    problems += [f"{k} must be true or false." for k in REVIEW_FLAGS
                 if k in obj and not isinstance(obj[k], bool)]
    return problems


REVIEW_LIST_CAP = 20
REVIEW_STR_CAP = 500


def _review_str(v) -> str:
    return clean_text(v if isinstance(v, str) else json.dumps(v))[:REVIEW_STR_CAP]


def trim_review(review: dict) -> dict:
    """A validated review as it is stored in the `review` column: known keys
    only, at most 20 findings and 20 beyond-plan lines, 500 characters each."""
    findings = []
    for f in (review.get("findings") or [])[:REVIEW_LIST_CAP]:
        f = f if isinstance(f, dict) else {}
        line = f.get("line")
        findings.append({"file": _review_str(f.get("file", "")), "line": line if _is_int(line) else None,
                         "problem": _review_str(f.get("problem", ""))})
    return {"verdict": review.get("verdict"), "findings": findings,
            "beyond_plan": [_review_str(s) for s in (review.get("beyond_plan") or [])[:REVIEW_LIST_CAP]],
            "member_visible": review.get("member_visible") is True,
            "gated_by_experiment": review.get("gated_by_experiment") is True}


def review_outcome(review: dict) -> str:
    """reject, fix or pass. Anything beyond the plan is a fix whatever the
    verdict says, and a verdict that is not pass is never a pass."""
    verdict = review.get("verdict")
    if verdict == "reject":
        return "reject"
    if verdict != "pass" or review.get("beyond_plan"):
        return "fix"
    return "pass"


def after_failed_round(attempts) -> tuple[str, int]:
    """(status, attempts) after a failed build or review round: back to the
    queue after the first, stuck after the second."""
    count = (attempts or 0) + 1
    return ("queued" if count == 1 else "stuck"), count


_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


def short_id(item_id: str) -> str:
    """The first 8 characters of an item id (a full UUID, or ValueError)."""
    if not isinstance(item_id, str) or not _UUID.fullmatch(item_id):
        raise ValueError(f"not an item id: {item_id!r}")
    return item_id[:8]


def branch_name(item_id: str) -> str:
    return f"factory/{short_id(item_id)}"


# Words that tell GitHub to skip the checks. Removed from everything the
# runner writes into a commit or a pull request, until none is left.
_CI_MARKER = re.compile(r"\[\s*(?:skip\s+ci|ci\s+skip|no\s+ci|skip\s+actions|actions\s+skip)\s*\]", re.IGNORECASE)
_SKIP_CHECKS_LINE = re.compile(r"^[ \t]*skip-checks[ \t]*:[^\n]*(?:\n|$)", re.IGNORECASE | re.MULTILINE)


_MARKER_PASSES = 3


def strip_ci_markers(text: str) -> str:
    """Text without control characters and without any CI-skip marker. A few
    passes (removing one marker can rebuild another); markers nested deeper
    than that lose every "[" instead, so the time stays linear."""
    text = clean_text(text)
    for _ in range(_MARKER_PASSES):
        out = _SKIP_CHECKS_LINE.sub("", _CI_MARKER.sub("", text))
        if out == text:
            return out
        text = out
    # Every marker needs a "["; removing whole lines builds no new line.
    return _SKIP_CHECKS_LINE.sub("", text.replace("[", ""))


# The repository is public: an @name in a pull request notifies that person,
# and "fixes #12", "fixes owner/repo#12", "GH-12" or an issue or pull request
# link closes or links an issue when merged. Put in code quotes, none of them
# does. One pass, so nothing is quoted twice.
_GITHUB_REF = re.compile(
    r"(?:https?://)?(?:www\.)?github\.com/[\w.-]+/[\w.-]+/(?:issues|pull)/\d+(?:#[\w-]+)?"
    r"|(?<![\w`/.-])[\w.-]+/[\w.-]+#\d+"
    r"|(?<![\w`])gh-\d+"
    r"|(?<![\w`])@[A-Za-z0-9][A-Za-z0-9-]*(?:/[A-Za-z0-9_.-]+)?"
    r"|(?<![\w`])#\d+", re.IGNORECASE)


def _quote_refs(text: str) -> str:
    return _GITHUB_REF.sub(lambda m: f"`{m.group(0)}`", text)


def _no_backticks(text: str) -> str:
    """A stray backtick would open a code quote of its own and leave the next
    @name outside every quote ("`@octocat" stays live), so the quoting starts
    from text with none."""
    return text.replace("`", "")


def _public(text) -> str:
    """Agent-written text as it may go into a commit or a pull request."""
    return _quote_refs(_no_backticks(strip_ci_markers(text if isinstance(text, str) else "")))


def _one_line(text: str) -> str:
    return strip_ci_markers(" ".join(text.split()))


TITLE_CAP = 72


def _first_line(plan: dict) -> str:
    summary = plan.get("summary")
    summary = _no_backticks(strip_ci_markers(summary if isinstance(summary, str) else ""))
    first = next((_one_line(line) for line in summary.splitlines() if _one_line(line)), "")
    # Cut first, quote after: a cut inside a code quote would leave it open.
    first = _quote_refs(first[:TITLE_CAP].rstrip())
    return f"Factory: {first}" if first else "Factory change"


def commit_message(plan: dict, item_id: str) -> str:
    """The runner's own commit message: never the owner's text, never a CI skip."""
    short_id(item_id)                       # a full UUID, or ValueError
    return f"{_first_line(plan)}\n\nItem {item_id}"


def undo_message(plan: dict, item_id: str) -> str:
    """The undo commit's message (D6): the ship commit's first line after "Undo: "."""
    short_id(item_id)                       # a full UUID, or ValueError
    return f"Undo: {_first_line(plan)}\n\nItem {item_id}"


def pr_text(plan: dict, review: dict, item_id: str) -> tuple[str, str]:
    """(title, body) of the pull request, from the plan and the review's two
    flags. The item's own text and the owner's note are not used, on purpose."""
    short_id(item_id)                       # a full UUID, or ValueError
    summary = _public(plan.get("summary")).strip()
    steps = [s for s in (_one_line(_public(s)) for s in (plan.get("steps") or [])) if s]
    seen, gated = (("yes" if review.get(k) is True else "no") for k in REVIEW_FLAGS)
    parts = [summary] if summary else []
    if steps:
        parts.append("\n".join(f"{n}. {s}" for n, s in enumerate(steps, 1)))
    parts.append(f"Changes what members see: {seen}\nBehind an experiment: {gated}")
    parts.append(f"Built and reviewed by the WRotate factory. Item {item_id}.")
    return _first_line(plan), "\n\n".join(parts)


RED_BUCKETS = ("fail", "cancel")
# The jobs of .github/workflows/test.yml that run on a pull request, by the
# name GitHub gives their check (a job's `name:` when it has one, else its
# key; none of these has one). A test reads the workflow and fails when the
# two drift apart.
REQUIRED_CHECKS = ("test", "e2e", "landing-fence")


def checks_verdict(checks: list) -> tuple[str, list[str]]:
    """GitHub's checks on a pull request (`gh pr checks --json name,bucket`):
    ("fail", names of the red ones) as soon as any check is red; ("pass", [])
    only when every one of REQUIRED_CHECKS is listed and passed (each time it
    is listed); else ("wait", []): one missing, pending, skipped or unknown.
    A check the factory does not require holds nothing up unless it is red."""
    checks = [c for c in checks if isinstance(c, dict)] if isinstance(checks, list) else []
    red = [clean_text(str(c.get("name") or "")).strip() or "a check with no name"
           for c in checks if c.get("bucket") in RED_BUCKETS]
    if red:
        return "fail", red[:MAX_REASONS]
    for name in REQUIRED_CHECKS:
        buckets = [c.get("bucket") for c in checks if c.get("name") == name]
        if not buckets or any(b != "pass" for b in buckets):
            return "wait", []
    return "pass", []


# ---------------------------------------------------------------- Phase 3a: stamps and the live check
# D7: a change needs the sw.js stamp unless every path it changes is one the
# site never serves. Over-stamping is harmless, so anything unusual stamps.
UNSERVED_FOLDERS = ("tests/", "e2e/", "docs/", "scripts/", "sql/", "supabase/", "android/", "ios/",
                    "infra/", "audit-results/")
UNSERVED_FILES = ("wrotate_test.js", "package.json", "package-lock.json")


def _served(path) -> bool:
    if _unusual(path):
        return True
    return not (any(path.startswith(f) for f in UNSERVED_FOLDERS) or path in UNSERVED_FILES
                or path.endswith(".md"))


def needs_sw_stamp(paths: list) -> bool:
    """Does a change to these paths need a new service-worker cache version? (D7)"""
    return any(_served(p) for p in paths)


# The one line each stamp rewrites. A second declaration spelled any other way
# (other spacing, let or var) is counted too: two would break the file, and
# only one of them would carry the stamp (Review Focus 5).
_SW_LINE = re.compile(r"const CACHE = 'wristlog-v(\d+)';")
_SW_ANY = re.compile(r"\b(?:const|let|var)\s+CACHE\b")
_APP_LINE = re.compile(r"const APP_VERSION = '[^'\n]*';")
_APP_ANY = re.compile(r"\b(?:const|let|var)\s+APP_VERSION\b")
# Any assignment to the name, so a second declaration in a list
# (`const A = 1, CACHE = 'x';`, `let a, APP_VERSION = 'x'`) is counted too.
# Not a property (`x.CACHE =`), not a longer name, not a comparison.
_SW_ASSIGN = re.compile(r"(?<![\w$.])CACHE\s*=(?!=)")
_APP_ASSIGN = re.compile(r"(?<![\w$.])APP_VERSION\s*=(?!=)")


def _one_line_match(text, line, loose, assign, sentence):
    """The one match of `line` in `text`; ValueError(sentence) unless there is
    exactly one, no other declaration of the same name and no other
    assignment to it."""
    found = list(line.finditer(text)) if isinstance(text, str) else []
    if len(found) != 1 or len(loose.findall(text)) != 1 or len(assign.findall(text)) != 1:
        raise ValueError(sentence)
    return found[0]


def _sw_match(text, where):
    return _one_line_match(text, _SW_LINE, _SW_ANY, _SW_ASSIGN,
                           f"The service worker file{where} does not have exactly one cache version line.")


def sw_version(text: str) -> str:
    """The cache version sw.js serves ("wristlog-v<N>"), or ValueError."""
    return f"wristlog-v{int(_sw_match(text, '').group(1))}"


def stamp_sw(text: str, base_text: str) -> str:
    """`text` (the merged sw.js) with its one cache version line set to main's
    number (`base_text`) + 1, whatever number `text` itself carries. ValueError
    unless each has exactly one such line."""
    base = int(_sw_match(base_text, " on main").group(1))
    m = _sw_match(text, "")
    return f"{text[:m.start()]}const CACHE = 'wristlog-v{base + 1}';{text[m.end():]}"


def stamp_app_version(text: str, now: datetime) -> str:
    """`text` (index.html) with its one APP_VERSION line set to DD.HH.MM in
    Pacific time, as the commit hook stamps it. ValueError unless exactly one."""
    m = _one_line_match(text, _APP_LINE, _APP_ANY, _APP_ASSIGN,
                        "The page does not have exactly one app version line.")
    stamp = now.astimezone(PACIFIC).strftime("%d.%H.%M")
    return f"{text[:m.start()]}const APP_VERSION = '{stamp}';{text[m.end():]}"


# D5: what live-check.mjs prints.
LIVE_FAILURES_CAP = 5
LIVE_FAILURE_LEN = 300
LIVE_NO_REASON = "The live check failed without saying why."


def live_check_result(stdout: str) -> dict | None:
    """The live check's one JSON line, {"ok": bool, "failures": [at most 5
    sentences of at most 300 characters]}; None for anything else (no line,
    more than one, not that shape): the check could not run. A failure that
    gives no reason (no list, an empty one, only blank lines) is a failed
    check that says so, never a pass."""
    if not isinstance(stdout, str):
        return None
    lines = [line for line in stdout.splitlines() if line.strip()]
    if len(lines) != 1:
        return None
    try:
        data = json.loads(lines[0])
    except ValueError:
        return None
    if not isinstance(data, dict) or not isinstance(data.get("ok"), bool):
        return None
    failures = data.get("failures")
    if failures is None and "failures" not in data and data["ok"] is False:
        failures = []
    if not isinstance(failures, list) or not all(isinstance(f, str) for f in failures):
        return None
    said = [" ".join(clean_text(f).split())[:LIVE_FAILURE_LEN] for f in failures]
    said = [f for f in said if f][:LIVE_FAILURES_CAP]
    if data["ok"] is False and not said:
        said = [LIVE_NO_REASON]
    return {"ok": data["ok"], "failures": said}
