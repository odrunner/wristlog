#!/usr/bin/env python3
"""AI factory: one tick. launchd (com.wrotate.factory) starts this every 5 minutes.

A tick takes the lock, writes the heartbeat, reads the state, the queue and
today's runs with four PostgREST calls (a fifth, the week's ships with no
tap, only while the self-ship switch is on), polls GitHub's checks of every
open pull request, asks factory_lib.next_action for the ONE next step, does
it, and exits. A step that only waits (a build that cannot start, a ship
that holds or polls) hands the tick on to the next one. Most ticks are idle
and start no agent at all.

Deployed copy: ~/.local/bin/wrotate-factory-tick.py with factory_lib.py,
factory_plan.py, factory_build.py, factory_review.py, planner-settings.json,
builder-settings.json and live-check.mjs beside it (launchd/TCC cannot read
~/Documents). After editing, copy them all. The live check runs in
~/.local/share/wrotate-factory/tools (its own node_modules with playwright).
Agents run on the Claude plan token (~/.config/wrotate/claude-agent.env) only;
their environment is built from nothing, so no API key can reach them.
Tests: scripts/test-factory.py"""
from __future__ import annotations

import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import time as _time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, time, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import factory_lib as fl  # noqa: E402
import factory_plan as fp  # noqa: E402
import factory_build as fb  # noqa: E402
import factory_review as fr  # noqa: E402

# What this phase may start.
CAN = frozenset({"recover", "plan", "build", "review", "ship", "close"})
CLAUDE_BIN = "/opt/homebrew/bin/claude"
# <role>-settings.json is deployed beside this file. The reviewer has the
# planner's rules (one file for both: design R7).
SETTINGS_DIR = os.path.dirname(os.path.abspath(__file__))
SETTINGS_FILE = {"reviewer": "planner-settings.json"}
UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
# A lock older than this is stale whatever its pid (a pid can be reused after
# a restart). The longest step, a build, holds the lock for up to about 170
# minutes when every one of its timeouts runs out (R23; the test
# test_the_longest_step_fits_under_the_stale_lock_age adds them up).
LOCK_STALE_MIN = 180
# How long the tick waits for a killed process to go (wait_process), and the
# timeout of one database call.
KILL_WAIT_S = 10
REST_TIMEOUT_S = 20
# R24: every agent run carries WROTATE_FACTORY_RUN=<24 random hex> in its
# environment; the sweep after the run stops what still carries it.
RUN_MARKER = "WROTATE_FACTORY_RUN"
PS, LSOF = "/bin/ps", "/usr/sbin/lsof"
SWEEP_TRIES, SWEEP_PAUSE_S, LIST_TIMEOUT_S = 3, 1.0, 10
# After a refused sign-in the queue waits this long before an agent is tried again.
AUTH_RETRY_MIN = 60
# Runs an item may have in 24 hours before it is set stuck instead of tried again:
# caps every path that puts an item back uncounted (a limit hit, a refused sign-in).
MAX_RUNS_A_DAY = 6
STUCK_TOO_MANY = "Tried 6 times in a day without a result; needs a look."
ERROR_NOTE = "The last tick stopped on an error; factory.log on the Mac Mini has the details."
_SECRETS = set()   # values never to be written anywhere (token, service key, test account password)
# D5: the live check, deployed beside this file, run by node in tools_dir().
NODE = "/opt/homebrew/bin/node"
LIVE_CHECK_SCRIPT = os.path.join(SETTINGS_DIR, "live-check.mjs")
LIVE_CHECK_TIMEOUT_S = 180
TEST_EMAIL = "test@wrotate.com"


# ── paths: from HOME at call time ─────────────────────────────────────────────
def _home() -> str:
    return os.path.expanduser("~")


def factory_dir() -> str:
    return os.path.join(_home(), ".local/share/wrotate-factory")


def work_root() -> str:
    return os.path.join(factory_dir(), "work")


def logs_dir() -> str:
    return os.path.join(_home(), ".local/share/wrotate-logs")


def tools_dir() -> str:
    """The live check's own folder: node_modules with a pinned playwright,
    installed once by hand, never by a tick (D5)."""
    return os.path.join(factory_dir(), "tools")


def _p(name: str) -> str:
    return {"lock": os.path.join(factory_dir(), "tick.lock"),
            "prompts": os.path.join(factory_dir(), "prompts"),
            "db_marker": os.path.join(factory_dir(), "db-error.marker"),
            "log": os.path.join(logs_dir(), "factory.log"),
            "heartbeat": os.path.join(logs_dir(), "factory.heartbeat"),
            "token": os.path.join(_home(), ".config/wrotate/claude-agent.env"),
            "supabase": os.path.join(_home(), ".config/wrotate/supabase.env"),
            "test_account": os.path.join(_home(), ".config/wrotate/test-account.env"),
            "mailer": os.path.join(_home(), ".local/share/wrotate-agents/send-agent-email.py")}[name]


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(t: datetime) -> str:
    return t.astimezone(timezone.utc).isoformat()


def _scrub(text: str) -> str:
    for s in _SECRETS:
        if s:
            text = text.replace(s, "[hidden]")
    return text


