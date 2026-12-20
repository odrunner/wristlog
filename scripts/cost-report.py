#!/usr/bin/env python3
"""Daily WRotate API cost report — runs via launchd every morning.

Reports ACTUAL money billed to the Anthropic API for WRotate only (the Default
workspace: the wrotate-edge-functions and wrotate-feedback keys). Claude Code
usage is deliberately NOT reported: it is covered by the flat Max subscription,
so it is not a bill, and a hypothetical "what it would have cost" number is
noise rather than signal.

Dollar amounts come from the Admin cost_report endpoint, which returns CENTS.
Attribution comes from usage_report grouped by api_key_id + model:

  auto-fix CI      — the wrotate-feedback key, used only by the GitHub
                     auto-fix.yml workflow (Claude Code in CI, Opus 4.8).
                     Cost scales with how many issues get labelled auto-bug.
  identify (cold)  — the Opus 4.6 fallback in identify-watch (Gemini is primary).
  edge (Sonnet)    — everything else on the edge key: identify-watch's Sonnet
                     passes, auto-add-brand, detect, collection-matching, and
                     the watch-value Claude fallback.

That last bucket is deliberately coarse. usage_report groups by
api_key_id + model only, so a day's whole claude-sonnet-4-6 spend arrives as ONE
row with no way to split it per function. An earlier version tried to carve out
watch-value using web_search_requests as a tracer ("only watch-value searches").
That was wrong twice over: auto-add-brand also calls web_search, and because the
test ran on the merged row, ONE search relabelled the entire day's Sonnet spend
as watch-value. It fired a false "Gemini is broken" alert on every day a brand
was auto-added. Do not reintroduce a tracer here — the data cannot support it.

The Gemini-fallback alert now reads the real signal instead: watch-value AND
identify-watch both log `engine=gemini` / `engine=claude` on every call, so we
count those directly from the Supabase function logs (see engine_stats). Both
run Gemini-first with a Claude fallback, and both fallbacks land invisibly in
the merged Sonnet bucket, so both are tracked.

The script makes no LLM calls — one HTTPS request plus local reads — so running
it daily is free. Read the latest with:
  tail ~/.local/share/wrotate-logs/cost.log
"""

import json
import os
import re
import subprocess
import sys
import time
import traceback
import urllib.parse
from collections import defaultdict
from datetime import datetime, timedelta, timezone

BASE_URL = "https://api.wrotate.com"
ANON_KEY = "sb_publishable_pxXMl4LD0xTLEqNKCZyQ5Q_qQfhNYbz"
AUTH_EMAIL = "test@wrotate.com"
def _test_account_password():
    """~/.config/wrotate/test-account.env (WROTATE_TEST_PASS=…), then the env var.
    No literal fallback: the old password sat in this public repo (rotated 2026-09-25)."""
    import os as _os
    try:
        with open(_os.path.expanduser("~/.config/wrotate/test-account.env")) as fh:
            for line in fh:
                line = line.strip()
                if line.startswith("WROTATE_TEST_PASS="):
                    return line.split("=", 1)[1].strip().strip('"').strip("'")
    except OSError:
        pass
    return _os.environ.get("WROTATE_TEST_PASS", "")


AUTH_PASS = _test_account_password()
REPORT_TO = "ozgurdogan@gmail.com"

ADMIN_KEY_FILE = os.path.expanduser("~/.config/anthropic/wrotate-admin.env")
HISTORY_FILE = os.path.expanduser("~/.local/share/wrotate-cost-history.log")
TMP = "/tmp"

EDGE_KEY = "apikey_01UwUVSRz3Uv2ejqGw4CmZVP"      # wrotate-edge-functions
FEEDBACK_KEY = "apikey_013qDidFRfviMvZEPNhGZwsz"  # wrotate-feedback → auto-fix CI

SPIKE_USD = 8.0        # flag a day costing more than this
DAYS = 14
# watch-value moved from Claude+web-search to Gemini on this date. The fallback
# alert must not fire for days that predate the switch, when Claude was primary
# and serving every lookup was the expected behaviour.
GEMINI_SWITCH_DATE = "2026-07-20"

SUPABASE_PROJECT_REF = "xnzweevzrojmouzhpwzv"
SUPABASE_TOKEN_FILE = os.path.expanduser("~/.config/supabase/env")
# Supabase keeps ~7 days of function logs on Pro. The report only ever asks for
# yesterday, so this is headroom, not a limit we run into.
LOG_ROW_CAP = 2000

# auto-fix.yml opens a PR per auto-bug issue and never merges it. Nothing else
# tells you one is waiting, so 19 of them silently piled up between 2026-03-27
# and 2026-08-04 while the same bugs got re-fixed by hand — paying for the CI
# run and then again for the interactive session. The repo is public, so this
# needs no token.
GITHUB_REPO = "odrunner/wristlog"
AUTOFIX_BRANCH_PREFIX = "auto-fix/"
AUTOFIX_STALE_DAYS = 7       # amber once a PR has waited this long


# ── curl without secrets on the command line ────────────────────────────────
# Headers (service key, admin key, bearer tokens) and request bodies (the test
# account password) go to curl as a config file on stdin (`-K -`), never as
# arguments: an argument list is visible in the process list, and a
# subprocess.TimeoutExpired / CalledProcessError carries the whole command in
# its text, which this script prints to cost.log and emails as a traceback.
# A failure surfaces as a RuntimeError naming only the host and path, raised
# outside the except block so no chained exception carries the command.
def _curl_quote(s):
    """A curl config quoted string (curl unescapes \\\\ \\" \\n \\r \\t)."""
    return '"' + (s.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")
                  .replace("\r", "\\r").replace("\t", "\\t")) + '"'


def _curl_config(headers=None, body=None):
    lines = [f"header = {_curl_quote(h)}" for h in headers or []]
    if body:
        lines.append(f"data-raw = {_curl_quote(body)}")
    return "".join(l + "\n" for l in lines)


def _where(url):
    """Host and path of a URL: what a failure message may name."""
    p = urllib.parse.urlsplit(url)
    return f"{p.hostname or ''}{p.path}"


