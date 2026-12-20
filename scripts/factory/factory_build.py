"""AI factory: the builder's folder and the build step.

A builder works in ~/.local/share/wrotate-factory/build/<item-id>.<12 random
hex>/, a STANDALONE repository (its own .git directory) cloned from the
trusted clone, never a linked worktree of it: a linked worktree would make
the trusted clone's .git writable from inside the builder's box. Every round
gets a folder path never used before (R20): a process an earlier round left
running keeps a box that may write its own round's path, and nothing the
runner does without a box ever happens at that path again. One build runs at
a time, so every child of build/ and sealed/ is removed when a build starts.

The runner makes the folder and installs the test dependencies BEFORE any
agent touches it. Once a builder has run, everything in the folder, .git
included, is untrusted: the runner never runs a git command in it again and
never reads its .git. The builder does not commit (whether its box lets it
write the folder's .git varied between runs; nothing relies on it either
way); its work leaves the folder only as a snapshot the runner takes with the
TRUSTED clone as the repository and the folder as a plain tree of files
(snapshot_tree, design R17), behind four locks (R19): the agent's process
group is killed when its run ends (the tick's wait_process), the folder is
sealed (renamed to sealed/<same name>, where no box may write), inspected
without following a link, and read by git under sandbox-exec. Lock 1 became
the tick's sweep (R24), best effort. Removing a folder moves it under sealed/
first, so nothing still running can write into it while it is removed.

A failure of the Mac Mini rather than of the builder (the folder cannot be
made, npm ci fails or hangs, git times out or the disk is full while the
work is read, sandbox-exec is missing) puts the item back uncounted and makes
the factory wait 15 minutes, with a note in the Admin tab (R23).

The tick passes itself in as `t`, as it does for factory_plan.py. make_tree
also works without it: containment-check.sh makes its scratch folder with it.
Deployed beside the tick (~/.local/bin/factory_build.py).
Tests: scripts/test-factory.py"""
from __future__ import annotations

import ctypes
import json
import os
import re
import secrets
import shutil
import signal
import stat
import subprocess
import tempfile
from datetime import timedelta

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
MIRROR_TEXT = ("It changes tests/mirror-drift.test.js by more than adding names to its VERBATIM list, "
               "which the factory may never do.")
TOO_LARGE = "The change is too large to check."
WITHHELD = ("The change was stopped, and the reason is not shown here "
            "because it quotes text that looks like a secret.")
NOT_READ = "The builder's work could not be read."
NOT_SEALED = "The builder's folder could not be closed off when its run ended."
REPLACED = "The builder's folder was replaced when its run ended; nothing in it was read."
MISSING = "The builder's folder was missing when its run ended."
# R23: a failure of the machine makes the factory wait this long; the note
# shown in the Admin tab starts with MACHINE_NOTE.
MACHINE_WAIT_MIN = 15
MACHINE_NOTE = "Waiting 15 minutes: "
SET_UP = "the Mac Mini could not set up a builder's folder"
READ_WORK = "the Mac Mini could not read the builder's work"
# A failure of the machine is not counted as a round, but the same item may
# not have more than this many of them in a Pacific day (then it is stuck).
MACHINE_LIMIT = 6
MACHINE_STUCK = "The Mac could not set up this build six times today; it needs a look."
MACHINE_COUNTS = "machine-failures.json"
# Fix round 3 (R25): the count itself could not be written (a full disk).
MACHINE_UNRECORDED = "The Mac could not record a failed set-up; it needs a look."
CHMOD = "/bin/chmod"
# Fix round 2 of Task 2.4, item 2: no build starts with less than this free
# on the volume of the factory folder (a build installs node_modules).
MIN_FREE_BYTES = 5 * 1024 ** 3
LOW_DISK = "The Mac is low on disk space; building waits."
LOW_DISK_MARKER = "low-disk.marker"
# A round's folder name: <item-id>.<12 hex>.
SUFFIX_RE = re.compile(r"[0-9a-f]{12}")


class MachineError(RuntimeError):
    """A failure of the Mac Mini, not of the builder: never counted as a round."""


class TamperError(RuntimeError):
    """The builder's folder was swapped for something else while it was sealed."""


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


def _git_out(run, args, env, cwd, sub=None, box=(), git=None, ok=(0,)) -> str:
    """One git command (factory_plan's hardened GIT prefix, after `box`, the
    sandbox-exec words when it runs boxed, with `git` as the binary when
    given); its output, or RuntimeError. MachineError when the machine is to
    blame: git did not start or ran out of time, the disk is full, or
    sandbox-exec itself refused. `sub` names the command in the reason
    (default: the first argument after any -C); `ok` lists the exit codes
    that are not a failure."""
    return _git_raw(run, args, env, cwd, sub=sub, box=box, git=git, ok=ok)[1].strip()


def _git_raw(run, args, env, cwd, sub=None, box=(), git=None, ok=(0,), input_text="") -> tuple:
    """_git_out, with `input_text` on git's standard input, returning (exit
    code, output exactly as read): for a reader that must keep every byte of
    a file (a trailing newline too) or needs the exit code."""
    sub = sub or (args[0] if args[0] != "-C" else args[2])
    argv = list(box) + [git or fp.GIT[0]] + fp.GIT[1:] + args
    try:
        r = run(argv, env, cwd, input_text, fp.GIT_TIMEOUT_S)
    except OSError as e:
        raise MachineError(f"could not start git: {type(e).__name__}: {e}") from None
    if r["timed_out"]:
        raise MachineError(f"git {sub} took longer than {fp.GIT_TIMEOUT_S} s")
    if r["rc"] not in ok:
        err = r["err"].strip()
        first = (err.splitlines() or [""])[0][:200]
        why = f"git {sub} failed (exit {r['rc']}): {first}"
        if "No space left on device" in err or (box and err.startswith("sandbox-exec:")):
            raise MachineError(why)
        raise RuntimeError(why)
    return r["rc"], r["out"]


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