def log_line(text: str) -> None:
    os.makedirs(logs_dir(), exist_ok=True)
    with open(_p("log"), "a") as fh:
        fh.write(f"[{datetime.now().astimezone().isoformat(timespec='seconds')}] {_scrub(text)}\n")


# ── the database (PostgREST, service-role key) ───────────────────────────────
def supabase_creds():
    """URL + service key from ~/.config/wrotate/supabase.env (as cost-report.py reads it)."""
    vals = {}
    try:
        with open(_p("supabase")) as fh:
            for line in fh:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    vals[k.strip()] = v.strip()
    except OSError:
        pass
    key = vals.get("SUPABASE_SERVICE_ROLE_KEY")
    if key:
        _SECRETS.add(key)
    return vals.get("SUPABASE_URL"), key


def rest(method, path, params=None, body=None, prefer=None):
    """One PostgREST call. Returns the decoded JSON (None for an empty reply)."""
    url, key = supabase_creds()
    if not url or not key:
        raise RuntimeError("no SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY in ~/.config/wrotate/supabase.env")
    full = f"{url}/rest/v1/{path}" + ("?" + urllib.parse.urlencode(params) if params else "")
    req = urllib.request.Request(full, method=method,
                                 data=None if body is None else json.dumps(body).encode())
    for k, v in (("apikey", key), ("Authorization", "Bearer " + key),
                 ("Content-Type", "application/json"), ("User-Agent", "curl/8.4.0")):
        req.add_header(k, v)
    if prefer:
        req.add_header("Prefer", prefer)
    try:
        with urllib.request.urlopen(req, timeout=REST_TIMEOUT_S) as resp:
            raw = resp.read().decode()
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")[:200]
        raise RuntimeError(f"{method} {path}: HTTP {e.code} {detail}") from None
    return json.loads(raw) if raw.strip() else None


def _set_state(fields: dict) -> None:
    rest("PATCH", "factory_state", {"id": "eq.1"}, fields)


# ── processes ─────────────────────────────────────────────────────────────────
def popen(argv, env, cwd):
    """Every process the tick starts goes through here (tests replace it).
    A new session = a new process group, so all of it can be killed at the end.
    Output that is not UTF-8 (a builder's binary file in a diff, an odd file
    name) is read with a replacement character, never a crash."""
    return subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, env=env, cwd=cwd, text=True,
                            errors="replace", start_new_session=True)


def run_process(argv, env, cwd, input_text, timeout_s) -> dict:
    """Start a process and wait for it. An OSError means it never started."""
    return wait_process(popen(argv, env, cwd), input_text, timeout_s)


def _kill_group(pid) -> None:
    try:
        os.killpg(pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):   # gone, or an exited leader not reaped yet
        pass


def wait_process(proc, input_text, timeout_s) -> dict:
    """Feed a started process its input and wait; then kill its whole group,
    whether it ended or timed out. For an agent, sweep_processes then looks
    for what left the group (R24)."""
    try:
        out, err = proc.communicate(input_text, timeout=timeout_s)
        _kill_group(proc.pid)
        return {"rc": proc.returncode, "out": out or "", "err": err or "",
                "timed_out": False, "pid": proc.pid}
    except subprocess.TimeoutExpired:
        _kill_group(proc.pid)
        try:
            proc.communicate(timeout=KILL_WAIT_S)
        except subprocess.TimeoutExpired:
            pass
        return {"rc": None, "out": "", "err": "", "timed_out": True, "pid": proc.pid}


