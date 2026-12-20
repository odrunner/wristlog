"""AI factory: the builder's folder and the build step.

A builder works in ~/.local/share/wrotate-factory/build/<item-id>/, a
STANDALONE repository (its own .git directory) cloned from the trusted clone,
never a linked worktree of it: a linked worktree would make the trusted
clone's .git writable from inside the builder's box.

The runner makes the folder and installs the test dependencies BEFORE any
agent touches it. Once a builder has run, everything in the folder, .git
included, is untrusted: the runner never runs a git command in it again and
never reads its .git. The builder does not commit (whether its box lets it
write the folder's .git varied between runs; nothing relies on it either
way); its work leaves the folder only as a snapshot the runner takes with the
TRUSTED clone as the repository and the folder as a plain tree of files
(snapshot_tree, design R17), behind four locks (R19): the agent's process
group is killed when its run ends (the tick's wait_process), the folder is
sealed (renamed to sealed/<item-id>, where no box may write), inspected
without following a link, and read by git under sandbox-exec. Removing the
folder is a plain rmtree.

The tick passes itself in as `t`, as it does for factory_plan.py. make_tree
also works without it: containment-check.sh makes its scratch folder with it.
Deployed beside the tick (~/.local/bin/factory_build.py).
Tests: scripts/test-factory.py"""
from __future__ import annotations

import json
import os
import pwd
import shutil
import stat
import subprocess
import tempfile

import factory_lib as fl
import factory_plan as fp

NPM_TIMEOUT_S = 600
# The builder's own result file: never part of the snapshot.
BUILD_FILE = "build.json"
BUILD_MAX_BYTES = 64 * 1024
SANDBOX_EXEC = "/usr/bin/sandbox-exec"
# What the inspection of a sealed folder accepts (R19 lock 3).
INSPECT_MAX_ENTRIES = 20000
INSPECT_MAX_BYTES = 200 * 1024 * 1024
# The largest change the runner reads into memory to check.
DIFF_MAX_BYTES = 5 * 1024 * 1024
ERROR_CAP = 600
FACTORY_NAME, FACTORY_EMAIL = "WRotate factory", "admin@bereket.work"
NEVER_TEXT = "This change touches something the factory never changes: "
TOO_LARGE = "The change is too large to check."
COULD_NOT_READ = "The builder's work could not be read"
WITHHELD = ("The change was stopped, and the reason is not shown here "
            "because it quotes text that looks like a secret.")


def build_root(t) -> str:
    return os.path.join(t.factory_dir(), "build")


def sealed_root(t) -> str:
    """Where a builder's folder is moved when its run ends: no box may write here."""
    return os.path.join(t.factory_dir(), "sealed")


def _run(argv, env, cwd, input_text, timeout_s) -> dict:
    """A process start for callers without the tick (the containment check)."""
    try:
        r = subprocess.run(argv, env=env, cwd=cwd, input=input_text, capture_output=True,
                           text=True, timeout=timeout_s)
    except subprocess.TimeoutExpired:
        return {"rc": None, "out": "", "err": "", "timed_out": True, "pid": None}
    return {"rc": r.returncode, "out": r.stdout or "", "err": r.stderr or "", "timed_out": False, "pid": None}


def _git_out(run, args, env, cwd, sub=None, box=()) -> str:
    """One git command (factory_plan's hardened GIT prefix, after `box`, the
    sandbox-exec words when it runs boxed); its output, or RuntimeError.
    `sub` names the command in the reason (default: the first argument after
    any -C)."""
    sub = sub or (args[0] if args[0] != "-C" else args[2])
    try:
        r = run(list(box) + fp.GIT + args, env, cwd, "", fp.GIT_TIMEOUT_S)
    except OSError as e:
        raise RuntimeError(f"could not start git: {type(e).__name__}: {e}") from None
    if r["timed_out"]:
        raise RuntimeError(f"git {sub} took longer than {fp.GIT_TIMEOUT_S} s")
    if r["rc"] != 0:
        first = (r["err"].strip().splitlines() or [""])[0][:200]
        raise RuntimeError(f"git {sub} failed (exit {r['rc']}): {first}")
    return r["out"].strip()