def git_binary(env: dict, run=None) -> tuple:
    """(git's exec path, the real git binary), asked of git itself outside any
    box: /usr/bin/git on this Mac is xcrun's stand-in, which a box that lets
    in nothing but git cannot run. MachineError when it cannot be found."""
    exec_path = os.path.realpath(_git_out(run or _run, ["--exec-path"], env, "/", sub="--exec-path"))
    binary = os.path.realpath(os.path.join(exec_path, "git"))
    if not (os.path.isabs(exec_path) and os.path.isfile(binary) and os.access(binary, os.X_OK)):
        raise MachineError(f"git's own binary was not found under {exec_path}")
    return exec_path, binary


def snapshot_profile(folder: str, trusted: str, tmp: str, git: str, exec_path: str) -> str:
    """The sandbox-exec profile of a snapshot's git calls (R19 lock 4, R21):
    everything is refused unless named. Allowed: what every process needs
    (Apple's system.sb), running and reading git's own binary and files,
    reading the folder, the trusted clone and the temporary folder, seeing
    (not reading) the folders above those three (git finds its current
    folder through them and is refused without), and writing only the
    trusted clone's object store and the temporary folder. No network. Real
    paths only: the sandbox judges the path a call really reaches, a link's
    target included."""
    above = set()
    for p in (folder, trusted, tmp):
        while os.path.dirname(p) != p:
            p = os.path.dirname(p)
            above.add(p)
    share = os.path.join(os.path.dirname(os.path.dirname(git)), "share", "git-core")
    git_files = f"(literal {_sbpl(git)}) (subpath {_sbpl(exec_path)}) (subpath {_sbpl(share)})"
    places = " ".join(f"(subpath {_sbpl(p)})" for p in (folder, trusted, tmp))
    seen = " ".join(f"(literal {_sbpl(p)})" for p in sorted(above))
    writes = (f'(subpath {_sbpl(os.path.join(trusted, ".git", "objects"))}) (subpath {_sbpl(tmp)}) '
              '(literal "/dev/null")')
    return ('(version 1)\n(deny default)\n(import "system.sb")\n'
            f"(allow process-exec (literal {_sbpl(git)}))\n(allow file-read* {git_files})\n"
            f"(allow file-read* {places})\n(allow file-read-metadata {seen})\n"
            f"(allow file-write* {writes})\n(deny network*)\n")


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
    build.json and node_modules at the folder's root are left out by a
    pathspec, which no .gitignore in the folder can undo (node_modules is
    what the inspection does not walk). A `folder` that is a link, reached
    through one, or not a folder is refused. RuntimeError on any failure
    (MachineError when the machine is to blame); the temporary folder is
    always removed."""
    run = run or _run
    if os.path.islink(folder) or not os.path.isdir(folder) or os.path.realpath(folder) != os.path.abspath(folder):
        raise RuntimeError(f"{folder} is not a plain folder")
    if not os.access(SANDBOX_EXEC, os.X_OK):
        raise MachineError(f"{SANDBOX_EXEC} is missing")
    try:
        tmp = os.path.realpath(tempfile.mkdtemp(prefix="factory-snapshot-"))
    except OSError as e:
        raise MachineError(f"no temporary folder: {type(e).__name__}: {e}") from None
    try:
        exec_path, git = git_binary(env, run)
        senv = dict(env, GIT_INDEX_FILE=os.path.join(tmp, "index"),
                    GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_NOSYSTEM="1")
        box = [SANDBOX_EXEC, "-p", snapshot_profile(folder, os.path.realpath(trusted_repo), tmp, git, exec_path)]
        pre = ["--git-dir", os.path.join(trusted_repo, ".git"), "--work-tree", folder,
               "-c", "core.symlinks=true", "-c", "core.excludesFile=/dev/null",
               "-c", "core.attributesFile=/dev/null"]
        _git_out(run, pre + ["read-tree", base], senv, tmp, sub="read-tree", box=box, git=git)
        # cwd = the folder, so "." is its root; --git-dir stops any search.
        # git refuses an exclude pathspec that names an ignored path, and does
        # not read an ignored one anyway: only what is not ignored is excluded.
        ignored = _git_out(run, pre + ["check-ignore", "--no-index", "--", BUILD_FILE, "node_modules"], senv,
                           folder, sub="check-ignore", box=box, git=git, ok=(0, 1)).splitlines()
        keep_out = [":(top,exclude)" + p for p in (BUILD_FILE, "node_modules") if p not in ignored]
        _git_out(run, pre + ["add", "-A", "--", "."] + keep_out, senv, folder, sub="add", box=box, git=git)
        return _git_out(run, pre + ["write-tree"], senv, tmp, sub="write-tree", box=box, git=git)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def inspect_folder(folder: str):
    """R19 lock 3: walk the sealed folder with lstat, never following a link,
    skipping the root's .git and node_modules. None when git may read it, else
    what is wrong: a FIFO, socket or device; a .git below the root; more than
    20,000 entries; more than 200 MB of plain files. Links are left for git to
    record and tree_problems to refuse."""
    if os.path.islink(folder) or not os.path.isdir(folder):
        return "a folder that is not a plain folder"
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


def _suffix() -> str:
    return secrets.token_hex(6)


def _round_id(name, t):
    """The item id of a round's folder name <item-id>.<12 hex>, else None."""
    if not isinstance(name, str):
        return None
    item_id, dot, suffix = name.partition(".")
    if dot and t.UUID_RE.fullmatch(item_id) and SUFFIX_RE.fullmatch(suffix):
        return item_id
    return None


