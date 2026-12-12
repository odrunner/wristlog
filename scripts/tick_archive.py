#!/usr/bin/env python3
"""
tick_archive.py — 30-day retention for timegrapher_tick_logs, with nothing thrown away.

The table is the timegrapher's debug log: a row every few seconds of every
measurement, plus one `session_summary` row per session. It was nearly half the
database (217 MB on 2026-12-12) and was never pruned.

What this does, weekly (LaunchAgent com.wrotate.tick-archive):
  1. ARCHIVE every row older than 30 days that is not on disk yet, summaries
     included, to ~/.local/share/wrotate-logs/tick-archive/YYYY-MM.ndjson.gz
     (one JSON object per line: id, session_id, created_at, messages).
  2. VERIFY: read the archive back and check that every row it is about to
     delete is on disk, by id.
  3. DELETE from the database only the verified debug rows. `session_summary`
     rows are never deleted: every admin count in SQL reads them, all-time.

Readers that need the debug rows from before the 30 days (the Sunday review's
whole-era figures, a rollout-check cache rebuild) call rows_since(): the archive
for everything up to the watermark, the database for everything after it.

Paging is by id (keyset), 500 rows a page with a pause, never OFFSET: a bulk
read took production down on 2026-08-13, and the cost of a page is its bytes.

  python3 scripts/tick_archive.py            archive, verify, delete
  python3 scripts/tick_archive.py --no-delete   archive and verify only
  python3 scripts/tick_archive.py --status   what is on disk, nothing else

Deployed copy: ~/.local/bin/tick_archive.py (launchd cannot read ~/Documents).
After editing, copy it. It runs on the service-role key in
~/.config/wrotate/supabase.env (the table is readable only by an internal
account); without the key the run stops before reading anything.
"""

import glob
import gzip
import json
import os
import subprocess
import sys
import time
import traceback
from datetime import datetime, timedelta, timezone

BASE_URL = "https://api.wrotate.com"

KEEP_DAYS = 30
PAGE = 500            # rows per read (about 0.6 MB)
PAUSE_S = 0.25        # between pages
DELETE_CHUNK = 2000   # ids per delete statement
SUMMARY_PREFIX = '{"type":"session_summary"'

ARCHIVE_DIR = os.path.expanduser("~/.local/share/wrotate-logs/tick-archive")
STATE_FILE = os.path.join(ARCHIVE_DIR, "retention-state.json")
LOG_FILE = os.path.expanduser("~/.local/share/wrotate-logs/tick-archive.log")


# ── pure helpers (tested in scripts/test-python-helpers.py) ─────────────────

def cutoff_iso(now, keep_days=KEEP_DAYS):
    """Rows created before this instant are past retention. UTC, to the second."""
    return (now - timedelta(days=keep_days)).strftime("%Y-%m-%dT%H:%M:%S")


def is_summary(messages):
    """The one row per session that the admin counts read. Never deleted."""
    return (messages or "").startswith(SUMMARY_PREFIX)


def month_of(row):
    return (row.get("created_at") or "")[:7] or "unknown"


def deletable_ids(rows):
    """Ids of the rows that may leave the database once they are on disk."""
    return [r["id"] for r in rows if not is_summary(r.get("messages"))]


def missing_from_archive(ids, on_disk):
    """Ids about to be deleted that the archive does not hold. Must be empty."""
    return [i for i in ids if i not in on_disk]


def chunks(items, size):
    return [items[i:i + size] for i in range(0, len(items), size)]


def merge_rows(archived, live, since_iso, through_id):
    """Archive rows up to the watermark + database rows after it, oldest first.

    The database still holds the summaries the archive also holds, so each side
    is cut at the watermark: no row is counted twice.
    """
    out = [r for r in archived
           if (r.get("created_at") or "") >= since_iso and int(r["id"]) <= through_id]
    out += [r for r in live if int(r["id"]) > through_id]
    out.sort(key=lambda r: (r.get("created_at") or "", int(r["id"])))
    return out


# ── disk ────────────────────────────────────────────────────────────────────

