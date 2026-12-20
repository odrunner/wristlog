"""AI factory: the planner step. An item with status `idea` is handed to a
headless, read-only planner (planner-settings.json, tools Read/Glob/Grep/Write)
that writes plan.json; this module checks the plan and stores it for the owner.

The tick passes itself in as `t`: deployed, the tick runs as __main__ under
another file name, so this module cannot import it. Every database call,
process start and path goes through `t`, which is what the tests replace.
Deployed beside the tick (~/.local/bin/factory_plan.py).
Tests: scripts/test-factory.py"""
from __future__ import annotations

import json
import os
import shutil
import stat

import factory_lib as fl

CLONE_URL = "https://github.com/odrunner/wristlog.git"   # public: no credentials
GIT_TIMEOUT_S = 180
PLAN_MAX_BYTES = 64 * 1024
LIST_CAP = 30          # entries kept in each list of a stored plan
STR_CAP = 2000         # characters kept in each string of a stored plan
ERROR_CAP = 300        # characters of last_error
MAX_ATTEMPTS = 2       # the second failed plan makes the item stuck
# Every git command: no hook and no fsmonitor program from the clone ever runs,
# and no checked-out file is a real link (one could point anywhere on the Mac).
GIT = ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.symlinks=false"]
# Files in the clone that `--setting-sources project` would load into the planner.
CLONE_SETTINGS = (".claude/settings.json", ".claude/settings.local.json", ".mcp.json")


# ── the clone the planner reads ───────────────────────────────────────────────
# Nothing in the clone is writable by an agent: the planner and the reviewer
# may write only under work/ (planner-settings.json), and a builder works in a
# standalone clone of its own under build/ (factory_build.py), never in this
# one. The tick resets it to main of CLONE_URL before every planner run and
# every build.
def clone_dir(t) -> str:
    return os.path.join(t.factory_dir(), "repo")


def _git_env(t) -> dict:
    """The whole environment git gets. No token or service key is in it; no
    global or system config is read (the owner's global config names a GitHub
    credential helper), no prompt is shown, and a broken clone never falls
    through to a repository above the factory folder."""
    return {"HOME": t._home(), "PATH": fl.AGENT_PATH, "GIT_TERMINAL_PROMPT": "0",
            "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CEILING_DIRECTORIES": t.factory_dir()}


def _git(t, args, cwd, repo=None):
    """One git command (GIT + `-C repo` + args): None when it worked, else why not."""
    argv = GIT + (["-C", repo] if repo else []) + args
    sub = args[0]
    try:
        r = t.run_process(argv, _git_env(t), cwd, "", GIT_TIMEOUT_S)
    except OSError as e:
        return f"could not start git: {type(e).__name__}: {e}"
    if r["timed_out"]:
        return f"git {sub} took longer than {GIT_TIMEOUT_S} s"
    if r["rc"] != 0:
        first = (r["err"].strip().splitlines() or [""])[0][:200]
        return f"git {sub} failed (exit {r['rc']}): {first}"
    return None


def refresh_clone(t):
    """Make the clone exist and match main of CLONE_URL (shallow: one commit).
    None when ready, else why not. The fetch names the URL, so the clone's own
    remote config is never used. A fresh clone goes into repo.partial and is
    renamed only when complete, so a clone cut off by the timeout never looks
    like a usable one."""
    clone = clone_dir(t)
    os.makedirs(t.factory_dir(), exist_ok=True)
    if os.path.islink(clone):
        return f"{clone} is a link, not a folder"
    if os.path.isdir(os.path.join(clone, ".git")):
        for args in (["fetch", "--quiet", "--depth", "1", CLONE_URL, "main"],
                     ["checkout", "--quiet", "--detach", "-f", "FETCH_HEAD"],
                     ["clean", "-fdxq"]):
            why = _git(t, args, t.factory_dir(), repo=clone)
            if why:
                return why
        return None
    if os.path.exists(clone):
        return f"{clone} holds no git repository; remove it and the next tick clones again"
    partial = clone + ".partial"
    if os.path.islink(partial):
        return f"{partial} is a link, not a folder"
    if os.path.exists(partial):
        shutil.rmtree(partial)
    why = _git(t, ["clone", "--quiet", "--depth", "1", "--single-branch", "--branch", "main",
                   CLONE_URL, partial], t.factory_dir())
    if why:
        return why
    os.rename(partial, clone)
    return None


# ── the plan ──────────────────────────────────────────────────────────────────
def read_plan(path):
    """(plan, None) for a usable plan, else (None, a plain sentence)."""
    try:
        # No link is followed and a pipe cannot block the tick.
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return None, "The planner wrote no plan.json."
    except OSError:
        return None, "plan.json could not be opened as a plain file."
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            return None, "plan.json is not a plain file."
        raw = b""
        while len(raw) <= PLAN_MAX_BYTES:
            chunk = os.read(fd, PLAN_MAX_BYTES + 1 - len(raw))
            if not chunk:
                break
            raw += chunk
    finally:
        os.close(fd)
    if len(raw) > PLAN_MAX_BYTES:
        return None, "plan.json is larger than 64 KB."
    try:
        obj = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError):     # RecursionError: nested too deep
        return None, "plan.json is not valid JSON."
    problems = fl.validate_plan(obj)
    if problems:
        return None, "The plan was not usable: " + problems[0]
    return obj, None