def _folder(name, t, root):
    """(<root>/<name>, None), or (None, why not): `name` must be a round's
    folder name, and the path a direct child of the root by realpath unless
    it is a link."""
    if _round_id(name, t) is None:
        return None, "the folder name is not <item-id>.<12 hex>"
    real_root = os.path.realpath(root)
    path = os.path.join(real_root, name)
    if not os.path.islink(path):
        real = os.path.realpath(path)
        if os.path.dirname(real) != real_root or os.path.basename(real) != name:
            return None, f"the folder resolves outside {os.path.basename(root)}/"
    return path, None


def open_worktree(item_id: str, t, name=None) -> tuple:
    """Make build/<name>/ (a new <item-id>.<12 random hex> unless named) from
    the trusted clone at its current HEAD, on the branch factory/<first 8 of
    the id>, and install the test dependencies. Returns (folder, base SHA).
    The caller refreshes the trusted clone first. Any failure leaves no
    folder behind and raises RuntimeError."""
    if not isinstance(item_id, str) or not t.UUID_RE.fullmatch(item_id):
        raise RuntimeError("the item id is not a UUID")
    name = f"{item_id}.{_suffix()}" if name is None else name
    if _round_id(name, t) != item_id:
        raise RuntimeError("the folder name is not <item-id>.<12 hex> for this item")
    root = build_root(t)
    if os.path.islink(root):
        raise RuntimeError("the build folder is a link")
    os.makedirs(root, exist_ok=True)
    folder, why = _folder(name, t, root)
    if why:
        raise RuntimeError(why)
    if os.path.lexists(folder):
        raise RuntimeError("a build folder of that name already exists")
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
        _discard(folder, t)
        raise RuntimeError(why)
    return folder, base


def _children(t, keep):
    """(path, None) for every child of build/ and sealed/ for which keep(name)
    is true, or (None, why) once when a root is a link (then nothing)."""
    found = []
    for root in (build_root(t), sealed_root(t)):
        if os.path.islink(root):
            return None, f"the {os.path.basename(root)} folder is a link"
        if os.path.isdir(root):
            found += [os.path.join(root, n) for n in sorted(os.listdir(root)) if keep(n)]
    return found, None


def close_worktree(item_id: str, t) -> str:
    """Delete every folder of the item's rounds, build/<item-id>.* and
    sealed/<item-id>.*: "removed" (one was there), "none", "refused: why"
    (then nothing is touched) or "removed, left under sealed/: ..." (R25:
    what could not be removed blocks nothing). Safe to call twice. No git
    command runs (the folders are untrusted); a link is unlinked, never
    followed. A bare <item-id> is no round's name (R20); the next build
    start's clear_build removes whatever else is there."""
    if not isinstance(item_id, str) or not t.UUID_RE.fullmatch(item_id):
        return "refused: the item id is not a UUID"
    found, why = _children(t, lambda n: n.startswith(item_id + "."))
    if why:
        return "refused: " + why
    left = _discard_all(found, t)
    if left:
        return "removed, left under sealed/: " + "; ".join(left)
    return "removed" if found else "none"


def clear_build(t) -> tuple:
    """R20: remove EVERY child of build/ and sealed/ (one build runs at a
    time, so nothing there is in use). A link is unlinked, never followed.
    (why not, []) when a root is a link (nothing is touched); else ("", what
    could not be removed). R25: a leftover never blocks a build start, a close
    or a recovery. It was moved under sealed/ first when it could be (no box
    may write there), its path is never used again (every round has a new
    one), and the caller logs it once a day."""
    found, why = _children(t, lambda n: True)
    if why:
        return why, []
    return "", _discard_all(found, t)


def _discard_all(paths: list, t) -> list:
    """_discard each path; "name (error)" for each that could not be removed."""
    left = []
    for path in paths:
        try:
            _discard(path, t)
        except OSError as e:
            left.append(f"{os.path.basename(path)} ({type(e).__name__}: {e.strerror or e})")
    return left


def _discard(path: str, t) -> None:
    """Remove one child of build/ or sealed/. A folder in build/ is first
    moved under sealed/, where no box may write, so a process still writing
    into it cannot keep the removal from finishing. What was moved is looked
    at again after the move (a process may have swapped the path for a link
    or a pipe meanwhile): only a real folder is walked, anything else is
    unlinked. Something that vanished meanwhile counts as removed. OSError
    when it cannot be done."""
    try:
        st = os.lstat(path)
        if not stat.S_ISDIR(st.st_mode):
            _remove_path(path, os.unlink)
            return
        if os.path.realpath(os.path.dirname(path)) != os.path.realpath(sealed_root(t)):
            os.makedirs(sealed_root(t), exist_ok=True)
            gone = os.path.join(os.path.realpath(sealed_root(t)), ".gone-" + _suffix())
            _move(path, gone)
            path = gone
    except FileNotFoundError:
        return                             # a leftover process took it away: removed
    _rmtree(path)                          # lstat's again: never opens what is not a folder


