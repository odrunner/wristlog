"""AI factory: the review, the pull request, GitHub's checks, Ship and close.

An item the build step leaves in `reviewing` has the runner's own commit at
refs/factory/<item-id> in the trusted clone. Its three stages (design,
"The reviewing status has three stages"):

- waiting for the reviewer (no step_started_at, no pr_url): do_review runs
  the gates again on the commit, checks it out by SHA in a tree of its own
  (review/<item-id>, a linked worktree of the trusted clone), and starts a
  read-only reviewer agent there: the planner's four tools, the planner's
  settings, no Bash. It gets the item, the approved plan and the diff as a
  file, never the builder's own words. Only a pass with nothing beyond the
  plan, on a change that passed the gates, is pushed: not the built commit
  itself but the ship commit (make_ship_commit: the change made again on
  main's tip, stamped by the runner, gated again, kept at
  refs/factory-ship/<item-id> and saved as the item's commit_sha), with the
  runner's own GitHub login, to factory/<first 8 of the id>, and a pull
  request is opened whose text comes from the plan and the review only (the
  repository is public; the owner's own words never go there). A change
  that no longer fits main is a failed round.
- a reviewer at work (step_started_at, no pr_url): nothing; it goes stale
  after 20 minutes and the tick recovers it.
- waiting for GitHub's checks (pr_url): do_checks, called by the tick for
  every such item at the start of every tick (R14), with no agent.

do_ship puts a change live (Phase 3, D2-D3), one stage a tick: the ship
commit whose checks passed fast-forwards main (no gh pr merge, no force),
then the publish run and the live check are watched. A green item reaches
it by the owner's Ship tap or, for a safe change with the switch on, with
no tap (D4). do_close closes the pull request of an item the owner dropped.

Every gh and git push call is an argv list through the tick's process seam,
with a timeout, never a shell string; values come after their option and a
value that starts with "-" is refused. gh gets PATH and the real HOME only
(its login is in ~/.config/gh). A failure of GitHub or the network counts
nothing (R23): the item waits where it is, the reason goes to the log once
an hour and a plain sentence to last_error.

The tick passes itself in as `t`, as for factory_plan.py and factory_build.py.
Deployed beside the tick (~/.local/bin/factory_review.py).
Tests: scripts/test-factory.py"""
from __future__ import annotations

import json
import os
import re
import stat
from datetime import datetime, timedelta, timezone

import factory_lib as fl
import factory_plan as fp
import factory_build as fb

REPO_SLUG = "odrunner/wristlog"
PUSH_URL = "https://github.com/odrunner/wristlog.git"
GH = "/opt/homebrew/bin/gh"
PR_URL_RE = re.compile(r"https://github\.com/odrunner/wristlog/pull/\d+")
# The runner's GitHub login for the push only: no helper from any config,
# then gh's own.
CREDENTIAL = "credential.helper=!" + GH + " auth git-credential"
GH_TIMEOUT_S = 60
SHA_RE = re.compile(r"[0-9a-f]{40}")
DIFF_CAP = 400 * 1024
REVIEW_MAX_BYTES = 64 * 1024
DIFF_CUT = "[The diff was cut here at 400 KB. Read the changed files in your folder for the rest.]"

# What the owner reads in the Admin tab (last_error): plain sentences.
MISSING_CHANGE = "The built change is missing; drop this and submit it again."
NO_PR_YET = "Could not open the pull request yet; trying again."
NOT_CHECKED_YET = "Could not check the change again yet; trying again."
BAD_TITLE = "The pull request's title could not be used; it needs a look."
BAD_PR_URL = "The pull request link is not one of this app's; it needs a look."
NOTHING_TO_MERGE = "There is no pull request to put live; it needs a look."
REVIEW_STUCK = "The Mac could not check this change six times today; it needs a look."
NOT_CLOSED = "The pull request could not be closed; close it on GitHub."
CHECKS_RED = "The tests on GitHub failed: "
DROP_TO_CLOSE = " Drop this item to close its pull request."
# Stuck with its pull request still open on GitHub: the close step closes it on a drop.
NOT_OURS = "The pull request on GitHub is not the change the factory built." + DROP_TO_CLOSE
# Found on the factory's branch before the link was saved: the item has no
# link, so a drop does not close it (and one from a fork is not ours to close).
NOT_OURS_FOUND = "The pull request on GitHub is not the change the factory built."
GITHUB_STUCK = "GitHub would not take this change six times today; it needs a look."
MERGED_WHEN_DROPPED = "This was dropped after its pull request had already been merged; it is live."
# D1: the ship commit.
MAIN_MOVED = "Main changed under this change and the two no longer fit together."
NOT_STAMPED_EXACTLY = "A file could not be stamped without changing the rest of it."
# The stamp rules' own sentences (factory_lib), for a file that is not there at all.
NO_SW_LINE = "The service worker file does not have exactly one cache version line."
NO_SW_LINE_ON_MAIN = "The service worker file on main does not have exactly one cache version line."
NO_APP_LINE = "The page does not have exactly one app version line."
# Any fixed time: two pages compared with the same stamp differ only beyond it.
EPOCH = datetime(2000, 1, 1, tzinfo=timezone.utc)
# What gh pr view must show of a pull request before it is adopted or called ready.
PR_FIELDS = "url,state,headRefOid,isCrossRepository,baseRefName,mergeCommit"
REVIEWER_DID_NOT_START = "the reviewer could not be started"


def review_root(t) -> str:
    return os.path.join(t.factory_dir(), "review")


def _work(t, item_id: str) -> str:
    return os.path.join(t.work_root(), item_id)


def _uuid(item_id) -> bool:
    return isinstance(item_id, str) and bool(fl._UUID.fullmatch(item_id))


def _patch(t, item_id: str, filters: dict, fields: dict):
    """A conditional PATCH of one item: the rows it changed (none when its
    state changed meanwhile)."""
    return t.rest("PATCH", "factory_items", dict({"id": f"eq.{item_id}"}, **filters),
                  dict(fields, updated_at=t._iso(t._now())), prefer="return=representation")


# ── the review tree ───────────────────────────────────────────────────────────
def _tree_path(item_id, t):
    """(review/<item-id>, None), or (None, why not): a full UUID, a root that
    is not a link, a direct child of it by realpath unless it is a link."""
    if not _uuid(item_id):
        return None, "the item id is not a UUID"
    root = review_root(t)
    if os.path.islink(root):
        return None, "the review folder is a link"
    real_root = os.path.realpath(root)
    path = os.path.join(real_root, item_id)
    if not os.path.islink(path):
        real = os.path.realpath(path)
        if os.path.dirname(real) != real_root or os.path.basename(real) != item_id:
            return None, "the review tree resolves outside review/"
    return path, None


def remove_review_tree(item_id, t) -> str:
    """Remove review/<item-id> and forget it in the trusted clone: "removed",
    "none" or "refused: why" / "failed: why". The folder is removed as any
    folder of the factory is (never following a link, never opening a file);
    `git worktree prune` then drops the clone's note of it, so git never runs
    with the tree as its working tree."""
    path, why = _tree_path(item_id, t)
    if why:
        return "refused: " + why
    found = os.path.lexists(path)
    try:
        if found:
            fb._rmtree(path)
    except OSError as e:
        return f"failed: {type(e).__name__}: {e.strerror or e}"
    clone = fp.clone_dir(t)
    if os.path.isdir(os.path.join(clone, ".git")):
        try:
            fb._git_out(t.run_process, ["-C", clone, "worktree", "prune"], fp._git_env(t), clone)
        except RuntimeError:
            pass                        # the next prune drops it
    return "removed" if found else "none"


def open_review_tree(item_id: str, sha: str, t) -> str:
    """Check out the runner's commit `sha` in review/<item-id>, a linked
    worktree of the trusted clone, made by git with the hardened prefix (no
    hook, no fsmonitor, no real link, no global or system config). That
    checkout writes a builder's content, so this relies on the gates having
    run first: .gitattributes is a path the factory never changes, so no
    attribute in the commit names a filter (and none is defined anyway). A
    leftover tree is removed first. Returns the path; RuntimeError when it
    cannot be made."""
    path, why = _tree_path(item_id, t)
    if why:
        raise RuntimeError(why)
    os.makedirs(review_root(t), exist_ok=True)
    gone = remove_review_tree(item_id, t)
    if gone.startswith(("refused", "failed")) or os.path.lexists(path):
        raise RuntimeError("a leftover review tree could not be removed: " + gone)
    clone = fp.clone_dir(t)
    fb._git_out(t.run_process, ["-C", clone, "worktree", "add", "--detach", path, sha], fp._git_env(t), clone)
    return path