def make_tree(source_repo: str, dest: str, branch: str, env: dict, run=None) -> str:
    """Clone `source_repo` into `dest` (which must not exist) as a builder's
    folder: no remote, branch `branch` at the source's HEAD, build.json
    ignored (no committer is set up: the builder never commits). Returns the base SHA (= the
    source's HEAD). Every git call here runs before any agent has touched
    dest. On failure dest is removed (it did not exist before) and
    RuntimeError says why. `run` is the process start (the tick's
    run_process); without it, subprocess."""
    run = run or _run
    if os.path.lexists(dest):
        raise RuntimeError(f"{dest} already exists")
    try:
        _git_out(run, ["clone", "--quiet", "--no-hardlinks", "--no-tags", source_repo, dest], env,
                 os.path.dirname(dest))
        # core.symlinks false in the folder's own config too: a link was
        # checked out as a plain file, and git there must not call that a change.
        for args in (["config", "core.symlinks", "false"],
                     ["remote", "remove", "origin"],
                     ["checkout", "--quiet", "-b", branch]):
            _git_out(run, ["-C", dest] + args, env, dest)
        info = os.path.join(dest, ".git", "info")
        os.makedirs(info, exist_ok=True)
        with open(os.path.join(info, "exclude"), "a") as fh:
            fh.write("\n" + BUILD_FILE + "\n")
        base = _git_out(run, ["-C", dest, "rev-parse", "HEAD"], env, dest)
        source = _git_out(run, ["-C", source_repo, "rev-parse", "HEAD"], env, source_repo)
        if base != source:
            raise RuntimeError(f"the new folder is at {base[:12]}, not at the source's {source[:12]}")
        return base
    except (RuntimeError, OSError):
        if os.path.lexists(dest) and not os.path.islink(dest):
            _rmtree(dest)
        raise


def _sbpl(path: str) -> str:
    """A path as a string in a sandbox profile."""
    return '"' + path.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _homes(env: dict) -> list:
    """The home folders whose files a boxed snapshot may not read: the one the
    caller's environment names and this account's own."""
    homes = {os.path.realpath(pwd.getpwuid(os.getuid()).pw_dir)}
    if env.get("HOME"):
        homes.add(os.path.realpath(env["HOME"]))
    return sorted(homes)


def snapshot_profile(folder: str, trusted: str, tmp: str, homes) -> str:
    """The sandbox-exec profile of a snapshot's git calls (R19 lock 4): no
    network; nothing under a home folder is read except the folder, the
    trusted clone and the temporary folder; nothing is written except the
    trusted clone's .git and the temporary folder. The folders above those
    three stay readable as folders only (their own entry, not what is below
    them): git finds its current folder through them, and is refused without.
    Real paths only: the sandbox judges the path a call really reaches, a
    link's target included."""
    above = set()
    for p in (folder, trusted, tmp):
        while os.path.dirname(p) != p:
            p = os.path.dirname(p)
            above.add(p)
    allow_read = " ".join([f"(literal {_sbpl(p)})" for p in sorted(above)] +
                          [f"(subpath {_sbpl(p)})" for p in (folder, trusted, tmp)])
    deny_read = " ".join(f"(subpath {_sbpl(h)})" for h in homes)
    allow_write = f'(subpath {_sbpl(os.path.join(trusted, ".git"))}) (subpath {_sbpl(tmp)}) (literal "/dev/null")'
    return ("(version 1)\n(allow default)\n(deny network*)\n"
            f"(deny file-read* {deny_read})\n(allow file-read* {allow_read})\n"
            f"(deny file-write*)\n(allow file-write* {allow_write})\n")