def seal_folder(name: str, t) -> str:
    """R19 lock 2: move build/<name> to sealed/<name> and return the new
    path. A box's write allowance names the old path, and the sandbox judges a
    write by the path a file has now, so nothing the builder left running can
    change the folder any more. `name` is a round's folder name. A leftover
    sealed/<name> is removed first. After the rename the sealed path must be a real folder
    (the check before the rename can be raced; nothing can write sealed/):
    anything else is unlinked, never followed, and TamperError is raised.
    RuntimeError when the folder is not there to seal; OSError when it cannot
    be moved (the builder's doing: its folder is its own)."""
    src, why = _folder(name, t, build_root(t))
    if why:
        raise RuntimeError(why)
    if os.path.islink(src) or not os.path.isdir(src):
        raise RuntimeError("the build folder is gone or is not a folder")
    root = sealed_root(t)
    if os.path.islink(root):
        raise RuntimeError("the sealed folder is a link")
    os.makedirs(root, exist_ok=True)
    dst, why = _folder(name, t, root)
    if why:
        raise RuntimeError(why)
    _discard(dst, t)
    _move(src, dst)                        # a builder may have made it read-only
    if not stat.S_ISDIR(os.lstat(dst).st_mode):
        _discard(dst, t)
        raise TamperError("the build folder was replaced while it was sealed")
    return dst


_ACL_TYPE_EXTENDED = 0x100                  # <sys/acl.h>
_libc = None


def _acl_libc():
    global _libc
    if _libc is None:
        lib = ctypes.CDLL(None, use_errno=True)
        lib.acl_init.argtypes, lib.acl_init.restype = [ctypes.c_int], ctypes.c_void_p
        lib.acl_set_link_np.argtypes = [ctypes.c_char_p, ctypes.c_int, ctypes.c_void_p]
        lib.acl_set_link_np.restype = ctypes.c_int
        lib.acl_free.argtypes, lib.acl_free.restype = [ctypes.c_void_p], ctypes.c_int
        _libc = lib
    return _libc


def _clear_acl(name: str) -> None:
    """Remove every ACL entry of `name` itself (R25): a builder may set
    `deny delete` or `deny delete_child` (or deny listing) on its own files
    and folders, which binds the owner too and which neither chmod nor
    chflags clears. `name` is a full path, or a name in the current folder
    (see _at). Never follows a link and never opens the entry:
    - a link: /bin/chmod -h -N, an argv list (no shell); it opens the link
      itself, never its target; a bare name is given as ./<name>, so it can
      never be read as an option;
    - anything else: libc's acl_set_link_np with an empty list, a call that
      opens nothing. /bin/chmod -h -N is not used there because it opens
      the entry: measured on this Mac, it never returns on a pipe, and fails
      on a file or folder whose ACL denies reading or listing it.
    Errors are left to the retry."""
    try:
        if stat.S_ISLNK(os.lstat(name).st_mode):
            subprocess.run([CHMOD, "-h", "-N", name if name.startswith("/") else "./" + name],
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           env={}, timeout=30, check=False)
            return
        lib = _acl_libc()
        empty = lib.acl_init(1)
        if empty:
            try:
                lib.acl_set_link_np(os.fsencode(name), _ACL_TYPE_EXTENDED, empty)
            finally:
                lib.acl_free(empty)
    except (OSError, ValueError, AttributeError, subprocess.SubprocessError):
        pass


def _at(fd, fn):
    """fn() with the process's current folder moved to the open folder `fd`
    (None: left as it is), put back after. chflags and the ACL calls take no
    dir_fd, so this is how they reach an entry by its bare name, however far
    below the path limit (1,024 bytes) it is (fix round 2 of Task 2.4, item
    1). The tick is single-threaded: nothing else runs while the current
    folder is moved. If the current folder cannot be opened to come back to,
    the tick goes on from "/" (it uses full paths everywhere)."""
    if fd is None:
        return fn()
    try:
        back = os.open(".", os.O_RDONLY | os.O_DIRECTORY)
    except OSError:
        back = None
    try:
        os.fchdir(fd)
        return fn()
    finally:
        if back is None:
            os.chdir("/")
        else:
            os.fchdir(back)
            os.close(back)


def _unlock(name: str, fd=None) -> None:
    """Clear the lock flags and the ACL of `name` itself (in the open folder
    `fd`, or a full path), never following a link."""
    def clear():
        try:
            os.chflags(name, 0, follow_symlinks=False)
        except OSError:
            pass
        _clear_acl(name)
    try:
        _at(fd, clear)
    except OSError:
        pass


def _retry(do, *targets) -> None:
    """do(); when refused, unlock every (fd, name) in `targets` and try once
    more. Something already gone counts as done."""
    try:
        do()
    except FileNotFoundError:
        return
    except PermissionError:
        for fd, name in targets:
            _unlock(name, fd)
        try:
            do()
        except FileNotFoundError:
            return


