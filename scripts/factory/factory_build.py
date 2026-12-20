"""AI factory: the builder's folder.

A builder works in ~/.local/share/wrotate-factory/build/<item-id>/, a
STANDALONE repository (its own .git directory) cloned from the trusted clone,
never a linked worktree of it: a linked worktree would make the trusted
clone's .git writable from inside the builder's box.

The runner makes the folder and installs the test dependencies BEFORE any
agent touches it. Once a builder has run, everything in the folder, .git
included, is untrusted: the runner never runs a git command in it again and
never reads its .git. The builder does not commit (the box refuses every
write in the folder's .git); its work leaves the folder only as a snapshot
the runner takes with the TRUSTED clone as the repository and the folder as
a plain tree of files (snapshot_tree, design R17). Removing the folder is a
plain rmtree.

The tick passes itself in as `t`, as it does for factory_plan.py. make_tree
also works without it: containment-check.sh makes its scratch folder with it.
Deployed beside the tick (~/.local/bin/factory_build.py).
Tests: scripts/test-factory.py"""
from __future__ import annotations

import os
import shutil
import stat
import subprocess
import tempfile

import factory_lib as fl
import factory_plan as fp

NPM_TIMEOUT_S = 600
# The builder's own result file: never part of the snapshot.
BUILD_FILE = "build.json"


def build_root(t) -> str:
    return os.path.join(t.factory_dir(), "build")


def _run(argv, env, cwd, input_text, timeout_s) -> dict:
    """A process start for callers without the tick (the containment check)."""
    try:
        r = subprocess.run(argv, env=env, cwd=cwd, input=input_text, capture_output=True,
                           text=True, timeout=timeout_s)
    except subprocess.TimeoutExpired:
        return {"rc": None, "out": "", "err": "", "timed_out": True, "pid": None}
    return {"rc": r.returncode, "out": r.stdout or "", "err": r.stderr or "", "timed_out": False, "pid": None}


def _git_out(run, args, env, cwd, sub=None) -> str:
    """One git command (factory_plan's hardened GIT prefix); its output, or
    RuntimeError. `sub` names the command in the reason (default: the first
    argument after any -C)."""
    sub = sub or (args[0] if args[0] != "-C" else args[2])
    try:
        r = run(fp.GIT + args, env, cwd, "", fp.GIT_TIMEOUT_S)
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


def snapshot_tree(trusted_repo: str, folder: str, base: str, env: dict, run=None) -> str:
    """The tree of the builder's folder as it is now, on top of `base`,
    written into the trusted clone's object store; returns the tree SHA.

    The trusted clone is the repository and the folder only a tree of files:
    `--git-dir <trusted>/.git --work-tree <folder>`, with a temporary index
    outside the folder (GIT_INDEX_FILE), so the trusted clone's own index,
    HEAD, refs and files are untouched. The folder's .git is never read.
    Configuration comes only from the trusted clone and the hardened prefix:
    no filter or hook is defined there, so a .gitattributes in the folder
    naming one runs nothing. core.symlinks=true for these commands on purpose:
    a link is recorded as a link (tree_problems refuses it), never read
    through. build.json at the folder's root is left out. RuntimeError on
    any failure; the temporary folder is always removed."""
    run = run or _run
    tmp = tempfile.mkdtemp(prefix="factory-snapshot-")
    try:
        excludes = os.path.join(tmp, "exclude")
        with open(excludes, "w") as fh:
            fh.write("/" + BUILD_FILE + "\n")
        senv = dict(env, GIT_INDEX_FILE=os.path.join(tmp, "index"))
        pre = ["--git-dir", os.path.join(trusted_repo, ".git"), "--work-tree", folder,
               "-c", "core.symlinks=true", "-c", "core.excludesFile=" + excludes]
        _git_out(run, pre + ["read-tree", base], senv, tmp, sub="read-tree")
        # cwd = the folder, so "." is its root; --git-dir stops any search.
        _git_out(run, pre + ["add", "-A", "."], senv, folder, sub="add")
        return _git_out(run, pre + ["write-tree"], senv, tmp, sub="write-tree")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def _folder(item_id, t):
    """(build/<item-id> by realpath, None), or (None, why not): a full UUID,
    and a direct child of the build folder, as remove_workdir checks."""
    if not isinstance(item_id, str) or not t.UUID_RE.fullmatch(item_id):
        return None, "the item id is not a UUID"
    root = os.path.realpath(build_root(t))
    path = os.path.join(root, item_id)
    if not os.path.islink(path):
        real = os.path.realpath(path)
        if os.path.dirname(real) != root or os.path.basename(real) != item_id:
            return None, "the build folder resolves outside build/"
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
    """Delete build/<item-id>/: "removed", "none" or "refused: why". Safe to
    call twice. No git command runs (the folder is untrusted by now); a link
    at the folder's place is unlinked, never followed."""
    folder, why = _folder(item_id, t)
    if why:
        return "refused: " + why
    if os.path.islink(folder) or (os.path.lexists(folder) and not os.path.isdir(folder)):
        os.unlink(folder)
        return "removed"
    if not os.path.isdir(folder):
        return "none"
    _rmtree(folder)
    return "removed"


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