def snapshot_tree(trusted_repo: str, folder: str, base: str, env: dict, run=None) -> str:
    """The tree of the builder's (sealed) folder as it is now, on top of
    `base`, written into the trusted clone's object store; returns the tree SHA.

    The trusted clone is the repository and the folder only a tree of files:
    `--git-dir <trusted>/.git --work-tree <folder>`, with a temporary index
    outside the folder (GIT_INDEX_FILE), so the trusted clone's own index,
    HEAD, refs and files are untouched. The folder's .git is never read.
    Configuration comes only from the trusted clone and the hardened prefix
    (no global or system file, whatever `env` says; no excludes or attributes
    file under a home): no filter or hook is defined there, so a
    .gitattributes in the folder naming one runs nothing. core.symlinks=true
    for these commands on purpose: a link is recorded as a link
    (tree_problems refuses it), never read through. Every git call runs under
    sandbox-exec (snapshot_profile), so a link that appears while git walks
    the folder still reads nothing outside it; no sandbox, no snapshot.
    build.json at the folder's root is left out by a pathspec, which no
    .gitignore in the folder can undo. A `folder` that is a link, reached
    through one, or not a folder is refused. RuntimeError on any failure; the
    temporary folder is always removed."""
    run = run or _run
    if os.path.islink(folder) or not os.path.isdir(folder) or os.path.realpath(folder) != os.path.abspath(folder):
        raise RuntimeError(f"{folder} is not a plain folder")
    tmp = os.path.realpath(tempfile.mkdtemp(prefix="factory-snapshot-"))
    try:
        senv = dict(env, GIT_INDEX_FILE=os.path.join(tmp, "index"),
                    GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_NOSYSTEM="1")
        box = [SANDBOX_EXEC, "-p", snapshot_profile(folder, os.path.realpath(trusted_repo), tmp, _homes(env))]
        pre = ["--git-dir", os.path.join(trusted_repo, ".git"), "--work-tree", folder,
               "-c", "core.symlinks=true", "-c", "core.excludesFile=/dev/null",
               "-c", "core.attributesFile=/dev/null"]
        _git_out(run, pre + ["read-tree", base], senv, tmp, sub="read-tree", box=box)
        # cwd = the folder, so "." is its root; --git-dir stops any search.
        _git_out(run, pre + ["add", "-A", "--", ".", ":(top,exclude)" + BUILD_FILE], senv, folder,
                 sub="add", box=box)
        return _git_out(run, pre + ["write-tree"], senv, tmp, sub="write-tree", box=box)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def inspect_folder(folder: str):
    """R19 lock 3: walk the sealed folder with lstat, never following a link,
    skipping the root's .git and node_modules. None when git may read it, else
    what is wrong: a FIFO, socket or device; a .git below the root; more than
    20,000 entries; more than 200 MB of plain files. Links are left for git to
    record and tree_problems to refuse."""
    entries, size, todo = 0, 0, [""]
    while todo:
        rel = todo.pop()
        try:
            with os.scandir(os.path.join(folder, rel) if rel else folder) as it:
                found = list(it)
        except OSError:
            return f"a folder it cannot open ({fl._shown(rel)})"
        for e in found:
            path = f"{rel}/{e.name}" if rel else e.name
            if not rel and e.name in (".git", "node_modules"):
                continue
            if e.name.lower() == ".git":
                return f"a .git inside the folder ({fl._shown(path)})"
            entries += 1
            if entries > INSPECT_MAX_ENTRIES:
                return f"more than {INSPECT_MAX_ENTRIES:,} files and folders"
            try:
                st = e.stat(follow_symlinks=False)
            except OSError:
                return f"a file it cannot look at ({fl._shown(path)})"
            mode = st.st_mode
            if stat.S_ISDIR(mode):
                todo.append(path)
            elif stat.S_ISREG(mode):
                size += st.st_size
                if size > INSPECT_MAX_BYTES:
                    return f"more than {INSPECT_MAX_BYTES >> 20} MB of files"
            elif not stat.S_ISLNK(mode):
                return f"a special file ({fl._shown(path)})"
    return None