def _move(src: str, dst: str) -> None:
    """Rename a folder of the builder's, opened up first (moving a folder
    needs write permission on it, and an ACL may deny its delete).
    FileNotFoundError when it vanished meanwhile."""
    try:
        _open_up(src)
    except FileNotFoundError:
        raise
    except OSError:
        pass                                # the rename says whether it matters
    try:
        os.rename(src, dst)
    except PermissionError:
        _unlock(src)
        os.rename(src, dst)


def _remove_path(full: str, remove) -> None:
    _retry(lambda: remove(full), (None, full), (None, os.path.dirname(full)))


def _open_up(name: str, dir_fd=None) -> None:
    """Give the owner read, write and search permission on a folder (a
    builder can chmod its own folders shut) and clear the lock flags it can
    set (chflags uchg), never following a link. lchmod, not open + fchmod: a
    folder with mode 000 cannot be opened. `name` is a full path, or a name
    in the open folder dir_fd. Errors other than the chmod's are left to
    what follows."""
    try:
        _at(dir_fd, lambda: os.chflags(name, 0, follow_symlinks=False))
    except OSError:
        pass
    os.chmod(name, stat.S_IRWXU, dir_fd=dir_fd, follow_symlinks=False)


# A folder is only ever opened like this: no link followed, never a pipe.
_DIR_OPEN = os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY | os.O_NONBLOCK


def _remove_at(fd: int, name: str, remove) -> None:
    """remove(name, dir_fd=fd); once more after clearing the lock flags and
    ACLs of the entry and of its folder, both reached through `fd`. Already
    gone counts as removed."""
    _retry(lambda: remove(name, dir_fd=fd), (fd, name), (fd, "."))


def _open_dir(name: str, dir_fd) -> int:
    """Open a folder with _DIR_OPEN (after opening it up); once more after
    clearing its ACL, which can deny listing it whatever its mode."""
    try:
        _open_up(name, dir_fd=dir_fd)
    except OSError:
        pass                                # the open says whether it matters
    try:
        return os.open(name, _DIR_OPEN, dir_fd=dir_fd)
    except PermissionError:
        _unlock(name, dir_fd)
        _open_up(name, dir_fd=dir_fd)
        return os.open(name, _DIR_OPEN, dir_fd=dir_fd)


def _rmtree(path: str) -> None:
    """Remove `path` without ever opening a file or following a link: a link,
    pipe, socket, device or file is unlinked; a folder is emptied bottom-up
    and removed. Folders are opened with _DIR_OPEN only after an lstat says
    they are folders, one at a time (any depth, any path length, a few open
    files), each listed once, and opened up to the owner first (a builder may
    have made one read-only or shut). Every call below the top is made
    relative to the open folder, so no full path is ever needed. Meant for
    places no box may write (sealed/, or a folder no agent has touched):
    nothing changes under it while it runs. Lock flags and ACLs are cleared
    on an entry that refuses (R25: per entry, only when refused; a spawn of
    /bin/chmod for each of the tens of thousands of files of node_modules
    would take minutes). An entry that still cannot be removed is passed
    over and everything else is removed; then OSError (the first such
    error), and only that entry and the folders holding it remain."""
    if not stat.S_ISDIR(os.lstat(path).st_mode):
        _remove_path(path, os.unlink)
        return
    fd = _open_dir(path, None)
    names, pending, failed = [], [], []      # the folders below path, what is left in each level, errors

    def empty_files() -> list:
        """Unlink every entry of the open folder that is not a folder; its folders' names."""
        folders = []
        with os.scandir(fd) as it:
            entries = list(it)
        for e in entries:
            if e.is_dir(follow_symlinks=False):
                folders.append(e.name)
                continue
            try:
                _remove_at(fd, e.name, os.unlink)
            except OSError as err:
                failed.append(err)
        return folders

    try:
        pending.append(empty_files())
        while pending:
            if pending[-1]:
                child = pending[-1].pop()
                try:
                    child_fd = _open_dir(child, fd)
                except OSError as err:
                    failed.append(err)
                    continue
                os.close(fd)
                fd = child_fd
                names.append(child)
                pending.append(empty_files())
                continue
            pending.pop()
            if not names:
                break
            parent = os.open("..", _DIR_OPEN, dir_fd=fd)
            os.close(fd)
            fd = parent
            child = names.pop()
            try:
                _remove_at(fd, child, os.rmdir)
            except OSError as err:
                failed.append(err)
    finally:
        os.close(fd)
    try:
        _remove_path(path, os.rmdir)
    except OSError:
        if failed:
            raise failed[0] from None
        raise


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


def _run_problem(result: dict) -> tuple:
    """("failed", a plain sentence for the owner, the run's own words for the
    log only): the agent's result text is model output, never stored."""
    if result.get("text") == "timed out":
        return "failed", "The builder did not finish in time."
    return "failed", "The builder run failed.", " ".join(str(result.get("text") or "").split())[:200]


def _note(text: str, t) -> str:
    """A reason as it may be stored and logged: one line, no control
    characters, no known secret, at most 600 characters, and never text that
    looks like a secret (a file name can carry one)."""
    text = fl.clean_text(t._scrub(" ".join(str(text).split())))
    return WITHHELD if fl.secret_hits(text, known_values=t._SECRETS) else text[:ERROR_CAP]


def _ref(item_id: str) -> str:
    """The built commit C (the runner's snapshot on its base)."""
    return "refs/factory/" + item_id


def _ship_ref(item_id: str) -> str:
    """The ship commit S (C's change on main's tip, stamped), Phase 3 D1."""
    return "refs/factory-ship/" + item_id