def load_state():
    """The watermark: every row with id <= through_id that was past retention is
    on disk. With no state file yet (first run after the June 2026 one-off
    archive) the watermark is the highest id already in the files."""
    try:
        with open(STATE_FILE) as fh:
            st = json.load(fh)
    except (FileNotFoundError, ValueError):
        st = {}
    if not st.get("through_id"):
        top = max((int(r["id"]) for r in iter_archive()), default=0)
        if top:
            st["through_id"] = top
    return st


def save_state(state):
    tmp = STATE_FILE + ".tmp"
    with open(tmp, "w") as fh:
        json.dump(state, fh)
    os.replace(tmp, STATE_FILE)


def archive_files(since_month=""):
    return [p for p in sorted(glob.glob(os.path.join(ARCHIVE_DIR, "*.ndjson.gz")))
            if os.path.basename(p)[:7] >= since_month]


def iter_archive(since_month=""):
    """Every archived row from `since_month` (YYYY-MM) on. A damaged file raises."""
    for path in archive_files(since_month):
        with gzip.open(path, "rt", encoding="utf-8") as fh:
            for line in fh:
                if line.strip():
                    yield json.loads(line)


def append_rows(rows):
    """Append rows to their month's file. Returns {month: count}."""
    by_month = {}
    for r in rows:
        by_month.setdefault(month_of(r), []).append(r)
    for month, mrows in sorted(by_month.items()):
        with gzip.open(os.path.join(ARCHIVE_DIR, f"{month}.ndjson.gz"), "at", encoding="utf-8") as fh:
            for r in mrows:
                fh.write(json.dumps(r, ensure_ascii=False) + "\n")
    return {m: len(v) for m, v in by_month.items()}


# ── network ─────────────────────────────────────────────────────────────────

def curl(url, headers, method="GET"):
    args = ["curl", "-s", "--max-time", "120", "-X", method]
    for h in headers:
        args += ["-H", h]
    out = subprocess.run(args + [url], capture_output=True, text=True)
    if out.returncode != 0:
        raise RuntimeError(f"curl failed ({out.returncode}): {out.stderr.strip()[:200]}")
    return json.loads(out.stdout) if out.stdout.strip() else []


def fetch_after(after_id, extra, headers, select="id,session_id,created_at,messages"):
    """All rows with id > after_id (and `extra`), by id, in small pages."""
    rows = []
    while True:
        page = curl(f"{BASE_URL}/rest/v1/timegrapher_tick_logs?id=gt.{after_id}{extra}"
                    f"&order=id.asc&limit={PAGE}&select={select}", headers)
        if not isinstance(page, list):
            raise RuntimeError(f"unexpected reply after id {after_id}: {str(page)[:300]}")
        rows += page
        if len(page) < PAGE:
            return rows
        after_id = page[-1]["id"]
        time.sleep(PAUSE_S)


def service_creds():
    path = os.path.expanduser("~/.config/wrotate/supabase.env")
    if not os.path.exists(path):
        return None
    vals = {}
    with open(path) as fh:
        for line in fh:
            line = line.strip()
            if "=" in line and not line.startswith("#"):
                k, v = line.split("=", 1)
                vals[k.replace("export ", "").strip()] = v.strip().strip('"').strip("'")
    return vals.get("SUPABASE_SERVICE_ROLE_KEY") or vals.get("SERVICE_ROLE_KEY")


def delete_ids(ids, key):
    """Delete these ids, debug rows only (the filter is repeated server-side).
    Returns how many rows the database says it removed."""
    hdrs = [f"apikey: {key}", f"Authorization: Bearer {key}", "Prefer: return=representation"]
    gone = 0
    for part in chunks(sorted(ids), DELETE_CHUNK):
        # A contiguous id range keeps the URL short; the row filter keeps summaries.
        res = curl(f"{BASE_URL}/rest/v1/timegrapher_tick_logs?id=gte.{part[0]}&id=lte.{part[-1]}"
                   f"&messages=not.like.%7B%22type%22%3A%22session_summary%22*&select=id",
                   hdrs, method="DELETE")
        if not isinstance(res, list):
            raise RuntimeError(f"delete failed for ids {part[0]}..{part[-1]}: {str(res)[:300]}")
        gone += len(res)
        time.sleep(PAUSE_S)
    return gone