def _folder(item_id, t, root=None):
    """(<root>/<item-id> by realpath, None), or (None, why not): a full UUID,
    and a direct child of the root (build/ unless named), as remove_workdir
    checks."""
    if not isinstance(item_id, str) or not t.UUID_RE.fullmatch(item_id):
        return None, "the item id is not a UUID"
    named = root or build_root(t)
    root = os.path.realpath(named)
    path = os.path.join(root, item_id)
    if not os.path.islink(path):
        real = os.path.realpath(path)
        if os.path.dirname(real) != root or os.path.basename(real) != item_id:
            return None, f"the folder resolves outside {os.path.basename(named)}/"
    return path, None


def open_worktree(item_id: str, t) -> tuple:
    """Make build/<item-id>/ from the trusted clone at its current HEAD, on the
    branch factory/<first 8 of the id>, and install the test dependencies.
    Returns (folder, base SHA). The caller refreshes the trusted clone first.
    Any failure leaves no folder behind and raises RuntimeError."""
    folder, why = _folder(item_id, t)
    if why:
        raise RuntimeError(why)
    if os.path.lexists(folder):
        raise RuntimeError("a build folder for this item already exists")
    os.makedirs(os.path.dirname(folder), exist_ok=True)
    base = make_tree(fp.clone_dir(t), folder, fl.branch_name(item_id), fp._git_env(t), run=t.run_process)
    # The lock file decides what is installed; --ignore-scripts: no package's
    # install script runs, here outside any box.
    why = None
    try:
        r = t.run_process(["npm", "ci", "--ignore-scripts"], {"HOME": t._home(), "PATH": fl.AGENT_PATH},
                          folder, "", NPM_TIMEOUT_S)
        if r["timed_out"]:
            why = f"npm ci took longer than {NPM_TIMEOUT_S} s"
        elif r["rc"] != 0:
            last = ((r["err"] or r["out"]).strip().splitlines() or [""])[-1][:200]
            why = f"npm ci failed (exit {r['rc']}): {last}"
    except OSError as e:
        why = f"could not start npm ci: {type(e).__name__}: {e}"
    if why:
        close_worktree(item_id, t)
        raise RuntimeError(why)
    return folder, base


def close_worktree(item_id: str, t) -> str:
    """Delete build/<item-id>/ and sealed/<item-id>/: "removed" (either was
    there), "none" or "refused: why" (then neither is touched). Safe to call
    twice. No git command runs (the folder is untrusted by now); a link at a
    folder's place is unlinked, never followed."""
    folders = []
    for root in (build_root(t), sealed_root(t)):
        folder, why = _folder(item_id, t, root)
        if why:
            return "refused: " + why
        folders.append(folder)
    gone = "none"
    for folder in folders:
        if _remove(folder):
            gone = "removed"
    return gone


def _remove(path: str) -> bool:
    if os.path.islink(path) or (os.path.lexists(path) and not os.path.isdir(path)):
        os.unlink(path)
        return True
    if not os.path.isdir(path):
        return False
    _rmtree(path)
    return True


def seal_folder(item_id: str, t) -> str:
    """R19 lock 2: move build/<item-id> to sealed/<item-id> and return the new
    path. A box's write allowance names the old path, and the sandbox judges a
    write by the path a file has now, so nothing the builder left running can
    change the folder any more. A leftover sealed/<item-id> is removed first.
    RuntimeError or OSError when it cannot be done."""
    src, why = _folder(item_id, t, build_root(t))
    if why:
        raise RuntimeError(why)
    if os.path.islink(src) or not os.path.isdir(src):
        raise RuntimeError("the build folder is gone or is not a folder")
    root = sealed_root(t)
    if os.path.islink(root):
        raise RuntimeError("the sealed folder is a link")
    os.makedirs(root, exist_ok=True)
    dst, why = _folder(item_id, t, root)
    if why:
        raise RuntimeError(why)
    _remove(dst)
    os.rename(src, dst)
    return dst