def _drop_ref(item_id: str, t) -> None:
    """Delete refs/factory/<item-id> and refs/factory-ship/<item-id> in the
    trusted clone (absent is fine)."""
    clone = fp.clone_dir(t)
    if not os.path.isdir(os.path.join(clone, ".git")) or not t.UUID_RE.fullmatch(item_id):
        return
    for ref in (_ref(item_id), _ship_ref(item_id)):
        try:
            _git_out(t.run_process, ["-C", clone, "update-ref", "-d", ref], fp._git_env(t), clone)
        except RuntimeError:
            pass                # the next round of the item deletes it again


def _stop_leftovers(t) -> int:
    """SIGKILL every process of this account whose current folder is under
    build/ or sealed/ (a builder whose tick was killed mid-build keeps
    running). Never this process or its parent. How many were found."""
    spare = {0, 1, os.getpid(), os.getppid()}
    pids = (t._pids_in(build_root(t)) | t._pids_in(sealed_root(t))) - spare
    for pid in pids:
        try:
            os.kill(pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass
    return len(pids)


def forget_build(item_id: str, t) -> str:
    """What a stopped build leaves: any process still working in a build
    folder, every child of build/ and sealed/ (R20) and the round's commit
    ref. For do_recover: "removed", "removed, left under sealed/: ..." (R25:
    recovery goes on) or why not."""
    _stop_leftovers(t)
    why, left = clear_build(t)
    _drop_ref(item_id, t)
    if why:
        return why
    return ("removed, left under sealed/: " + "; ".join(left))[:600] if left else "removed"


def added_text(diff: str) -> str:
    """R22: the lines a `git diff -U0` adds, without their leading "+"; the
    file headers (between "diff --git" and the first "@@") are skipped, so a
    "+++ b/path" header is never read as a line while an added line that
    starts with "++" is."""
    out, in_hunk = [], False
    for line in diff.split("\n"):
        if line.startswith("diff --git "):
            in_hunk = False
        elif line.startswith("@@"):
            in_hunk = True
        elif in_hunk and line.startswith("+"):
            out.append(line[1:])
    return "\n".join(out)


def _free_bytes(path: str) -> int:
    """Free bytes on the volume holding `path` (its nearest folder that exists)."""
    while not os.path.isdir(path) and os.path.dirname(path) != path:
        path = os.path.dirname(path)
    return shutil.disk_usage(path).free


class BuildWaits(str):
    """do_build's line when no build can start for a reason that holds every
    build, not the item (low disk, a builder that cannot start): the tick
    gives the rest of its turn to the next rule (planning)."""


def _note_gone(t, marker: str) -> None:
    """Clear the low-disk note (only if it is still that note) and its marker."""
    t.rest("PATCH", "factory_state", {"id": "eq.1", "note": "eq." + LOW_DISK}, {"note": None})
    try:
        os.unlink(marker)
    except OSError:
        pass


def clear_low_disk(t) -> None:
    """Called by every tick: once the disk has room again, the low-disk note
    goes, whether or not a build is waiting to start. Nothing is read while
    no low-disk note was set (no marker)."""
    marker = os.path.join(t.factory_dir(), LOW_DISK_MARKER)
    if not os.path.lexists(marker):
        return
    try:
        free = _free_bytes(t.factory_dir())
    except OSError:
        return
    if free >= MIN_FREE_BYTES:
        _note_gone(t, marker)


def _low_disk(t, item_id: str):
    """Item 2: the "not started" line (or "") when the disk is too full to
    start a build, else None. Nothing is opened, claimed or counted; the
    Admin tab's note says why building waits, and the first tick that finds
    room clears it (clear_low_disk; only if it is still this note)."""
    marker = os.path.join(t.factory_dir(), LOW_DISK_MARKER)
    try:
        free = _free_bytes(t.factory_dir())
    except OSError:
        return None                                   # cannot tell: the build's own errors will say
    if free >= MIN_FREE_BYTES:
        if os.path.lexists(marker):
            _note_gone(t, marker)
        return None
    if not os.path.lexists(marker):
        t._set_state({"note": LOW_DISK})
        try:
            os.makedirs(t.factory_dir(), exist_ok=True)
            write_private(marker)
        except OSError:
            pass                                      # a full disk: the note is set again next time
    return t.once_an_hour("build-disk", f"build {item_id}: not started, {LOW_DISK} "
                                        f"({free / 1024 ** 3:.1f} GB free, {MIN_FREE_BYTES >> 30} GB needed)")


def write_private(path: str, text: str = "") -> None:
    """A file of the runner's (a marker, a count, a waiting email), readable
    and writable by its owner only (0600, final wave R7). OSError as open."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        os.fchmod(fh.fileno(), 0o600)        # one made before keeps its old mode otherwise
        fh.write(text)


def _machine_count(t, item_id: str, kind: str = "build") -> int:
    """How many machine failures this item has had today (Pacific), this one
    included. Kept in a small file of the runner's (MACHINE_COUNTS, in the
    factory folder, where no box may write); a file that cannot be read
    starts the count again. None when it cannot be written (a full disk):
    the caller then sets the item stuck at once (R25). `kind` keeps GitHub's
    refusals ("github") in a count of their own, apart from the build's."""
    path = os.path.join(t.factory_dir(), MACHINE_COUNTS)
    day = t._now().astimezone(fl.PACIFIC).date().isoformat()
    try:
        with open(path) as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        data = {}
    counts = data.get("counts") if isinstance(data, dict) and data.get("day") == day else None
    counts = {k: v for k, v in counts.items() if fl._is_int(v)} if isinstance(counts, dict) else {}
    key = item_id if kind == "build" else f"{kind}:{item_id}"
    counts[key] = counts.get(key, 0) + 1
    try:
        write_private(path + ".tmp", json.dumps({"day": day, "counts": counts}))
        os.replace(path + ".tmp", path)
    except OSError:
        return None
    return counts[key]