def _text(v) -> str:
    return fl.clean_text(v if isinstance(v, str) else json.dumps(v))[:STR_CAP]


def trim_plan(plan: dict) -> dict:
    """The validated plan as stored: known keys only, lists and strings capped,
    no control characters, so an agent cannot stuff or break the row."""
    out = {}
    for k in fl.PLAN_KEYS:
        if k not in plan:
            continue
        v = plan[k]
        if isinstance(v, str):
            v = fl.clean_text(v)[:STR_CAP]
        elif isinstance(v, list):
            v = [_text(x) for x in v[:LIST_CAP]]
        out[k] = v
    return out


def _run_problem(result: dict) -> tuple:
    """(a plain sentence for the owner, the run's own words for the log only):
    the agent's result text is model output, never stored in last_error."""
    if result.get("text") == "timed out":
        return "The planner did not finish in time.", ""
    return "The planner run failed.", " ".join(str(result.get("text") or "").split())[:200]


# ── the step ──────────────────────────────────────────────────────────────────
def do_plan(item: dict, now, t, state=None) -> str:
    """Plan one idea. Returns the tick's log line ("" when run_step logged it,
    or when the same "not started" reason was logged less than an hour ago).
    `state` is factory_state as the tick read it: with its self-ship switch
    on, a safe plan goes straight to the build queue (D4)."""
    item_id = item.get("id")
    if not isinstance(item_id, str) or not t.UUID_RE.fullmatch(item_id):
        return f"plan {item_id!r}: not started, the item id is not a UUID"
    why, reason = t._preflight("planner")[3:]          # before the clone is touched
    if why:
        return t.once_an_hour(reason, f"plan {item_id}: not started, {why}")
    why = refresh_clone(t)
    if why:
        return t.once_an_hour("clone", f"plan {item_id}: not started, could not refresh the clone: {t._scrub(why)}")
    found = [rel for rel in CLONE_SETTINGS if os.path.lexists(os.path.join(clone_dir(t), rel))]
    if found:
        return t.once_an_hour("clone-settings", f"plan {item_id}: not started, the clone holds {', '.join(found)}, "
                                                "which the planner would load")
    why = t.tidy_work()
    if why:
        return t.once_an_hour("work", f"plan {item_id}: not started, {why}")
    gone = t.remove_workdir(item_id)
    if gone.startswith("refused"):
        return f"plan {item_id}: not started, work folder {gone}"
    out_dir = os.path.join(t.work_root(), item_id)
    try:
        os.makedirs(out_dir)
    except OSError as e:
        return f"plan {item_id}: not started, could not make the work folder: {type(e).__name__}: {e}"
    try:
        return _plan(item, t, out_dir, auto_ship=bool((state or {}).get("auto_ship") is True))
    finally:
        t.remove_workdir(item_id)


def _plan(item: dict, t, out_dir: str, auto_ship: bool = False) -> str:
    item_id = item["id"]
    out = os.path.join(out_dir, "plan.json")
    res = t.run_step(item, "planner", "idea", "planning", clone_dir(t),
                     prompt_vars={"__OUT__": out, "__OWNER_NOTE__": str(item.get("owner_note") or "")})
    if not res.get("claimed"):
        return f"plan {item_id}: not started, {res['why']}" if res.get("why") else ""
    if res.get("started") is False or res.get("limit_hit") or res.get("auth_refused"):
        return ""                                 # put back and logged by run_step
    detail = ""
    if res.get("ok"):
        plan, problem = read_plan(out)
    else:
        plan, (problem, detail) = None, _run_problem(res)
    if problem is None:
        plan = trim_plan(plan)
        status, lane = fl.after_plan(plan, auto_ship)
        fields = {"status": status, "lane": lane, "plan": plan, "attempts": 0,
                  "step_started_at": None, "last_error": None}
        verdict = f"planning -> {status} ({lane})"
    else:
        attempts = (item.get("attempts") or 0) + 1
        status = "idea" if attempts < MAX_ATTEMPTS else "stuck"
        note = fl.clean_text(t._scrub(" ".join(problem.split())))[:ERROR_CAP]
        fields = {"status": status, "attempts": attempts, "step_started_at": None, "last_error": note}
        verdict = f"planning -> {status}, attempt {attempts}: {note[:120]}"
        if detail:                                # the run's own words: the log only
            verdict += f" ({fl.clean_text(t._scrub(detail))[:300]})"
    fields["updated_at"] = t._iso(t._now())
    saved = t.rest("PATCH", "factory_items", {"id": f"eq.{item_id}", "status": "eq.planning"},
                   fields, prefer="return=representation")
    if not saved:
        return f"plan {item_id}: result not saved, its status changed meanwhile"
    return f"plan {item_id}: {verdict}"