def tidy_build(t) -> str:
    """Remove what does not belong in build/ and sealed/: every direct child
    that is not a UUID-named real folder. A link is unlinked, never followed.
    "" when done, else why not."""
    for root in (build_root(t), sealed_root(t)):
        if os.path.islink(root):
            return f"the {os.path.basename(root)} folder is a link"
        if not os.path.isdir(root):
            continue
        for name in os.listdir(root):
            path = os.path.join(root, name)
            if os.path.islink(path) or not os.path.isdir(path):
                os.unlink(path)
            elif not t.UUID_RE.fullmatch(name):
                _rmtree(path)
    return ""


def _rmtree(path: str) -> None:
    """rmtree (never follows a link inside) that also gets through a folder
    the builder made read-only or unreadable: the folder and its parent are
    opened up to the owner, and what failed is removed again (once: a second
    failure on the same path is raised)."""
    tried = set()

    def again(_func, p, exc):
        if p in tried:
            raise exc[1]
        tried.add(p)
        for d in (os.path.dirname(p), p):
            if os.path.isdir(d) and not os.path.islink(d):
                os.chmod(d, stat.S_IRWXU)
        if os.path.isdir(p) and not os.path.islink(p):
            shutil.rmtree(p, onerror=again)
        elif os.path.lexists(p):
            os.unlink(p)
    shutil.rmtree(path, onerror=again)