def _machine(t, item_id: str, claimed: bool, plain: str, detail: str) -> str:
    """R23: a failure of the machine. The item goes back uncounted (it was
    never claimed, or is put back), building waits MACHINE_WAIT_MIN minutes
    with a plain note in the Admin tab, and the detail goes to the log once
    an hour. The MACHINE_LIMIT-th of one item in a Pacific day sets it stuck
    instead (fix round 2, C: a full disk a leftover process keeps filling
    would otherwise repeat for ever), and so does a count that cannot be
    written (R25)."""
    until = t._now() + timedelta(minutes=MACHINE_WAIT_MIN)
    t._set_state({"backoff_until": t._iso(until), "note": MACHINE_NOTE + plain + " (factory.log has the details)."})
    why = f"{plain}: {_note(detail, t)}; waiting until {t._iso(until)}"
    count = _machine_count(t, item_id)
    if count is None or count >= MACHINE_LIMIT:
        status = "building" if claimed else "queued"
        stuck = t.rest("PATCH", "factory_items", {"id": f"eq.{item_id}", "status": f"eq.{status}"},
                       {"status": "stuck", "step_started_at": None,
                        "last_error": MACHINE_UNRECORDED if count is None else MACHINE_STUCK,
                        "updated_at": t._iso(t._now())}, prefer="return=representation")
        said = "the count could not be written" if count is None else f"the {MACHINE_LIMIT}th machine failure today"
        return (f"build {item_id}: {why}; {said}, "
                + (f"{status} -> stuck" if stuck else "not set stuck, its status changed meanwhile"))
    line = (t._put_back(item_id, "builder", "queued", "building", why) if claimed
            else f"build {item_id}: not started, {why}")
    return t.once_an_hour("build-machine-" + item_id, line)


def do_build(item: dict, now, t) -> str:
    """Build one approved item. Returns the tick's log line ("" when run_step
    logged it, or when the same "not started" reason was logged less than an
    hour ago)."""
    item_id = item.get("id")
    if not isinstance(item_id, str) or not t.UUID_RE.fullmatch(item_id):
        return f"build {item_id!r}: not started, the item id is not a UUID"
    name = f"{item_id}.{_suffix()}"
    try:                                              # before the clone is touched
        why, reason = t._preflight("builder", os.path.join(build_root(t), name))[3:]
    except ValueError as e:
        why, reason = str(e), "folder"
    if why:
        return BuildWaits(t.once_an_hour("build-" + reason, f"build {item_id}: not started, {why}"))
    low = _low_disk(t, item_id)
    if low is not None:
        return BuildWaits(low)
    why = fp.refresh_clone(t)
    if why:
        return t.once_an_hour("build-clone", f"build {item_id}: not started, could not refresh the clone: {t._scrub(why)}")
    found = [rel for rel in fp.CLONE_SETTINGS if os.path.lexists(os.path.join(fp.clone_dir(t), rel))]
    if found:
        return t.once_an_hour("build-clone-settings", f"build {item_id}: not started, the clone holds "
                                                      f"{', '.join(found)}, which the builder would load")
    why, left = clear_build(t)                        # R20: nothing of an earlier round stays
    if why:
        return t.once_an_hour("build-folder", f"build {item_id}: not started, {why}")
    if left:                                          # R25: logged, never a reason to wait
        said = t.once_a_day("build-leftover", "build folders that could not be removed, left under sealed/ "
                                              "(never used again): " + "; ".join(left)[:600])
        if said:
            t.log_line(said)
    try:
        folder, base = open_worktree(item_id, t, name)
    except (RuntimeError, OSError) as e:
        return _machine(t, item_id, False, SET_UP, str(e))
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
    try:
        verdict = _judge(item, now, t, folder, base, res)
    except (RuntimeError, OSError) as e:              # the trusted clone or the disk, not the builder
        _drop_ref(item_id, t)
        return _machine(t, item_id, True, READ_WORK, f"{type(e).__name__}: {e}")
    detail = ""
    if verdict[0] == "ok":
        _, sha, lane = verdict
        fields = {"status": "reviewing", "step_started_at": None, "pr_url": None, "commit_sha": sha,
                  "branch": fl.branch_name(item_id), "lane": lane, "last_error": None, "review": None}
        said = f"building -> reviewing ({lane}), commit {sha[:12]}"
    else:
        kind, problem = verdict[:2]
        detail = verdict[2] if len(verdict) > 2 else ""
        note = _note(problem, t)
        if kind == "stuck":                           # nothing a second round could fix
            status, attempts = "stuck", item.get("attempts") or 0
        else:
            status, attempts = fl.after_failed_round(item.get("attempts"))
        fields = {"status": status, "attempts": attempts, "step_started_at": None, "last_error": note}
        said = f"building -> {status}, attempt {attempts}: {note[:120]}"
        if detail:                                    # git's or npm's own words: the log only
            said += f" ({_note(detail, t)[:300]})"
    fields["updated_at"] = t._iso(t._now())
    saved = t.rest("PATCH", "factory_items", {"id": f"eq.{item_id}", "status": "eq.building"},
                   fields, prefer="return=representation")
    if verdict[0] != "ok" or not saved:
        _drop_ref(item_id, t)
    if not saved:
        return f"build {item_id}: result not saved, its status changed meanwhile"
    return f"build {item_id}: {said}"