# ── the sweep after an agent's run (R24) ──────────────────────────────────────
def _listing(argv) -> str:
    """The output of a listing tool, "" when it is missing or fails."""
    try:
        r = subprocess.run(argv, stdin=subprocess.DEVNULL, capture_output=True, text=True, errors="replace",
                           timeout=LIST_TIMEOUT_S, env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"})
    except (OSError, subprocess.SubprocessError):
        return ""
    return r.stdout or ""


def _marked_pids(marker: str) -> set:
    """This account's processes whose environment holds RUN_MARKER=<marker>.
    ps -E shows the environment of a process only where macOS hands it over:
    measured on this Mac, python and node yes, /bin/sh, /bin/zsh and
    /bin/sleep no. The marker is random per run and never on a command line
    the runner writes, so a word in the arguments that matches is the run's
    own doing too."""
    word = f"{RUN_MARKER}={marker}"
    pids = set()
    for line in _listing([PS, "-Eww", "-x", "-o", "pid=,command="]).splitlines():
        parts = line.split()
        if len(parts) > 1 and parts[0].isdigit() and word in parts[1:]:
            pids.add(int(parts[0]))
    return pids


def _pids_in(folder: str) -> set:
    """This account's processes whose current folder is `folder` or below it
    (lsof; nothing when lsof is missing)."""
    if not folder:
        return set()
    root = os.path.realpath(folder)
    pids, pid = set(), None
    for line in _listing([LSOF, "-a", "-u", str(os.getuid()), "-d", "cwd", "-Fpn"]).splitlines():
        if line[:1] == "p" and line[1:].isdigit():
            pid = int(line[1:])
        elif line[:1] == "n" and pid is not None and (line[1:] == root or line[1:].startswith(root + "/")):
            pids.add(pid)
    return pids


def sweep_processes(marker: str, folder: str, pgid=None, tries=SWEEP_TRIES, pause_s=SWEEP_PAUSE_S) -> int:
    """R24, best effort: stop what an agent's run left running. SIGKILL the
    run's process group (`pgid`), then, up to `tries` times `pause_s` apart
    until nothing is found, every process of this account whose environment
    holds this run's marker or whose current folder is under `folder`.
    Returns how many such processes are still there at the end (0 normally).
    Never this process or its parent. A process that scrubbed its
    environment (or runs a binary whose environment macOS does not show),
    left the folder and left the group is not seen and stays: it keeps its
    box, and the folder path it may write is never used again (R20)."""
    if not isinstance(marker, str) or not re.fullmatch(r"[0-9a-f]{24}", marker):
        raise ValueError("the run marker is not 24 hex characters")
    if pgid:
        _kill_group(pgid)
    spare = {0, 1, os.getpid(), os.getppid()}
    for _ in range(tries):
        found = (_marked_pids(marker) | _pids_in(folder)) - spare
        if not found:
            return 0
        for pid in found:
            try:
                os.kill(pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
        _time.sleep(pause_s)
    return len((_marked_pids(marker) | _pids_in(folder)) - spare)


# ── sign-in ───────────────────────────────────────────────────────────────────
def read_token() -> str:
    """CLAUDE_CODE_OAUTH_TOKEN=… (optional `export`, optional quotes); "" when absent."""
    try:
        with open(_p("token")) as fh:
            lines = fh.read().splitlines()
    except OSError:
        return ""
    for line in lines:
        line = line.strip()
        if line.startswith("export "):
            line = line[len("export "):].strip()
        if line.startswith("CLAUDE_CODE_OAUTH_TOKEN="):
            v = line.split("=", 1)[1].strip()
            if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
                v = v[1:-1].strip()
            if v:
                _SECRETS.add(v)
            return v
    return ""


def _mail_auth(now: datetime) -> None:
    """One email a Pacific day, through send-agent-email.py as the weekly agents send it."""
    day = now.astimezone(fl.PACIFIC).date().isoformat()
    marker = os.path.join(factory_dir(), f"auth-mail-{day}")
    if os.path.exists(marker):
        return
    fb.write_private(marker)           # before sending: a failing send is not retried every 5 minutes
    body = ("The AI factory could not start an agent: headless claude has no working sign-in token.\n"
            "Run `claude setup-token` and save it as CLAUDE_CODE_OAUTH_TOKEN=... in "
            "~/.config/wrotate/claude-agent.env\nThe factory stays idle until then.\n")
    try:
        run_process(["python3", _p("mailer"), f"WRotate factory FAILED — sign-in needed {day}", "-"],
                    {"HOME": _home(), "PATH": fl.AGENT_PATH}, factory_dir(), body, 60)
    except OSError as e:
        log_line(f"auth email not sent: {type(e).__name__}: {e}")


def set_auth(ok: bool, now: datetime) -> bool:
    """Record whether sign-in works. True when this call turned it false (and mailed)."""
    if ok:
        rest("PATCH", "factory_state", {"id": "eq.1", "auth_ok": "not.is.true"}, {"auth_ok": True})
        return False
    changed = rest("PATCH", "factory_state", {"id": "eq.1", "auth_ok": "not.is.false"},
                   {"auth_ok": False}, prefer="return=representation")
    if changed:
        _mail_auth(now)
    return bool(changed)


# ── one agent run ─────────────────────────────────────────────────────────────
def _fail(text: str) -> dict:
    return {"ok": False, "cost_usd": 0.0, "limit_hit": False, "text": text, "started": False}


def _preflight(role, workdir=None):
    """Everything an agent needs before it can start: (argv, prompt template,
    token, None, None), or (None, None, None, why, reason) when something is
    missing; `reason` is a short key for the once-an-hour log line.
    A builder's start names its folder (builder_argv): without `workdir` its
    argv is None and only the rest is checked. An unknown role, or a folder the
    builder's rules cannot name, raises ValueError."""
    settings = os.path.join(SETTINGS_DIR, SETTINGS_FILE.get(role, f"{role}-settings.json"))
    if role == "builder":
        argv = None if workdir is None else fl.builder_argv(workdir, settings, claude_bin=CLAUDE_BIN)
    else:
        argv = fl.agent_argv(role, CLAUDE_BIN, settings)
    if not os.path.isfile(settings):
        return None, None, None, f"settings file missing: {settings}", "settings"
    prompt_file = os.path.join(_p("prompts"), f"{role}.md")
    try:
        with open(prompt_file) as fh:
            template = fh.read()
    except OSError:
        return None, None, None, f"prompt file missing: {prompt_file}", "prompt"
    if not (os.path.isfile(CLAUDE_BIN) and os.access(CLAUDE_BIN, os.X_OK)):
        return None, None, None, f"claude is not installed at {CLAUDE_BIN}", "binary"
    token = read_token()
    if not token:
        set_auth(False, _now())
        return None, None, None, "no sign-in token in ~/.config/wrotate/claude-agent.env", "token"
    return argv, template, token, None, None


def run_agent(role, item, workdir, timeout_s, prompt_vars=None) -> dict:
    """Run one headless agent on an item and record it in factory_runs. A
    builder's result also carries its raw stream record (`out`)."""
    argv, template, token, why, _ = _preflight(role, workdir)  # ValueError for an unknown role
    if why:
        return _fail(why)
    plan = item.get("plan")
    values = {"__ITEM_TEXT__": str(item.get("text") or ""),
              "__PLAN__": "" if plan is None else json.dumps(plan, indent=2),
              "__WORKDIR__": workdir, "__OUT__": os.path.join(workdir, "out.json")}
    values.update(prompt_vars or {})
    # One pass: text from the item is never scanned again for placeholders.
    prompt = re.sub(r"__[A-Z_]+__", lambda m: str(values.get(m.group(0), m.group(0))), template)

    started = _now()
    marker = secrets.token_hex(12)
    try:
        child = popen(argv, dict(fl.agent_env(_home(), token), **{RUN_MARKER: marker}), workdir)
    except OSError as e:                     # the process never started: no run to record
        return _fail(f"could not start the agent: {type(e).__name__}: {_scrub(str(e))[:200]}")
    proc = wait_process(child, prompt, timeout_s)
    left = sweep_processes(marker, workdir, pgid=child.pid)
    if left:
        log_line(f"{role} {item['id']}: {left} processes it started could not be stopped")
    if proc["timed_out"]:
        result = {"ok": False, "cost_usd": 0.0, "limit_hit": False, "text": "timed out"}
    else:
        result = fl.parse_agent_result(proc["out"])
    result["started"] = True
    if role == "builder":
        result["out"] = proc["out"]
    rest("POST", "factory_runs", body={
        "item_id": item["id"], "role": role, "started_at": _iso(started), "finished_at": _iso(_now()),
        "cost_usd": result["cost_usd"], "ok": result["ok"], "limit_hit": result["limit_hit"]})
    if result["ok"]:
        set_auth(True, _now())
    elif not proc["timed_out"] and not result["limit_hit"] and fl.sign_in_refused(result):
        result["auth_refused"] = True
        set_auth(False, _now())
    return result


def _pacific_midnight_utc(now: datetime) -> str:
    day = now.astimezone(fl.PACIFIC).date()
    return _iso(datetime.combine(day, time(0, 0), tzinfo=fl.PACIFIC))


def _put_back(item_id, role, pre_status, in_status, why) -> str:
    """In-step -> pre-step, attempts untouched; never over an owner's change.
    Returns the line for the log."""
    back = rest("PATCH", "factory_items", {"id": f"eq.{item_id}", "status": f"eq.{in_status}"},
                {"status": pre_status, "step_started_at": None, "updated_at": _iso(_now())},
                prefer="return=representation")
    return f"{role} {item_id}: {why}; " + ("put back to " + pre_status if back
                                          else "not put back, its status changed meanwhile")


def run_step(item, role, pre_status, in_status, workdir, prompt_vars=None, claim_filters=None) -> dict:
    """Claim an item (pre_status -> in_status), run the role's agent on it.
    Nothing is claimed unless the agent can start, the factory is not paused
    (read again here) and the item has had fewer than MAX_RUNS_A_DAY runs of
    this role in 24 hours (else it is set stuck, and "capped" is true):
    {"claimed": False, "started": False, "why": …}, the caller logs it. An agent that still fails to start, or a
    usage-limit refusal, puts the item back uncounted (the refusal also sets
    the backoff), and so does a refused sign-in (auth_ok false, retried in an
    hour); anything else leaves it in in_status for the caller to finish.
    `claim_filters` narrow the claim further (the reviewer's: pre and in
    status are both reviewing, so it also asks for no start time and no
    pull request)."""
    if in_status not in fl.ROLE_TIMEOUT_MIN:
        return {"claimed": False, "started": False, "why": f"{in_status!r} is not a step status"}
    try:
        why = _preflight(role, workdir)[3]
    except ValueError as e:
        why = str(e)
    if why:
        return {"claimed": False, "started": False, "why": why}
    now = _now()
    state = (rest("GET", "factory_state", {"id": "eq.1", "select": "paused"}) or [{}])[0]
    if state.get("paused"):
        return {"claimed": False, "started": False, "why": "the factory was paused"}
    # Runs of this role only: a normal life is already plan, build, review,
    # build, review, so a cap over every role would refuse a healthy item.
    recent = rest("GET", "factory_runs", {"item_id": f"eq.{item['id']}", "role": f"eq.{role}",
                                          "started_at": "gte." + _iso(now - timedelta(hours=24)),
                                          "select": "id"}) or []
    if len(recent) >= MAX_RUNS_A_DAY:
        stuck = rest("PATCH", "factory_items", {"id": f"eq.{item['id']}", "status": f"eq.{pre_status}"},
                     {"status": "stuck", "step_started_at": None, "last_error": STUCK_TOO_MANY,
                      "updated_at": _iso(now)}, prefer="return=representation")
        return {"claimed": False, "started": False, "capped": bool(stuck),
                "why": (f"{len(recent)} runs in 24 hours; set stuck" if stuck
                        else f"its status is no longer {pre_status}")}
    claimed = rest("PATCH", "factory_items",
                   dict({"id": f"eq.{item['id']}", "status": f"eq.{pre_status}"}, **(claim_filters or {})),
                   {"status": in_status, "step_started_at": _iso(now), "updated_at": _iso(now)},
                   prefer="return=representation")
    if not claimed:
        log_line(f"{role} {item['id']}: not started, its status is no longer {pre_status}")
        return {"claimed": False}
    try:
        os.makedirs(workdir, exist_ok=True)
    except OSError as e:
        result = _fail(f"could not make the work folder: {type(e).__name__}: {e}")
    else:
        result = run_agent(role, claimed[0], workdir, fl.ROLE_TIMEOUT_MIN[in_status] * 60, prompt_vars)
    if result.get("started") is False:
        # Claimed and put back again on every tick until it can start: one line an hour.
        key = "did-not-start-%s-%s" % (role, item["id"] if UUID_RE.fullmatch(str(item["id"])) else "other")
        line = once_an_hour(key, _put_back(item["id"], role, pre_status, in_status,
                                           "did not start (" + result["text"] + ")"))
        if line:
            log_line(line)
        return dict(result, claimed=True, why=result["text"])
    if result.get("limit_hit"):
        log_line(_put_back(item["id"], role, pre_status, in_status, "hit the plan limit"))
        hits = rest("GET", "factory_runs", {"started_at": "gte." + _pacific_midnight_utc(now),
                                            "limit_hit": "is.true", "select": "id"}) or []
        _set_state({"backoff_until": _iso(fl.backoff_until(max(len(hits), 1), now))})
    elif result.get("auth_refused"):
        log_line(_put_back(item["id"], role, pre_status, in_status, "sign-in was refused"))
        _set_state({"backoff_until": _iso(_now() + timedelta(minutes=AUTH_RETRY_MIN))})
    return dict(result, claimed=True)


# ── recover a stale item ──────────────────────────────────────────────────────
def tidy_work() -> str:
    """Remove what does not belong in work/: every direct child that is not a
    UUID-named real folder (a file, a link, any other folder a planner left).
    A link is unlinked, never followed. "" when done, else why not."""
    root = work_root()
    if os.path.islink(root):
        return "the work folder is a link"
    if not os.path.isdir(root):
        return ""
    for name in os.listdir(root):
        path = os.path.join(root, name)
        if os.path.islink(path) or not os.path.isdir(path):
            os.unlink(path)
        elif not UUID_RE.fullmatch(name):
            shutil.rmtree(path)                  # never follows a link inside
    return ""


def remove_workdir(item_id) -> str:
    """Delete work/<item-id>/: "removed", "none", or "refused: why"."""
    if not isinstance(item_id, str) or not UUID_RE.fullmatch(item_id):
        return "refused: the item id is not a UUID"
    root = os.path.realpath(work_root())
    path = os.path.realpath(os.path.join(root, item_id))
    if os.path.dirname(path) != root or os.path.basename(path) != item_id:
        return "refused: the work folder resolves outside work/"
    if not os.path.isdir(path):
        return "none"
    shutil.rmtree(path)
    return "removed"


CHECKS_DID_NOT_FINISH = "The checks on GitHub did not finish. Drop this item to close its pull request."
SHIP_STOPPED = "Putting this live stopped part-way; tap Ship again."
# A ship past its push to main (or one that may be) is never put back: it goes on.
SHIP_CARRYING_ON = "Going live stopped part-way; carrying on."
UNDO_CARRYING_ON = "The undo stopped part-way; carrying on."


def do_recover(item, now, state=None, auto_ships=None) -> str:
    if item["status"] == "shipping":
        # A push to main that went through before the tick stopped goes on to
        # the publish run, never back to ready, never pushed twice.
        line = fr.recover_ship(item, now, sys.modules[__name__])
        if line:
            return line
    if item["status"] == "reviewing" and item.get("pr_url"):
        # I1: a long step held the lock past the 90th minute, so nobody polled.
        # Poll once more: ready, red or merged settles it; still waiting is stuck.
        line = fr.recover_checks(item, now, sys.modules[__name__], state=state, auto_ships=auto_ships)
        if line is not None:
            return line
    status, attempts = fl.recover_status(item)
    # A stall and a plan that failed both count as an attempt, so the stuck note names neither.
    note = "Did not finish twice; needs a look." if status == "stuck" else "Stopped part-way; put back once."
    fields = {"status": status, "attempts": attempts, "step_started_at": None, "updated_at": _iso(now)}
    if item["status"] == "reviewing" and item.get("pr_url"):
        note = CHECKS_DID_NOT_FINISH
    elif item["status"] == "shipping":
        # At its start, no push claimed: back to ready for a tap, its ship record
        # gone. Waiting for its checks, past the push or in an undo: it stays
        # shipping and goes on with its stage (fl.recover_status).
        note = SHIP_STOPPED if status == "ready" else (
            UNDO_CARRYING_ON if fl.ship_stage(item).startswith("undo") else SHIP_CARRYING_ON)
        if status == "ready" and item.get("ship") is not None:
            fields["ship"] = None
    fields["last_error"] = note
    moved = rest("PATCH", "factory_items", {"id": f"eq.{item['id']}", "status": f"eq.{item['status']}"},
                 fields, prefer="return=representation")
    if not moved:
        return f"recover {item['id']}: skipped, its status changed meanwhile"
    line = f"recover {item['id']}: {item['status']} -> {status}; work folder {remove_workdir(item['id'])}"
    if item["status"] == "building":            # every build folder (R20) and the stopped round's commit
        line += "; build folders " + fb.forget_build(item["id"], sys.modules[__name__])
    if item["status"] == "reviewing":           # the reviewer's tree and the round's commit
        line += "; review tree " + fr.remove_review_tree(item["id"], sys.modules[__name__])
        fb._drop_ref(item["id"], sys.modules[__name__])
    return line


# ── the tick ──────────────────────────────────────────────────────────────────
def _pid_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def take_lock() -> bool:
    path = _p("lock")
    for _ in range(2):
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            try:
                with open(path) as fh:
                    pid = int(fh.read().strip() or 0)
            except (OSError, ValueError):
                pid = 0
            try:
                age_min = (datetime.now(timezone.utc).timestamp() - os.path.getmtime(path)) / 60
            except OSError:
                age_min = 0.0
            if age_min > LOCK_STALE_MIN:
                log_line(f"tick.lock is {age_min:.0f} minutes old (pid {pid}); taken over")
            elif pid > 0 and _pid_alive(pid):
                return False
            try:
                os.unlink(path)                  # the holder is gone: take it over
            except FileNotFoundError:
                pass
            continue
        with os.fdopen(fd, "w") as fh:
            fh.write(str(os.getpid()))
        return True
    return False


def release_lock() -> None:
    try:
        with open(_p("lock")) as fh:
            if fh.read().strip() == str(os.getpid()):
                os.unlink(_p("lock"))
    except OSError:
        pass


def _hourly(marker: str, every_s: int = 3600) -> bool:
    """True at most once an hour (every_s) per marker file (and touches it then).
    True as well when the marker cannot be written (a full disk): a line too
    many beats a step that fails on every tick, and a GitHub failure is then
    counted, which sets the item stuck at once when the count cannot be
    written either (R25)."""
    try:
        # Wall clock, as the file's own time is.
        if datetime.now(timezone.utc).timestamp() - os.path.getmtime(marker) < every_s:
            return False
    except OSError:
        pass
    try:
        fb.write_private(marker)
    except OSError:
        pass
    return True


def once_an_hour(reason: str, line: str) -> str:
    """A "not started" line that would repeat every tick: logged once an hour per reason."""
    return line if _hourly(os.path.join(factory_dir(), f"not-started-{reason}.marker")) else ""


def once_a_day(reason: str, line: str) -> str:
    """A line about something that stays as it is for days (R25: a folder
    that could not be removed): logged once a day per reason."""
    return line if _hourly(os.path.join(factory_dir(), f"daily-{reason}.marker"), 86400) else ""


def _db_down(e: Exception) -> str:
    """The database cannot be read: one log line an hour at most."""
    if not _hourly(_p("db_marker")):
        return ""
    return f"database unreachable: {type(e).__name__}: {_scrub(str(e))[:300]}"


def _heartbeat(now: datetime) -> None:
    """Both heartbeats: the local file (watched by the 9:15 cost email) and the row."""
    with open(_p("heartbeat"), "w") as fh:
        fh.write(_iso(now))
    _set_state({"heartbeat_at": _iso(now)})


def poll_checks(items, now: datetime, state=None, auto_ships=None) -> None:
    """R14: GitHub's checks of every open pull request, polled at the start
    of every tick (paused, waiting or without a token too: no agent, no
    cost), before the tick's one step. Each poll's line is logged here; an
    error in one is logged and the others still run. `state` and
    `auto_ships` decide whether a green one ships with no tap (D4)."""
    for it in fl.checks_due(items, now):
        try:
            line = fr.do_checks(it, now, sys.modules[__name__], state=state, auto_ships=auto_ships)
        except Exception as e:
            line = f"checks {it.get('id')}: error: {type(e).__name__}: {_scrub(str(e))[:300]}"
        if line:
            log_line(line)


def read_test_account():
    """(email, password) of the test account the live check signs in as, from
    ~/.config/wrotate/test-account.env (WROTATE_TEST_PASS=…, optional
    WROTATE_TEST_EMAIL=…, else test@wrotate.com; optional `export`, optional
    quotes); None when there is no password. The password joins the values
    never written anywhere."""
    try:
        with open(_p("test_account")) as fh:
            lines = fh.read().splitlines()
    except OSError:
        return None
    vals = {}
    for line in lines:
        line = line.strip()
        if line.startswith("export "):
            line = line[len("export "):].strip()
        key, eq, v = line.partition("=")
        if not eq or key.strip() not in ("WROTATE_TEST_PASS", "WROTATE_TEST_EMAIL"):
            continue
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
            v = v[1:-1].strip()
        vals[key.strip()] = v
    password = vals.get("WROTATE_TEST_PASS")
    if not password:
        return None
    _SECRETS.add(password)
    return vals.get("WROTATE_TEST_EMAIL") or TEST_EMAIL, password


def _live_not_run(reason: str, line: str):
    """The live check could not run: None, the reason in the log once an hour."""
    said = once_an_hour("live-" + reason, "live check: could not run, " + line)
    if said:
        log_line(said)
    return None


def live_check(expect_sw=None):
    """D5: the live site's check, {"ok": bool, "failures": [plain sentences]},
    or None when it could not run (no test account, no tools folder, node
    missing, out of time, a non-zero exit, not exactly one JSON line).
    `expect_sw` is the "wristlog-vN" sw.js must serve, or a later one (None:
    any). node runs live-check.mjs in the tools folder (its own playwright)
    with HOME, PATH, the test account and LIVE_SW only. Nothing it prints is
    logged; its sentences are scrubbed of the password and the email."""
    account = read_test_account()
    if account is None:
        return _live_not_run("account", "no test account password in ~/.config/wrotate/test-account.env")
    tools = tools_dir()
    if not os.path.isdir(tools) or os.path.islink(tools):
        return _live_not_run("tools", "the tools folder ~/.local/share/wrotate-factory/tools is missing")
    if not os.path.isfile(LIVE_CHECK_SCRIPT):
        return _live_not_run("script", f"{LIVE_CHECK_SCRIPT} is missing")
    email, password = account
    env = {"HOME": _home(), "PATH": fl.AGENT_PATH, "WROTATE_TEST_EMAIL": email, "WROTATE_TEST_PASS": password}
    if expect_sw is not None:
        if not isinstance(expect_sw, str) or not re.fullmatch(r"wristlog-v\d+", expect_sw):
            return _live_not_run("version", "the version to look for is not wristlog-v<number>")
        env["LIVE_SW"] = expect_sw
    try:
        r = run_process([NODE, LIVE_CHECK_SCRIPT], env, tools, "", LIVE_CHECK_TIMEOUT_S)
    except OSError as e:
        # Never the exception's own words: they may hold the command line.
        return _live_not_run("start", f"node did not start ({type(e).__name__})")
    if r["timed_out"]:
        return _live_not_run("time", f"it took longer than {LIVE_CHECK_TIMEOUT_S} s")
    if r["rc"] != 0:
        said = fb._note(((r["err"] or "").strip().splitlines() or [""])[0].replace(email, "[hidden]"),
                        sys.modules[__name__])[:200]
        return _live_not_run("exit", f"node ended with exit {r['rc']}: {said}")
    result = fl.live_check_result(r["out"])
    if result is None:
        return _live_not_run("output", "its output was not one JSON line")
    result["failures"] = [_scrub(f).replace(email, "[hidden]") for f in result["failures"]]
    return result


def auto_ships_this_week(state: dict, now: datetime):
    """D4: the ship records of items shipped with no tap (any status: live
    ones too), for the weekly limit; [] while the switch is off (nothing to
    decide). One still on its way that has not reached main yet (no `at`)
    counts as this week's. None when they cannot be read: the limit then
    counts as reached for this tick (fail closed), logged once an hour."""
    if state.get("auto_ship") is not True:
        return []
    try:
        rows = rest("GET", "factory_items", {"select": "status,ship", "ship->>auto": "eq.true"}) or []
    except Exception as e:
        line = once_an_hour("auto-ships", f"auto ships: this week's could not be read, so none ships with no tap "
                                          f"this tick: {type(e).__name__}: {_scrub(str(e))[:300]}")
        if line:
            log_line(line)
        return None
    ships = []
    for r in rows:
        ship = r.get("ship") if isinstance(r, dict) else None
        if isinstance(ship, dict) and r.get("status") == "shipping" and fl._readable_time(ship.get("at")) is None:
            ship = dict(ship, at=_iso(now))
        ships.append(ship)
    return ships


def _do(step: dict, items: list, now: datetime, state=None, auto_ships=None, cache=None) -> str:
    """Take the step next_action chose; its line for the log."""
    found = next(i for i in items if i["id"] == step["item"])
    t = sys.modules[__name__]
    if step["do"] == "recover":
        return do_recover(found, now, state=state, auto_ships=auto_ships)
    if step["do"] == "plan":
        return fp.do_plan(found, now, t, state=state)
    if step["do"] == "build":
        return fb.do_build(found, now, t)
    if step["do"] == "review":
        return fr.do_review(found, now, t)
    if step["do"] == "ship":
        return fr.do_ship(found, now, t, others=items, cache=cache)
    if step["do"] == "close":
        return fr.do_close(found, now, t)
    return f"idle: {step['do']} is not built yet"


# What the tick reads when the factory's state row is missing or not readable:
# paused, so nothing new starts; a ship that may be on main and every undo go
# on (fl._goes_on_while_paused), as do recover and close (final wave R10).
STATE_UNREAD = {"paused": True}


def _read_state() -> dict:
    """The factory_state row, or STATE_UNREAD (logged once an hour) when it is
    missing, not an object, or cannot be read. The items are still read: a
    database that is down is said by the items' read."""
    try:
        rows = rest("GET", "factory_state", {"id": "eq.1"})
    except Exception as e:
        rows, why = None, f"{type(e).__name__}: {_scrub(str(e))[:200]}"
    else:
        why = "no row came back" if not rows else "it is not a row"
    row = rows[0] if isinstance(rows, list) and rows else None
    if isinstance(row, dict) and row:
        return row
    line = once_an_hour("state-unread", f"state: the factory's state could not be read ({why}); "
                                        f"nothing new starts this tick")
    if line:
        log_line(line)
    return dict(STATE_UNREAD)


def _tick_locked(now: datetime) -> str:
    try:
        _heartbeat(now)
        state = _read_state()
        items = rest("GET", "factory_items", {"status": "not.in.(live,dropped,stuck)",
                                              "order": "created_at"}) or []
        # Dropped items whose pull request is still open, for the close step.
        items += rest("GET", "factory_items", {"status": "eq.dropped", "pr_url": "not.is.null",
                                               "order": "created_at"}) or []
        runs = rest("GET", "factory_runs", {"started_at": "gte." + _pacific_midnight_utc(now),
                                            "select": "role,started_at,limit_hit"}) or []
    except Exception as e:
        return _db_down(e)
    auto_ships = auto_ships_this_week(state, now)
    poll_checks(items, now, state, auto_ships)
    mailed = fr.retry_mail(sys.modules[__name__], now)   # emails whose send failed, once an hour
    if mailed:
        log_line(mailed)
    try:
        fb.clear_low_disk(sys.modules[__name__])
        token, can = read_token(), CAN
        if not token:
            # Recover, ship and close start no agent: they go on (final wave, minor 3).
            can = CAN & fl.NO_AGENT
            if state.get("auth_ok") is not False and set_auth(False, now):
                log_line("auth: no sign-in token in ~/.config/wrotate/claude-agent.env; "
                         "no agent starts until one is saved")
        until = state.get("backoff_until")
        waiting = bool(until and now < fl._parse_iso(until))
        note = state.get("note") or ""
        if note == ERROR_NOTE or (note.startswith(fb.MACHINE_NOTE) and not waiting):
            _set_state({"note": None})
        if token and state.get("auth_ok") is False and not waiting:
            # A token is there and no refusal is being waited out: unknown until the next run says.
            rest("PATCH", "factory_state", {"id": "eq.1", "auth_ok": "is.false"}, {"auth_ok": None})
        step = fl.next_action(items, state, runs, now, can=can)
        if step["do"] == "idle":
            return "idle: " + (step["why"] if token else "no sign-in token")
        pool, cache = items, {}
        while True:
            line = _do(step, items, now, state, auto_ships, cache)
            if step["do"] == "build" and isinstance(line, fb.BuildWaits):
                # Low disk or a builder that cannot start holds every build, not the
                # plans: the next rule gets this tick (final wave, minor 10).
                can = can - {"build"}
            elif step["do"] == "ship" and isinstance(line, fr.ShipWaits):
                # A ship that holds or waits holds only itself: another ship (one
                # past its push first of all) or the next rule gets this tick.
                pool = [i for i in pool if i["id"] != step["item"]]
                found = next(i for i in items if i["id"] == step["item"])
                if line.claimed:
                    # A push to main was claimed: the tick's snapshot of the
                    # items no longer shows it, so no other ship goes on.
                    can = (can & fl.NO_AGENT) - {"ship"}
                elif fl.ship_stage(found) != "start" or fl.may_be_on_main(found):
                    # Only a hold at the start hands the tick to an agent: a ship
                    # waiting for its checks, its publish or the live check, or
                    # one whose claimed push may be on main, is watched again
                    # next tick, not after a long build.
                    can = can & fl.NO_AGENT
            else:
                return line
            after = fl.next_action(pool, state, runs, now, can=can)
            if after["do"] == "idle":
                return line
            if line:
                log_line(line)
            step = after
    except Exception as e:
        try:
            _set_state({"note": ERROR_NOTE})
        except Exception:
            pass
        return f"error: {type(e).__name__}: {_scrub(str(e))[:300]}"


def tick(now: datetime = None) -> str:
    """One tick. Returns its line for the log; "" or "idle: …" is not logged."""
    now = now or _now()
    os.makedirs(factory_dir(), exist_ok=True)
    os.makedirs(logs_dir(), exist_ok=True)
    if not take_lock():
        # R10: a live tick holds the lock (a build runs up to 90 minutes). Beat
        # for it, so the watch on the heartbeat does not call the factory dead.
        try:
            _heartbeat(now)
        except Exception as e:
            return _db_down(e)
        return ""
    try:
        return _tick_locked(now)
    finally:
        release_lock()


def main() -> int:
    try:
        line = tick()
    except Exception as e:                      # e.g. the lock folder cannot be written
        line = f"error: {type(e).__name__}: {_scrub(str(e))[:300]}"
    if line and not line.startswith("idle:"):
        try:
            log_line(line)
        except OSError:
            pass
    return 0                                    # launchd keeps the timer going whatever happened


if __name__ == "__main__":
    sys.exit(main())