# ── the build step ────────────────────────────────────────────────────────────
def read_build(path):
    """(build, None) for a usable build.json, else (None, a plain sentence).
    Read as read_plan reads plan.json: no link followed, a plain file, 64 KB."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return None, "The builder wrote no build.json."
    except OSError:
        return None, "build.json could not be opened as a plain file."
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            return None, "build.json is not a plain file."
        raw = b""
        while len(raw) <= BUILD_MAX_BYTES:
            chunk = os.read(fd, BUILD_MAX_BYTES + 1 - len(raw))
            if not chunk:
                break
            raw += chunk
    finally:
        os.close(fd)
    if len(raw) > BUILD_MAX_BYTES:
        return None, "build.json is larger than 64 KB."
    try:
        obj = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError):
        return None, "build.json is not valid JSON."
    problems = fl.validate_build(obj)
    if problems:
        return None, "build.json was not usable: " + problems[0]
    return obj, None


def _run_problem(result: dict) -> str:
    if result.get("text") == "timed out":
        return "The builder did not finish in time."
    said = " ".join(str(result.get("text") or "").split())[:200]
    return "The builder run failed: " + (said or "it gave no reason.")


def _note(text: str, t) -> str:
    """A reason as it may be stored and logged: one line, no control
    characters, no known secret, at most 600 characters, and never text that
    looks like a secret (a file name can carry one)."""
    text = fl.clean_text(t._scrub(" ".join(str(text).split())))
    return WITHHELD if fl.secret_hits(text, known_values=t._SECRETS) else text[:ERROR_CAP]


def _ref(item_id: str) -> str:
    return "refs/factory/" + item_id


def _drop_ref(item_id: str, t) -> None:
    """Delete refs/factory/<item-id> in the trusted clone (absent is fine)."""
    clone = fp.clone_dir(t)
    if not os.path.isdir(os.path.join(clone, ".git")) or not t.UUID_RE.fullmatch(item_id):
        return
    try:
        _git_out(t.run_process, ["-C", clone, "update-ref", "-d", _ref(item_id)], fp._git_env(t), clone)
    except RuntimeError:
        pass                    # the next round of the item deletes it again


def forget_build(item_id: str, t) -> str:
    """What a stopped build leaves: its folders and its commit ref. For do_recover."""
    gone = close_worktree(item_id, t)
    _drop_ref(item_id, t)
    return gone


def do_build(item: dict, now, t) -> str:
    """Build one approved item. Returns the tick's log line ("" when run_step
    logged it, or when the same "not started" reason was logged less than an
    hour ago)."""
    item_id = item.get("id")
    if not isinstance(item_id, str) or not t.UUID_RE.fullmatch(item_id):
        return f"build {item_id!r}: not started, the item id is not a UUID"
    why, reason = t._preflight("builder")[3:]         # before the clone is touched
    if why:
        return t.once_an_hour("build-" + reason, f"build {item_id}: not started, {why}")
    why = fp.refresh_clone(t)
    if why:
        return t.once_an_hour("build-clone", f"build {item_id}: not started, could not refresh the clone: {t._scrub(why)}")
    found = [rel for rel in fp.CLONE_SETTINGS if os.path.lexists(os.path.join(fp.clone_dir(t), rel))]
    if found:
        return t.once_an_hour("build-clone-settings", f"build {item_id}: not started, the clone holds "
                                                      f"{', '.join(found)}, which the builder would load")
    why = tidy_build(t)
    if why:
        return t.once_an_hour("build-folder", f"build {item_id}: not started, {why}")
    gone = close_worktree(item_id, t)                 # a crashed round's folder
    if gone.startswith("refused"):
        return f"build {item_id}: not started, build folder {gone}"
    try:
        folder, base = open_worktree(item_id, t)
    except (RuntimeError, OSError) as e:
        return t.once_an_hour("build-open", f"build {item_id}: not started, could not make the build folder: "
                                            f"{t._scrub(str(e))}")
    try:
        return _build(item, now, t, folder, base)
    finally:
        close_worktree(item_id, t)


def _build(item: dict, now, t, folder: str, base: str) -> str:
    item_id = item["id"]
    res = t.run_step(item, "builder", "queued", "building", folder,
                     prompt_vars={"__OUT__": os.path.join(folder, BUILD_FILE), "__WORKDIR__": folder,
                                  "__LAST_ERROR__": str(item.get("last_error") or "")})
    if not res.get("claimed"):
        return f"build {item_id}: not started, {res['why']}" if res.get("why") else ""
    if res.get("started") is False or res.get("limit_hit") or res.get("auth_refused"):
        return ""                                     # put back and logged by run_step
    verdict = _judge(item, now, t, base, res)
    if verdict[0] == "ok":
        _, sha, lane = verdict
        fields = {"status": "reviewing", "step_started_at": None, "pr_url": None, "commit_sha": sha,
                  "branch": fl.branch_name(item_id), "lane": lane, "last_error": None, "review": None}
        said = f"building -> reviewing ({lane}), commit {sha[:12]}"
    else:
        kind, problem = verdict
        note = _note(problem, t)
        if kind == "stuck":                           # nothing a second round could fix
            status, attempts = "stuck", item.get("attempts") or 0
        else:
            status, attempts = fl.after_failed_round(item.get("attempts"))
        fields = {"status": status, "attempts": attempts, "step_started_at": None, "last_error": note}
        said = f"building -> {status}, attempt {attempts}: {note[:120]}"
    fields["updated_at"] = t._iso(t._now())
    saved = t.rest("PATCH", "factory_items", {"id": f"eq.{item_id}", "status": "eq.building"},
                   fields, prefer="return=representation")
    if verdict[0] != "ok" or not saved:
        _drop_ref(item_id, t)
    if not saved:
        return f"build {item_id}: result not saved, its status changed meanwhile"
    return f"build {item_id}: {said}"


def _judge(item: dict, now, t, base: str, res: dict) -> tuple:
    """("ok", commit sha, lane), ("failed", why) for a round that counts, or
    ("stuck", why) for a change no second round may fix. Runs nothing from
    the folder and no git command with the folder as its repository."""
    item_id = item["id"]
    if not res.get("ok"):
        return "failed", _run_problem(res)
    try:
        folder = seal_folder(item_id, t)              # R19 lock 2; lock 1 was the run's end
    except (RuntimeError, OSError) as e:
        return "failed", f"{COULD_NOT_READ} ({e})."
    what = inspect_folder(folder)                     # lock 3
    if what:
        return "failed", f"The builder left something the factory will not read: {what}."
    build, problem = read_build(os.path.join(folder, BUILD_FILE))
    if problem:
        return "failed", problem
    if not build["done"]:
        left = "; ".join(s for s in build["left_out"] if s.strip())
        return "failed", "The builder did not finish: " + build["summary"] + (f" Left out: {left}" if left else "")
    clone, env, run = fp.clone_dir(t), fp._git_env(t), t.run_process
    try:
        tree = snapshot_tree(clone, folder, base, env, run=run)       # lock 4
    except RuntimeError as e:
        return "failed", f"{COULD_NOT_READ} ({e})."
    if tree == _git_out(run, ["-C", clone, "rev-parse", base + "^{tree}"], env, clone):
        return "failed", "The builder changed nothing."
    plan = item.get("plan") if isinstance(item.get("plan"), dict) else {}
    sha = _commit(t, clone, env, tree, base, fl.commit_message(plan, item_id), now)
    _git_out(run, ["-C", clone, "update-ref", _ref(item_id), sha], env, clone)

    raw = _git_out(run, ["-C", clone, "diff-tree", "-r", "-z", "--raw", "--no-renames", base, sha], env, clone)
    try:
        entries = fl.parse_raw_diff(raw)
    except ValueError as e:
        return "stuck", f"The change could not be read ({e})."
    paths = [e["path"] for e in entries]
    problems = fl.tree_problems(entries)
    if problems:
        return "stuck", " ".join(problems)
    lane, reasons = fl.lane_for_diff(paths, item.get("lane"), plan.get("files_expected"))
    if lane == "never":
        return "stuck", NEVER_TEXT + " ".join(reasons)
    if _new_bytes(run, clone, env, sha, entries) > DIFF_MAX_BYTES:
        return "stuck", TOO_LARGE                     # before reading a diff that large
    text = _git_out(run, ["-C", clone, "diff", "--text", "--no-ext-diff", "--no-textconv", "--no-renames",
                          base, sha], env, clone)
    if len(text.encode("utf-8")) > DIFF_MAX_BYTES:
        return "stuck", TOO_LARGE
    hits = fl.secret_hits(text, known_values=t._SECRETS)
    if hits:                                          # the names only, never the text
        return "stuck", f"The change contains what looks like a secret ({', '.join(hits)}); nothing was pushed."
    problems = fl.tests_proven(fl.bash_calls(res.get("out") or ""), build["tests_run"], paths)
    if problems:
        return "failed", " ".join(problems)
    return "ok", sha, lane


def _commit(t, clone: str, env: dict, tree: str, base: str, message: str, now) -> str:
    """The runner's own commit of the snapshot on the base: its message, its
    author and committer, the tick's time."""
    when = f"@{int(now.timestamp())} +0000"
    cenv = dict(env, GIT_AUTHOR_NAME=FACTORY_NAME, GIT_AUTHOR_EMAIL=FACTORY_EMAIL, GIT_AUTHOR_DATE=when,
                GIT_COMMITTER_NAME=FACTORY_NAME, GIT_COMMITTER_EMAIL=FACTORY_EMAIL, GIT_COMMITTER_DATE=when)
    return _git_out(t.run_process, ["-C", clone, "commit-tree", tree, "-p", base, "-m", message], cenv, clone)


def _new_bytes(run, clone: str, env: dict, sha: str, entries: list) -> int:
    """The size of the files the change adds or changes, from the commit's own tree."""
    changed = {e["path"] for e in entries if e["status"] != "D"}
    total = 0
    listing = _git_out(run, ["-C", clone, "ls-tree", "-r", "-l", "-z", "--full-tree", sha], env, clone)
    for record in listing.split("\0"):
        meta, _, path = record.partition("\t")
        size = meta.split()[-1] if meta.split() else ""
        if path in changed and size.isdigit():
            total += int(size)
    return total