def _judge(item: dict, now, t, folder: str, base: str, res: dict) -> tuple:
    """("ok", commit sha, lane), ("failed", why[, detail]) for a round that
    counts, or ("stuck", why) for a change no second round may fix: `why` is
    a plain sentence for the owner, `detail` (git's own words) goes to the
    log only. Raises RuntimeError or OSError for a failure of the machine
    (MachineError: the snapshot ran out of time or disk, or had no sandbox;
    anything failing on the trusted clone after the snapshot). Runs nothing
    from the folder and no git command with the folder as its repository."""
    item_id = item["id"]
    if not res.get("ok"):
        return _run_problem(res)
    try:
        folder = seal_folder(os.path.basename(folder), t)  # R19 lock 2; lock 1 was the sweep
    except TamperError as e:
        return "failed", REPLACED, str(e)
    except RuntimeError as e:
        return "failed", MISSING, str(e)
    except OSError as e:                              # it could not be moved: the builder's folder, its doing
        return "failed", NOT_SEALED, f"{type(e).__name__}: {e}"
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
    except MachineError:
        raise
    except RuntimeError as e:                         # git refused something the builder left
        return "failed", NOT_READ, str(e)
    if tree == _git_out(run, ["-C", clone, "rev-parse", base + "^{tree}"], env, clone):
        return "failed", "The builder changed nothing."
    plan = item.get("plan") if isinstance(item.get("plan"), dict) else {}
    sha = _commit(t, clone, env, tree, base, fl.commit_message(plan, item_id), now)
    _drop_ref(item_id, t)                             # a ship commit of an earlier round goes with it
    _git_out(run, ["-C", clone, "update-ref", _ref(item_id), sha], env, clone)

    verdict = check_change(t, item, base, sha)
    if verdict[0] != "ok":
        return verdict
    paths = verdict[2]
    problems = fl.tests_proven(fl.bash_calls(res.get("out") or ""), build["tests_run"], paths)
    if problems:
        return "failed", " ".join(problems)
    return "ok", sha, verdict[1]


def check_change(t, item: dict, base: str, sha: str) -> tuple:
    """The gates on the runner's commit `sha` (parent `base`) in the trusted
    clone, run after the build and again before anything is pushed (design,
    security model 7): ("ok", lane, every changed path, deleted ones too), or
    ("stuck", a plain sentence) for a change no round may fix: a file name or
    type the factory refuses, a path it may never change (the mirror check
    may gain names in its list, nothing else), a change too large
    to check, or what looks like a secret in what it adds (R22). RuntimeError
    (MachineError) when git fails. Reads only the trusted clone, by SHA."""
    clone, env, run = fp.clone_dir(t), fp._git_env(t), t.run_process
    plan = item.get("plan") if isinstance(item.get("plan"), dict) else {}
    raw = _git_out(run, ["-C", clone, "diff-tree", "-r", "-z", "--raw", "--no-renames", base, sha], env, clone)
    try:
        entries = fl.parse_raw_diff(raw)
    except ValueError as e:
        return "stuck", f"The change could not be read ({e})."
    paths = [e["path"] for e in entries]
    problems = fl.tree_problems(entries)
    if problems:
        return "stuck", " ".join(problems)
    if _new_bytes(run, clone, env, sha, entries) > DIFF_MAX_BYTES:
        return "stuck", TOO_LARGE                     # before reading a diff that large
    # The mirror check may gain names in its VERBATIM list and nothing else.
    if fl.MIRROR_LIST in paths:
        entry = next(e for e in entries if e["path"] == fl.MIRROR_LIST)
        if entry["status"] != "M" or entry["old_mode"] != entry["new_mode"] or not fl.mirror_list_only_adds(
                *(_git_out(run, ["-C", clone, "cat-file", "blob", f"{rev}:{fl.MIRROR_LIST}"], env, clone)
                  for rev in (base, sha))):
            return "stuck", NEVER_TEXT + MIRROR_TEXT
    laned = [p for p in paths if p != fl.MIRROR_LIST] if fl.MIRROR_LIST in paths else paths
    lane, reasons = fl.lane_for_diff(laned, item.get("lane"), plan.get("files_expected"))
    if lane == "never":
        return "stuck", NEVER_TEXT + " ".join(reasons)
    # R22: only what the change adds (new and binary files whole, as text),
    # and the names of the files it touches.
    text = _git_out(run, ["-C", clone, "diff", "-U0", "--text", "--no-ext-diff", "--no-textconv",
                          "--no-renames", "--no-color", base, sha], env, clone)
    if len(text.encode("utf-8")) > DIFF_MAX_BYTES:
        return "stuck", TOO_LARGE
    hits = fl.secret_hits("\n".join(paths) + "\n" + added_text(text), known_values=t._SECRETS)
    if hits:                                          # the names only, never the text
        return "stuck", f"The change contains what looks like a secret ({', '.join(hits)}); nothing was pushed."
    return "ok", lane, paths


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