# ── reading the reviewer's answer ─────────────────────────────────────────────
def read_review(path):
    """(review, None) for a usable review.json, else (None, a plain sentence).
    Read as read_plan reads plan.json: no link followed, a plain file, 64 KB."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return None, "The reviewer wrote no review.json."
    except OSError:
        return None, "review.json could not be opened as a plain file."
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            return None, "review.json is not a plain file."
        raw = b""
        while len(raw) <= REVIEW_MAX_BYTES:
            chunk = os.read(fd, REVIEW_MAX_BYTES + 1 - len(raw))
            if not chunk:
                break
            raw += chunk
    finally:
        os.close(fd)
    if len(raw) > REVIEW_MAX_BYTES:
        return None, "review.json is larger than 64 KB."
    try:
        obj = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError):
        return None, "review.json is not valid JSON."
    problems = fl.validate_review(obj)
    if problems:
        return None, "The reviewer's answer was not usable: " + problems[0]
    return obj, None


def _run_problem(result: dict) -> tuple:
    """(a plain sentence for the owner, the run's own words for the log only):
    the agent's result text is model output, never stored in last_error."""
    if result.get("text") == "timed out":
        return "The reviewer did not finish in time.", ""
    return "The reviewer run failed.", " ".join(str(result.get("text") or "").split())[:200]


def findings_text(review: dict) -> str:
    """A stored review's findings and beyond-plan lines as one plain text."""
    parts = []
    for f in review.get("findings") or []:
        where = f.get("file") or ""
        if where and f.get("line") is not None:
            where += f" line {f['line']}"
        parts.append((where + ": " if where else "") + str(f.get("problem") or ""))
    parts += ["Beyond the plan: " + b for b in review.get("beyond_plan") or []]
    return " ".join(p for p in parts if p.strip()) or "it gave no details."


# ── GitHub ────────────────────────────────────────────────────────────────────
def _value(v) -> str:
    """A value for a gh or git option: refused when it could be read as an
    option, or is not one line of text."""
    if not isinstance(v, str) or not v or v.startswith("-") or any(c in v for c in "\n\r\x00"):
        raise ValueError(f"not a value that can follow an option: {fl._shown(v)}")
    return v


def gh(t, args: list, cwd: str) -> dict:
    """One gh call (argv list, PATH and the real HOME only). {"rc", "out",
    "err"}; rc None when it did not start or ran out of time."""
    try:
        r = t.run_process([GH] + args, {"HOME": t._home(), "PATH": fl.AGENT_PATH}, cwd, "", GH_TIMEOUT_S)
    except OSError as e:
        return {"rc": None, "out": "", "err": f"could not start gh: {type(e).__name__}: {e}"}
    if r["timed_out"]:
        return {"rc": None, "out": "", "err": f"gh took longer than {GH_TIMEOUT_S} s"}
    return {"rc": r["rc"], "out": r["out"] or "", "err": r["err"] or ""}


def _json(text):
    try:
        return json.loads(text)
    except ValueError:
        return None


def _said(r: dict, t) -> str:
    """gh's or git's own words, for the log only."""
    return fb._note(r.get("err") or r.get("out") or f"exit {r.get('rc')}", t)[:300]


def _pr_view(t, ref: str, fields: str, cwd: str) -> dict:
    """gh pr view <ref> --json <fields> as a dict ({} when it cannot be read)."""
    return _pr_read(t, ref, fields, cwd)[0]


def _pr_read(t, ref: str, fields: str, cwd: str) -> tuple:
    """(gh pr view <ref> --json <fields> as a dict or {}, gh's answer)."""
    r = gh(t, ["pr", "view", _value(ref), "--repo", REPO_SLUG, "--json", fields], cwd)
    data = _json(r["out"]) if r["rc"] == 0 else None
    return (data if isinstance(data, dict) else {}), r


def is_ours(seen: dict, sha) -> bool:
    """M1/M2: the pull request is the change the factory built: open, from
    this repository (not a fork), into main, its head the built commit."""
    return (seen.get("state") == "OPEN" and seen.get("isCrossRepository") is False
            and seen.get("baseRefName") == "main" and isinstance(sha, str) and seen.get("headRefOid") == sha)


def merge_commit(seen: dict):
    """The merge commit of a merged pull request (gh pr view), else None."""
    commit = seen.get("mergeCommit") if isinstance(seen.get("mergeCommit"), dict) else {}
    oid = commit.get("oid")
    return oid if seen.get("state") == "MERGED" and isinstance(oid, str) and SHA_RE.fullmatch(oid) else None


# ── the ship commit (Phase 3, D1) ─────────────────────────────────────────────
class MainUnreadable(RuntimeError):
    """Main's tip could not be fetched: GitHub or the network, not the change."""


def _rev(t, clone: str, env: dict, spec: str) -> str:
    """The commit `spec` names in the trusted clone, or "" when there is none."""
    out = fb._git_out(t.run_process, ["-C", clone, "rev-parse", "--verify", "-q", spec + "^{commit}"],
                      env, clone, ok=(0, 1))
    return out if SHA_RE.fullmatch(out) else ""


def fetch_main(t, clone: str, env: dict) -> str:
    """M: main's tip, fetched by URL into the trusted clone just now and read
    from FETCH_HEAD (never the clone's HEAD or any ref of its own).
    MainUnreadable when it cannot be fetched."""
    try:
        fb._git_out(t.run_process, ["-C", clone, "fetch", "--quiet", "--no-tags", "--depth", "1", PUSH_URL, "main"],
                    env, clone)
        main = _rev(t, clone, env, "FETCH_HEAD")
    except fb.MachineError:
        raise                                           # the Mac (disk, time), not GitHub
    except RuntimeError as e:
        raise MainUnreadable(f"main could not be fetched: {e}") from None
    if not main:
        raise MainUnreadable("main could not be fetched: FETCH_HEAD names no commit")
    return main


def _entry(t, clone: str, env: dict, rev: str, path: str):
    """(mode, blob) of the plain file `path` at the root of `rev` (a commit or
    a tree), or None when there is none."""
    out = fb._git_raw(t.run_process, ["-C", clone, "ls-tree", "-z", rev, "--", path], env, clone)[1]
    for record in out.split("\0"):
        meta, _, name = record.partition("\t")
        parts = meta.split()
        if name == path and len(parts) == 3 and parts[1] == "blob" and parts[0] in ("100644", "100755"):
            return parts[0], parts[2]
    return None


def read_blob(t, clone: str, env: dict, blob: str) -> str:
    """A blob's text, every byte as stored (git's output is not stripped).
    ValueError(NOT_STAMPED_EXACTLY) unless that text hashes back to the same
    blob: a CR LF line end or bytes that are not UTF-8 would not survive the
    way through text, and a stamp must change its one line and nothing else."""
    run = t.run_process
    text = fb._git_raw(run, ["-C", clone, "cat-file", "blob", blob], env, clone)[1]
    again = fb._git_raw(run, ["-C", clone, "hash-object", "--no-filters", "--stdin"], env, clone,
                        input_text=text)[1].strip()
    if again != blob:
        raise ValueError(NOT_STAMPED_EXACTLY)
    return text


def _text_at(t, clone: str, env: dict, rev: str, path: str):
    """The text of `path` at the root of `rev`, or None when it has no such file."""
    entry = _entry(t, clone, env, rev, path)
    return read_blob(t, clone, env, entry[1]) if entry else None


def _remove_file(path: str) -> None:
    """Remove a file of the runner's own (a link itself, never what it
    points to); absent is fine. RuntimeError when it cannot be removed."""
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass
    except OSError as e:
        raise RuntimeError(f"{path} could not be removed: {type(e).__name__}: {e.strerror or e}") from None


def _write_in(t, clone: str, env: dict, item_id: str, tree: str, edits: list) -> str:
    """`tree` with each (path, mode, text) of `edits` written in, through an
    index file of its own in the factory folder (removed again): the new tree."""
    run = t.run_process
    index = os.path.join(t.factory_dir(), f"ship-index-{item_id}")
    ienv = dict(env, GIT_INDEX_FILE=index)
    try:
        _remove_file(index)
        _remove_file(index + ".lock")                   # a tick killed mid-write
        fb._git_out(run, ["-C", clone, "read-tree", tree], ienv, clone)
        for path, mode, text in edits:
            blob = fb._git_raw(run, ["-C", clone, "hash-object", "-w", "--no-filters", "--stdin"], env, clone,
                               input_text=text)[1].strip()
            if not SHA_RE.fullmatch(blob):
                raise RuntimeError(f"git hash-object gave no blob for {path}")
            fb._git_out(run, ["-C", clone, "update-index", "--cacheinfo", f"{mode},{blob},{path}"], ienv, clone)
        new = fb._git_out(run, ["-C", clone, "write-tree"], ienv, clone)
    finally:
        _remove_file(index)
        _remove_file(index + ".lock")
    if not SHA_RE.fullmatch(new):
        raise RuntimeError("git write-tree gave no tree")
    return new


def make_ship_commit(t, item: dict, now) -> tuple:
    """D1: the ship commit S, the built change C (refs/factory/<id>, on its
    base B = C^1) made again on main's tip M, fetched just now: the tree of
    `merge-tree --merge-base=B M C`, with the runner's own stamps (sw.js gets
    M's cache version + 1 when the change touches a served file, index.html
    gets APP_VERSION = now in Pacific time when the change touches it), as
    the runner's commit on M. The gates run again on S against M, then
    refs/factory-ship/<id> = S. A ship commit already made on this same M
    for this change is used again (a push or pull request that failed on an
    earlier tick).
    Returns ("ok", S, M, the "wristlog-vN" stamped or None, lane, paths),
    ("conflict", sentence) when main changed so that the change no longer
    fits (a failed round), or ("stuck", sentence). MainUnreadable when main
    cannot be fetched; RuntimeError (MachineError) when git fails."""
    item_id = item.get("id")
    if not _uuid(item_id):
        raise RuntimeError("the item id is not a UUID")
    clone, env, run = fp.clone_dir(t), fp._git_env(t), t.run_process
    built = _rev(t, clone, env, fb._ref(item_id))
    base = _rev(t, clone, env, built + "^1") if built else ""
    if not base:
        return "stuck", MISSING_CHANGE
    main = fetch_main(t, clone, env)
    rc, out = fb._git_raw(run, ["-C", clone, "merge-tree", "--write-tree", "--merge-base=" + base, main, built],
                          env, clone, ok=(0, 1))
    if rc == 1:
        return "conflict", MAIN_MOVED
    tree = (out.splitlines() or [""])[0].strip()
    if not SHA_RE.fullmatch(tree):
        raise RuntimeError("git merge-tree gave no tree")
    raw = fb._git_out(run, ["-C", clone, "diff-tree", "-r", "-z", "--raw", "--no-renames", main, tree], env, clone)
    try:
        changed = [e["path"] for e in fl.parse_raw_diff(raw)]
    except ValueError as e:
        return "stuck", f"The change could not be read ({e})."
    needs_sw = fl.needs_sw_stamp(changed)
    plan = item.get("plan") if isinstance(item.get("plan"), dict) else {}
    try:
        edits = []
        if needs_sw:
            mine = _entry(t, clone, env, tree, "sw.js")
            theirs = _text_at(t, clone, env, main, "sw.js")
            if theirs is None:
                return "stuck", NO_SW_LINE_ON_MAIN
            if mine is None:                            # deleted, or not a plain file
                return "stuck", NO_SW_LINE
            text = fl.stamp_sw(read_blob(t, clone, env, mine[1]), theirs)
            edits.append(("sw.js", mine[0], text))
            stamped = fl.sw_version(text)
        else:
            stamped = None
        if "index.html" in changed:
            page = _entry(t, clone, env, tree, "index.html")
            if page is None:                            # deleted, or not a plain file
                return "stuck", NO_APP_LINE
            edits.append(("index.html", page[0], fl.stamp_app_version(read_blob(t, clone, env, page[1]), now)))
        final = _write_in(t, clone, env, item_id, tree, edits) if edits else tree
        sha = (_made_before(t, clone, env, item_id, main, final)
               or fb._commit(t, clone, env, final, main, fl.commit_message(plan, item_id), now))
    except ValueError as e:
        return "stuck", str(e)
    # The gates on what would ship. The runner's own sw.js stamp is never
    # outside the plan; a builder's own sw.js edit was laned against the real
    # plan at build time, and the item's lane (never loosened) carries it.
    gate = dict(item)
    if stamped and isinstance(plan.get("files_expected"), list) and plan["files_expected"]:
        gate["plan"] = dict(plan, files_expected=plan["files_expected"] + ["sw.js"])
    verdict = fb.check_change(t, gate, main, sha)
    if verdict[0] != "ok":
        return "stuck", verdict[1]
    fb._git_out(run, ["-C", clone, "update-ref", fb._ship_ref(item_id), sha], env, clone)
    return "ok", sha, main, stamped, verdict[1], verdict[2]


def _made_before(t, clone: str, env: dict, item_id: str, main: str, tree: str) -> str:
    """The ship commit at refs/factory-ship/<id> when it can be used again
    (a push or pull request that failed on an earlier tick): made on this
    same M, with the tree `tree` (what would be made now) except for the
    time in its APP_VERSION line. Else ""."""
    run = t.run_process
    old = _rev(t, clone, env, fb._ship_ref(item_id))
    if not old or _rev(t, clone, env, old + "^1") != main:
        return ""
    names = fb._git_out(run, ["-C", clone, "diff-tree", "-r", "-z", "--name-only", "--no-renames", tree, old],
                        env, clone)
    names = {n for n in names.split("\0") if n}
    if not names:
        return old
    if names != {"index.html"}:
        return ""
    try:
        same = [fl.stamp_app_version(_text_at(t, clone, env, rev, "index.html"), EPOCH) for rev in (tree, old)]
    except ValueError:
        return ""
    return old if same[0] == same[1] else ""


# ── the review step ───────────────────────────────────────────────────────────
def do_review(item: dict, now, t) -> str:
    """Review one item waiting for its reviewer (and open its pull request).
    Returns the tick's log line ("" when already logged, or logged less than
    an hour ago)."""
    item_id = item.get("id")
    if not _uuid(item_id):
        return f"review {item_id!r}: not started, the item id is not a UUID"
    stage = fl.review_stage(item)
    if item.get("status") != "reviewing" or stage != "reviewer":
        return f"review {item_id}: nothing to do at the {stage} stage"
    why, reason = t._preflight("reviewer")[3:]           # before anything is made
    if why:
        return t.once_an_hour("review-" + reason, f"review {item_id}: not started, {why}")
    clone = fp.clone_dir(t)
    if not os.path.isdir(os.path.join(clone, ".git")):
        return t.once_an_hour("review-clone", f"review {item_id}: not started, the trusted clone is missing")
    env, run = fp._git_env(t), t.run_process
    sha = item.get("commit_sha")
    try:
        ref = fb._git_out(run, ["-C", clone, "rev-parse", "--verify", "-q", fb._ref(item_id) + "^{commit}"],
                          env, clone, ok=(0, 1))
        # Once a ship commit was saved as the item's commit (D1), the built
        # commit is the one kept at refs/factory/<id>; before, they are the same.
        if isinstance(sha, str) and SHA_RE.fullmatch(sha) and ref and sha == _rev(t, clone, env, fb._ship_ref(item_id)):
            sha = ref
        base = (fb._git_out(run, ["-C", clone, "rev-parse", "--verify", "-q", sha + "^1"], env, clone, ok=(0, 1))
                if isinstance(sha, str) and SHA_RE.fullmatch(sha) and ref == sha else "")
        if not base:
            return _stuck(t, item_id, MISSING_CHANGE, "the built commit is not at " + fb._ref(item_id))
        verdict = fb.check_change(t, item, base, sha)    # the gates again, before anything is made from it
    except RuntimeError as e:
        return _counted(t, item, NOT_CHECKED_YET, "review-check", "review", REVIEW_STUCK,
                        f"could not check the change: {e}")
    if verdict[0] != "ok":
        return _stuck(t, item_id, fb._note(verdict[1], t), "the gates stopped it")
    lane, paths = verdict[1], verdict[2]
    review = item.get("review")
    if isinstance(review, dict) and not fl.validate_review(review) and fl.review_outcome(review) == "pass":
        return _open_pr(item, now, t, sha, lane, review)  # a push or pull request failed on an earlier tick
    work = _fresh_work(t, item_id)
    if not work.startswith("/"):
        return f"review {item_id}: not started, work folder {work}"
    try:
        return _review(item, now, t, clone, base, sha, lane, paths, work)
    finally:
        remove_review_tree(item_id, t)
        t.remove_workdir(item_id)


def _fresh_work(t, item_id: str) -> str:
    """An empty work/<item-id>/ (its path), or why not."""
    why = t.tidy_work()
    if why:
        return "refused: " + why
    gone = t.remove_workdir(item_id)
    if gone.startswith("refused"):
        return gone
    path = _work(t, item_id)
    try:
        os.makedirs(path)
    except OSError as e:
        return f"could not make it: {type(e).__name__}: {e}"
    return path


def _review(item, now, t, clone, base, sha, lane, paths, work) -> str:
    item_id = item["id"]
    run, env = t.run_process, fp._git_env(t)
    try:
        diff = fb._git_out(run, ["-C", clone, "diff", "--no-ext-diff", "--no-textconv", "--no-color", base, sha],
                           env, clone)
        data = (diff + "\n").encode("utf-8", errors="replace")
        if len(data) > DIFF_CAP:
            cut = data[:DIFF_CAP]
            data = cut[:cut.rfind(b"\n") + 1] + DIFF_CUT.encode() + b"\n"
        with open(os.path.join(work, "diff.patch"), "wb") as fh:
            fh.write(data)
        with open(os.path.join(work, "files.txt"), "w") as fh:
            fh.write("".join(p + "\n" for p in paths))
        tree = open_review_tree(item_id, sha, t)
    except (RuntimeError, OSError) as e:
        return _counted(t, item, NOT_CHECKED_YET, "review-tree", "review", REVIEW_STUCK,
                        f"not started, the diff or the review tree could not be made: {t._scrub(str(e))[:300]}")
    found = [rel for rel in fp.CLONE_SETTINGS if os.path.lexists(os.path.join(tree, rel))]
    if found:                       # never in a commit that passed the gates; checked as for the planner
        return t.once_an_hour("review-settings", f"review {item_id}: not started, the commit holds "
                                                 f"{', '.join(found)}, which the reviewer would load")
    out = os.path.join(work, "review.json")
    res = t.run_step(item, "reviewer", "reviewing", "reviewing", tree,
                     prompt_vars={"__OUT__": out, "__DIFF__": os.path.join(work, "diff.patch"),
                                  "__FILES__": os.path.join(work, "files.txt")},
                     claim_filters={"step_started_at": "is.null", "pr_url": "is.null"})
    if not res.get("claimed"):
        if res.get("capped"):                           # set stuck by the daily cap: its commit goes too
            fb._drop_ref(item_id, t)
        return f"review {item_id}: not started, {res['why']}" if res.get("why") else ""
    if res.get("started") is False:
        # Put back and logged by run_step. Making the tree and the diff again
        # every 5 minutes for an agent that cannot start is waited out (R23).
        until = t._now() + timedelta(minutes=fb.MACHINE_WAIT_MIN)
        t._set_state({"backoff_until": t._iso(until),
                      "note": fb.MACHINE_NOTE + REVIEWER_DID_NOT_START + " (factory.log has the details)."})
        return ""
    if res.get("limit_hit") or res.get("auth_refused"):
        return ""                                       # put back and logged by run_step
    detail = ""
    if res.get("ok"):
        review, problem = read_review(out)
    else:
        review, (problem, detail) = None, _run_problem(res)
    if problem is None:
        stored = fl.trim_review(review)
        outcome = fl.review_outcome(review)
    else:
        stored, outcome = None, "unusable"
    if outcome == "pass":
        saved = _patch(t, item_id, {"status": "eq.reviewing", "pr_url": "is.null"},
                       {"review": stored, "step_started_at": None})
        if not saved:
            fb._drop_ref(item_id, t)
            return f"review {item_id}: result not saved, its status changed meanwhile"
        return _open_pr(item, now, t, sha, lane, stored)
    if outcome == "reject":
        status, attempts = "stuck", item.get("attempts") or 0
        note = fb._note("The reviewer rejected this change: " + findings_text(stored), t)
    else:
        status, attempts = fl.after_failed_round(item.get("attempts"))
        note = fb._note(problem if problem else "The reviewer asked for changes: " + findings_text(stored), t)
    saved = _patch(t, item_id, {"status": "eq.reviewing", "pr_url": "is.null"},
                   {"status": status, "attempts": attempts, "step_started_at": None, "last_error": note,
                    "review": stored})
    fb._drop_ref(item_id, t)
    if not saved:
        return f"review {item_id}: result not saved, its status changed meanwhile"
    line = f"review {item_id}: reviewing -> {status} ({outcome}), attempt {attempts}: {note[:120]}"
    return line + (f" ({fb._note(detail, t)[:300]})" if detail else "")


def _stuck(t, item_id: str, note: str, detail: str) -> str:
    saved = _patch(t, item_id, {"status": "eq.reviewing", "pr_url": "is.null"},
                   {"status": "stuck", "step_started_at": None, "last_error": note})
    fb._drop_ref(item_id, t)
    if not saved:
        return f"review {item_id}: not set stuck, its status changed meanwhile"
    return f"review {item_id}: reviewing -> stuck, {detail}: {note[:120]}"


def _not_yet(t, item: dict, note: str, key: str, detail: str) -> str:
    """R23: GitHub, the network or the Mac failed, not the change. Nothing is
    counted, the item stays where it is, the owner reads `note`, the detail
    goes to the log once an hour."""
    if item.get("last_error") != note:
        _patch(t, item["id"], {"status": "eq.reviewing", "pr_url": "is.null"}, {"last_error": note})
    return t.once_an_hour(f"{key}-{item['id']}", f"review {item['id']}: {fb._note(detail, t)[:400]}")


def _counted(t, item: dict, note: str, key: str, kind: str, stuck_note: str, detail: str) -> str:
    """A failure that is not the change's fault (_not_yet), retried on the
    next tick, but not for ever: at most one is counted an hour per item
    (when its once-an-hour log line fires), in a count of its own `kind` kept
    apart from the build's machine failures (per item, per Pacific day). The
    sixth (six separate hours), or a count that cannot be written, sets the
    item stuck with `stuck_note`, so a failure that never ends cannot hold
    the queue (the review rule outranks build and plan), while an outage of
    an hour or two costs nothing."""
    line = _not_yet(t, item, note, key, detail)
    if not line:                          # this hour's failure is already counted
        return ""
    count = fb._machine_count(t, item["id"], kind=kind)
    if count is None:
        return _stuck(t, item["id"], fb.MACHINE_UNRECORDED, fb._note(detail, t)[:300])
    if count >= fb.MACHINE_LIMIT:
        return _stuck(t, item["id"], stuck_note, fb._note(detail, t)[:300])
    return line


def _github_failed(t, item: dict, detail: str) -> str:
    """R26: GitHub would not take the push or the pull request (_counted, in
    a count of GitHub failures)."""
    return _counted(t, item, NO_PR_YET, "review-github", "github", GITHUB_STUCK, detail)


def _body_file(t, item_id: str, body: str) -> str:
    """Write the pull request's text in the factory folder, which no agent
    may write (minor 2: never in a folder the reviewer wrote). Its path."""
    path = os.path.join(t.factory_dir(), f"pull-request-{item_id}.md")
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(body)
    return path


def _tighter(a: str, b: str) -> str:
    return max(a, b, key=lambda k: fl.LANE_ORDER[k])


def _failed_round(t, item: dict, note: str) -> str:
    """The change no longer fits main: the round failed, as a reviewer's
    "fix" does (back to the builder once, then stuck), its commits go."""
    item_id = item["id"]
    status, attempts = fl.after_failed_round(item.get("attempts"))
    note = fb._note(note, t)
    saved = _patch(t, item_id, {"status": "eq.reviewing", "pr_url": "is.null"},
                   {"status": status, "attempts": attempts, "step_started_at": None, "last_error": note})
    fb._drop_ref(item_id, t)
    if not saved:
        return f"review {item_id}: result not saved, its status changed meanwhile"
    return f"review {item_id}: reviewing -> {status}, attempt {attempts}: {note[:120]}"


def _branch_head(t, clone: str, branch: str) -> str:
    """The commit the factory's branch holds on GitHub now, "" when there is
    no such branch. RuntimeError when it cannot be read."""
    name = "refs/heads/" + branch
    out = fb._git_out(t.run_process, ["-C", clone, "ls-remote", PUSH_URL, name], fp._git_env(t), clone)
    for line in out.splitlines():
        oid, _, ref = line.partition("\t")
        if ref == name and SHA_RE.fullmatch(oid):
            return oid
    return ""


def _push(t, clone: str, options: list, refspec: str) -> None:
    """One git push to PUSH_URL with the runner's GitHub login (no helper from
    any config, then gh's own). Never a force flag but a lease the caller
    names. RuntimeError (MachineError) when it fails."""
    fb._git_out(t.run_process, ["-C", clone, "-c", "credential.helper=", "-c", CREDENTIAL, "push"] + options
                + [PUSH_URL, refspec], fp._git_env(t), clone, sub="push")


def _push_branch(t, clone: str, branch: str, sha: str):
    """Push the ship commit `sha` to the factory's branch. A ship commit made
    again (main moved after an earlier push) replaces the one on the branch,
    and only the one seen there just now (a lease). None when done, else why
    not (for the log)."""
    try:
        head = _branch_head(t, clone, branch)
    except RuntimeError as e:
        return f"the branch could not be read: {e}"
    lease = [f"--force-with-lease=refs/heads/{branch}:{head}"] if head and head != sha else []
    try:
        _push(t, clone, lease, f"{sha}:refs/heads/{branch}")
    except RuntimeError as e:
        return f"the push failed: {e}"
    return None


def _open_pr(item, now, t, sha: str, lane: str, review: dict) -> str:
    """Make the ship commit S from the built commit `sha` (D1), push S and
    open (or adopt) its pull request; on success the item waits for GitHub's
    checks with commit_sha = S. gh runs in the factory folder, which no agent
    may write and which is no repository."""
    item_id = item["id"]
    branch = fl.branch_name(item_id)
    plan = item.get("plan") if isinstance(item.get("plan"), dict) else {}
    title, body = fl.pr_text(plan, review, item_id)
    try:
        _value(title), _value(branch), _value(sha)
    except ValueError as e:
        return _stuck(t, item_id, BAD_TITLE, str(e))
    if review.get("member_visible") is True and review.get("gated_by_experiment") is not True:
        lane = _tighter(lane, "approval")
    clone = fp.clone_dir(t)
    try:
        made = make_ship_commit(t, item, now)
    except MainUnreadable as e:
        return _github_failed(t, item, str(e))
    except RuntimeError as e:
        return _counted(t, item, NOT_CHECKED_YET, "review-ship", "review", REVIEW_STUCK,
                        f"the ship commit could not be made: {e}")
    if made[0] == "conflict":
        return _failed_round(t, item, made[1])
    if made[0] != "ok":
        return _stuck(t, item_id, fb._note(made[1], t), "the ship commit was refused")
    ship, lane = made[1], _tighter(lane, made[4])
    why = _push_branch(t, clone, branch, ship)
    if why:
        return _github_failed(t, item, why)
    cwd = t.factory_dir()
    body_file = _body_file(t, item_id, body)
    try:
        r = gh(t, ["pr", "create", "--repo", REPO_SLUG, "--base", "main", "--head", branch,
                   "--title", title, "--body-file", body_file], cwd)
    finally:
        try:
            os.unlink(body_file)
        except OSError:
            pass
    lines = [ln.strip() for ln in r["out"].splitlines() if ln.strip()]
    url = lines[-1] if r["rc"] == 0 and lines and PR_URL_RE.fullmatch(lines[-1]) else None
    if url is None:
        # A pull request opened by an earlier tick that stopped before saving
        # it is adopted only when it is the change built (M2).
        seen = _pr_view(t, branch, PR_FIELDS, cwd)
        if seen:
            if not (is_ours(seen, ship) and isinstance(seen.get("url"), str) and PR_URL_RE.fullmatch(seen["url"])):
                return _stuck(t, item_id, NOT_OURS_FOUND, "the pull request on its branch is not the change built")
            url = seen["url"]
    if url is None:
        return _github_failed(t, item, "the pull request was not opened: " + _said(r, t))
    saved = _patch(t, item_id, {"status": "eq.reviewing", "pr_url": "is.null"},
                   {"pr_url": url, "commit_sha": ship, "step_started_at": t._iso(now), "lane": lane,
                    "last_error": None})
    if not saved:
        # Dropped meanwhile: give it the link, so the close step closes it.
        t.rest("PATCH", "factory_items", {"id": f"eq.{item_id}", "status": "eq.dropped", "pr_url": "is.null"},
               {"pr_url": url, "updated_at": t._iso(t._now())}, prefer="return=representation")
        return f"review {item_id}: pull request {url} opened, but the item changed meanwhile"
    return f"review {item_id}: pull request {url} opened ({lane}), waiting for GitHub's checks"


# ── GitHub's checks (R14) ─────────────────────────────────────────────────────
def do_checks(item: dict, now, t, state=None, auto_ships=None) -> str:
    """Poll the checks of one pull request: "" while they run (every 5
    minutes; nothing written, nothing logged), else the log line. `state`
    (factory_state) and `auto_ships` (the ship records of items shipped with
    no tap; None when they could not be read) decide whether green checks
    send the item on to ship with no tap (D4)."""
    return _checks(item, now, t, state=state, auto_ships=auto_ships)[1]


def recover_checks(item: dict, now, t, state=None, auto_ships=None):
    """I1, for the tick's recovery of a wait for GitHub's checks that went
    stale (a long step held the lock, so no tick polled it): poll once more.
    Ready (or shipping), red, not the change built, or merged on GitHub
    (minor 4: live whatever its checks say, even ones that never reported or
    cannot be read) settles it: the log line. None while the checks still
    wait (or cannot be read): the caller sets it stuck."""
    settled, line = _checks(item, now, t, final=True, state=state, auto_ships=auto_ships)
    return line if settled else None


def _read_checks(t, url: str) -> tuple:
    """GitHub's checks on a pull request, as the wait for them and the ship's
    checks stage both read them: (verdict, names of the red ones, gh's
    answer). The verdict is fl.checks_verdict's ("pass", "fail", "wait"),
    "wait" too while gh says they are pending or none is reported yet, or
    "unreadable" when gh's answer is not a list of checks."""
    r = gh(t, ["pr", "checks", url, "--repo", REPO_SLUG, "--json", "name,bucket"], t.factory_dir())
    # gh exits 8 while checks are pending and 1 while none is reported yet.
    checks = _json(r["out"]) if r["out"].strip() else None
    if isinstance(checks, list):
        verdict, names = fl.checks_verdict(checks)
        return verdict, names, r
    if r["rc"] in (0, 8) or "no checks reported" in r["err"]:
        return "wait", [], r
    return "unreadable", [], r


def _checks(item: dict, now, t, final: bool = False, state=None, auto_ships=None) -> tuple:
    """(settled, log line): settled = the item's status was written (or had
    changed meanwhile). `final`: the recovery's last poll, which also reads
    the pull request while its checks wait or cannot be read."""
    item_id = item.get("id")
    if not _uuid(item_id):
        return False, f"checks {item_id!r}: not polled, the item id is not a UUID"
    url = item.get("pr_url")
    if not isinstance(url, str) or not PR_URL_RE.fullmatch(url):
        saved = _patch(t, item_id, {"status": "eq.reviewing"},
                       {"status": "stuck", "step_started_at": None, "last_error": BAD_PR_URL})
        return True, (f"checks {item_id}: " + ("reviewing -> stuck, " if saved else "")
                      + "its pull request link is not this repository's")
    verdict, names, r = _read_checks(t, url)
    if verdict == "unreadable":
        if not final:
            return False, t.once_an_hour("checks-" + item_id, f"checks {item_id}: gh could not read them: {_said(r, t)}")
        verdict = "wait"
    if verdict == "wait" and not final:
        return False, ""
    filters = {"status": "eq.reviewing", "pr_url": f"eq.{url}"}
    # M1: the checks ran on the pull request's head now; it must still be the
    # commit built, open, from this repository, into main. N2: one the owner
    # merged on GitHub meanwhile is live, whatever its checks say.
    seen, r = _pr_read(t, url, PR_FIELDS, t.factory_dir())
    oid = merge_commit(seen)
    if oid:
        saved = _patch(t, item_id, filters, {"status": "live", "commit_sha": oid, "step_started_at": None,
                                             "last_error": None})
        fb._drop_ref(item_id, t)
        return True, (f"checks {item_id}: " + ("reviewing -> live" if saved else "status changed meanwhile")
                      + f", its pull request was merged on GitHub (merge commit {oid[:12]})")
    if verdict == "wait":
        return False, ""
    if verdict == "pass":
        if not seen:
            return False, t.once_an_hour("checks-" + item_id, f"checks {item_id}: green, but gh could not read "
                                                              f"the pull request: {_said(r, t)}")
        if not is_ours(seen, item.get("commit_sha")):
            saved = _patch(t, item_id, filters, {"status": "stuck", "step_started_at": None, "last_error": NOT_OURS})
            fb._drop_ref(item_id, t)
            return True, (f"checks {item_id}: green, " + ("reviewing -> stuck: " if saved
                                                         else "status changed meanwhile: ") + NOT_OURS)
        # D4: a safe change ships with no tap. Ship records that could not be
        # read count as the weekly limit reached (fail closed, no sentence).
        may, note = (False, "") if auto_ships is None else fl.may_self_ship(item, state or {}, auto_ships, now)
        if may:
            saved = _patch(t, item_id, filters, {"status": "shipping", "ship": {"auto": True},
                                                 "step_started_at": None, "last_error": None})
            if saved and isinstance(auto_ships, list):
                # Counted at once: the next item polled this tick sees it.
                auto_ships.append({"auto": True, "at": t._iso(now)})
            return True, f"checks {item_id}: " + ("green, reviewing -> shipping with no tap" if saved
                                                  else "green, but its status changed meanwhile")
        saved = _patch(t, item_id, filters, {"status": "ready", "step_started_at": None, "last_error": note or None})
        return True, f"checks {item_id}: " + ("green, ready to ship" if saved else "green, but its status changed meanwhile")
    note = fb._note(CHECKS_RED + ", ".join(names) + "." + DROP_TO_CLOSE, t)
    saved = _patch(t, item_id, filters, {"status": "stuck", "step_started_at": None, "last_error": note})
    fb._drop_ref(item_id, t)
    return True, f"checks {item_id}: " + ("red, reviewing -> stuck: " if saved else "red, status changed meanwhile: ") + note


# ── Ship (Phase 3, D2-D4) and close ───────────────────────────────────────────
class ShipWaits(str):
    """The log line of a ship step that changed nothing that matters this
    tick: it holds before the push, or waits for GitHub or the live site. The
    tick may then take its next step with the other items (one that starts
    no agent, unless the wait was at the start). `claimed`: a push to main
    was claimed on the way (its marker written), so no other ship goes on
    this tick."""
    claimed = False


def _claimed(line):
    if isinstance(line, ShipWaits):
        line = ShipWaits(line)
        line.claimed = True
    return line


# A ship commit is made again at most this many times while main keeps moving.
SHIP_TRIES = 6
# How long after S reached main a successful publish run may take, and how
# long after it the live site may still serve the old version.
DEPLOY_WAIT_MIN = 30
SERVE_WAIT_MIN = 15
# How the live check words "the new version is not being served yet".
NOT_SERVED_YET = "The live site still serves"
LIVE_FAILED_BEFORE = "The live site is failing its check; this waits to go live."
LIVE_DID_NOT_RUN = "The live check could not run; waiting."
MAIN_RED = "The last publish of the site failed; waiting for main to be fixed."
OTHER_IN_FLIGHT = "Waiting for another change to finish going live."
NOT_LIVE_YET = "GitHub could not be reached to put this live; trying again."
GITHUB_UNREACHABLE = "GitHub could not be reached; waiting."
NOT_SIGNED_IN = "The Mac is not signed in to GitHub."
PUSH_REFUSED = "GitHub would not take this change six times today; tap Ship to try again."
SIGNED_OUT_READY = "The Mac is not signed in to GitHub; sign in, then tap Ship."
SHIP_UNRECORDED = "The Mac could not record a failed try to put this live; it needs a look."
# gh's words, and git's for a push, when the GitHub login is missing or refused.
SIGNED_OUT_RE = re.compile(r"gh auth login|not logged in|HTTP 401|Bad credentials|authentication"
                           r"|could not read Username|Invalid username or password", re.I)
MAIN_KEPT_MOVING = "Main kept changing while this waited to go live; tap Ship to try again."
NEEDS_TAP = "This change now needs your tap to go live."
LOST_TRACK = "This went live but the factory lost track of it; it needs a look."
CHECK_DID_NOT_RUN = "the live check could not run"
CHECK_FAILED = "the live check failed"
RUN_FAILED = "the publishing run did not succeed"
RUN_MISSING = f"no publishing run finished within {DEPLOY_WAIT_MIN} minutes"
# A run of S that ended as one of these failed; cancelled or skipped did not
# finish (a newer push to main cancels the older run of the same workflow).
RUN_FAILED_AS = ("failure", "timed_out")


def _ship_of(item: dict) -> dict:
    """A copy of the item's ship record ({} when there is none)."""
    ship = item.get("ship")
    return dict(ship) if isinstance(ship, dict) else {}


def _unclaimed(ship: dict) -> dict:
    """The record of a ship whose push to main did not happen: no marker and
    no S, M or stamp of that attempt (ship.sha set means S may be on main)."""
    return {k: v for k, v in ship.items() if k not in ("pushing", "sha", "prev", "stamped")}


def _in_flight(item: dict) -> bool:
    """Is this a ship on its way to main, or past it (one at a time: the live
    check of one cannot tell its version from a later one's)?"""
    return item.get("status") == "shipping" and fl.may_be_on_main(item)


def _ship_patch(t, item_id: str, fields: dict):
    return _patch(t, item_id, {"status": "eq.shipping"}, fields)


def _switches(t):
    """The owner's switches, read again just before a push: a pause set since
    the tick began stops it (S2), and so does the self-ship switch turned off
    for a ship that had no tap (D4). The whole row, so a column not there yet
    reads as off. None when the row cannot be read or is not there: that
    counts as paused, so nothing is pushed (fail closed)."""
    try:
        rows = t.rest("GET", "factory_state", {"id": "eq.1"})
    except Exception:
        return None
    state = rows[0] if isinstance(rows, list) and rows else None
    return state if isinstance(state, dict) else None


def _hold(t, item: dict, now, note, key: str, detail: str, ship=None, stage: str = "start") -> ShipWaits:
    """R23 for a ship: GitHub, the Mac, the live site or another ship, not the
    change. Nothing is counted and the item stays where it is; the owner
    reads `note` (None: unchanged), the detail goes to the log once an hour.
    At the start nothing is under way, so it keeps no start time (an item
    with none is never stale); a stage after it records this poll."""
    fields = {"step_started_at": None if stage == "start" else t._iso(now)}
    if note is not None and item.get("last_error") != note:
        fields["last_error"] = note
    if ship is not None and ship != _ship_of(item):
        fields["ship"] = ship
    if len(fields) > 1 or item.get("step_started_at") != fields["step_started_at"]:
        _ship_patch(t, item["id"], fields)        # nothing changed: nothing written
    return ShipWaits(t.once_an_hour(f"ship-{key}-{item['id']}",
                                    f"ship {item['id']}: held at {stage}, {fb._note(detail, t)[:300]}"))


def _ship_stuck(t, item: dict, note: str, detail: str) -> str:
    saved = _ship_patch(t, item["id"], {"status": "stuck", "step_started_at": None, "last_error": note})
    _at_end(t, item["id"])                 # ruling 7: an item at its end keeps no commit
    if fl.may_be_on_main(item):
        _drop_branch(t, item["id"])            # before the push the branch keeps the pull request open
    if not saved:
        return f"ship {item['id']}: not set stuck, its status changed meanwhile"
    return f"ship {item['id']}: shipping -> stuck, {detail}: {note[:120]}"


def do_ship(item: dict, now, t, others=(), cache=None) -> str:
    """One stage of a ship (D3), for the oldest item whose turn it is: start
    (the push to main), checks (a ship commit made again), deploying (the
    publish run), watching (the live check). `others` are the tick's other
    items: no ship pushes while another is on its way. `cache`: the tick's,
    so the live site's check before a push runs once a tick."""
    item_id = item.get("id")
    if not _uuid(item_id):
        return f"ship {item_id!r}: not started, the item id is not a UUID"
    stage = fl.ship_stage(item)
    note = item.get("last_error")
    if stage in ("start", "undo-start") and note and note not in _own_notes(t):
        # A sentence from before the ship or undo began ("This change now needs
        # your tap") must not show while it goes (final wave R5).
        _ship_patch(t, item_id, {"last_error": None})
        item = dict(item, last_error=None)
    if stage.startswith("undo-"):
        return _undo_step(item, stage, now, t)
    ship = _ship_of(item)
    if stage in ("deploying", "watching"):
        if not (isinstance(ship.get("sha"), str) and SHA_RE.fullmatch(ship["sha"])):
            return _ship_stuck(t, item, LOST_TRACK, "its ship record names no commit on main")
        return (_ship_deploying if stage == "deploying" else _ship_watching)(item, ship, now, t)
    url, sha = item.get("pr_url"), item.get("commit_sha")
    if not (isinstance(url, str) and PR_URL_RE.fullmatch(url) and isinstance(sha, str) and SHA_RE.fullmatch(sha)):
        return _ship_stuck(t, item, NOTHING_TO_MERGE, "no pull request or commit to put live")
    if stage == "checks":
        return _ship_checks(item, ship, now, t)
    return _ship_start(item, ship, now, t, others, cache)


def _own_notes(t) -> frozenset:
    """The sentences the start of a ship or of an undo writes itself while it
    waits: kept, never cleared as stale."""
    return frozenset({NOT_LIVE_YET, GITHUB_UNREACHABLE, NOT_SIGNED_IN, LIVE_FAILED_BEFORE, LIVE_DID_NOT_RUN,
                      OTHER_IN_FLIGHT, NOT_CHECKED_YET, MAIN_RED, UNDO_NOT_YET, UNDO_MACHINE, UNDO_KEPT_MOVING,
                      t.SHIP_CARRYING_ON, t.UNDO_CARRYING_ON})


def _main_publish(t, cache=None):
    """How main's last finished Deploy site run ended: "ok" (a success, or
    none yet), "red", or ("unreadable", gh's answer). Cancelled and skipped
    runs did not finish and are passed over. Read once a tick (`cache`)."""
    if cache is not None and "main_publish" in cache:
        return cache["main_publish"]
    r = gh(t, ["run", "list", "--repo", REPO_SLUG, "--workflow", "pages.yml", "--branch", "main", "--status",
               "completed", "--limit", "10", "--json", "conclusion"], t.factory_dir())
    runs = _json(r["out"]) if r["rc"] == 0 else None
    if not isinstance(runs, list):
        verdict = ("unreadable", r)
    else:
        ended = [x.get("conclusion") for x in runs
                 if isinstance(x, dict) and x.get("conclusion") not in ("cancelled", "skipped")]
        verdict = "ok" if not ended or ended[0] == "success" else "red"
    if cache is not None:
        cache["main_publish"] = verdict
    return verdict


def _ship_start(item: dict, ship: dict, now, t, others, cache=None) -> str:
    """D3 start: a push that went through while a tick died is found first;
    then the live site must pass its check (a failing one blames nothing on
    the item); then S is made (again) on main's tip: the S the checks passed
    on is pushed to main, a new one goes back to the checks."""
    item_id, url = item["id"], item["pr_url"]
    seen, r = _pr_read(t, url, "state,mergeCommit", t.factory_dir())
    oid = merge_commit(seen)
    if oid:
        return _merged(t, item, ship, now, oid, "its pull request reads merged")
    if ship.get("pushing") is True:
        # A push to main was claimed by a tick that stopped: it lands at most once.
        landed = _landed(t, fp.clone_dir(t), fp._git_env(t), ship.get("sha"), ship.get("prev"))
        if landed is None:
            return _hold(t, item, now, NOT_LIVE_YET, "github", "could not tell whether an earlier push to main "
                                                               "went through: main or the change could not be read")
        if landed:
            return _to_deploying(t, item, ship, now, "an earlier push to main had gone through")
        if not seen:
            # Never counted back to ready: the push may have landed.
            said = _said(r, t)
            return _hold(t, item, now, NOT_SIGNED_IN if SIGNED_OUT_RE.search(said) else NOT_LIVE_YET, "github",
                         "could not tell whether an earlier push to main went through: the pull request could not "
                         "be read: " + said)
        ship = _unclaimed(ship)                  # main is not S and GitHub says not merged: it never landed
    elif not seen:
        return _gh_failed(t, item, now, r, "the pull request could not be read: ")
    if any(_in_flight(o) for o in others if o.get("id") != item_id):
        return _hold(t, item, now, OTHER_IN_FLIGHT, "flight", "another change is going live", ship=ship)
    # Final wave R8: a red main is not the item's fault; it waits, uncounted.
    main_run = _main_publish(t, cache)
    if isinstance(main_run, tuple):
        return _gh_failed(t, item, now, main_run[1], "gh could not read main's publishing runs: ", ship=ship)
    if main_run == "red":
        return _hold(t, item, now, MAIN_RED, "main-red", "main's last publishing run did not succeed", ship=ship)
    if cache is not None and "baseline" in cache:
        result = cache["baseline"]
    else:
        result = t.live_check(None)
        if cache is not None:
            cache["baseline"] = result
    if not (isinstance(result, dict) and result.get("ok") is True):
        if isinstance(result, dict):
            failures = result.get("failures") if isinstance(result.get("failures"), list) else []
            said = "; ".join(f for f in failures if isinstance(f, str)) or "no reason given"
            return _hold(t, item, now, LIVE_FAILED_BEFORE, "baseline", "the live site failed its check before the "
                                                                       "push: " + said, ship=ship)
        return _hold(t, item, now, LIVE_DID_NOT_RUN, "baseline", "the live check could not run", ship=ship)
    return _make_and_go(t, item, ship, now, push=True)


def _make_and_go(t, item: dict, ship: dict, now, push: bool) -> str:
    """Make S on main's tip (make_ship_commit reuses it while main has not
    moved). The S whose checks passed (the item's commit_sha) is pushed to
    main when `push`; any other goes to the branch and waits for its checks."""
    item_id = item["id"]
    try:
        made = make_ship_commit(t, item, now)
    except MainUnreadable as e:
        return _hold(t, item, now, NOT_LIVE_YET, "github", str(e), ship=ship)
    except RuntimeError as e:
        return _hold(t, item, now, NOT_CHECKED_YET, "machine", f"the ship commit could not be made: {e}", ship=ship)
    if made[0] == "conflict":
        return _ship_failed_round(t, item, made[1])
    if made[0] != "ok":
        return _ship_stuck(t, item, fb._note(made[1], t) + DROP_TO_CLOSE, "the ship commit was refused")
    _, new, main, stamped, lane = made[:5]
    if ship.get("auto") and lane != "auto":
        # The change made again no longer passes as safe: the owner decides.
        return _needs_tap(t, item, lane, f"its lane is now {lane}")
    to_main = push and new == item.get("commit_sha")
    if to_main:
        # C1: whatever led here, S goes to main only when GitHub's required
        # checks read as passed, just now, on a pull request whose head is S.
        line = _checks_before_push(t, item, ship, now, new)
        if line is not None:
            return line
    switches = _switches(t)
    if switches is None:
        return _hold(t, item, now, None, "paused", "the factory's state could not be read; counted as paused",
                     ship=ship)
    if switches.get("paused"):
        return _hold(t, item, now, None, "paused", "the factory was paused", ship=ship)
    if ship.get("auto") and switches.get("auto_ship") is not True:
        return _needs_tap(t, item, lane, "the self-ship switch is off")
    if to_main:
        return _push_main(t, item, ship, now, new, main, stamped)
    return _remake(t, item, ship, now, new, lane)


def _needs_tap(t, item: dict, lane: str, why: str) -> str:
    """A ship that had no tap and may no longer go live without one: back to
    ready for the owner."""
    saved = _ship_patch(t, item["id"], {"status": "ready", "ship": None, "lane": lane, "step_started_at": None,
                                        "last_error": NEEDS_TAP})
    return f"ship {item['id']}: " + (f"shipping -> ready, {why}" if saved
                                     else "not sent back, its status changed meanwhile")


def _checks_before_push(t, item: dict, ship: dict, now, new: str):
    """None when GitHub's checks on the pull request read as passed and its
    head is S (`new`) both before and after they were read (gh pr checks
    reads the checks of the head at that moment); else the step's line:
    still running or none yet -> the checks stage; red, or a head that is
    not S -> stuck; merged -> as the start stage; GitHub unreadable -> hold."""
    item_id, url = item["id"], item["pr_url"]
    line = _head_is(t, item, ship, now, new, "before")
    if line is not None:
        return line
    verdict, names, r = _read_checks(t, url)
    if verdict == "fail":
        note = fb._note(CHECKS_RED + ", ".join(names) + "." + DROP_TO_CLOSE, t)
        return _ship_stuck(t, item, note, "its checks are red")
    if verdict == "unreadable":
        return _gh_failed(t, item, now, r, "gh could not read the checks: ", ship=ship)
    if verdict != "pass":
        record = dict(_unclaimed(ship), stage="checks", checks_at=t._iso(now))
        saved = _ship_patch(t, item_id, {"ship": record, "step_started_at": t._iso(now), "last_error": None})
        return f"ship {item_id}: " + ("start -> checks, its checks have not passed" if saved
                                      else "checks not passed, but its status changed meanwhile")
    return _head_is(t, item, ship, now, new, "after")


def _head_is(t, item: dict, ship: dict, now, new: str, when: str):
    """None when the pull request is the factory's, open, with S (`new`) as
    its head; else the step's line."""
    seen, r = _pr_read(t, item["pr_url"], PR_FIELDS, t.factory_dir())
    oid = merge_commit(seen)
    if oid:
        return _merged(t, item, ship, now, oid, "its pull request reads merged")
    if not seen:
        return _gh_failed(t, item, now, r, f"gh could not read the pull request {when} its checks: ", ship=ship)
    if not is_ours(seen, new):
        return _ship_stuck(t, item, NOT_OURS, f"{when} its checks, not the change built")
    return None


def _gh_failed(t, item: dict, now, r: dict, detail: str, ship=None, stage: str = "start") -> str:
    """A gh read before the push failed. Signed out: said so and counted as
    a failed try to put it live (_counted_hold); anything else is GitHub's
    trouble, held uncounted."""
    said = _said(r, t)
    if SIGNED_OUT_RE.search(said):
        return _counted_hold(t, item, now, NOT_SIGNED_IN, detail + said, ship, True, stage)
    return _hold(t, item, now, GITHUB_UNREACHABLE, "github", detail + said, ship=ship, stage=stage)


def _push_main(t, item: dict, ship: dict, now, new: str, main: str, stamped) -> str:
    """D2: S fast-forwards main, no force of any kind: GitHub refuses it when
    main is no longer M, so what was tested is exactly what lands. S, M and
    the stamp are saved before the push, with a marker, so a tick that stops
    after it never pushes again and never goes back to ready."""
    item_id = item["id"]
    claimed = dict(ship, prev=main, sha=new, stamped=stamped, pushing=True)
    if not _ship_patch(t, item_id, {"ship": claimed, "step_started_at": t._iso(now)}):
        return f"ship {item_id}: not pushed, its status changed meanwhile"
    item = dict(item, ship=claimed)             # as the row now stands
    clone = fp.clone_dir(t)
    try:
        _push(t, clone, [], f"{new}:refs/heads/main")
    except RuntimeError as e:
        try:
            tip = fetch_main(t, clone, fp._git_env(t))
        except RuntimeError:
            tip = ""
        if tip == new:
            return _to_deploying(t, item, claimed, now, "pushed to main, although git reported a failure")
        if tip and tip != main:
            landed = _landed(t, clone, fp._git_env(t), new, main)
            if landed:                          # it landed, and main moved on since
                return _to_deploying(t, item, claimed, now, "pushed to main, although git reported a failure")
            if landed is None:                  # it may have landed: the marker stays
                return _claimed(_hold(t, item, now, NOT_LIVE_YET, "github",
                                      f"the push to main failed and whether it landed could not be told: {e}"))
            # Refused: main moved between the fetch and the push. Nothing landed.
            line = t.once_an_hour("ship-refused-" + item_id, f"ship {item_id}: main moved just before the push, "
                                                             f"making the ship commit again ({fb._note(str(e), t)[:200]})")
            if line:
                t.log_line(line)
            return _claimed(_make_and_go(t, item, _unclaimed(claimed), now, push=False))
        if tip:                                 # main is still M: the push did not land
            return _claimed(_push_failed(t, item, _unclaimed(claimed), now, str(e)))
        # Main could not be read: the push may have landed, so the marker stays.
        return _claimed(_hold(t, item, now, NOT_LIVE_YET, "github",
                              f"the push to main failed and main could not be read: {e}"))
    return _to_deploying(t, item, claimed, now, "pushed to main")


def _push_failed(t, item: dict, ship: dict, now, err: str) -> str:
    """The push to main did not land and main is still M: GitHub, its login
    or a rule on main, not the change. Held, and counted at most once an
    hour (when the hold's log line fires) in a count of its own; the sixth,
    or a count that cannot be written, sends it back to ready for a tap."""
    signed_out = bool(SIGNED_OUT_RE.search(err))
    return _counted_hold(t, item, now, NOT_SIGNED_IN if signed_out else NOT_LIVE_YET,
                         "the push to main failed: " + err, ship, signed_out)


def _counted_hold(t, item: dict, now, note: str, detail: str, ship, signed_out: bool, stage: str = "start") -> str:
    """A failed try to put it live that is GitHub's or its login's, not the
    change's: held, and counted at most once an hour per item (when the
    hold's log line fires) in a count of its own. The sixth, or a count that
    cannot be written, sends it back to ready for a tap, saying why."""
    held = _hold(t, item, now, note, "push", detail, ship=ship, stage=stage)
    if not held:                                 # this hour's failure is already counted
        return held
    count = fb._machine_count(t, item["id"], kind="github-ship")
    if count is not None and count < fb.MACHINE_LIMIT:
        return held
    last = SHIP_UNRECORDED if count is None else (SIGNED_OUT_READY if signed_out else PUSH_REFUSED)
    saved = _ship_patch(t, item["id"], {"status": "ready", "ship": None, "step_started_at": None, "last_error": last})
    why = "the count could not be written" if count is None else f"it failed in {fb.MACHINE_LIMIT} hours today"
    return f"ship {item['id']}: " + (f"shipping -> ready, {why}: {fb._note(detail, t)[:200]}" if saved
                                     else "not sent back, its status changed meanwhile")


def _to_deploying(t, item: dict, ship: dict, now, how: str, who: str = "ship") -> str:
    """S is on main: wait for the publish run. The factory's branch stays
    for now: deleted in the same breath as the push, GitHub may close the pull
    request instead of marking it merged (final wave R4); it goes at the end."""
    item_id = item["id"]
    sha = ship.get("sha") or item.get("commit_sha")
    record = {k: v for k, v in ship.items() if k != "pushing"}
    record.update(stage="deploying", at=t._iso(now), sha=sha)
    saved = _ship_patch(t, item_id, {"ship": record, "step_started_at": t._iso(now), "last_error": None})
    if not saved:
        return f"{who} {item_id}: {how} ({sha[:12]}), but its status changed meanwhile"
    return f"{who} {item_id}: shipping start -> deploying, {how} ({sha[:12]})"


def _drop_branch(t, item_id: str) -> None:
    """The factory's branch of a change that reached main, deleted at its end
    (GitHub keeps the merged pull request); a failure to delete it is no error."""
    try:
        _push(t, fp.clone_dir(t), [], ":refs/heads/" + fl.branch_name(item_id))
    except RuntimeError:
        pass                                    # GitHub may have deleted it already


def _merged(t, item: dict, ship: dict, now, oid: str, how: str, who: str = "ship") -> str:
    """The pull request reads merged. With S as its merge commit, S reached
    main (a push whose tick stopped): wait for the publish run. With another
    commit, the owner merged it on GitHub: it is live (as in Phase 2)."""
    item_id = item["id"]
    if oid == (ship.get("sha") or item.get("commit_sha")):
        return _to_deploying(t, item, dict(ship, sha=oid), now, how, who=who)
    record = dict(_unclaimed(ship), stage="done", at=t._iso(now), sha=oid)
    record.pop("auto", None)                     # merged by hand: not a self-shipped change
    saved = _ship_patch(t, item_id, {"status": "live", "commit_sha": oid, "ship": record, "step_started_at": None,
                                     "last_error": None})
    _at_end(t, item_id)                     # ruling 7: live is its end
    _drop_branch(t, item_id)
    return (f"{who} {item_id}: " + ("shipping -> live" if saved else "status changed meanwhile")
            + f", its pull request was merged on GitHub (merge commit {oid[:12]})")


def _remake(t, item: dict, ship: dict, now, new: str, lane: str) -> str:
    """D3 start, main moved: the new S goes to the factory's branch (the same
    lease as at pull-request time) and waits for GitHub's checks again."""
    item_id = item["id"]
    tries = (ship.get("tries") if isinstance(ship.get("tries"), int) else 0) + 1
    if tries > SHIP_TRIES:
        saved = _ship_patch(t, item_id, {"status": "ready", "ship": None, "step_started_at": None,
                                         "last_error": MAIN_KEPT_MOVING})
        return f"ship {item_id}: " + (f"shipping -> ready, main moved {SHIP_TRIES} times" if saved
                                      else "not sent back, its status changed meanwhile")
    why = _push_branch(t, fp.clone_dir(t), fl.branch_name(item_id), new)
    if why:
        return _hold(t, item, now, NOT_LIVE_YET, "github", why, ship=ship)
    record = dict(_unclaimed(ship), stage="checks", checks_at=t._iso(now), tries=tries)
    saved = _ship_patch(t, item_id, {"commit_sha": new, "lane": lane, "ship": record,
                                     "step_started_at": t._iso(now), "last_error": None})
    if not saved:
        return f"ship {item_id}: ship commit {new[:12]} pushed to its branch, but its status changed meanwhile"
    return f"ship {item_id}: start -> checks, main moved; ship commit made again ({new[:12]}), try {tries}"


def _ship_failed_round(t, item: dict, note: str) -> str:
    """The change no longer fits main: the round failed (back to the builder
    once, then stuck), as at pull-request time. The pull request stays open
    and keeps its link: the next round's push takes it over, a drop closes it."""
    item_id = item["id"]
    status, attempts = fl.after_failed_round(item.get("attempts"))
    note = fb._note(note, t) + (DROP_TO_CLOSE if status == "stuck" else "")
    saved = _ship_patch(t, item_id, {"status": status, "attempts": attempts, "step_started_at": None,
                                     "last_error": note, "ship": None})
    fb._drop_ref(item_id, t)
    if not saved:
        return f"ship {item_id}: result not saved, its status changed meanwhile"
    return f"ship {item_id}: shipping -> {status}, attempt {attempts}: {note[:120]}"


def _ship_checks(item: dict, ship: dict, now, t) -> str:
    """D3 checks: GitHub's checks on the ship commit made again. Green on S ->
    start (the next tick pushes); red -> stuck (S4: never run again by
    itself); still running after 90 minutes -> stuck."""
    item_id, url = item["id"], item["pr_url"]
    verdict, names, r = _read_checks(t, url)
    if verdict == "fail":
        note = fb._note(CHECKS_RED + ", ".join(names) + "." + DROP_TO_CLOSE, t)
        return _ship_stuck(t, item, note, "its checks went red")
    if verdict == "unreadable" and SIGNED_OUT_RE.search(_said(r, t)):
        return _gh_failed(t, item, now, r, "gh could not read the checks: ", stage="checks")
    if verdict == "pass":
        seen, r = _pr_read(t, url, PR_FIELDS, t.factory_dir())
        oid = merge_commit(seen)
        if oid:
            return _merged(t, item, ship, now, oid, "its pull request reads merged")
        if not seen:
            if SIGNED_OUT_RE.search(_said(r, t)):
                return _gh_failed(t, item, now, r, "green, but gh could not read the pull request: ", stage="checks")
            return _hold(t, item, now, None, "checks", "green, but gh could not read the pull request: "
                                                       + _said(r, t), stage="checks")
        if not is_ours(seen, item.get("commit_sha")):
            return _ship_stuck(t, item, NOT_OURS, "green, but not the change built")
        # At the start nothing is under way: no start time, so a long step
        # holding the lock until the next tick does not make it stale.
        saved = _ship_patch(t, item_id, {"ship": dict(ship, stage="start"), "step_started_at": None})
        return f"ship {item_id}: " + ("checks -> start, green on the ship commit" if saved
                                      else "green, but its status changed meanwhile")
    if fl.ship_checks_expired(item, now):
        return _ship_stuck(t, item, t.CHECKS_DID_NOT_FINISH, "its checks did not finish in 90 minutes")
    if verdict == "unreadable":
        return _hold(t, item, now, None, "checks", "gh could not read the checks: " + _said(r, t), stage="checks")
    return _hold(t, item, now, None, "checks", "waiting for GitHub's checks", stage="checks")


def _ship_done(t, item: dict, ship: dict, how: str, check=None) -> str:
    record = dict(ship, stage="done")
    if check is not None:
        record["check"] = check
    saved = _ship_patch(t, item["id"], {"status": "live", "ship": record, "step_started_at": None,
                                        "last_error": None})
    _at_end(t, item["id"])                  # ruling 7: live confirmed is its end
    _drop_branch(t, item["id"])
    return f"ship {item['id']}: " + (f"shipping -> live, {how}" if saved else "status changed meanwhile")


def _ship_deploying(item: dict, ship: dict, now, t) -> str:
    """D3 deploying: the Deploy site run of S. A success -> watching (or live
    when nothing served changed); a failed run, or none in 30 minutes, ->
    the automatic undo (_publish says which)."""
    verdict, how = _publish(t, ship["sha"], ship.get("at"), now)
    if verdict == "published":
        return _published(t, item, ship, now, how)
    if verdict == "failed":
        return _start_undo(t, item, now, RUN_FAILED) + f" (it ended as {how})"
    if verdict == "missing":
        return _start_undo(t, item, now, RUN_MISSING)
    if verdict == "unreadable":
        if _unread_too_long(ship.get("at"), now):
            if ship.get("stamped") is not None:
                # The live check, told the version S stamps, proves the publish itself.
                return _published(t, item, ship, now, "the publishing runs could not be read for "
                                                      f"{DEPLOY_WAIT_MIN} minutes; the live check decides")
            _mail(t, item, now, UNREAD_MAIL, [UNREAD_SHIP, UNREAD_AFTER], mark="unread")
        return _hold(t, item, now, _github_note(how), "deploy", how, stage="deploying")
    return _hold(t, item, now, None, "deploy", how, stage="deploying")


def _github_note(said: str) -> str:
    """The tab's sentence while GitHub cannot be read past the push (final wave R1)."""
    return NOT_SIGNED_IN if SIGNED_OUT_RE.search(said or "") else GITHUB_UNREACHABLE


def _unread_too_long(at_value, now) -> bool:
    """Has the change been on main DEPLOY_WAIT_MIN minutes (or for an unknown
    time) with its publishing runs still unreadable?"""
    at = fl._readable_time(at_value)
    return at is None or now - at > timedelta(minutes=DEPLOY_WAIT_MIN)


def _publish(t, sha: str, at_value, now) -> tuple:
    """How the Deploy site runs of `sha` stand, `at_value` the time it reached
    main: ("published", how), ("failed", the conclusion), ("missing", "")
    or, to wait, ("wait" | "unreadable", what for the log). Failed only when
    every run of it has finished, one failed or timed out and none succeeded
    (a cancelled or skipped run did not finish: a newer push to main cancels
    it). 30 minutes after it reached main with no success of its own, a later
    successful publish of main also published it; with none it is missing.
    GitHub's own trouble is never taken for a failed publish."""
    r = gh(t, ["run", "list", "--repo", REPO_SLUG, "--workflow", "pages.yml", "--commit", _value(sha),
               "--json", "status,conclusion"], t.factory_dir())
    runs = _json(r["out"]) if r["rc"] == 0 else None
    if not isinstance(runs, list):
        return "unreadable", "gh could not read the publishing runs: " + _said(r, t)
    runs = [x for x in runs if isinstance(x, dict)]
    if any(x.get("status") == "completed" and x.get("conclusion") == "success" for x in runs):
        return "published", "published"
    failed = [x for x in runs if x.get("conclusion") in RUN_FAILED_AS]
    if failed and all(x.get("status") == "completed" for x in runs):
        return "failed", fl.clean_text(str(failed[0].get("conclusion")))[:40]
    at = fl._readable_time(at_value)
    if at is None or now - at > timedelta(minutes=DEPLOY_WAIT_MIN):
        later = _later_publish(t, at)
        if later is None:
            return "unreadable", "gh could not read main's publishing runs"
        if later:
            return "published", "published by a later run of main"
        return "missing", ""
    return "wait", "waiting for the publishing run"


def _later_publish(t, at):
    """Did a Deploy site run of main succeed that began after S reached main
    (`at`)? Main only moves forward, so it published S too. None when gh
    cannot be read."""
    r = gh(t, ["run", "list", "--repo", REPO_SLUG, "--workflow", "pages.yml", "--branch", "main", "--status",
               "success", "--limit", "5", "--json", "headSha,createdAt,conclusion"], t.factory_dir())
    runs = _json(r["out"]) if r["rc"] == 0 else None
    if not isinstance(runs, list):
        return None
    for x in runs:
        began = fl._readable_time(x.get("createdAt")) if isinstance(x, dict) else None
        if at is not None and began is not None and began > at and x.get("conclusion") == "success":
            return True
    return False


def _published(t, item: dict, ship: dict, now, how: str) -> str:
    if ship.get("stamped") is None:
        return _ship_done(t, item, ship, how + " (nothing served changed)")
    saved = _ship_patch(t, item["id"], {"ship": dict(ship, stage="watching", deployed_at=t._iso(now)),
                                        "step_started_at": t._iso(now), "last_error": None})
    return f"ship {item['id']}: " + (f"deploying -> watching, {how}" if saved
                                     else f"{how}, but its status changed meanwhile")


def _ship_watching(item: dict, ship: dict, now, t) -> str:
    """D3 watching: the live check, told the cache version to expect. A pass
    -> live. A failure is run once more on the next tick, a second one ->
    undo. The new version not served yet is waited out for 15 minutes after
    the publish, and only then counts as a failure. A check that could not
    run is the Mac's failure, never the change's (ruling 4): an uncounted
    hold that stores no failed check; after 30 minutes of it, one email."""
    item_id = item["id"]
    result = t.live_check(ship.get("stamped"))
    at = t._iso(now)
    if result is None:
        since = fl._readable_time(ship.get("unchecked_since"))
        if since is None:
            ship = dict(ship, unchecked_since=at)
        elif now - since >= timedelta(minutes=WAIT_MAIL_MIN):
            _mail(t, item, now, LIVE_UNCHECKED_MAIL,
                  [LIVE_UNCHECKED, "It waits, and the check runs again every five minutes."], mark="unchecked")
        return _hold(t, item, now, LIVE_DID_NOT_RUN, "unchecked", "the live check could not run", ship=ship,
                     stage="watching")
    if "unchecked_since" in ship or item.get("last_error") == LIVE_DID_NOT_RUN:
        ship = {k: v for k, v in ship.items() if k != "unchecked_since"}
        _ship_patch(t, item_id, {"ship": ship, "last_error": None})
        item = dict(item, ship=ship, last_error=None)
    if isinstance(result, dict) and result.get("ok") is True:
        return _ship_done(t, item, ship, "the live check passed", check={"ok": True, "at": at, "failures": []})
    said = result.get("failures") if isinstance(result, dict) and isinstance(result.get("failures"), list) else []
    # Stored where the owner reads them: one plain line each, scrubbed, capped.
    failures = [" ".join(fb._note(f, t).split())[:fl.LIVE_FAILURE_LEN]
                for f in said if isinstance(f, str)][:fl.LIVE_FAILURES_CAP]
    if failures and all(f.startswith(NOT_SERVED_YET) for f in failures):
        deployed = fl._readable_time(ship.get("deployed_at"))
        if deployed is not None and now - deployed <= timedelta(minutes=SERVE_WAIT_MIN):
            return _hold(t, item, now, None, "serve", "the new version is not served yet", stage="watching")
    reason = failures[0] if failures else CHECK_FAILED
    before = ship.get("check")
    if isinstance(before, dict) and before.get("ok") is False:
        return _start_undo(t, item, now, reason)
    saved = _ship_patch(t, item_id, {"ship": dict(ship, check={"ok": False, "at": at, "failures": failures}),
                                     "step_started_at": at})
    return f"ship {item_id}: " + (f"the live check failed once ({fb._note(reason, t)[:200]}); it runs again next tick"
                                  if saved else "the live check failed, but its status changed meanwhile")


# ── Undo (Phase 3, D6) ────────────────────────────────────────────────────────
# What the owner reads.
UNDO_CONFLICT = "This could not be undone by itself: main changed on top of it."
UNDO_FAILED = "This could not be undone by itself: {}."
UNDO_NOT_YET = "GitHub could not be reached to undo this; trying again."
UNDO_MACHINE = "The Mac could not make the undo yet; trying again."
UNDO_KEPT_MOVING = "Main kept changing just before the undo; trying again."
UNDONE = "Undone on {}."
AUTO_UNDONE = "Put live and undone by itself on {}: {}."
UNDO_UNPUBLISHED = "Put live; the undo was pushed but did not publish: it needs a look."
UNDO_LOST = "The undo may have gone out but the Mac lost track of it; it needs a look."
UNDO_NOT_REPUBLISHED = "The site was not published again after the undo."
UNDO_CHECK_DID_NOT_RUN = "The live check could not run after the undo."
# Why it could not be made (the end of UNDO_FAILED).
UNDO_NO_COMMIT = "the factory does not know which change went live"
UNDO_NO_PARENT = "the change has no commit before it"
UNDO_NOT_ON_PREV = "the change on main does not follow the commit on record"
# The emails (S3). An end email goes once, when the end is written; one about
# a wait goes once while the item waits (a marker file, removed at its end).
UNDO_MAIL_AUTO = "WRotate factory: a change was undone by itself"
UNDO_MAIL_FAILED = "WRotate factory: a change could not be undone"
UNDO_MAIL_UNPUBLISHED = "WRotate factory: an undo did not publish"
LIVE_UNCHECKED_MAIL = "WRotate factory: the live site cannot be checked"
LIVE_UNCHECKED = "A change is live but the Mac cannot check the live site."
# A wait (the live check that cannot run, an undo that cannot be pushed) is
# emailed about once it has lasted this long.
WAIT_MAIL_MIN = 30
UNREAD_MAIL = "WRotate factory: GitHub cannot be read"
UNREAD_SHIP = "A change is on main but the Mac cannot read whether the site published it."
UNREAD_UNDO = "An undo is on main but the Mac cannot read whether the site published it."
UNREAD_AFTER = "It waits, and GitHub is read again every five minutes."
# The marks of those wait emails (files mail-<mark>-<id> in the factory folder).
MAIL_MARKS = ("unchecked", "undo-held", "unread")
# A send that failed is tried again once an hour, at most this many times in all.
MAIL_TRIES = 6
MAIL_RETRY_DAYS = 3
# An undo whose push was claimed by a tick that stopped is looked for this
# far down main when main has moved on since.
UNDO_LOOK_BACK = 50
# How often the undo is made again in one tick when main moves just before its push.
UNDO_TRIES_A_TICK = 2


def _undone(item: dict) -> bool:
    """Is (or was) this item being undone? Then it is never put live again."""
    plan = item.get("plan") if isinstance(item.get("plan"), dict) else {}
    return plan.get("undo") is True or isinstance(_ship_of(item).get("undo"), dict)


def _sha(value) -> bool:
    return isinstance(value, str) and bool(SHA_RE.fullmatch(value))


def _plan_done(item: dict) -> dict:
    """The item's plan with plan.undo read and cleared (D6)."""
    plan = dict(item["plan"]) if isinstance(item.get("plan"), dict) else {}
    plan.pop("undo", None)
    return plan


def _plain_reason(text) -> str:
    """A failure sentence as the end of another sentence: no closing stop, a
    first capital lowered ("The feed did not show." -> "the feed did not show")."""
    text = " ".join(str(text or "").split()).rstrip(". ") or CHECK_FAILED
    return text[0].lower() + text[1:] if len(text) > 1 and text[0].isupper() and text[1].islower() else text


def _start_undo(t, item: dict, now, reason: str, automatic: bool = True) -> str:
    """D6, automatic: the change on main failed its publish or its live check.
    The undo is recorded (plan.undo, ship.undo with what failed) and started
    in the same tick: a broken page should not stay up five minutes longer."""
    item_id = item["id"]
    plan = dict(item["plan"]) if isinstance(item.get("plan"), dict) else {}
    plan["undo"] = True
    ship = _ship_of(item)
    ship["undo"] = {"auto": bool(automatic), "reason": fb._note(reason, t)[:fl.LIVE_FAILURE_LEN]}
    if not _ship_patch(t, item_id, {"plan": plan, "ship": ship, "step_started_at": t._iso(now)}):
        return f"ship {item_id}: not undone, its status changed meanwhile"
    line = _undo_step(dict(item, plan=plan, ship=ship), "undo-start", now, t)
    return f"ship {item_id}: undoing by itself ({fb._note(reason, t)[:200]})" + (f"; {line}" if line else "")


def _undo_step(item: dict, stage: str, now, t) -> str:
    """One stage of an undo (D6): start (make R, push it to main), deploying
    (its publish run), watching (the live check, recorded, never acted on).
    It goes on while paused and needs no tap: it only removes."""
    ship = _ship_of(item)
    undo = dict(ship["undo"]) if isinstance(ship.get("undo"), dict) else {}
    if stage == "undo-start":
        return _undo_start(item, ship, undo, now, t)
    if not _sha(undo.get("sha")):
        # Past its push: it may be on main, so nothing claims the change is still live.
        return _undo_failed(t, item, ship, undo, now, UNDO_LOST, "its undo record names no commit on main",
                            still_live=False)
    if stage == "undo-deploying":
        return _undo_deploying(item, ship, undo, now, t)
    return _undo_watching(item, ship, undo, now, t)


def _undo_start(item: dict, ship: dict, undo: dict, now, t) -> str:
    """R on main's tip, pushed with no force. A push claimed by a tick that
    stopped is looked for first: it lands at most once."""
    item_id = item["id"]
    sha = ship.get("sha") if _sha(ship.get("sha")) else item.get("commit_sha")
    if not _sha(sha):
        return _undo_failed(t, item, ship, undo, now, UNDO_FAILED.format(UNDO_NO_COMMIT),
                            "no commit on record to undo")
    clone, env = fp.clone_dir(t), fp._git_env(t)
    if undo.get("pushing") is True:
        landed = _undo_landed(t, clone, env, undo)
        if landed is None:
            # Never made again while it may be on main: the next tick looks again.
            return _undo_hold(t, item, ship, undo, now, UNDO_NOT_YET, "undo",
                              "could not tell whether an earlier push of the undo reached main", maybe=True)
        if landed:
            return _undo_pushed(t, item, ship, undo, now, "an earlier push of the undo had reached main")
        undo = _unclaimed(undo)
    for _ in range(UNDO_TRIES_A_TICK):
        try:
            made = make_undo_commit(t, item, sha, ship.get("prev"), now)
        except MainUnreadable as e:
            return _undo_hold(t, item, ship, undo, now, UNDO_NOT_YET, "undo", str(e), claimed=False)
        except RuntimeError as e:
            return _undo_hold(t, item, ship, undo, now, UNDO_MACHINE, "undo-machine",
                              f"the undo could not be made: {e}", claimed=False)
        if made[0] == "conflict":
            return _undo_failed(t, item, ship, undo, now, UNDO_CONFLICT, "main changed on top of it")
        if made[0] == "stuck":
            return _undo_failed(t, item, ship, undo, now, UNDO_FAILED.format(_plain_reason(made[1])), made[1])
        if made[0] == "nothing":
            return _undo_end(t, item, ship, dict(undo, at=t._iso(now)), now, "main already holds none of it")
        _, new, main, stamped = made
        claim = dict(undo, prev=main, sha=new, stamped=stamped, pushing=True)
        if not _ship_patch(t, item_id, {"ship": dict(ship, undo=claim), "step_started_at": t._iso(now)}):
            return f"ship {item_id}: undo not pushed, its status changed meanwhile"
        item = dict(item, ship=dict(ship, undo=claim))   # as the row now stands
        try:
            _push(t, clone, [], f"{new}:refs/heads/main")
        except RuntimeError as e:
            try:
                tip = fetch_main(t, clone, env)
            except RuntimeError:
                tip = ""
            if tip == new:
                return _undo_pushed(t, item, ship, claim, now, "pushed to main, although git reported a failure")
            if not tip:                     # it may have landed: the mark stays
                return _undo_hold(t, item, ship, claim, now, UNDO_NOT_YET, "undo",
                                  f"the push of the undo failed and main could not be read: {e}", maybe=True)
            undo = _unclaimed(claim)
            if tip == main:                 # GitHub, or its login: main is as it was
                note = NOT_SIGNED_IN if SIGNED_OUT_RE.search(str(e)) else UNDO_NOT_YET
                return _undo_hold(t, item, ship, undo, now, note, "undo-push", f"the push of the undo failed: {e}")
            continue                        # refused: main moved just then; made again on its new tip
        return _undo_pushed(t, item, ship, claim, now, "pushed to main")
    return _undo_hold(t, item, ship, undo, now, UNDO_KEPT_MOVING, "undo-moved",
                      "main moved just before each push of the undo")


def _undo_hold(t, item: dict, ship: dict, undo: dict, now, note: str, key: str, detail: str,
               claimed: bool = True, maybe: bool = False) -> str:
    """The undo cannot be pushed yet (GitHub, its login, the Mac): held at its
    start, uncounted, the sentence in the tab. undo.held_since marks when the
    wait began; once it has lasted WAIT_MAIL_MIN minutes the owner gets the
    "could not be undone" email once (its own mark, so the end email still
    goes), while the broken change stays on the site."""
    since = fl._readable_time(undo.get("held_since"))
    if since is None:
        undo = dict(undo, held_since=t._iso(now))
    elif now - since >= timedelta(minutes=WAIT_MAIL_MIN):
        # maybe: an earlier push of the undo may have landed (final wave N6).
        lines = [note, ("The change may still be on the live site" if maybe else "The change is still on the live site")
                 + "; the Mac keeps trying every five minutes."]
        if undo.get("auto") is True:
            lines.insert(1, "It is being undone because " + _plain_reason(undo.get("reason")) + ".")
        _mail(t, item, now, UNDO_MAIL_FAILED, lines, mark="undo-held")
    held = _hold(t, item, now, note, key, detail, ship=dict(ship, undo=undo), stage="undo-start")
    return _claimed(held) if claimed else held


def _undo_landed(t, clone: str, env: dict, undo: dict):
    """Did the claimed push of R (undo.sha) reach main? (_landed)"""
    return _landed(t, clone, env, undo.get("sha"), undo.get("prev"))


def _landed(t, clone: str, env: dict, sha, prev):
    """Did a claimed push of `sha` (made on `prev`) reach main? True when
    main's tip is it or has it in its last UNDO_LOOK_BACK commits (it landed
    and main moved on since), False when it is not there (main still at
    `prev`, or moved on without it), None when it cannot be told (main, or
    the commit, cannot be read). The one test for S and for R (final wave R2)."""
    if not (_sha(sha) and _sha(prev)):
        return None
    try:
        tip = fetch_main(t, clone, env)
    except RuntimeError:
        return None
    if tip == sha:
        return True
    if tip == prev:
        return False
    run = t.run_process
    try:
        fb._git_out(run, ["-C", clone, "fetch", "--quiet", "--no-tags", "--depth", str(UNDO_LOOK_BACK), PUSH_URL,
                          "main"], env, clone)
        rc = fb._git_raw(run, ["-C", clone, "merge-base", "--is-ancestor", sha, "FETCH_HEAD"], env, clone,
                         ok=(0, 1))[0]
    except RuntimeError:
        return None
    return rc == 0


def _have(t, clone: str, env: dict, shas: list) -> None:
    """Every commit of `shas` in the trusted clone, fetched from GitHub by its
    SHA when it is not there (its ref was dropped and git pruned it).
    MainUnreadable when one cannot be had."""
    missing = [s for s in shas if not _rev(t, clone, env, s)]
    if not missing:
        return
    try:
        fb._git_out(t.run_process, ["-C", clone, "fetch", "--quiet", "--no-tags", "--depth", "1", PUSH_URL]
                    + [_value(s) for s in missing], env, clone)
    except fb.MachineError:
        raise
    except RuntimeError as e:
        raise MainUnreadable(f"the change could not be fetched: {e}") from None
    if any(not _rev(t, clone, env, s) for s in missing):
        raise MainUnreadable("the change could not be fetched: GitHub did not send it")


def _first_parent(t, clone: str, env: dict, sha: str) -> str:
    """The first parent named in the commit object itself ("" when none): it
    reads even where the clone is shallow at that commit, as rev-parse
    <sha>^1 does not."""
    raw = fb._git_raw(t.run_process, ["-C", clone, "cat-file", "commit", sha], env, clone)[1]
    for line in raw.split("\n"):
        if not line:
            break
        if line.startswith("parent ") and SHA_RE.fullmatch(line[len("parent "):]):
            return line[len("parent "):]
    return ""


# The stamp line of each stamped file, found exactly once or ValueError.
_STAMP_LINES = (("sw.js", lambda text: fl._sw_match(text, "")),
                ("index.html", lambda text: fl._one_line_match(text, fl._APP_LINE, fl._APP_ANY, fl._APP_ASSIGN,
                                                               NO_APP_LINE)))


def _lines_from(t, clone: str, env: dict, item_id: str, rev: str, source: str):
    """The tree of `rev` with each stamp line (the cache version in sw.js,
    APP_VERSION in index.html) as `source` has it, where both have exactly
    one; None when that changes nothing."""
    edits = []
    for path, line_of in _STAMP_LINES:
        mine, theirs = _entry(t, clone, env, rev, path), _entry(t, clone, env, source, path)
        if not (mine and theirs):
            continue
        try:
            text = read_blob(t, clone, env, mine[1])
            old, new = line_of(text), line_of(read_blob(t, clone, env, theirs[1]))
        except ValueError:
            continue                        # left as it is: the merge decides
        if old.group(0) != new.group(0):
            edits.append((path, mine[0], text[:old.start()] + new.group(0) + text[old.end():]))
    return _write_in(t, clone, env, item_id, rev, edits) if edits else None


def _side(t, clone: str, env: dict, item_id: str, rev: str, sha: str, now) -> str:
    """`rev` as a side of the undo's merge: its stamp lines as S has them, so
    the merge never fights over a stamp (a later commit on main moves them
    on); a commit of the runner's that is never pushed, or `rev` itself when
    nothing needs changing."""
    tree = _lines_from(t, clone, env, item_id, rev, sha)
    return fb._commit(t, clone, env, tree, rev, "Factory undo: a side of the merge", now) if tree else rev


def make_undo_commit(t, item: dict, sha: str, prev, now) -> tuple:
    """D6: the undo commit R on main's tip M', fetched just now: the tree of
    `merge-tree --merge-base=S M' <prev>`, S the change on main (`sha`) and
    prev the commit before it (ship.prev, recorded when S was pushed; after a
    depth-1 fetch S^1 does not resolve, so for a change put live without a
    record it is the first parent named in S itself). It takes back exactly
    what S changed and keeps every later commit on main. Stamped as D1 does
    (sw.js: M''s cache version + 1 when R touches a served file; index.html:
    APP_VERSION = now when R touches it), as the runner's commit on M' with
    the message "Undo: <first line>".
    Returns ("ok", R, M', the "wristlog-vN" stamped or None), ("conflict",
    sentence) when main changed on top of it, ("nothing",) when main already
    holds none of the change, or ("stuck", sentence). MainUnreadable when
    main or the change cannot be fetched; RuntimeError when git fails."""
    item_id = item.get("id")
    if not _uuid(item_id):
        raise RuntimeError("the item id is not a UUID")
    clone, env, run = fp.clone_dir(t), fp._git_env(t), t.run_process
    _have(t, clone, env, [sha] + ([prev] if _sha(prev) else []))
    if _sha(prev):
        # The record must match main's history: S sits right on the prev it names.
        if _first_parent(t, clone, env, sha) != prev:
            return "stuck", UNDO_NOT_ON_PREV
    else:
        prev = _first_parent(t, clone, env, sha)
        if not prev:
            return "stuck", UNDO_NO_PARENT
        _have(t, clone, env, [prev])
    main = fetch_main(t, clone, env)
    plan = item.get("plan") if isinstance(item.get("plan"), dict) else {}
    ours, back = (_side(t, clone, env, item_id, rev, sha, now) for rev in (main, prev))
    rc, out = fb._git_raw(run, ["-C", clone, "merge-tree", "--write-tree", "--merge-base=" + sha, ours, back],
                          env, clone, ok=(0, 1))
    if rc == 1:
        return "conflict", UNDO_CONFLICT
    tree = (out.splitlines() or [""])[0].strip()
    if not SHA_RE.fullmatch(tree):
        raise RuntimeError("git merge-tree gave no tree")
    tree = _lines_from(t, clone, env, item_id, tree, main) or tree     # main's own stamp lines back
    if tree == _rev_tree(t, clone, env, main):
        return ("nothing",)
    raw = fb._git_out(run, ["-C", clone, "diff-tree", "-r", "-z", "--raw", "--no-renames", main, tree], env, clone)
    try:
        changed = [e["path"] for e in fl.parse_raw_diff(raw)]
    except ValueError as e:
        return "stuck", f"The undo could not be read ({e})."
    try:
        edits, stamped = [], None
        if fl.needs_sw_stamp(changed):
            mine, theirs = _entry(t, clone, env, tree, "sw.js"), _text_at(t, clone, env, main, "sw.js")
            if theirs is None:
                return "stuck", NO_SW_LINE_ON_MAIN
            if mine is None:
                return "stuck", NO_SW_LINE
            text = fl.stamp_sw(read_blob(t, clone, env, mine[1]), theirs)
            edits.append(("sw.js", mine[0], text))
            stamped = fl.sw_version(text)
        if "index.html" in changed:
            page = _entry(t, clone, env, tree, "index.html")
            if page is None:
                return "stuck", NO_APP_LINE
            edits.append(("index.html", page[0], fl.stamp_app_version(read_blob(t, clone, env, page[1]), now)))
        final = _write_in(t, clone, env, item_id, tree, edits) if edits else tree
    except ValueError as e:
        return "stuck", str(e)
    undo = fb._commit(t, clone, env, final, main, fl.undo_message(plan, item_id), now)
    return "ok", undo, main, stamped


def _rev_tree(t, clone: str, env: dict, rev: str) -> str:
    return fb._git_out(t.run_process, ["-C", clone, "rev-parse", "--verify", "-q", rev + "^{tree}"], env, clone)


def _undo_pushed(t, item: dict, ship: dict, undo: dict, now, how: str) -> str:
    """R is on main: wait for its publish run. undo.at is when it got there."""
    item_id = item["id"]
    record = {k: v for k, v in undo.items() if k not in ("pushing", "held_since")}
    record.update(stage="deploying", at=t._iso(now))
    saved = _ship_patch(t, item_id, {"ship": dict(ship, undo=record), "step_started_at": t._iso(now),
                                     "last_error": None})
    if not saved:
        return f"ship {item_id}: undo {how} ({record['sha'][:12]}), but its status changed meanwhile"
    return f"ship {item_id}: undo start -> deploying, {how} ({record['sha'][:12]})"


def _undo_deploying(item: dict, ship: dict, undo: dict, now, t) -> str:
    """The Deploy site run of R (the same rules as for S). Published -> the
    live check, or the end when nothing served changed. A failed or missing
    publish is recorded and ends it: an undo is never undone."""
    verdict, how = _publish(t, undo["sha"], undo.get("at"), now)
    if verdict == "published":
        if undo.get("stamped") is None:
            return _undo_end(t, item, ship, undo, now, how + " (nothing served changed)")
        return _undo_to_watching(t, item, ship, undo, now, how)
    if verdict in ("failed", "missing"):
        check = {"ok": False, "at": t._iso(now), "failures": [UNDO_NOT_REPUBLISHED]}
        return _undo_end(t, item, ship, undo, now, "its publishing run did not succeed", check=check,
                         published=False)
    if verdict == "unreadable":
        if _unread_too_long(undo.get("at"), now):
            if undo.get("stamped") is not None:
                return _undo_to_watching(t, item, ship, undo, now, "the publishing runs could not be read for "
                                                                   f"{DEPLOY_WAIT_MIN} minutes; the live check decides")
            _mail(t, item, now, UNREAD_MAIL, [UNREAD_UNDO, UNREAD_AFTER], mark="unread")
        return _hold(t, item, now, _github_note(how), "undo-deploy", how, stage="undo-deploying")
    return _hold(t, item, now, None, "undo-deploy", how, stage="undo-deploying")


def _undo_to_watching(t, item: dict, ship: dict, undo: dict, now, how: str) -> str:
    record = dict(undo, stage="watching", deployed_at=t._iso(now))
    saved = _ship_patch(t, item["id"], {"ship": dict(ship, undo=record), "step_started_at": t._iso(now),
                                        "last_error": None})
    return f"ship {item['id']}: " + (f"undo deploying -> watching, {how}" if saved
                                     else f"undo {how}, but its status changed meanwhile")


def _undo_watching(item: dict, ship: dict, undo: dict, now, t) -> str:
    """The live check after the undo, told the undo's own version. Its result
    is recorded and the undo ends; it is never acted on again. A version not
    served yet is waited out for 15 minutes, as for a ship."""
    result = t.live_check(undo.get("stamped"))
    at = t._iso(now)
    if isinstance(result, dict) and result.get("ok") is True:
        return _undo_end(t, item, ship, undo, now, "the live check passed", check={"ok": True, "at": at, "failures": []})
    said = result.get("failures") if isinstance(result, dict) and isinstance(result.get("failures"), list) else []
    failures = [" ".join(fb._note(f, t).split())[:fl.LIVE_FAILURE_LEN]
                for f in said if isinstance(f, str)][:fl.LIVE_FAILURES_CAP]
    if failures and all(f.startswith(NOT_SERVED_YET) for f in failures):
        deployed = fl._readable_time(undo.get("deployed_at"))
        if deployed is not None and now - deployed <= timedelta(minutes=SERVE_WAIT_MIN):
            return _hold(t, item, now, None, "undo-serve", "the undo's version is not served yet", stage="undo-watching")
        # Final wave N5: the undo is on main but never reached the site.
        return _undo_end(t, item, ship, undo, now, "its version was never served",
                         check={"ok": False, "at": t._iso(now), "failures": failures}, published=False)
    if not failures:
        failures = [fl.LIVE_NO_REASON if isinstance(result, dict) else UNDO_CHECK_DID_NOT_RUN]
    return _undo_end(t, item, ship, undo, now, "the live check after it failed",
                     check={"ok": False, "at": at, "failures": failures})


def _undo_day(now) -> str:
    day = now.astimezone(fl.PACIFIC)
    return f"{day:%b} {day.day}"


def _undo_end(t, item: dict, ship: dict, undo: dict, now, how: str, check=None, published: bool = True) -> str:
    """D6 end states. The owner's Undo -> dropped, "Undone on <date>." (the
    check after it is kept in ship.undo.check only); an automatic one ->
    stuck, "Put live and undone by itself on <date>: <what failed>.", and
    one email. An undo pushed whose own publish failed (`published` False)
    says nothing is undone: stuck, UNDO_UNPUBLISHED, one email, whoever asked.
    Either way the link goes, plan.undo is cleared and the kept commits are
    dropped."""
    item_id = item["id"]
    automatic = undo.get("auto") is True
    record = {k: v for k, v in undo.items() if k not in ("pushing", "held_since")}
    record["stage"] = "done"
    if check is not None:
        record["check"] = check
    day = _undo_day(now)
    if not published:
        status, note = "stuck", UNDO_UNPUBLISHED
    elif automatic:
        status, note = "stuck", AUTO_UNDONE.format(day, _plain_reason(undo.get("reason")))
    else:
        status, note = "dropped", UNDONE.format(day)
    note = fb._note(note, t)
    saved = _ship_patch(t, item_id, {"status": status, "plan": _plan_done(item), "ship": dict(ship, undo=record),
                                     "pr_url": None, "step_started_at": None, "last_error": note})
    _at_end(t, item_id)
    _drop_branch(t, item_id)
    if not saved:
        return f"ship {item_id}: undo done ({how}), but its status changed meanwhile"
    reason = " ".join(str(undo.get("reason") or CHECK_FAILED).split()).rstrip(". ") + "."
    reason = reason[0].upper() + reason[1:]
    if not published:
        lines = [UNDO_UNPUBLISHED,
                 ("It was being undone because " + _plain_reason(undo.get("reason")) + ".") if automatic
                 else "You asked for the undo in the Factory tab.",
                 "The undo is on main, but the publishing run did not put it on the site.",
                 "It is marked stuck in the Factory tab of Admin."]
        _mail(t, item, now, UNDO_MAIL_UNPUBLISHED, lines)
    elif automatic:
        if not _sha(undo.get("sha")):
            after = "Main already held none of it, so nothing was pushed."
        elif check is None:
            after = "The undo changed nothing the site serves, so the site was not checked again."
        elif check.get("ok") is True:
            after = "The live site passed its check after the undo."
        else:
            after = "After the undo: " + _plain_reason((check.get("failures") or [CHECK_FAILED])[0]) + "."
        cause = (UNDO_CAUSE_RUN if undo.get("reason") in (RUN_FAILED, RUN_MISSING) else UNDO_CAUSE_CHECK)
        _mail(t, item, now, UNDO_MAIL_AUTO, [cause, "What failed: " + reason, after,
                                             "It is marked stuck in the Factory tab of Admin."])
    return f"ship {item_id}: shipping -> {status}, " + ("undone" if published else "the undo did not publish") + f" ({how})"


# The first line of the automatic undo's email: what made it undo.
UNDO_CAUSE_RUN = "A change the factory put on main did not publish, and it was taken back off main by itself."
UNDO_CAUSE_CHECK = "A change the factory put live failed its live check, and it was taken back off the site by itself."


def _undo_failed(t, item: dict, ship: dict, undo: dict, now, note: str, detail: str, still_live: bool = True) -> str:
    """The undo could not be made: stuck, saying why, and one email (S3).
    Nothing was pushed (`still_live`: the change is still on main), or, past
    its push, the Mac lost track of it (then nothing claims either way)."""
    item_id = item["id"]
    record = dict(_unclaimed(undo), stage="failed", failed_at=t._iso(now))
    record.pop("held_since", None)
    note = fb._note(note, t)
    saved = _ship_patch(t, item_id, {"status": "stuck", "plan": _plan_done(item), "ship": dict(ship, undo=record),
                                     "pr_url": None, "step_started_at": None, "last_error": note})
    _at_end(t, item_id)
    _drop_branch(t, item_id)
    if not saved:
        return f"ship {item_id}: undo not made, and its status changed meanwhile"
    lines = [note, "The change is still on the live site; it needs a look." if still_live
             else "Whether the undo reached the site is not known; it needs a look."]
    if undo.get("auto") is True:
        lines.insert(1, "It was being undone because " + _plain_reason(undo.get("reason")) + ".")
    _mail(t, item, now, UNDO_MAIL_FAILED, lines)
    return f"ship {item_id}: shipping -> stuck, the undo could not be made ({fb._note(detail, t)[:200]})"


def _at_end(t, item_id: str) -> None:
    """An item at its end (live confirmed, undone, dropped, stuck) keeps no
    commit (ruling 7) and no mark of a wait's email (M12)."""
    fb._drop_ref(item_id, t)
    for mark in MAIL_MARKS:
        _remove(os.path.join(t.factory_dir(), f"mail-{mark}-{item_id}"))
        # A wait that is over is not emailed later (final wave N3).
        _remove(os.path.join(t.factory_dir(), f"mail-pending-{item_id}-{mark}.json"))


def _mail(t, item: dict, now, subject: str, lines: list, mark=None) -> None:
    """An email to the owner (S3) through send-agent-email.py, as the sign-in
    email goes: plain lines, the idea's own words first, each scrubbed. An
    end email is sent once because its end is written once. With `mark` (a
    wait: the live site that cannot be checked, an undo that cannot be
    pushed, GitHub that cannot be read) it goes once while the item waits:
    the file mail-<mark>-<id>, removed at the item's end. Every email is
    first kept in mail-pending-<id>-<mark or end>.json (0600), so one whose
    tick dies before the send still goes (final wave R6), and removed once
    sent; a send that fails is logged (never the command line) and tried
    again by retry_mail."""
    item_id, folder = item["id"], t.factory_dir()
    if mark:
        marker = os.path.join(folder, f"mail-{mark}-{item_id}")
        if os.path.lexists(marker):
            return
        try:
            fb.write_private(marker)
        except OSError:
            return
    idea = " ".join(str(item.get("text") or "").split())[:200].rstrip(". ")
    lines = (["The idea: " + idea + "."] if idea else []) + list(lines)
    body = "".join(fb._note(line, t) + "\n" for line in lines)      # no secret in any line
    pending = os.path.join(folder, f"mail-pending-{item_id}-{mark or 'end'}.json")
    try:
        fb.write_private(pending, json.dumps({"subject": subject, "body": body, "since": t._iso(now),
                                              "tried": t._iso(now), "tries": 1}))
    except OSError as e:
        t.log_line(f"email for {item_id} not kept for a later try: {type(e).__name__}")
    if _send_mail(t, item_id, subject, body):
        _remove(pending)


def _send_mail(t, item_id: str, subject: str, body: str) -> bool:
    """One send; True when the mailer said it went. A failure is logged by
    its kind only: never the command line, never what the mailer printed."""
    why = ""
    try:
        r = t.run_process(["python3", t._p("mailer"), subject, "-"], {"HOME": t._home(), "PATH": fl.AGENT_PATH},
                          t.factory_dir(), body, 60)
    except OSError as e:
        why = type(e).__name__
    else:
        if r.get("timed_out"):
            why = "the mailer took longer than 60 s"
        elif r.get("rc") != 0:
            why = f"the mailer ended with exit {r.get('rc')}"
    if why:
        t.log_line(f"email for {item_id} not sent: {why}")
    return not why


_PENDING_RE = re.compile(r"\Amail-pending-([0-9a-f-]{36})-[a-z-]+\.json\Z")


def retry_mail(t, now) -> str:
    """Each email not sent yet, tried again at most once an hour and
    MAIL_TRIES times in all (the first send included), given up after
    MAIL_RETRY_DAYS days. The try is stamped before the send, so a tick that
    dies in it does not try again at once. A file that cannot be read is
    deleted and said. Its line for the log ("" when nothing was due)."""
    said = []
    try:
        names = sorted(os.listdir(t.factory_dir()))
    except OSError:
        return ""
    for name in names:
        m = _PENDING_RE.match(name)
        if not m:
            continue
        item_id, path = m.group(1), os.path.join(t.factory_dir(), name)
        try:
            with open(path) as fh:
                data = json.load(fh)
            since, tried = fl._readable_time(data.get("since")), fl._readable_time(data.get("tried"))
            subject, body = data["subject"], data["body"]
            tries = data.get("tries", 1)
            if not (isinstance(subject, str) and isinstance(body, str) and fl._is_int(tries)):
                raise ValueError("not text")
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            _remove(path)
            said.append(f"email for {item_id} dropped: its waiting file could not be read")
            continue
        if tries >= MAIL_TRIES:
            _remove(path)
            said.append(f"email for {item_id} given up after {tries} tries")
            continue
        if since is None or now - since > timedelta(days=MAIL_RETRY_DAYS):
            _remove(path)
            said.append(f"email for {item_id} given up after {MAIL_RETRY_DAYS} days")
            continue
        if tried is not None and now - tried < timedelta(hours=1):
            continue
        try:
            fb.write_private(path, json.dumps(dict(data, tried=t._iso(now), tries=tries + 1)))
        except OSError:
            continue                    # not stamped: not tried, or it could be tried every tick
        if _send_mail(t, item_id, subject, body):
            _remove(path)
            said.append(f"email for {item_id} sent on a later try")
    return "; ".join(said)


def _remove(path: str) -> None:
    try:
        os.remove(path)
    except OSError:
        pass


def recover_ship(item: dict, now, t):
    """For the tick's recovery of a stale shipping item before its push
    (start or checks): when its pull request reads merged, or its claimed
    push did reach main (main's tip is its S), it goes on to deploying,
    never back to ready. A claimed push that cannot be told either way stays
    shipping (the start stage looks again before any push); one that main
    and GitHub both say never landed loses its marker and carries on from the
    start. The log line, or None: recovered by fl.recover_status."""
    item_id, url = item.get("id"), item.get("pr_url")
    if not _uuid(item_id) or fl.ship_stage(item) not in ("start", "checks"):
        return None
    ship = _ship_of(item)
    seen = _pr_view(t, url, "state,mergeCommit", t.factory_dir()) if isinstance(url, str) and PR_URL_RE.fullmatch(url) else {}
    oid = merge_commit(seen)
    if oid:
        return _merged(t, item, ship, now, oid, "its pull request reads merged", who="recover")
    if ship.get("pushing") is not True:
        return None
    landed = _landed(t, fp.clone_dir(t), fp._git_env(t), ship.get("sha"), ship.get("prev"))
    if landed:
        return _to_deploying(t, item, ship, now, "its push to main had gone through", who="recover")
    if landed is None or not seen:
        saved = _ship_patch(t, item_id, {"step_started_at": None, "last_error": t.SHIP_CARRYING_ON})
        return (f"recover {item_id}: " + ("shipping, " if saved else "status changed meanwhile, ")
                + "could not tell whether its push to main went through; carrying on")
    saved = _ship_patch(t, item_id, {"ship": _unclaimed(ship), "step_started_at": None,
                                     "last_error": t.SHIP_CARRYING_ON})
    return (f"recover {item_id}: " + ("shipping, " if saved else "status changed meanwhile, ")
            + "its push to main never happened; carrying on from the start")


def do_close(item: dict, now, t) -> str:
    """Close the pull request of a dropped item. Whatever gh answers, the
    link is cleared on this tick, so the close rule never holds the queue."""
    item_id = item.get("id")
    if not _uuid(item_id):
        return f"close {item_id!r}: not started, the item id is not a UUID"
    url = item.get("pr_url")
    if _undone(item):
        # Its pull request was merged when it went live and the undo took it
        # back off main: there is nothing to close, and it is never live again.
        _patch(t, item_id, {"status": "eq.dropped", "pr_url": "not.is.null"}, {"pr_url": None})
        _at_end(t, item_id)
        return f"close {item_id}: undone, its link cleared"
    done, said = False, "its link is not this repository's pull request"
    if isinstance(url, str) and PR_URL_RE.fullmatch(url):
        r = gh(t, ["pr", "close", url, "--repo", REPO_SLUG, "--delete-branch"], t.factory_dir())
        done, said = r["rc"] == 0, _said(r, t)
        if not done:                                   # already closed counts as done
            seen = _pr_view(t, url, "state,mergeCommit", t.factory_dir())
            oid = merge_commit(seen)
            if oid:                                    # M4: merged is live, not closed
                saved = _patch(t, item_id, {"status": "eq.dropped", "pr_url": "not.is.null"},
                               {"status": "live", "commit_sha": oid, "last_error": MERGED_WHEN_DROPPED})
                _at_end(t, item_id)
                return (f"close {item_id}: dropped -> live, its pull request {url} was already merged "
                        f"(merge commit {oid[:12]})" if saved else f"close {item_id}: merged, but its status changed meanwhile")
            done = seen.get("state") == "CLOSED"
    # Closed: a stuck sentence that said to drop it to close it is done with.
    fields = {"pr_url": None, "last_error": None} if done else {"pr_url": None, "last_error": NOT_CLOSED}
    _patch(t, item_id, {"status": "eq.dropped", "pr_url": "not.is.null"}, fields)
    _at_end(t, item_id)
    if done:
        return f"close {item_id}: pull request {url} closed"
    return f"close {item_id}: could not close {fl._shown(url)}: {said}"