# ── readers ─────────────────────────────────────────────────────────────────

def rows_since(since_iso, fetch_live):
    """Every tick-log row created at or after `since_iso`, oldest first.

    fetch_live(filter) must return database rows (with `id`) for a PostgREST
    filter string such as "created_at=gte.2026-08-02T00:00:00" or "id=gt.123".
    With no retention state yet this is exactly the old whole-table read.
    """
    through = int(load_state().get("through_id") or 0)
    if not through:
        return fetch_live(f"created_at=gte.{since_iso}")
    archived = list(iter_archive(since_iso[:7]))
    live = fetch_live(f"id=gt.{through}&created_at=gte.{since_iso}")
    return merge_rows(archived, live, since_iso, through)


# ── the job ─────────────────────────────────────────────────────────────────

def status():
    st = load_state()
    files = archive_files()
    size = sum(os.path.getsize(p) for p in files)
    print(f"[tick-archive] {len(files)} files, {size / 1e6:.1f} MB on disk, "
          f"watermark id {st.get('through_id')}, last run {st.get('last_run')}")


def run(delete=True, now=None):
    os.makedirs(ARCHIVE_DIR, exist_ok=True)
    now = now or datetime.now(timezone.utc)
    cutoff = cutoff_iso(now)
    st = load_state()
    through = int(st.get("through_id") or 0)
    # The table is readable only by an internal account, so the whole job runs
    # on the service-role key. Without it an anonymous read comes back empty,
    # which must never be mistaken for "nothing to archive".
    key = service_creds()
    if not key:
        raise RuntimeError("no service-role key in ~/.config/wrotate/supabase.env: nothing read, nothing deleted")
    hdrs = [f"apikey: {key}", f"Authorization: Bearer {key}"]
    print(f"[tick-archive] cutoff {cutoff}Z (keep {KEEP_DAYS} days), watermark id {through}")

    # 1. archive what is past the cutoff and not on disk yet
    new = fetch_after(through, f"&created_at=lt.{cutoff}", hdrs)
    if new:
        for month, n in sorted(append_rows(new).items()):
            print(f"[tick-archive]   {month}: +{n} rows")
        through = max(int(r["id"]) for r in new)
        st.update({"through_id": through, "archived_rows": int(st.get("archived_rows") or 0) + len(new)})
        save_state(st)
    print(f"[tick-archive] archived {len(new)} new rows; watermark id {through}")

    # 2. what the database still holds below the watermark that may be deleted
    #    (ids only: a few bytes a row)
    cand = [r["id"] for r in fetch_after(
        0, f"&id=lte.{through}&messages=not.like.%7B%22type%22%3A%22session_summary%22*", hdrs, select="id")]
    if not cand:
        print("[tick-archive] nothing to delete.")
    else:
        # 3. verify against the files themselves, not against what was just written
        on_disk = {int(r["id"]) for r in iter_archive()}
        missing = missing_from_archive([int(i) for i in cand], on_disk)
        if missing:
            raise RuntimeError(f"{len(missing)} rows to delete are not in the archive "
                               f"(first id {missing[0]}): nothing was deleted")
        print(f"[tick-archive] verified {len(cand)} debug rows on disk")
        if not delete:
            print("[tick-archive] --no-delete: stopping before the delete.")
        else:
            gone = delete_ids([int(i) for i in cand], key)
            st["deleted_rows"] = int(st.get("deleted_rows") or 0) + gone
            print(f"[tick-archive] deleted {gone} of {len(cand)} debug rows (summaries kept)")
    st["last_run"] = now.isoformat()
    save_state(st)
    status()
    return 0


if __name__ == "__main__":
    try:
        if "--status" in sys.argv:
            status()
            sys.exit(0)
        sys.exit(run(delete="--no-delete" not in sys.argv))
    except Exception:
        # No email of its own: the 9:15 cost email's job check flags a state
        # file that has not been refreshed in 8 days.
        traceback.print_exc()
        sys.exit(1)