def _curl(args, url, headers=None, body=None, timeout=60):
    """Run curl with `args` on `url`; headers and body never on the command line.

    Returns the CompletedProcess (the caller reads returncode). A timeout or a
    curl that cannot start raises RuntimeError("... <host><path>") only."""
    failed = None
    try:
        return subprocess.run(["curl", "-K", "-"] + list(args) + [url],
                              input=_curl_config(headers, body),
                              capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        failed = "timed out"
    except (OSError, subprocess.SubprocessError):
        failed = "could not start"
    raise RuntimeError(f"request {failed}: {_where(url)}")


def _known_secrets():
    """The secrets this script holds, for _scrub. Each read may fail alone."""
    found = [AUTH_PASS]
    for get in (admin_key, lambda: supabase_creds()[1], supabase_access_token):
        try:
            found.append(get())
        except Exception:
            pass
    return [s for s in found if isinstance(s, str) and len(s) >= 6]


def _scrub(text):
    """Text with every known secret replaced: a second guard on what reaches
    cost.log or the failure email."""
    try:
        secrets = _known_secrets()
    except Exception:
        secrets = []
    for s in secrets:
        text = text.replace(s, "[hidden]")
    return text


def _err(e):
    """An exception for a log line: a subprocess error by its type only (its
    text holds the command), anything else as type and message."""
    if isinstance(e, subprocess.SubprocessError):
        return type(e).__name__
    return f"{type(e).__name__}: {_scrub(str(e))}"


def curl_json(url, headers=None, method="GET", body=None, retries=4):
    out = f"{TMP}/cost_resp_{abs(hash(url)) % 99999}.json"
    for attempt in range(retries):
        args = ["-s", "-o", out, "-w", "%{http_code}"]
        if method == "POST":
            args += ["-X", "POST"]
        r = _curl(args, url, headers=headers, body=body, timeout=60)
        if r.returncode != 0:
            raise RuntimeError(f"request failed (curl exit {r.returncode}): {_where(url)}")
        code = (r.stdout or "").strip()
        if code.startswith("5") and attempt < retries - 1:
            time.sleep(2 * (attempt + 1))   # transient server error — back off
            continue
        with open(out, "rb") as f:
            return json.loads(f.read().decode("utf-8", "replace"))
    raise RuntimeError(f"request failed after {retries} attempts: {_where(url)}")


def admin_key():
    try:
        with open(ADMIN_KEY_FILE) as f:
            for line in f:
                if "ANTHROPIC_ADMIN_KEY" in line and "=" in line:
                    return line.split("=", 1)[1].strip().strip('"').strip("'")
    except OSError:
        pass
    return None


def supabase_creds():
    """Read Supabase URL + service key from ~/.config/wrotate/supabase.env.

    The LaunchAgent runs the ~/.local/bin copy of this script and cannot read
    the repo (TCC blocks ~/Documents), so `npx supabase` is unavailable here.
    Returns (None, None) when unconfigured so the report still sends.
    """
    path = os.path.expanduser("~/.config/wrotate/supabase.env")
    if not os.path.exists(path):
        return None, None
    vals = {}
    with open(path) as fh:
        for line in fh:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                vals[k.strip()] = v.strip()
    return vals.get("SUPABASE_URL"), vals.get("SUPABASE_SERVICE_ROLE_KEY")


def _event_count(url, key, event_type, since_iso):
    """Exact row count for one event_type since a timestamp, via PostgREST.

    Returns None (never 0) when the request fails, the response is a
    non-2xx status, or the Content-Range header is missing/unparseable —
    so a failed lookup can never be mistaken for a genuine zero.
    """
    endpoint = (
        f"{url}/rest/v1/email_events"
        f"?select=id&event_type=eq.{event_type}&created_at=gte.{since_iso}"
    )
    try:
        r = _curl(["-s", "-I", "--fail"], endpoint,
                  headers=[f"apikey: {key}", f"Authorization: Bearer {key}",
                           "Range: 0-0", "Prefer: count=exact"],
                  timeout=30)
    except RuntimeError:
        return None
    if r.returncode != 0:
        # --fail makes curl exit non-zero on non-2xx status, plus network/
        # connect errors already exit non-zero on their own.
        return None
    # Content-Range looks like "0-0/1234"; the total follows the slash.
    for line in r.stdout.splitlines():
        if line.lower().startswith("content-range:") and "/" in line:
            total = line.split("/")[-1].strip()
            if total.isdigit():
                return int(total)
    return None


def email_health():
    """Bounce/complaint rates vs the SES suspension thresholds.

    SES suspends an account above 5% bounce or 0.1% complaint, so the two are
    reported separately. Returns an HTML fragment, or '' when unconfigured.

    This function must never raise: it wraps all its work in a broad
    try/except so a network hiccup here can't take down the whole daily
    cost email (main() has no guard around the call site). It also never
    renders a healthy-looking 0.00%/0.000% when the underlying counts are
    unknown (a failed lookup) rather than genuinely zero — see
    _event_count's None-vs-0 contract.
    """
    fail_html = (
        '<h3 style="margin-top:24px">Email deliverability (7d)'
        '<span style="color:#d29922"> &mdash; check failed</span></h3>'
        '<p style="color:#d29922">Could not read email_events this run '
        '(request failed or was unparseable) &mdash; deliverability status '
        "is unknown, not necessarily healthy.</p>"
    )
    try:
        url, key = supabase_creds()
        if not url or not key:
            return ""
        now = datetime.now(timezone.utc)
        since = (now - timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%SZ")
        sent = _event_count(url, key, "sent", since)
        if sent is None:
            return fail_html
        if sent == 0:
            return ""
        bounced = _event_count(url, key, "bounced", since)
        complained = _event_count(url, key, "complained", since)
        if bounced is None or complained is None:
            return fail_html
        b_rate = 100.0 * bounced / sent
        c_rate = 100.0 * complained / sent
        alarm = b_rate >= 5.0 or c_rate >= 0.1
        warn = b_rate >= 2.5 or c_rate >= 0.05
        colour = "#f85149" if alarm else ("#d29922" if warn else "#2ea043")
        flag = " &mdash; ACTION NEEDED" if alarm else (" &mdash; watch" if warn else "")
        return (
            f'<h3 style="margin-top:24px">Email deliverability (7d)<span style="color:{colour}">{flag}</span></h3>'
            f'<p style="color:{colour}">'
            f"Bounce <b>{b_rate:.2f}%</b> (limit 5%) &middot; "
            f"Complaint <b>{c_rate:.3f}%</b> (limit 0.1%) &middot; "
            f"{sent} sent, {bounced} bounced, {complained} complaints"
            f"</p>"
        )
    except Exception as e:
        print(f"[email_health] skipped section — {_err(e)}")
        return fail_html


def cron_health():
    """Server-side cron pipeline health via the cron_http_failures() RPC.

    pg_cron marks a run "succeeded" as soon as the net.http_post request is
    queued, so an edge function that is genuinely failing looks identical to a
    healthy one in cron.job_run_details. The RPC (service_role-only,
    sql/2026-09-01-cron-http-timeout-and-health.sql) reads net._http_response
    (status null/>=400) and non-succeeded cron runs for the last 24h.

    Like email_health, this must never raise, and a failed lookup renders as
    "unknown", never as healthy.
    """
    fail_html = (
        '<h3 style="margin-top:24px">Cron pipeline (24h)'
        '<span style="color:#d29922"> &mdash; check failed</span></h3>'
        '<p style="color:#d29922">Could not call cron_http_failures() this run '
        "&mdash; cron health is unknown, not necessarily healthy.</p>"
    )
    try:
        url, key = supabase_creds()
        if not url or not key:
            return ""
        r = _curl(["-s", "--fail"], f"{url}/rest/v1/rpc/cron_http_failures",
                  headers=[f"apikey: {key}", f"Authorization: Bearer {key}",
                           "Content-Type: application/json"],
                  body='{"p_hours": 24}', timeout=30)
        if r.returncode != 0 or not r.stdout.strip():
            return fail_html
        data = json.loads(r.stdout)
        http = data.get("http") or {}
        total = http.get("total")
        failed = http.get("failed")
        runs = data.get("failed_runs") or []
        if total is None or failed is None:
            return fail_html
        bad = (failed or 0) > 0 or runs
        colour = "#f85149" if bad else "#2ea043"
        flag = " &mdash; FAILURES" if bad else ""
        out = (
            f'<h3 style="margin-top:24px">Cron pipeline (24h)<span style="color:{colour}">{flag}</span></h3>'
            f'<p style="color:{colour}">'
            f"HTTP calls <b>{total}</b>, failed <b>{failed}</b> &middot; "
            f"failed cron runs <b>{len(runs)}</b></p>"
        )
        last = http.get("last_failure")
        if last:
            err = str(last.get("error") or "")[:160]
            out += (
                f'<p style="color:#888;font-size:12px;">last failure '
                f'{last.get("created", "?")} status={last.get("status")} — {err}</p>'
            )
        for run in runs[:5]:
            out += (
                f'<p style="color:#f85149;font-size:12px;">{run.get("jobname")} '
                f'{run.get("status")} at {run.get("start_time")} — '
                f'{str(run.get("message") or "")[:160]}</p>'
            )
        return out
    except Exception as e:
        print(f"[cron_health] skipped section — {_err(e)}")
        return fail_html


# ── Mac Mini scheduled jobs — dead-man's switch (audit 2026-11-06 R6) ───────
# Every LaunchAgent on this machine leaves a fresh artifact when it runs. This
# email arrives every day, so a red line here is seen within a day — and if
# THIS script's agent dies, the missing daily email is itself the alarm, which
# is why the check lives here instead of in a watchdog with its own agent.
#
# Age limits trade detection speed against reboot-race false alarms: the
# rollout check writes at 9:00 and this runs at 9:15, but after a morning
# reboot both fire on load in arbitrary order, so the daily limit is 30h
# (a dead daily job alerts the NEXT morning, never a false positive). The
# weeklies run Sundays; 192h means a missed Sunday alerts Monday 9:15.
JOB_WATCH = [
    ("2.0 rollout check (daily 9:00)",
     os.path.expanduser("~/.local/share/wrotate-rollout-history.log"), 30),
    ("Sunday measurement review (Sun 8:00)",
     os.path.expanduser("~/.local/share/wrotate-logs/weekly-review.log"), 192),
    ("weekly agent team (Sun 7:12)",
     os.path.expanduser("~/.local/share/wrotate-logs/weekly-agents.log"), 192),
    ("tick-log archive (Sat 6:30)",
     os.path.expanduser("~/.local/share/wrotate-logs/tick-archive/retention-state.json"), 192),
    ("AI factory tick (every 5 min)",
     os.path.expanduser("~/.local/share/wrotate-logs/factory.heartbeat"), 1),
]
# Loaded-in-launchd is checked separately: it catches a silently-unloaded
# plist the same morning, before its artifact even has time to go stale.
JOB_LABELS = [
    "com.wrotate.rollout-check", "com.wrotate.cost-report",
    "com.wrotate.weekly-review", "com.wrotate.weekly-agents",
    "com.wrotate.devserver", "com.wrotate.tick-archive",
    "com.wrotate.factory",
]


def jobs_freshness(entries, now_ts):
    """(label, mtime_ts|None, max_age_h) rows -> fresh/stale verdicts.

    A missing artifact (mtime None) is STALE with unknown age — a dead job
    must never read as healthy. A future mtime (clock skew) clamps to 0h.
    """
    rows = []
    for label, mtime, max_h in entries:
        if mtime is None:
            rows.append({"label": label, "age_h": None, "stale": True})
            continue
        age = max(0.0, (now_ts - mtime) / 3600.0)
        rows.append({"label": label, "age_h": age, "stale": age > max_h})
    return rows


def jobs_health():
    """Mac Mini LaunchAgent health: artifact freshness + loadedness + dev server.

    Like email_health/cron_health this must never raise, and a failed check
    renders as unknown, never as healthy.
    """
    fail_html = (
        '<h3 style="margin-top:24px">Mac Mini jobs'
        '<span style="color:#d29922"> &mdash; check failed</span></h3>'
        '<p style="color:#d29922">Could not read the job artifacts this run '
        "&mdash; job health is unknown, not necessarily healthy.</p>"
    )
    try:
        now = datetime.now(timezone.utc).timestamp()
        entries = []
        for label, path, max_h in JOB_WATCH:
            mtime = os.path.getmtime(path) if os.path.exists(path) else None
            entries.append((label, mtime, max_h))
        rows = jobs_freshness(entries, now)

        try:
            r = subprocess.run(["launchctl", "list"], capture_output=True,
                               text=True, timeout=15)
            loaded = r.stdout if r.returncode == 0 else None
        except Exception:
            loaded = None
        missing = ([] if loaded is None
                   else [l for l in JOB_LABELS if l not in loaded])

        try:
            d = subprocess.run(
                ["curl", "-s", "-o", "/dev/null", "-w", "%{http_code}",
                 "--max-time", "5", "http://localhost:3000/"],
                capture_output=True, text=True, timeout=10)
            dev_up = d.stdout.strip() == "200"
        except Exception:
            dev_up = False

        bad = any(r["stale"] for r in rows) or missing or not dev_up
        colour = "#f85149" if bad else "#2ea043"
        flag = " &mdash; STALE" if bad else ""
        ago = lambda a: "artifact missing" if a is None else (
            f"{a:.1f}h ago" if a < 48 else f"{a / 24:.1f}d ago")
        parts = []
        for r in rows:
            c = "#f85149" if r["stale"] else "#2ea043"
            parts.append(f'<span style="color:{c}">{r["label"]}: {ago(r["age_h"])}</span>')
        parts.append('<span style="color:#2ea043">dev server: up</span>' if dev_up
                     else '<span style="color:#f85149">dev server: DOWN (port 3000)</span>')
        out = (
            f'<h3 style="margin-top:24px">Mac Mini jobs<span style="color:{colour}">{flag}</span></h3>'
            f'<p style="font-size:13px;">{" &middot; ".join(parts)}</p>'
        )
        if loaded is None:
            out += ('<p style="color:#d29922;font-size:12px;">launchctl list '
                    "failed &mdash; loadedness unknown.</p>")
        elif missing:
            out += ('<p style="color:#f85149;font-size:12px;">NOT loaded in '
                    "launchd: " + ", ".join(missing) +
                    " &mdash; reload from ~/Library/LaunchAgents.</p>")
        for r in rows:
            if r["stale"]:
                print(f"[jobs_health] STALE: {r['label']} ({ago(r['age_h'])})")
        if missing:
            print(f"[jobs_health] not loaded: {', '.join(missing)}")
        return out
    except Exception as e:
        print(f"[jobs_health] skipped section — {_err(e)}")
        return fail_html


def supabase_access_token():
    """Management-API token from ~/.config/supabase/env (`export KEY=value`)."""
    try:
        with open(SUPABASE_TOKEN_FILE) as fh:
            for line in fh:
                line = line.strip()
                if line.startswith("export "):
                    line = line[len("export "):]
                if line.startswith("SUPABASE_ACCESS_TOKEN=") and "=" in line:
                    return line.split("=", 1)[1].strip().strip('"').strip("'")
    except OSError:
        pass
    return None


def internal_user_ids():
    """UUIDs from the `internal_accounts` table — the project's canonical list.

    Returns a set, or None when the lookup fails. None means "unknown", and the
    caller must NOT treat it as "nobody is internal": that would silently move
    test traffic back into the user-facing counts, which is the bug this exists
    to fix. Reported as a caveat instead.
    """
    url, key = supabase_creds()
    if not url or not key:
        return None
    try:
        d = curl_json(
            f"{url}/rest/v1/internal_accounts?select=user_id",
            headers=[f"apikey: {key}", f"Authorization: Bearer {key}"],
            retries=3,
        )
    except Exception as e:
        print(f"[internal_user_ids] lookup failed — {_err(e)}")
        return None
    if not isinstance(d, list):
        print(f"[internal_user_ids] unexpected response: {str(d)[:200]}")
        return None
    return {row["user_id"] for row in d if row.get("user_id")}


def split_engine_rows(messages, internal_ids):
    """Bucket log lines into (external, internal) engine stats.

    Every counted line carries `user=<uuid>` since 2026-08-28. Lines from before
    that, and any line whose user cannot be read, count as EXTERNAL — a missing
    id must never quietly suppress a real user's fallback. Pure, so the bucketing
    can be tested without touching the network.
    """
    def blank():
        return {"gemini": 0, "claude": 0, "notfound": 0, "reasons": []}

    ext, internal = blank(), blank()
    for msg in messages:
        msg = (msg or "").strip()
        m = re.search(r"user=([0-9a-fA-F-]{36})", msg)
        uid = m.group(1) if m else None
        bucket = internal if (internal_ids and uid in internal_ids) else ext
        if "engine=gemini" in msg:
            bucket["gemini"] += 1
        elif "engine=claude" in msg:
            bucket["claude"] += 1
        elif "engine=none" in msg:
            # watch-value has no second engine since 2026-11-19: a lookup Gemini
            # cannot answer ends as "not found" and the member keeps their price.
            bucket["notfound"] += 1
        if any(k in msg for k in ("Gemini error", "Gemini parse failed", "Gemini exception")):
            bucket["reasons"].append(msg.replace("\n", " ")[:300])
    return ext, internal


def engine_stats(day, tag):
    """Which engine served each `tag` call on `day` (UTC), from the function logs.

    Both watch-value and identify-watch run Gemini first and fall back to Claude,
    and both log `engine=gemini` / `engine=claude` on success plus a reason line
    when Gemini is skipped. Reading those is ground truth; the web_search tracer
    this replaced was a proxy that broke the moment a second function used search.

    Returns {"gemini": int, "claude": int, "reasons": [str]}, or None when the
    logs could not be read. None must never render as a healthy zero — an unread
    log means unknown, not "no fallbacks".
    """
    token = supabase_access_token()
    if not token:
        return None
    params = {
        "sql": (
            "select event_message from logs "
            f"where event_message like '%[{tag}]%' "
            f"order by timestamp desc limit {LOG_ROW_CAP}"
        ),
        "iso_timestamp_start": f"{day}T00:00:00Z",
        "iso_timestamp_end": f"{day}T23:59:59Z",
    }
    # logs.all + per-source tables (function_logs) were removed 2026-09; the
    # replacement endpoint has one unified `logs` table. The [tag] filter keeps
    # it to the function's own lines.
    url = (
        f"https://api.supabase.com/v1/projects/{SUPABASE_PROJECT_REF}"
        "/analytics/endpoints/logs?" + urllib.parse.urlencode(params)
    )
    try:
        d = curl_json(url, headers=[f"Authorization: Bearer {token}"], retries=3)
    except Exception as e:
        print(f"[engine_stats:{tag}] log read failed — {_err(e)}")
        return None
    rows = d.get("result")
    if rows is None:
        print(f"[engine_stats:{tag}] unexpected response: {str(d)[:200]}")
        return None
    internal_ids = internal_user_ids()
    ext, internal = split_engine_rows(
        [row.get("event_message") for row in rows], internal_ids
    )
    # The user-facing numbers are the external ones. Internal traffic rides along
    # on its own key so a test-account run shows up as itself instead of firing a
    # "Gemini is broken" alert — which is exactly what it did on 2026-08-27, when
    # 5 of 8 calls and the day's only fallback were this assistant's diagnostics.
    ext["internal"] = internal
    ext["internal_unknown"] = internal_ids is None
    return ext


def internal_suffix(st):
    """The '  internal: N calls, M fallbacks' line, or '' when there is none.

    Appended to EVERY engine_line branch, including the zero-call ones — a day
    whose only traffic was internal must not render as a bare "no calls this
    day", which would drop a failure we can see.
    """
    out = ""
    if st.get("internal_unknown"):
        out += ('<br><span style="color:#d29922">&nbsp;&nbsp;internal accounts: '
                "<b>unknown</b> &mdash; could not read internal_accounts, so any "
                "test traffic is counted above.</span>")
    ia = st.get("internal") or {}
    n = ia.get("gemini", 0) + ia.get("claude", 0) + ia.get("notfound", 0)
    if n:
        # Shown, not discarded: `od` is an internal account and the app's heaviest
        # real user, so their failures still matter — they just are not a signal
        # about everyone else.
        fb = ia.get("claude", 0)
        nf = ia.get("notfound", 0)
        out += (f'<br><span style="color:#8b949e">&nbsp;&nbsp;internal: {n} call'
                f'{"s" if n != 1 else ""}, {fb} fallback{"s" if fb != 1 else ""}'
                + (f', {nf} not found' if nf else "") +
                " (excluded above).</span>")
    return out


# A hung upstream call is not a defect. Gemini stalls on ~1-2% of calls at
# random; the 35s abort catches it. identify-watch then falls back to Claude;
# watch-value (since 2026-11-19) answers "not found" and the old price stays. Every abort investigated 2026-08-24..28 looked the same — on 08-28 the
# "2 of 15 calls" was ONE stall that a user happened to retry into, and that
# exact query then ran 8 times without incident. A parse failure or an HTTP
# error is a different animal: both times those appeared they were real bugs
# (the boundingBox crash, the MAX_TOKENS truncations), so they still page.
TRANSIENT_MARKERS = ("has been aborted", "aborted a request", "timed out")

# ...but not every HTTP error. Gemini answering 503 UNAVAILABLE ("experiencing
# high demand ... try again later") is the same weather as a stall: upstream is
# busy, the fallback absorbs it, the user gets their answer. On 2026-09-01 one
# of these paged as a defect and Claude had already returned the identification
# 14 seconds later. Overload and rate limiting are Google's problem; a 4xx is
# OURS — a bad key, a malformed request — and still pages on the first one.
TRANSIENT_HTTP = {429, 500, 502, 503, 504}

# Thresholds for the transient kind. Under these it is a line in the report, not
# a red banner — alerting on normal, absorbed behaviour is how three mornings
# went to investigating a working system.
TRANSIENT_MIN_USERS = 3        # distinct accounts in one day


def classify_failures(reasons):
    """Split failure lines into {transient, defect, users}.

    `users` counts DISTINCT accounts among the transient lines — what separates
    "one person retried into a stall" from "everyone is hitting this". Lines
    from before the user= log carry no id and each count as their own user, so
    an unattributable failure can never be quietly averaged away.
    """
    transient, defect, users = [], [], set()
    for i, r in enumerate(reasons):
        # "Gemini error: 503 {...}" / "Gemini error, falling back to Claude: 503 {...}"
        code = re.search(r"Gemini error[^:]*:\s*(\d{3})", r)
        is_transient_http = code and int(code.group(1)) in TRANSIENT_HTTP
        if is_transient_http or any(m in r for m in TRANSIENT_MARKERS):
            transient.append(r)
            m = re.search(r"user=([0-9a-fA-F-]{36})", r)
            users.add(m.group(1) if m else f"unknown-{i}")
        else:
            defect.append(r)
    return {"transient": transient, "defect": defect, "users": len(users)}


def should_alert(st):
    """"defect", "transient", or None — is this day worth a red banner?

    None still shows the counts in the engine line; it just does not shout.
    """
    if not st:
        return None
    c = classify_failures(st["reasons"])
    if c["defect"]:
        return "defect"
    if not c["transient"]:
        # A counted fallback with no failure line logged is unexplained, so treat
        # it as a defect rather than assuming it was a stall.
        return "defect" if st["claude"] else None
    # Upstream weather pages only when it is spread across accounts. The old
    # second rule (>5% of a day's calls) fired on 2026-11-18 for ONE member's
    # 38-watch refresh that met a busy minute at Google: 2 of 38. One account
    # is one batch, not an outage.
    if c["users"] >= TRANSIENT_MIN_USERS:
        return "transient"
    return None


def engine_line(label, st):
    """One '<label>: N Gemini, M Claude fallback' line, honest about unknowns."""
    if st is None:
        return f'<span style="color:#d29922">{label}: <b>unknown</b> &mdash; logs unreadable this run.</span>'
    suffix = internal_suffix(st)
    notfound = st.get("notfound", 0)
    if st["gemini"] + st["claude"] + notfound == 0:
        # identify-watch only started logging `engine=` on 2026-08-19, so older
        # days have failure lines but no success lines. Reporting a bare "no
        # calls" next to a red fallback alert would read as a contradiction.
        if st["reasons"]:
            n = len(st["reasons"])
            return (f'<span style="color:#d29922">{label}: {n} Gemini failure'
                    f'{"s" if n != 1 else ""} logged, but no success counts '
                    "(this day predates the <code>engine=</code> log).</span>") + suffix
        return f"{label}: no external calls this day." + suffix
    if label == "watch-value":
        # No Claude fallback here since 2026-11-19 — an unanswered lookup is
        # "not found" and costs nothing more.
        return (f"{label}: <b>{st['gemini']}</b> Gemini, "
                f"<b>{notfound}</b> not found.") + suffix
    return (f"{label}: <b>{st['gemini']}</b> Gemini, "
            f"<b>{st['claude']}</b> Claude fallback.") + suffix


def open_autofix_prs():
    """Auto-fix PRs sitting unmerged, oldest first.

    Returns a list of {number, title, days} dicts, or None if the lookup
    failed — None renders as "unknown", never as a reassuring empty list.
    """
    url = (f"https://api.github.com/repos/{GITHUB_REPO}/pulls"
           "?state=open&per_page=100&sort=created&direction=asc")
    try:
        d = curl_json(url, headers=["Accept: application/vnd.github+json"], retries=3)
    except Exception as e:
        print(f"[open_autofix_prs] lookup failed — {_err(e)}")
        return None
    if not isinstance(d, list):
        print(f"[open_autofix_prs] unexpected response: {str(d)[:200]}")
        return None
    now = datetime.now(timezone.utc)
    out = []
    for p in d:
        try:
            if not p["head"]["ref"].startswith(AUTOFIX_BRANCH_PREFIX):
                continue
            created = datetime.strptime(p["created_at"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
            out.append({"number": p["number"], "title": p["title"],
                        "days": (now - created).days})
        except (KeyError, TypeError, ValueError):
            continue
    return out


def autofix_html(prs):
    """Report fragment for the unmerged auto-fix backlog."""
    if prs is None:
        return ('<h3 style="margin-top:24px">Auto-fix PRs'
                '<span style="color:#d29922"> &mdash; check failed</span></h3>'
                '<p style="color:#d29922">Could not read the open PR list this run.</p>')
    if not prs:
        return ('<h3 style="margin-top:24px">Auto-fix PRs</h3>'
                '<p style="color:#2ea043">None waiting &mdash; the backlog is clear.</p>')
    oldest = prs[0]["days"]
    colour = "#f85149" if oldest >= AUTOFIX_STALE_DAYS else "#d29922"
    items = "".join(
        f'<li>#{p["number"]} &mdash; {p["days"]}d &mdash; {p["title"]}</li>'
        for p in prs[:8]
    )
    more = f"<li>&hellip; and {len(prs) - 8} more</li>" if len(prs) > 8 else ""
    return (
        f'<h3 style="margin-top:24px">Auto-fix PRs<span style="color:{colour}">'
        f' &mdash; {len(prs)} waiting</span></h3>'
        f'<p style="color:{colour}">The pipeline opens a PR per auto-bug issue and '
        f'never merges it. Oldest has waited <b>{oldest} days</b>. Unmerged fixes '
        f'get re-done by hand later, so the bug is paid for twice.</p>'
        f'<ul style="font-size:13px;">{items}{more}</ul>'
        f'<p style="font-size:12px;color:#888;">'
        f'<a href="https://github.com/{GITHUB_REPO}/pulls">Review them</a> &middot; '
        f'edge-function PRs still need <code>supabase functions deploy</code> after merging.</p>'
    )


def search_origin(n, wv_engines):
    """Plain-English account of where the day's web_search calls came from.

    Only two callers use the tool: watch-value's Claude fallback (max_uses 5) and
    auto-add-brand (max_uses 3). The old caption said "mostly auto-add-brand"
    unconditionally, which was exactly backwards on 2026-08-17 — auto-add-brand
    ran zero times and all 4 searches came from a single watch-value fallback.
    Never claim an origin the fallback count contradicts.
    """
    if n == 0:
        return "none"
    if wv_engines is None:
        return "origin unknown — engine logs unreadable this run"
    fb = wv_engines["claude"]
    if fb:
        return (f"{fb} watch-value Claude fallback"
                f"{'s' if fb != 1 else ''} ran (up to 5 searches each); "
                "any remainder is auto-add-brand")
    return "no watch-value fallback, so these are auto-add-brand verifying a brand"


def anthropic_get(path, params, key):
    url = f"https://api.anthropic.com/v1/organizations/{path}?" + urllib.parse.urlencode(params, doseq=True)
    return curl_json(url, headers=[f"x-api-key: {key}", "anthropic-version: 2023-06-01"])


def wrotate_daily_cost(key, since):
    """Actual dollars per day for the WRotate workspace (workspace_id is None)."""
    daily = defaultdict(float)
    page = None
    for _ in range(10):
        p = {"starting_at": since, "limit": 31, "group_by[]": ["workspace_id"]}
        if page:
            p["page"] = page
        d = anthropic_get("cost_report", p, key)
        if "data" not in d:
            raise RuntimeError(f"cost_report returned no data: {str(d)[:300]}")
        for b in d["data"]:
            day = b["starting_at"][:10]
            for r in b.get("results", []):
                if r.get("workspace_id") is None:     # WRotate == Default workspace
                    daily[day] += float(r.get("amount") or 0) / 100.0
        if d.get("has_more") and d.get("next_page"):
            page = d["next_page"]
        else:
            break
    return daily


def wrotate_attribution(key, since):
    """Per-day split by cost driver, plus the raw web-search count.

    The search count is reported as-is (it is mostly auto-add-brand, sometimes a
    watch-value Claude fallback) and is NOT used to attribute cost or to decide
    whether Gemini is healthy. engine_stats answers that.
    """
    attr = defaultdict(lambda: defaultdict(float))
    searches = defaultdict(int)
    page = None
    for _ in range(10):
        p = {"starting_at": since, "bucket_width": "1d", "limit": 31,
             "group_by[]": ["api_key_id", "model"]}
        if page:
            p["page"] = page
        d = anthropic_get("usage_report/messages", p, key)
        if "data" not in d:
            break
        for b in d["data"]:
            day = b["starting_at"][:10]
            for r in b.get("results", []):
                akey = r.get("api_key_id")
                if akey not in (EDGE_KEY, FEEDBACK_KEY):
                    continue
                model = r.get("model") or "?"
                stu = r.get("server_tool_use")
                s = stu.get("web_search_requests", 0) if isinstance(stu, dict) else 0
                searches[day] += s
                # Token counts drive the relative split; cost_report supplies the
                # authoritative total, which we scale these to below.
                weight = (
                    r.get("uncached_input_tokens", 0)
                    + r.get("output_tokens", 0) * 5
                    + r.get("cache_read_input_tokens", 0) * 0.1
                    + (r.get("cache_creation") or {}).get("ephemeral_5m_input_tokens", 0) * 1.25
                )
                if akey == FEEDBACK_KEY:
                    bucket = "auto-fix CI"
                elif "opus-4-6" in model:
                    bucket = "identify cold fallback"
                else:
                    # Everything else on the edge key is one merged Sonnet row.
                    # There is no per-function signal in usage_report, so do not
                    # attempt to split it — see the module docstring.
                    bucket = "edge functions (Sonnet)"
                attr[day][bucket] += weight
        if d.get("has_more") and d.get("next_page"):
            page = d["next_page"]
        else:
            break
    return attr, searches


def split_dollars(total, weights):
    """Scale token-weights to the authoritative dollar total for that day."""
    s = sum(weights.values())
    if s <= 0:
        return {}
    return {k: total * (v / s) for k, v in weights.items()}


def write_history(day, total, searches, engines=None):
    line = f"{day} | wrotate ${total:.2f} | searches {searches}"
    if engines is not None:
        line += (f" | gemini {engines['gemini']} | claude-fallback {engines['claude']}"
                 f" | not-found {engines.get('notfound', 0)}")
    lines = []
    if os.path.exists(HISTORY_FILE):
        with open(HISTORY_FILE) as f:
            lines = [x for x in f.read().splitlines() if x.strip()]
    lines = [x for x in lines if not x.startswith(f"{day} |")]
    lines.append(line)
    lines.sort()
    os.makedirs(os.path.dirname(HISTORY_FILE), exist_ok=True)
    with open(HISTORY_FILE, "w") as f:
        f.write("\n".join(lines) + "\n")


# ── App Store ratings snapshot ──────────────────────────────────────────────
# Apple exposes rating DATES nowhere (ASC shows only the current totals; the
# API's dates cover written reviews only), so whether anything — the 10-10
# direct sheet, the review_first_good_msr experiment — moves the needle is
# visible only if we snapshot the counts daily. Public lookup API, no auth,
# one call per storefront, paced under Apple's ~20/min limit. `total` is the
# sum across TRACKED storefronts; ASC's all-countries figure can run slightly
# higher. Snapshots land in ~/.local/share (email deltas) AND the
# appstore_ratings table (admin Traffic tab) — sql/2026-11-03-appstore-ratings.sql.
RATINGS_HISTORY_FILE = os.path.expanduser("~/.local/share/wrotate-ratings-history.log")
APP_BUNDLE_ID = "com.wrotate.Wrotate"
RATING_STOREFRONTS = [
    "us", "ca", "gb", "au", "nz", "ie",
    "de", "fr", "it", "es", "pt", "nl", "be", "ch", "at",
    "se", "no", "dk", "fi", "pl", "ro", "tr",
    "sa", "ae", "eg", "kr", "jp", "id", "in", "br", "mx", "bs",
]


def parse_rating_lookup(data):
    """One storefront's lookup payload -> {"count", "avg"}, or None when the
    app has no listing there. A listed app can lack the rating fields — that
    is a real zero, not a failure."""
    results = (data or {}).get("results") or []
    if not results:
        return None
    r = results[0]
    avg = r.get("averageUserRating")
    return {"count": int(r.get("userRatingCount") or 0),
            "avg": float(avg) if avg is not None else None}


def prev_ratings_row(lines, day):
    """Newest history row strictly before `day` — a same-day rerun must diff
    against yesterday's line, never against its own earlier run."""
    best = None
    for line in lines:
        line = line.strip()
        if not line:
            continue
        try:
            row = json.loads(line)
        except ValueError:
            continue
        d = row.get("date")
        if not d or d >= day:
            continue
        if best is None or d > best["date"]:
            best = row
    return best


# "Sign in with Apple" runs on a secret that lasts six months. The last expiry
# broke every Apple sign-in from Sep 3 to Oct 25 2026 before anyone noticed, so
# the daily email counts down to the next one. After renewing (procedure in the
# memory note "Apple client secret renewal"), move this date.
APPLE_SECRET_EXPIRES = "2027-04-22"


def apple_secret_html(today, expires=APPLE_SECRET_EXPIRES):
    """'' until 45 days before the expiry; red in the last 14 days and after it."""
    from datetime import date
    left = (date.fromisoformat(expires) - today).days
    if left > 45:
        return ""
    colour = "#f85149" if left <= 14 else "#d29922"
    what = (f"expires in {left} days ({expires})" if left > 0
            else f"EXPIRED on {expires}: Apple sign-in is broken until it is renewed")
    return (f'<p style="font-size:13px;color:{colour};"><b>Apple sign-in secret</b> '
            f'{what}. Renew it before then.</p>')


def ratings_email_line(row, prev):
    if prev is None:
        return (f"App Store ratings: US {row['us']} · tracked worldwide "
                f"{row['total']} · first snapshot")
    return (f"App Store ratings: US {row['us']} "
            f"({row['us'] - prev['us']:+d} since {prev['date']}) · "
            f"tracked worldwide {row['total']} ({row['total'] - prev['total']:+d})")


def fetch_ratings(day):
    """Snapshot across RATING_STOREFRONTS. A failed non-US storefront is
    skipped; a failed US lookup aborts the whole snapshot (a zero-US row
    would corrupt every later delta)."""
    by_country = {}
    avg_us = None
    us_ok = False
    for c in RATING_STOREFRONTS:
        try:
            got = parse_rating_lookup(curl_json(
                f"https://itunes.apple.com/lookup?bundleId={APP_BUNDLE_ID}&country={c}",
                retries=2))
        except Exception:
            got = None
        if c == "us":
            us_ok = got is not None
            avg_us = got["avg"] if got else None
        if got and got["count"]:
            by_country[c] = got["count"]
        time.sleep(3)  # lookup API allows ~20 calls/min per IP
    if not us_ok:
        return None
    return {"date": day, "us": by_country.get("us", 0),
            "total": sum(by_country.values()), "avg_us": avg_us,
            "by_country": by_country}


def write_ratings_history(row):
    lines = []
    if os.path.exists(RATINGS_HISTORY_FILE):
        with open(RATINGS_HISTORY_FILE) as f:
            lines = [x for x in f.read().splitlines() if x.strip()]

    def keeps(line):   # drop any earlier line for the same day (rerun replaces)
        try:
            return json.loads(line).get("date") != row["date"]
        except ValueError:
            return True
    lines = [x for x in lines if keeps(x)]
    lines.append(json.dumps(row))
    lines.sort()       # "date" is the first key, so lexical sort is date order
    os.makedirs(os.path.dirname(RATINGS_HISTORY_FILE), exist_ok=True)
    with open(RATINGS_HISTORY_FILE, "w") as f:
        f.write("\n".join(lines) + "\n")


def push_ratings_snapshot(row):
    """Upsert the snapshot into appstore_ratings for the admin Traffic tab.
    Missing service creds = quietly skipped (the email still carries the line)."""
    url, key = supabase_creds()
    if not url or not key:
        print("[ratings] no service creds — admin table not updated")
        return False
    curl_json(
        f"{url}/rest/v1/appstore_ratings?on_conflict=snapshot_date",
        headers=[f"apikey: {key}", f"Authorization: Bearer {key}",
                 "Content-Type: application/json",
                 "Prefer: resolution=merge-duplicates,return=representation"],
        method="POST",
        body=json.dumps({"snapshot_date": row["date"], "us": row["us"],
                         "total": row["total"], "avg_us": row["avg_us"],
                         "by_country": row["by_country"]}),
    )
    return True


def ratings_section(today_iso):
    """Fetch + persist + format, fail-soft: a ratings hiccup must never cost
    the cost report itself. Returns the HTML fragment for the email."""
    try:
        row = fetch_ratings(today_iso)
        if not row:
            print("App Store ratings: US lookup failed — snapshot skipped")
            return ("<p style='color:#888;font-size:12px;'>App Store ratings: "
                    "lookup failed — snapshot skipped today.</p>")
        prev_lines = []
        if os.path.exists(RATINGS_HISTORY_FILE):
            with open(RATINGS_HISTORY_FILE) as f:
                prev_lines = f.read().splitlines()
        line = ratings_email_line(row, prev_ratings_row(prev_lines, today_iso))
        avg = f" · avg {row['avg_us']:.2f}" if row.get("avg_us") else ""
        print(line + avg)
        write_ratings_history(row)
        push_ratings_snapshot(row)
        return f"<p style='color:#666;font-size:13px;'>{line}{avg}</p>"
    except Exception as e:
        print(f"[ratings] failed: {_err(e)}")
        return ""


# ── Google bill (Gemini) ────────────────────────────────────────────────────
# Google bills every search a Gemini 3 model runs (since 2026-12-01), and it has
# no API for the bill. The billing export writes it to BigQuery (project
# wristlog-488706, dataset billing_export); this reads the last 45 days with a
# read-only service-account key, keeps one row per day in google_cost_daily
# (admin Traffic tab, sql/2026-12-11-google-cost-daily.sql) and adds a line to
# the email. Google is about a day behind and restates recent days, so every
# run rewrites the whole window. Days are Pacific time, as on Google's invoice.
GOOGLE_BILLING_KEY = os.path.expanduser("~/.config/wrotate/google-billing.json")
GOOGLE_BILLING_DATASET = "billing_export"
GOOGLE_COST_DAYS = 45


def google_cost_days(rows):
    """Export rows (day, sku, cost, credits, usage) -> one dict per day, newest
    first. Costs are after credits; `searches` counts free searches too."""
    days = {}
    for r in rows:
        d = days.setdefault(r["day"], {"day": r["day"], "total": 0.0,
                                       "search_cost": 0.0, "searches": 0, "by_sku": {}})
        net = float(r.get("cost") or 0) + float(r.get("credits") or 0)
        sku = r.get("sku") or "unknown"
        d["total"] += net
        if "search query" in sku.lower():
            d["search_cost"] += net
            d["searches"] += int(round(float(r.get("usage") or 0)))
        if abs(net) >= 0.00005:
            d["by_sku"][sku] = round(d["by_sku"].get(sku, 0) + net, 4)
    out = sorted(days.values(), key=lambda d: d["day"], reverse=True)
    for d in out:
        d["total"] = round(d["total"], 4)
        d["search_cost"] = round(d["search_cost"], 4)
    return out


def google_cost_line(days, yday):
    """The email line. `days` newest first; `yday` is the day the report covers."""
    if not days:
        return "Google bill: the billing export has no data yet."
    latest = days[0]
    month = sum(d["total"] for d in days if d["day"][:7] == latest["day"][:7])
    # How far behind, in days. A day or so is normal; more than 3 means the export
    # is still loading its history or has stopped, and the line must say so: on
    # 2026-12-12 a 19-day-old figure read as yesterday's bill.
    from datetime import datetime   # local: the tests run this function on its own
    try:
        behind = (datetime.strptime(yday, "%Y-%m-%d") - datetime.strptime(latest["day"], "%Y-%m-%d")).days
    except ValueError:
        behind = 0
    late = ("" if behind <= 0 else " (Google is behind)" if behind <= 3
            else f" (Google is {behind} days behind: the export is still loading or has stopped)")
    # "month so far" only when it is the month the report is about.
    so_far = ("month so far" if latest["day"][:7] == yday[:7]
              else datetime.strptime(latest["day"][:7], "%Y-%m").strftime("%B") + " up to that day")
    return (f"Google bill: ${latest['total']:.2f} on {latest['day']}{late}, "
            f"{latest['searches']:,} searches (${latest['search_cost']:.2f}) "
            f"· {so_far} ${month:.2f}")


def _b64url(raw):
    import base64
    return base64.urlsafe_b64encode(raw).rstrip(b"=")


def google_token(key):
    """Access token for the service account: a JWT signed with its key (openssl)."""
    import tempfile
    now = int(time.time())
    msg = (_b64url(json.dumps({"alg": "RS256", "typ": "JWT"}).encode()) + b"." +
           _b64url(json.dumps({
               "iss": key["client_email"], "aud": key["token_uri"],
               "scope": "https://www.googleapis.com/auth/bigquery.readonly",
               "iat": now, "exp": now + 600}).encode()))
    fd, path = tempfile.mkstemp()
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w") as fh:
            fh.write(key["private_key"])
        sig = subprocess.run(["openssl", "dgst", "-sha256", "-sign", path],
                             input=msg, capture_output=True, check=True, timeout=30).stdout
    finally:
        os.unlink(path)
    res = curl_json(key["token_uri"], method="POST",
                    headers=["Content-Type: application/x-www-form-urlencoded"],
                    body=urllib.parse.urlencode({
                        "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
                        "assertion": (msg + b"." + _b64url(sig)).decode()}))
    return res.get("access_token")


def fetch_google_cost():
    """Per-day, per-SKU rows from the billing export. None = not set up or
    unreadable; [] = the export has written nothing yet."""
    if not os.path.exists(GOOGLE_BILLING_KEY):
        return None
    with open(GOOGLE_BILLING_KEY) as fh:
        key = json.load(fh)
    token = google_token(key)
    if not token:
        return None
    base = f"https://bigquery.googleapis.com/bigquery/v2/projects/{key['project_id']}"
    auth = [f"Authorization: Bearer {token}", "Content-Type: application/json"]
    tables = curl_json(f"{base}/datasets/{GOOGLE_BILLING_DATASET}/tables", headers=auth)
    if "error" in tables:
        print(f"[google] {str(tables['error'])[:200]}")
        return None
    names = [t["tableReference"]["tableId"] for t in tables.get("tables", [])
             if t["tableReference"]["tableId"].startswith("gcp_billing_export_v1_")]
    if not names:
        return []
    sql = f"""SELECT FORMAT_DATE('%F', DATE(usage_start_time, 'America/Los_Angeles')) AS day,
        sku.description AS sku, SUM(cost) AS cost,
        SUM(IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) c), 0)) AS credits,
        SUM(usage.amount) AS usage
      FROM `{key['project_id']}.{GOOGLE_BILLING_DATASET}.{names[0]}`
      WHERE usage_start_time >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL {GOOGLE_COST_DAYS} DAY)
      GROUP BY 1, 2"""
    res = curl_json(f"{base}/queries", headers=auth, method="POST",
                    body=json.dumps({"query": sql, "useLegacySql": False,
                                     "timeoutMs": 50000, "maxResults": 10000}))
    if "error" in res or not res.get("jobComplete"):
        print(f"[google] query failed: {str(res.get('error', 'not complete'))[:200]}")
        return None
    cols = [f["name"] for f in res["schema"]["fields"]]
    return [dict(zip(cols, [c["v"] for c in row["f"]])) for row in res.get("rows", [])]


def upsert_days(table, rows):
    """Upsert rows keyed by `day` into a cost table with the service-role key.

    Asks for the rows back: an empty reply is not JSON, and an error comes back
    as an object, so anything but a list means nothing was saved."""
    url, key = supabase_creds()
    if not url or not key or not rows:
        return False
    res = curl_json(
        f"{url}/rest/v1/{table}?on_conflict=day&select=day",
        headers=[f"apikey: {key}", f"Authorization: Bearer {key}",
                 "Content-Type: application/json",
                 "Prefer: resolution=merge-duplicates,return=representation"],
        method="POST",
        body=json.dumps(rows),
    )
    if not isinstance(res, list):
        raise RuntimeError(f"{table} not saved: {str(res)[:300]}")
    return True


def push_google_cost(days):
    stamp = datetime.now(timezone.utc).isoformat()
    return upsert_days("google_cost_daily", [{**d, "updated_at": stamp} for d in days])


# Anthropic's cost report is usage before tax; the card is charged 10.5% sales
# tax on every credit purchase. The Cost tab stores what was paid, like its
# other columns (the Max plan row is $100 + tax too). The email stays pre-tax.
ANTHROPIC_SALES_TAX = 0.105


def push_anthropic_cost(daily):
    """Upsert the Anthropic API bill by day ({day: dollars}, tax added) for the admin Cost tab."""
    stamp = datetime.now(timezone.utc).isoformat()
    return upsert_days("anthropic_cost_daily",
                       [{"day": d, "total": round(v * (1 + ANTHROPIC_SALES_TAX), 4),
                         "updated_at": stamp}
                        for d, v in sorted(daily.items())])


def google_cost_section(yday):
    """Fetch + persist + format, fail-soft like ratings_section."""
    try:
        rows = fetch_google_cost()
        if rows is None:
            print("Google bill: not readable (no key, or the export could not be read)")
            return ("<p style='color:#888;font-size:12px;'>Google bill: could not be "
                    "read today.</p>")
        days = google_cost_days(rows)
        line = google_cost_line(days, yday)
        print(line)
        push_google_cost(days)
        return f"<p style='color:#666;font-size:13px;'>{line}</p>"
    except Exception as e:
        print(f"[google] failed: {_err(e)}")
        return ""


# ── AI factory ──────────────────────────────────────────────────────────────
# What the factory did yesterday and what waits for the owner, read from
# factory_items / factory_runs (sql/2026-12-19-factory.sql, ship record in
# sql/2026-12-20-factory-phase3.sql) with the service-role key. `ship` is
# written by the runner: auto (true = shipped with no tap), at (when it reached
# main), undo (once an undo started; undo.at when the undo reached main).
# "Yesterday" is the Pacific calendar day before the run, like the bills above.
FACTORY_READ_FAIL = "Factory: could not be read today."


def factory_lines(items, build_starts, now):
    """The Factory section as plain text lines: a heading, then one line each.

    items: factory_items rows ({status, ship}); build_starts: started_at of
    builder runs; now: an aware datetime (the run time). items or build_starts
    None means the read failed: the single FACTORY_READ_FAIL line. Nothing
    shipped, undone, waiting, stuck or built: [] (the section is left out).
    A time that cannot be read is skipped, never raised on.
    """
    import re as _re
    from datetime import datetime as _dt, timedelta as _td, timezone as _tz
    from zoneinfo import ZoneInfo
    if items is None or build_starts is None:
        return [FACTORY_READ_FAIL]
    pacific = ZoneInfo("America/Los_Angeles")
    yday = now.astimezone(pacific).date() - _td(days=1)

    def yesterday(iso):
        if not isinstance(iso, str):
            return False
        s = iso.strip()
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        # Postgres drops trailing zeros; Python 3.9 parses only 3 or 6 digits.
        s = _re.sub(r"\.(\d{1,6})", lambda m: "." + m.group(1).ljust(6, "0"), s)
        try:
            t = _dt.fromisoformat(s)
        except ValueError:
            return False
        if t.tzinfo is None:
            t = t.replace(tzinfo=_tz.utc)
        return t.astimezone(pacific).date() == yday

    def n(count, one, many):
        return f"{count} {one if count == 1 else many}"

    by_itself = by_tap = undone = plans = ready = stuck = 0
    for it in items:
        if not isinstance(it, dict):
            continue
        status = it.get("status")
        plans += status == "planned"
        ready += status == "ready"
        stuck += status == "stuck"
        ship = it.get("ship")
        if not isinstance(ship, dict):
            continue
        if yesterday(ship.get("at")):
            if ship.get("auto") in (True, "true"):
                by_itself += 1
            else:
                by_tap += 1
        undo = ship.get("undo")
        if isinstance(undo, dict) and yesterday(undo.get("at")):
            undone += 1
    builds = sum(1 for s in build_starts if yesterday(s))

    shipped = by_itself + by_tap
    if not (shipped or undone or plans or ready or stuck or builds):
        return []
    lines = ["Factory"]
    if shipped:
        how = [p for c, p in ((by_itself, f"{by_itself} by itself"),
                              (by_tap, f"{by_tap} by your tap")) if c]
        lines.append(f"  Shipped yesterday: {shipped} ({', '.join(how)})")
    if undone:
        lines.append(f"  Undone yesterday: {undone}")
    if plans or ready or stuck:
        waiting = [p for c, p in ((plans, n(plans, "plan to approve", "plans to approve")),
                                  (ready, n(ready, "change ready to ship",
                                            "changes ready to ship"))) if c]
        lines.append(f"  Waiting for you: {', '.join(waiting) or 'nothing'}")
        lines.append(f"  Stuck: {stuck}")
    if builds:
        lines.append(f"  Builds yesterday: {builds}")
    return lines


def factory_rows():
    """(items, build_starts) over REST with the service key; raises on any
    failure (a missing column before the Phase 3 SQL is a 400 here)."""
    url, key = supabase_creds()
    if not url or not key:
        raise RuntimeError("no Supabase service key")
    now = datetime.now(timezone.utc)
    week = (now - timedelta(days=8)).strftime("%Y-%m-%dT%H:%M:%SZ")
    days = (now - timedelta(days=3)).strftime("%Y-%m-%dT%H:%M:%SZ")

    def get(path):
        r = _curl(["-s", "-g", "--fail", "--max-time", "15"], f"{url}/rest/v1/{path}",
                  headers=[f"apikey: {key}", f"Authorization: Bearer {key}"],
                  timeout=20)
        if r.returncode != 0:
            raise RuntimeError(f"{path.split('?')[0]}: curl exit {r.returncode}")
        data = json.loads(r.stdout)
        if not isinstance(data, list):
            raise RuntimeError(f"{path.split('?')[0]}: not a list")
        return data

    # Waiting and stuck items whatever their age (they wait until the owner acts);
    # ship records only from the last 8 days.
    items = get("factory_items?select=status,ship&limit=1000"
                "&or=(status.in.(planned,ready,stuck),"
                f"and(ship.not.is.null,updated_at.gte.{week}))")
    runs = get(f"factory_runs?select=started_at&role=eq.builder"
               f"&started_at=gte.{days}&limit=1000")
    return items, [r.get("started_at") for r in runs if isinstance(r, dict)]


def factory_section():
    """Read + format, fail-soft: a failed read is one line, never a crash."""
    try:
        items, builds = factory_rows()
    except Exception as e:
        print(f"[factory] not readable: {_err(e)}")
        items = builds = None
    try:
        lines = factory_lines(items, builds, datetime.now(timezone.utc))
    except Exception as e:
        print(f"[factory] failed: {_err(e)}")
        lines = [FACTORY_READ_FAIL]
    for line in lines:
        print(line)
    if not lines:
        return ""
    if lines == [FACTORY_READ_FAIL]:
        return f"<p style='color:#888;font-size:12px;'>{FACTORY_READ_FAIL}</p>"
    return (f'<h3 style="margin-top:24px">{lines[0]}</h3>'
            f'<p style="font-size:13px;">{"<br>".join(l.strip() for l in lines[1:])}</p>')


def send_email(subject, html):
    auth = curl_json(
        f"{BASE_URL}/auth/v1/token?grant_type=password",
        headers=[f"apikey: {ANON_KEY}", "Content-Type: application/json"],
        method="POST",
        body=json.dumps({"email": AUTH_EMAIL, "password": AUTH_PASS}),
    )
    token = auth.get("access_token")
    if not token:
        print(f"[email] auth failed: {str(auth)[:200]}")
        return False
    curl_json(
        f"{BASE_URL}/functions/v1/send-report",
        headers=[f"Authorization: Bearer {token}", "Content-Type: application/json"],
        method="POST",
        body=json.dumps({"to": REPORT_TO, "subject": subject, "html": html}),
    )
    print(f"[email] sent to {REPORT_TO}")
    return True


def main():
    key = admin_key()
    if not key:
        raise RuntimeError(f"no Anthropic admin key at {ADMIN_KEY_FILE}")

    today = datetime.now(timezone.utc).date()
    yesterday = today - timedelta(days=1)
    yday = yesterday.strftime("%Y-%m-%d")
    since = (today - timedelta(days=DAYS)).strftime("%Y-%m-%dT00:00:00Z")

    daily = wrotate_daily_cost(key, since)
    try:   # admin Cost tab; must never cost the report itself
        push_anthropic_cost(daily)
    except Exception as e:
        print(f"[anthropic] cost table not updated: {_err(e)}")
    attr, searches = wrotate_attribution(key, since)

    y_total = daily.get(yday, 0.0)
    y_split = split_dollars(y_total, attr.get(yday, {}))
    y_searches = searches.get(yday, 0)
    total_14 = sum(daily.values())
    post_switch = yday >= GEMINI_SWITCH_DATE
    engines = engine_stats(yday, "watch-value") if post_switch else None
    # identify-watch runs the same gemini-first/claude-fallback shape and was
    # invisible here until 2026-08-19 — its fallbacks land in the merged Sonnet
    # bucket looking like ordinary traffic.
    id_engines = engine_stats(yday, "identify-watch") if post_switch else None

    print(f"=== WRotate API cost — {yday} ===")
    print(f"Billed yesterday: ${y_total:.2f}   ({DAYS}-day total ${total_14:.2f})")
    for k, v in sorted(y_split.items(), key=lambda x: -x[1]):
        print(f"   {k}: ${v:.2f}")
    if not post_switch:
        print(f"watch-value engine: Claude (pre-{GEMINI_SWITCH_DATE}, before the Gemini switch)")
    else:
        for lbl, st in (("watch-value", engines), ("identify-watch", id_engines)):
            if st is None:
                print(f"{lbl} engine: UNKNOWN — could not read the function logs")
            else:
                print(f"{lbl} engine: {st['gemini']} gemini, {st['claude']} claude fallback, "
                      f"{st.get('notfound', 0)} not found")
                for r in st["reasons"][:5]:
                    print(f"   ! {r}")
    print(f"web searches: {y_searches}  ({search_origin(y_searches, engines)})")
    ratings_html = ratings_section(today.strftime("%Y-%m-%d"))
    google_html = google_cost_section(yday)
    prs = open_autofix_prs()
    if prs is None:
        print("auto-fix PRs waiting: UNKNOWN — could not read the PR list")
    elif prs:
        print(f"auto-fix PRs waiting: {len(prs)} (oldest {prs[0]['days']}d)")
        for p in prs[:8]:
            print(f"   #{p['number']:<4} {p['days']:>4}d  {p['title'][:60]}")
    else:
        print("auto-fix PRs waiting: 0")

    rows = ""
    for day in sorted(daily):
        t = daily[day]
        flag = " ⚠️" if t >= SPIKE_USD else ""
        top = max(attr.get(day, {}).items(), key=lambda x: x[1])[0] if attr.get(day) else "—"
        rows += (f"<tr><td style='padding:3px 10px;'>{day}</td>"
                 f"<td style='padding:3px 10px;text-align:right;'>${t:.2f}{flag}</td>"
                 f"<td style='padding:3px 10px;text-align:right;'>{searches.get(day, 0)}</td>"
                 f"<td style='padding:3px 10px;color:#666;'>{top}</td></tr>")
        print(f"  {day}  ${t:6.2f}{flag}  searches={searches.get(day,0):>4}  top={top}")

    split_html = "".join(f"<li>{k}: <b>${v:.2f}</b></li>" for k, v in sorted(y_split.items(), key=lambda x: -x[1])) or "<li>no spend</li>"

    if not post_switch:
        engine_html = (f"watch-value ran on Claude this day &mdash; it predates the "
                       f"{GEMINI_SWITCH_DATE} switch to Gemini.")
    else:
        engine_html = ("<br>".join([engine_line("watch-value", engines),
                                    engine_line("identify-watch", id_engines)]))

    alerts = ""
    if post_switch:
        for lbl, st in (("watch-value", engines), ("identify-watch", id_engines)):
            kind = should_alert(st)
            if not kind:
                continue
            c = classify_failures(st["reasons"])
            total = st["gemini"] + st["claude"] + st.get("notfound", 0)
            if kind == "defect":
                shown = c["defect"]
                n = len(shown)
                headline = (f"<b>{lbl}: {n} Gemini failure{'s' if n != 1 else ''}.</b> "
                            "Not a stall &mdash; worth a look."
                            if n else
                            f"<b>{lbl} fell back to Claude on {st['claude']} of "
                            f"{total} calls with no failure logged.</b>")
            else:
                shown = c["transient"]
                headline = (f"<b>{lbl}: {len(shown)} of {total} calls stalled on "
                            f"Gemini, across {c['users']} accounts.</b> Several "
                            "accounts at once, so this is more than random stalls.")
            why = "".join(f"<li><code>{r}</code></li>" for r in shown[:5])
            alerts += (f"<p style='background:#f8d7da;border-left:4px solid #c00;padding:10px;'>"
                       f"{headline}</p>"
                       + (f"<ul style='font-size:12px;'>{why}</ul>" if why else ""))
    if y_total >= SPIKE_USD:
        alerts += (f"<p style='background:#fff3cd;border-left:4px solid #e0a800;padding:10px;'>"
                   f"<b>Spend spike: ${y_total:.2f}.</b> See the split above for the driver.</p>")

    html = f"""
    <h2>WRotate API cost — {yday}</h2>
    {alerts}
    <p style="font-size:20px;"><b>${y_total:.2f}</b> billed yesterday
    &nbsp;<span style="color:#666;font-size:14px;">· {DAYS}-day total ${total_14:.2f}</span></p>
    <h3>What drove it</h3><ul>{split_html}</ul>
    <p style="color:#666;font-size:13px;">{engine_html}</p>
    <p style="color:#888;font-size:12px;">Web searches: <b>{y_searches}</b>
    &mdash; {search_origin(y_searches, engines)}.</p>
    {google_html}
    {ratings_html}
    <h3>Last {DAYS} days</h3>
    <table style="border-collapse:collapse;font-family:monospace;font-size:13px;">
      <tr style="border-bottom:1px solid #ccc;">
        <th style="padding:3px 10px;text-align:left;">Day</th>
        <th style="padding:3px 10px;">Billed</th>
        <th style="padding:3px 10px;">Searches</th>
        <th style="padding:3px 10px;text-align:left;">Top driver</th></tr>
      {rows}
    </table>
    <p style="color:#888;font-size:12px;">WRotate workspace only. Claude Code is not
    included — it is covered by the flat Max subscription and is not billed.</p>
    """
    write_history(yday, y_total, y_searches, engines)
    html += autofix_html(prs)
    html += email_health()
    html += cron_health()
    html += jobs_health()
    html += factory_section()
    html += apple_secret_html(datetime.now().date())
    send_email(f"WRotate API cost — {yday}: ${y_total:.2f}", html)


def notify_failure(tb):
    try:
        day = datetime.now().strftime("%Y-%m-%d")
        send_email(
            f"⚠️ WRotate cost-report FAILED — {day}",
            f"<p>The daily cost report failed on {day}.</p>"
            f"<pre style='font-size:12px;background:#f5f5f5;padding:12px;overflow:auto;'>{tb}</pre>",
        )
    except Exception as e:
        print(f"[notify_failure] alert itself failed: {_err(e)}")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        tb = _scrub(traceback.format_exc())
        print(tb, file=sys.stderr)
        notify_failure(tb)
        sys.exit(1)
