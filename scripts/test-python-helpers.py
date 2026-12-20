#!/usr/bin/env python3
"""Tests for pure helpers in the scheduled-job scripts.

Run: npm run test:scripts   (or: python3 scripts/test-python-helpers.py)

These scripts are not importable as modules (they execute network work at
import), so each helper is extracted by source slice and exec'd in isolation —
the same technique used to verify the weekly guard against the real history file.
"""
import json
import os
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))


def _extract(path, start_marker, end_marker):
    src = open(os.path.join(HERE, path)).read()
    return src[src.index(start_marker):src.index(end_marker)]


class WeeklyReviewGuard(unittest.TestCase):
    """_already_ran_this_week — added after the LaunchAgent got RunAtLoad=true,
    so a sleeping Mac still produces the review but cannot produce two in a week.

    The first version split lines on tabs; the history file is JSON-per-line, so
    it silently never guarded. These lock the real format in."""

    def _guard(self, snap_file):
        ns = {"datetime": datetime, "timedelta": timedelta, "json": json, "SNAP_FILE": snap_file}
        # _week_anchor (Sunday-anchored weeks, added 2026-08-10) sits just above the guard.
        exec(_extract("weekly-measurement-review.py",
                      "def _week_anchor", "def _svc_headers("), ns)
        return ns["_already_ran_this_week"]

    def _with_lines(self, lines):
        fh = tempfile.NamedTemporaryFile("w", suffix=".log", delete=False)
        fh.write("".join(lines))
        fh.close()
        self.addCleanup(os.unlink, fh.name)
        return fh.name

    def test_true_when_an_entry_exists_for_this_iso_week(self):
        today = datetime.now().date().isoformat()
        f = self._with_lines([json.dumps({"date": today, "cum_users": 1}) + "\n"])
        self.assertTrue(self._guard(f)())

    def test_false_when_the_newest_entry_is_a_previous_week(self):
        old = (datetime.now() - timedelta(days=21)).date().isoformat()
        f = self._with_lines([json.dumps({"date": old}) + "\n"])
        self.assertFalse(self._guard(f)())

    def test_false_when_the_history_file_is_missing(self):
        self.assertFalse(self._guard("/nonexistent/history.log")())

    def test_ignores_blank_and_malformed_lines(self):
        today = datetime.now().date().isoformat()
        f = self._with_lines(["\n", "not json\n", '{"no_date": 1}\n',
                              json.dumps({"date": today}) + "\n"])
        self.assertTrue(self._guard(f)())

    def test_tab_separated_lines_do_not_satisfy_the_guard(self):
        # The exact bug in the first version: this format must NOT read as a hit.
        today = datetime.now().date().isoformat()
        f = self._with_lines([f"{today}\tcum_users=1\n"])
        self.assertFalse(self._guard(f)())


class TestAccountPassword(unittest.TestCase):
    """_test_account_password — moved out of four checked-in scripts."""

    def _fn(self, env_file):
        ns = {}
        exec(_extract("rollout-check.py",
                      "def _test_account_password", "\nAUTH_PASS ="), ns)
        fn = ns["_test_account_password"]
        # Point the helper at a temp file by patching expanduser for this call.
        import os as real_os
        orig = real_os.path.expanduser
        real_os.path.expanduser = lambda p: env_file if "test-account.env" in p else orig(p)
        self.addCleanup(lambda: setattr(real_os.path, "expanduser", orig))
        return fn

    def test_reads_the_config_file_when_present(self):
        fh = tempfile.NamedTemporaryFile("w", suffix=".env", delete=False)
        fh.write('WROTATE_TEST_PASS="from-file"\n')
        fh.close()
        self.addCleanup(os.unlink, fh.name)
        self.assertEqual(self._fn(fh.name)(), "from-file")

    def test_falls_back_to_the_env_var(self):
        os.environ["WROTATE_TEST_PASS"] = "from-env"
        self.addCleanup(os.environ.pop, "WROTATE_TEST_PASS", None)
        self.assertEqual(self._fn("/nonexistent/x.env")(), "from-env")

    def test_no_literal_fallback_after_rotation(self):
        # The old password was public in this repo; a missing config must not
        # silently fall back to anything (audit SEC-23-9, rotated 2026-09-25).
        os.environ.pop("WROTATE_TEST_PASS", None)
        self.assertEqual(self._fn("/nonexistent/x.env")(), "")



class EngineStatsInternalSplit(unittest.TestCase):
    """split_engine_rows — keeps internal-account traffic out of the alert.

    On 2026-08-27 the report cried "watch-value fell back to Claude on 1 of 8
    calls" when 5 of those 8, including the only fallback, were this assistant's
    diagnostics from the testuser account — which is in `internal_accounts`, the
    list every other metric already honours.
    """

    INT = "e0af1615-b151-4260-b6bd-c23e497efa6d"
    EXT = "b82f2ea6-1111-2222-3333-444455556666"

    def _split(self):
        ns = {"re": __import__("re")}
        exec(_extract("cost-report.py", "def split_engine_rows", "def engine_stats("), ns)
        return ns["split_engine_rows"]

    def test_internal_traffic_is_bucketed_away_from_the_alert(self):
        msgs = [
            f"[watch-value] user={self.EXT} Casio -> $1 engine=gemini",
            f"[watch-value] user={self.EXT} Omega -> $1 engine=gemini",
            f"[watch-value] user={self.EXT} Rolex -> $1 engine=gemini",
            f"[watch-value] user={self.INT} Gemini exception, falling back to Claude: aborted",
            f"[watch-value] user={self.INT} Seiko -> $1 engine=claude",
        ]
        ext, internal = self._split()(msgs, {self.INT})
        self.assertEqual((ext["gemini"], ext["claude"]), (3, 0))
        self.assertEqual(ext["reasons"], [], "an internal failure must not reach the alert")
        self.assertEqual((internal["gemini"], internal["claude"]), (0, 1))
        self.assertEqual(len(internal["reasons"]), 1)

    def test_not_found_is_counted_as_its_own_outcome(self):
        """watch-value has no second engine: engine=none is neither success nor fallback."""
        ext, _ = self._split()([
            f"[watch-value] user={self.EXT} Casio -> $1 engine=gemini",
            f"[watch-value] user={self.EXT} Gemini exception, not found: aborted",
            f"[watch-value] user={self.EXT} Seiko -> not found engine=none",
        ], {self.INT})
        self.assertEqual((ext["gemini"], ext["claude"], ext["notfound"]), (1, 0, 1))
        self.assertEqual(len(ext["reasons"]), 1)

    def test_unattributed_lines_count_as_external(self):
        """Logs from before the user= change, or any line we cannot attribute.

        These must stay visible: a missing id silently suppressing a real user's
        fallback would be worse than the false alarm this whole change fixes.
        """
        ext, internal = self._split()(
            ["[watch-value] Old line -> $1 engine=claude"], {self.INT})
        self.assertEqual(ext["claude"], 1)
        self.assertEqual(internal["claude"], 0)

    def test_unknown_internal_list_leaves_everything_external(self):
        """internal_user_ids() returning None means unknown, not 'nobody'."""
        ext, internal = self._split()(
            [f"[watch-value] user={self.INT} Seiko -> $1 engine=claude"], None)
        self.assertEqual(ext["claude"], 1)
        self.assertEqual(internal["claude"], 0)


class FallbackAlertThreshold(unittest.TestCase):
    """should_alert — a stall the fallback absorbed is not an incident.

    The report used to shout on any fallback at all, so three mornings in a row
    it raised a red banner over normal behaviour: 08-27 was this assistant's own
    test traffic, 08-28 was ONE Gemini stall that a user retried into, counted
    twice. Gemini stalls on ~1-2% of calls and Claude covers it. Parse failures
    and HTTP errors still page immediately — both times those showed up they
    were real bugs.
    """

    U1 = "user=7337041a-710f-40a3-a02e-98021bd0a230"
    U2 = "user=c707cfde-1111-2222-3333-444455556666"
    U3 = "user=787559e2-1111-2222-3333-444455556666"
    ABORT = "Gemini exception, falling back to Claude: The signal has been aborted"

    def _fn(self, name):
        ns = {"re": __import__("re")}
        exec(_extract("cost-report.py", "TRANSIENT_MARKERS =", "def engine_line("), ns)
        return ns[name]

    def _stall(self, user):
        return f"[watch-value] {user} {self.ABORT}"

    def test_one_users_stalls_do_not_alert(self):
        """2026-08-28 exactly: 2 of 15, both the same user, both absorbed."""
        st = {"gemini": 13, "claude": 2, "reasons": [self._stall(self.U1)] * 2}
        self.assertIsNone(self._fn("should_alert")(st))

    def test_three_affected_users_alert(self):
        st = {"gemini": 12, "claude": 3,
              "reasons": [self._stall(u) for u in (self.U1, self.U2, self.U3)]}
        self.assertEqual(self._fn("should_alert")(st), "transient")

    def test_one_accounts_batch_does_not_alert_whatever_the_rate(self):
        """2026-11-18 exactly: one member's 38-watch refresh, 2 unanswered (5.3%).

        One account meeting a busy minute at Google is one batch, not an outage.
        """
        NF = "[watch-value] {u} Gemini {k}, not found: {d}"
        st = {"gemini": 36, "claude": 0, "notfound": 2, "reasons": [
            NF.format(u=self.U1, k="exception", d="The signal has been aborted"),
            NF.format(u=self.U1, k="error", d="503 { upstream busy }")]}
        self.assertIsNone(self._fn("should_alert")(st))

    def test_two_accounts_over_five_percent_do_not_alert(self):
        st = {"gemini": 27, "claude": 3,
              "reasons": [self._stall(self.U1)] * 2 + [self._stall(self.U2)]}
        self.assertIsNone(self._fn("should_alert")(st))

    def test_not_found_lines_across_three_accounts_alert(self):
        st = {"gemini": 30, "claude": 0, "notfound": 3, "reasons": [
            f"[watch-value] {u} Gemini exception, not found: The signal has been aborted"
            for u in (self.U1, self.U2, self.U3)]}
        self.assertEqual(self._fn("should_alert")(st), "transient")

    def test_not_found_client_error_still_pages(self):
        st = {"gemini": 6, "claude": 0, "notfound": 1, "reasons": [
            f"[watch-value] {self.U1} Gemini error, not found: 400 bad request"]}
        self.assertEqual(self._fn("should_alert")(st), "defect")

    def test_low_volume_does_not_trip_the_rate(self):
        """1 of 3 is 33% but proves nothing — the rate needs volume behind it."""
        st = {"gemini": 2, "claude": 1, "reasons": [self._stall(self.U1)]}
        self.assertIsNone(self._fn("should_alert")(st))

    def test_parse_failure_still_alerts_immediately(self):
        """The boundingBox bug — one occurrence is worth surfacing."""
        st = {"gemini": 6, "claude": 1, "reasons": [
            "[identify-watch] Gemini exception: Unexpected token '}', "
            '..."ndingBox":}]}" is not valid JSON']}
        self.assertEqual(self._fn("should_alert")(st), "defect")

    def test_unexplained_fallback_is_treated_as_a_defect(self):
        """A fallback with no failure line: do not assume it was a stall."""
        st = {"gemini": 9, "claude": 1, "reasons": []}
        self.assertEqual(self._fn("should_alert")(st), "defect")

    def test_gemini_503_is_upstream_weather_not_a_defect(self):
        """2026-09-01: a 503 paged as a defect while Claude had already answered.

        "This model is currently experiencing high demand ... try again later" is
        the same class of event as a stall — Google is busy, the fallback covers
        it. One of them is not news.
        """
        st = {"gemini": 6, "claude": 1, "reasons": [
            f'[identify-watch] {self.U1} Gemini error: 503 {{ "error": {{ "code": 503, '
            '"message": "This model is currently experiencing high demand.", '
            '"status": "UNAVAILABLE" }} }}']}
        self.assertIsNone(self._fn("should_alert")(st))
        self.assertEqual(len(self._fn("classify_failures")(st["reasons"])["transient"]), 1)

    def test_rate_limit_and_gateway_errors_are_transient(self):
        for code in (429, 500, 502, 504):
            st = {"gemini": 6, "claude": 1,
                  "reasons": [f"[watch-value] {self.U1} Gemini error, falling back to "
                              f"Claude: {code} upstream"]}
            self.assertIsNone(self._fn("should_alert")(st), f"{code} should not page")

    def test_client_errors_still_page_on_the_first_one(self):
        """A 400/401/403 is ours — bad key, malformed request. Never absorb it."""
        for code in (400, 401, 403):
            st = {"gemini": 6, "claude": 1,
                  "reasons": [f"[watch-value] {self.U1} Gemini error, falling back to "
                              f"Claude: {code} bad request"]}
            self.assertEqual(self._fn("should_alert")(st), "defect", f"{code} must page")

    def test_clean_day_is_silent(self):
        self.assertIsNone(self._fn("should_alert")({"gemini": 15, "claude": 0, "reasons": []}))

    def test_unattributed_stalls_each_count_as_their_own_user(self):
        """Pre-user= log lines must not collapse into one 'user' and hide a spike."""
        st = {"gemini": 10, "claude": 3,
              "reasons": [f"[watch-value] {self.ABORT}"] * 3}
        self.assertEqual(self._fn("classify_failures")(st["reasons"])["users"], 3)
        self.assertEqual(self._fn("should_alert")(st), "transient")


class CurlHttpMethod(unittest.TestCase):
    """curl() must send the method it was asked for. Until 2026-09-07 it only
    added `-X` for POST, so the loop's first real experiment PATCH (2026-09-06,
    promoting tgknob_guardmode_0) went out as a POST with a body: PostgREST
    INSERTed a keyless row, hit the NOT NULL on `key`, and the Sunday review
    crashed before its email. These lock in the verb for every method."""

    def _curl(self, calls):
        class FakeProc:
            @staticmethod
            def run(cmd, check=True, timeout=60):
                calls.append(cmd)
                open(cmd[cmd.index("-o") + 1], "w").write("[]")
        ns = {"subprocess": FakeProc, "json": json, "TMP": tempfile.gettempdir()}
        exec(_extract("weekly-measurement-review.py", "def curl(", "def fetch_paginated("), ns)
        return ns["curl"]

    def _verb(self, cmd):
        return cmd[cmd.index("-X") + 1] if "-X" in cmd else None

    def test_patch_with_body_is_sent_as_patch(self):
        calls = []
        self._curl(calls)("https://x/rest/v1/experiments?key=eq.k", [], "PATCH", '{"status":"won"}')
        self.assertEqual(self._verb(calls[0]), "PATCH")
        self.assertIn('{"status":"won"}', calls[0])

    def test_post_and_delete_keep_their_verbs(self):
        calls = []
        c = self._curl(calls)
        c("https://x/a", [], "POST", "{}")
        c("https://x/b", [], "DELETE")
        self.assertEqual([self._verb(k) for k in calls], ["POST", "DELETE"])

    def test_get_sends_no_explicit_verb(self):
        calls = []
        self._curl(calls)("https://x/a", ["Range: 0-9"])
        self.assertIsNone(self._verb(calls[0]))
        self.assertNotIn("-d", calls[0])


class AnalyzeTuneDriftEcho(unittest.TestCase):
    """analyze() must hand the arm reader BOTH echo lines: [TGTUNE] (native) and
    [TGDRIFT] (JS drift gate, 2026-10-04 — native can't echo a knob it doesn't
    know, so the client writes its own line). Without the join, every drift-gate
    trial session reads as 'build lacks the knob' and the trial never fills."""

    def _analyze(self):
        ns = {"re": __import__("re")}
        exec(_extract("weekly-measurement-review.py", "def analyze(", "_ALGO_RE"), ns)
        return ns["analyze"]

    def test_tune_joins_tgtune_and_tgdrift(self):
        blob = ('[TGTUNE] regSkip=3 guardMode=1 confirmBand=999.0\n'
                '[TGDRIFT] driftBand=6.0 fires=1 drift2h=7.2\n'
                '{"stop_reason": "converged"}')
        tune = self._analyze()(blob)["tune"]
        self.assertIn("guardMode=1", tune)
        self.assertIn("driftBand=6.0", tune)

    def test_tune_without_drift_line_unchanged(self):
        blob = '[TGTUNE] regSkip=3 guardMode=1\n{"stop_reason": "user_stopped"}'
        tune = self._analyze()(blob)["tune"]
        self.assertIn("guardMode=1", tune)
        self.assertNotIn("TGDRIFT", tune)

    def test_tune_none_when_neither_line(self):
        self.assertIsNone(self._analyze()('{"stop_reason": "no_ticks"}')["tune"])


class GateCandidateLadders(unittest.TestCase):
    """The 2026-10-04 review dead-ended with 'nothing left but native' because the
    gate table held ONE value per knob. Knob VALUES are testable without a binary
    (they ride the session config / the JS drift gate), so threshold knobs carry a
    ladder of values — the picker then always has non-native candidates to walk."""

    def _candidates(self):
        ns = {}
        exec(_extract("weekly-measurement-review.py", "GATE_CANDIDATES = [", "def is_live_row("), ns)
        return ns["GATE_CANDIDATES"]

    def _by_label(self):
        return {label: pred for label, _desc, pred in self._candidates()}

    def test_ladder_labels_exist(self):
        labels = {label for label, _d, _p in self._candidates()}
        for want in ("tg_driftband=3", "tg_driftband=4", "tg_driftband=6", "tg_driftband=8",
                     "tg_driftband=10", "tg_driftband=12",
                     "tg_ampmin=110", "tg_ampmin=120", "tg_ampmin=135", "tg_ampmin=150",
                     "tg_gatemaxrej=0.3", "tg_gatemaxrej=0.5", "tg_gatemaxrej=0.7",
                     "tg_regband=10"):
            self.assertIn(want, labels)

    def test_thresholds_bind_per_row_not_to_the_last_loop_value(self):
        # The classic closure bug would make every ladder row test the final value.
        preds = self._by_label()
        v = {"drift2h": 5.0}
        self.assertTrue(preds["tg_driftband=3"](v))
        self.assertFalse(preds["tg_driftband=8"](v))
        v = {"amp": 120.0}
        self.assertFalse(preds["tg_ampmin=110"](v))
        self.assertTrue(preds["tg_ampmin=150"](v))
        self.assertTrue(preds["tg_ampmin=150"]({"amp": None}))
        v = {"gate_frac": 0.4}
        self.assertTrue(preds["tg_gatemaxrej=0.3"](v))
        self.assertFalse(preds["tg_gatemaxrej=0.7"](v))

    def test_no_duplicate_labels_except_the_two_confirmband_shadows(self):
        labels = [label for label, _d, _p in self._candidates()]
        dupes = {l for l in labels if labels.count(l) > 1}
        self.assertEqual(dupes, {"tg_confirmband=6"})


class GoogleCostHelpers(unittest.TestCase):
    """Google bill by day (added 2026-12-11). Covers turning billing-export rows
    into day rows and the email line; the BigQuery read and the upsert are IO."""

    def _ns(self):
        ns = {}
        exec(_extract("cost-report.py", "def google_cost_days", "def _b64url("), ns)
        return ns

    ROWS = [
        {"day": "2026-12-10", "sku": "Generate content search query gemini 3 paid one", "cost": "7.0", "credits": "0", "usage": "500"},
        {"day": "2026-12-10", "sku": "Generate content search query gemini 3 free", "cost": "0", "credits": None, "usage": "200"},
        {"day": "2026-12-10", "sku": "Generate content output token count gemini 3.8 flash text", "cost": "1.5", "credits": "-0.5", "usage": "400000"},
        {"day": "2026-12-11", "sku": None, "cost": "0.25", "credits": "0", "usage": None},
    ]

    def test_days_are_net_of_credits_and_count_free_searches(self):
        days = self._ns()["google_cost_days"](self.ROWS)
        self.assertEqual([d["day"] for d in days], ["2026-12-11", "2026-12-10"])
        d = days[1]
        self.assertEqual((d["total"], d["search_cost"], d["searches"]), (8.0, 7.0, 700))
        self.assertEqual(d["by_sku"], {"Generate content search query gemini 3 paid one": 7.0,
                                       "Generate content output token count gemini 3.8 flash text": 1.0})
        self.assertEqual(days[0]["by_sku"], {"unknown": 0.25})

    def test_email_line(self):
        ns = self._ns()
        days = ns["google_cost_days"](self.ROWS)
        self.assertEqual(ns["google_cost_line"]([], "2026-12-11"), "Google bill: the billing export has no data yet.")
        self.assertEqual(ns["google_cost_line"](days, "2026-12-11"),
                         "Google bill: $0.25 on 2026-12-11, 0 searches ($0.00) · month so far $8.25")
        self.assertIn("(Google is behind)", ns["google_cost_line"](days, "2026-12-12"))
        # More than 3 days: say how many, and name the month the total is for.
        late = ns["google_cost_line"](days, "2027-01-05")
        self.assertIn("(Google is 25 days behind: the export is still loading or has stopped)", late)
        self.assertIn("· December up to that day $8.25", late)
        self.assertNotIn("month so far", late)


class AppStoreRatingsHelpers(unittest.TestCase):
    """Daily App Store rating snapshot (added 2026-11-03).

    Apple exposes no rating dates anywhere — ASC shows only the current total —
    so judging the 10-10 direct-sheet change or the review_first_good_msr
    experiment needs a daily snapshot. These cover the pure parsing/formatting
    half; the iTunes fetch and the Supabase upsert are IO and stay untested.
    """

    def _ns(self):
        ns = {"json": json}
        exec(_extract("cost-report.py", "def parse_rating_lookup", "def fetch_ratings("), ns)
        return ns

    # ── parse_rating_lookup ── the iTunes lookup payload for one storefront

    def test_parses_count_and_average(self):
        got = self._ns()["parse_rating_lookup"](
            {"resultCount": 1, "results": [{"userRatingCount": 35, "averageUserRating": 4.86}]})
        self.assertEqual(got, {"count": 35, "avg": 4.86})

    def test_app_not_listed_in_storefront_is_none(self):
        self.assertIsNone(self._ns()["parse_rating_lookup"]({"resultCount": 0, "results": []}))
        self.assertIsNone(self._ns()["parse_rating_lookup"]({}))

    def test_missing_rating_fields_count_as_zero(self):
        got = self._ns()["parse_rating_lookup"]({"resultCount": 1, "results": [{"trackId": 1}]})
        self.assertEqual(got, {"count": 0, "avg": None})

    # ── prev_ratings_row ── baseline for the email's day-over-day delta

    def test_picks_the_newest_row_before_today(self):
        lines = [
            json.dumps({"date": "2026-10-30", "us": 33, "total": 39}),
            json.dumps({"date": "2026-11-01", "us": 35, "total": 41}),
            json.dumps({"date": "2026-11-03", "us": 36, "total": 43}),
        ]
        got = self._ns()["prev_ratings_row"](lines, "2026-11-03")
        self.assertEqual(got["date"], "2026-11-01")

    def test_same_day_rerun_ignores_todays_own_line(self):
        lines = [json.dumps({"date": "2026-11-03", "us": 36, "total": 43})]
        self.assertIsNone(self._ns()["prev_ratings_row"](lines, "2026-11-03"))

    def test_skips_blank_and_malformed_lines(self):
        lines = ["", "not json", json.dumps({"us": 1}),
                 json.dumps({"date": "2026-11-01", "us": 35, "total": 41})]
        got = self._ns()["prev_ratings_row"](lines, "2026-11-03")
        self.assertEqual(got["us"], 35)

    def test_none_when_no_history(self):
        self.assertIsNone(self._ns()["prev_ratings_row"]([], "2026-11-03"))

    # ── ratings_email_line ── the one-liner in the daily cost email

    def test_first_snapshot_has_no_deltas(self):
        line = self._ns()["ratings_email_line"](
            {"date": "2026-11-03", "us": 35, "total": 41, "avg_us": 4.86}, None)
        self.assertIn("US 35", line)
        self.assertIn("worldwide 41", line)
        self.assertIn("first snapshot", line)
        self.assertNotIn("+", line)

    def test_deltas_against_the_previous_snapshot(self):
        line = self._ns()["ratings_email_line"](
            {"date": "2026-11-03", "us": 36, "total": 43, "avg_us": 4.86},
            {"date": "2026-11-01", "us": 35, "total": 41})
        self.assertIn("US 36 (+1 since 2026-11-01)", line)
        self.assertIn("worldwide 43 (+2)", line)

    def test_zero_and_negative_deltas_are_shown_signed(self):
        line = self._ns()["ratings_email_line"](
            {"date": "2026-11-03", "us": 34, "total": 41, "avg_us": None},
            {"date": "2026-11-02", "us": 35, "total": 41})
        self.assertIn("US 34 (-1 since 2026-11-02)", line)
        self.assertIn("worldwide 41 (+0)", line)


class JobsFreshness(unittest.TestCase):
    """jobs_freshness — the Mac Mini dead-man's switch (audit R6).

    Every scheduled job leaves a fresh artifact when it runs; this pure half
    turns (label, mtime, limit) rows into fresh/stale verdicts for the daily
    cost email. The contract that matters: a MISSING artifact is stale, never
    silently fresh — the whole point is that a dead job must not look healthy.
    """

    def _fn(self):
        ns = {}
        exec(_extract("cost-report.py", "def jobs_freshness", "def jobs_health("), ns)
        return ns["jobs_freshness"]

    def test_fresh_and_stale_split_on_the_age_limit(self):
        now = 1_000_000.0
        rows = self._fn()([("daily", now - 2 * 3600, 30),
                           ("weekly", now - 9 * 24 * 3600, 192)], now)
        self.assertEqual([r["stale"] for r in rows], [False, True])
        self.assertAlmostEqual(rows[0]["age_h"], 2.0, places=2)

    def test_exactly_at_the_limit_is_still_fresh(self):
        now = 1_000_000.0
        rows = self._fn()([("j", now - 30 * 3600, 30)], now)
        self.assertFalse(rows[0]["stale"])

    def test_missing_artifact_is_stale_with_unknown_age(self):
        rows = self._fn()([("j", None, 30)], 1000.0)
        self.assertTrue(rows[0]["stale"])
        self.assertIsNone(rows[0]["age_h"])

    def test_future_mtime_from_clock_skew_reads_as_fresh_zero_age(self):
        now = 1_000_000.0
        rows = self._fn()([("j", now + 3600, 30)], now)
        self.assertFalse(rows[0]["stale"])
        self.assertEqual(rows[0]["age_h"], 0.0)


class CostReportSecrets(unittest.TestCase):
    """No secret of cost-report.py reaches a command line, an exception's text,
    its repr or a formatted traceback (cost.log and the failure email print
    them). Fake values only; curl is never run."""

    KEY = "fake-service-key-" + "a1b2c3d4"
    PASS = "fake-test-pass-" + "e5f6g7"
    TOKEN = "fake-access-token-" + "h8i9"

    def _ns(self, mode):
        import subprocess as real
        import time as _time
        import types
        import urllib.parse
        calls = []

        def run(cmd, **kw):
            calls.append((list(cmd), kw.get("input") or ""))
            if mode == "timeout":
                # Worst case: an exception whose text holds the command AND the input.
                raise real.TimeoutExpired(list(cmd) + [kw.get("input") or ""], kw.get("timeout"))
            return real.CompletedProcess(cmd, 7, "", "curl: (7) failed")

        fake = types.SimpleNamespace(
            run=run, TimeoutExpired=real.TimeoutExpired, SubprocessError=real.SubprocessError,
            CalledProcessError=real.CalledProcessError, CompletedProcess=real.CompletedProcess)
        ns = {
            "subprocess": fake, "json": json, "time": _time, "urllib": urllib,
            "os": os, "datetime": datetime, "timedelta": timedelta, "timezone": timezone,
            "TMP": tempfile.gettempdir(), "AUTH_PASS": self.PASS,
            "AUTH_EMAIL": "test@example.com", "ANON_KEY": "anon", "BASE_URL": "https://api.example.com",
            "REPORT_TO": "owner@example.com",
        }
        for a, b in (("def _curl_quote", "def admin_key"),
                     ("def _event_count", "# ── Mac Mini scheduled jobs"),
                     ("def factory_rows", "def factory_section("),
                     ("def send_email", "def main(")):
            exec(_extract("cost-report.py", a, b), ns)
        ns["admin_key"] = lambda: "fake-admin-key-" + "zz99"
        ns["supabase_creds"] = lambda: ("https://db.example.com", self.KEY)
        ns["supabase_access_token"] = lambda: self.TOKEN
        return ns, calls

    def assertClean(self, text):
        for bad in (self.KEY, self.PASS, self.TOKEN, "Authorization: Bearer", "fake-admin-key"):
            self.assertNotIn(bad, text)

    def _raises(self, fn):
        import traceback
        try:
            fn()
        except Exception as e:
            self.assertClean(str(e))
            self.assertClean(repr(e))
            self.assertClean(traceback.format_exc())
            self.assertIsNone(e.__cause__)
            self.assertIsNone(e.__context__)
            return e
        self.fail("no exception")

    def _quiet(self, fn):
        import contextlib
        import io
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            out = fn()
        return out, buf.getvalue()

    def test_curl_json_timeout_and_failure(self):
        for mode in ("timeout", "exit"):
            ns, calls = self._ns(mode)
            e = self._raises(lambda: ns["curl_json"](
                "https://db.example.com/rest/v1/x?select=id",
                headers=[f"apikey: {self.KEY}", f"Authorization: Bearer {self.KEY}"],
                method="POST", body=json.dumps({"password": self.PASS})))
            self.assertIn("db.example.com/rest/v1/x", str(e))
            self.assertNotIn("select=id", str(e))
            argv, stdin = calls[0]
            self.assertClean(" ".join(argv))            # nothing in the process list
            self.assertIn(self.KEY, stdin)              # it went to curl on stdin
            self.assertIn("-K", argv)

    def test_send_email_password_never_on_a_command_line(self):
        for mode in ("timeout", "exit"):
            ns, calls = self._ns(mode)
            self._raises(lambda: ns["send_email"]("subject", "<p>x</p>"))
            self.assertClean(" ".join(calls[0][0]))
            self.assertIn(self.PASS, calls[0][1])

    def test_factory_rows(self):
        for mode in ("timeout", "exit"):
            ns, calls = self._ns(mode)
            self._raises(ns["factory_rows"])
            self.assertClean(" ".join(calls[0][0]))

    def test_cron_and_email_health_print_nothing_secret(self):
        for mode in ("timeout", "exit"):
            ns, calls = self._ns(mode)
            out, log = self._quiet(ns["cron_health"])
            self.assertIn("check failed", out)
            self.assertClean(out + log)
            out, log = self._quiet(ns["email_health"])
            self.assertIn("check failed", out)
            self.assertClean(out + log)
            for argv, _ in calls:
                self.assertClean(" ".join(argv))

    def test_err_and_scrub(self):
        import subprocess
        ns, _ = self._ns("exit")
        e = subprocess.CalledProcessError(1, ["curl", "-H", f"apikey: {self.KEY}"])
        self.assertEqual(ns["_err"](e), "CalledProcessError")
        self.assertEqual(ns["_err"](subprocess.TimeoutExpired(["curl", self.KEY], 5)), "TimeoutExpired")
        self.assertEqual(ns["_err"](RuntimeError(f"bad {self.KEY} and {self.PASS}")),
                         "RuntimeError: bad [hidden] and [hidden]")
        self.assertClean(ns["_scrub"](f"{self.TOKEN} fake-admin-key-zz99 {self.KEY}"))
        # One unreadable secret source does not stop the others.
        ns["admin_key"] = lambda: (_ for _ in ()).throw(OSError("no file"))
        self.assertEqual(ns["_scrub"](self.KEY), "[hidden]")

    def test_curl_config_quoting(self):
        ns, _ = self._ns("exit")
        cfg = ns["_curl_config"](['a: "q" \\ b'], 'x"\n\\\t\ry')
        self.assertEqual(cfg, 'header = "a: \\"q\\" \\\\ b"\n'
                              'data-raw = "x\\"\\n\\\\\\t\\ry"\n')
        self.assertEqual(ns["_curl_config"](None, ""), "")


class FactorySection(unittest.TestCase):
    """The Factory lines in the daily cost email: what shipped, was undone and
    built yesterday (Pacific), what waits for the owner, what is stuck."""

    # 2026-12-20 09:15 Pacific = 17:15 UTC, so "yesterday" is 2026-12-19 Pacific.
    NOW = datetime(2026, 12, 20, 17, 15, tzinfo=timezone.utc)
    Y = "2026-12-19T18:00:00.12+00:00"          # yesterday, Pacific
    OLD = "2026-12-18T12:00:00Z"                # the day before
    LATE_UTC = "2026-12-20T07:30:00Z"           # 23:30 on the 19th, Pacific
    TODAY = "2026-12-20T16:00:00Z"              # 08:00 today, Pacific

    def _ns(self):
        ns = {}
        exec(_extract("cost-report.py", "FACTORY_READ_FAIL =", "def send_email("), ns)
        return ns

    def lines(self, items, builds=()):
        return self._ns()["factory_lines"](items, list(builds), self.NOW)

    def test_nothing_happened_and_nothing_waits_leaves_the_section_out(self):
        self.assertEqual(self.lines([]), [])
        self.assertEqual(self.lines(
            [{"status": "live", "ship": {"auto": True, "at": self.OLD}},
             {"status": "dropped", "ship": None}, {"status": "queued"}],
            [self.OLD, self.TODAY]), [])

    def test_full_section(self):
        items = [
            {"status": "live", "ship": {"auto": True, "at": self.Y}},
            {"status": "live", "ship": {"auto": True, "at": self.LATE_UTC}},
            {"status": "live", "ship": {"auto": False, "at": self.Y}},
            {"status": "dropped", "ship": {"auto": False, "at": self.OLD,
                                           "undo": {"at": self.Y}}},
            {"status": "planned"}, {"status": "planned"}, {"status": "ready"},
            {"status": "stuck", "ship": None},
        ]
        builds = [self.Y, self.LATE_UTC, self.Y, "2026-12-19T09:00:00Z", self.TODAY, self.OLD]
        self.assertEqual(self.lines(items, builds), [
            "Factory",
            "  Shipped yesterday: 3 (2 by itself, 1 by your tap)",
            "  Undone yesterday: 1",
            "  Waiting for you: 2 plans to approve, 1 change ready to ship",
            "  Stuck: 1",
            "  Builds yesterday: 4",
        ])

    def test_singular_and_plural(self):
        self.assertEqual(self.lines([{"status": "planned"}, {"status": "ready"},
                                     {"status": "ready"}])[1],
                         "  Waiting for you: 1 plan to approve, 2 changes ready to ship")
        self.assertEqual(self.lines([{"status": "ready"}])[1],
                         "  Waiting for you: 1 change ready to ship")

    def test_waiting_and_stuck_lines_show_together(self):
        self.assertEqual(self.lines([{"status": "stuck"}]),
                         ["Factory", "  Waiting for you: nothing", "  Stuck: 1"])
        self.assertEqual(self.lines([{"status": "planned"}]),
                         ["Factory", "  Waiting for you: 1 plan to approve", "  Stuck: 0"])

    def test_zero_lines_are_left_out(self):
        self.assertEqual(self.lines([{"status": "live", "ship": {"auto": "true", "at": self.Y}}]),
                         ["Factory", "  Shipped yesterday: 1 (1 by itself)"])
        self.assertEqual(self.lines([{"status": "live", "ship": {"at": self.Y}}]),
                         ["Factory", "  Shipped yesterday: 1 (1 by your tap)"])
        self.assertEqual(self.lines([], [self.Y]), ["Factory", "  Builds yesterday: 1"])
        # Undone yesterday, shipped the day before: only the undo line.
        self.assertEqual(self.lines([{"status": "dropped", "ship": {"at": self.OLD,
                                                                    "undo": {"at": self.Y}}}]),
                         ["Factory", "  Undone yesterday: 1"])

    def test_yesterday_is_the_pacific_day(self):
        # 23:30 Pacific on the 19th counts; 08:00 Pacific on the 20th does not.
        self.assertEqual(self.lines([], [self.LATE_UTC, self.TODAY]),
                         ["Factory", "  Builds yesterday: 1"])
        self.assertEqual(self.lines([], ["2026-12-19T07:30:00+00:00"]), [])  # 23:30 on the 18th, Pacific
        self.assertEqual(self.lines([], ["2026-12-19 12:00:00"]),           # no zone = UTC
                         ["Factory", "  Builds yesterday: 1"])

    def test_bad_times_and_rows_are_skipped_not_raised(self):
        items = [
            {"status": "live", "ship": {"auto": True, "at": "not a time"}},
            {"status": "live", "ship": {"auto": True, "at": None}},
            {"status": "live", "ship": {"auto": True, "at": 12345}},
            {"status": "live", "ship": {"auto": True}},
            {"status": "dropped", "ship": {"at": self.Y, "undo": {"at": "2026-13-40"}}},
            {"status": "dropped", "ship": {"at": self.OLD, "undo": "yes"}},
            {"status": "live", "ship": "broken"},
            "not a row", None,
        ]
        self.assertEqual(self.lines(items, [None, "", "garbage", 7]),
                         ["Factory", "  Shipped yesterday: 1 (1 by your tap)"])

    def test_failed_read_is_the_single_error_line(self):
        f = self._ns()["factory_lines"]
        self.assertEqual(f(None, [], self.NOW), ["Factory: could not be read today."])
        self.assertEqual(f([], None, self.NOW), ["Factory: could not be read today."])

    def test_section_html_and_a_failing_read_never_raises(self):
        import contextlib
        import io
        ns = self._ns()
        ns.update(datetime=datetime, timezone=timezone, _err=lambda e: type(e).__name__)

        def broken():
            raise RuntimeError("column factory_items.ship does not exist")
        ns["factory_rows"] = broken
        with contextlib.redirect_stdout(io.StringIO()):
            out = ns["factory_section"]()
        self.assertIn("Factory: could not be read today.", out)
        self.assertNotIn("<h3", out)

        ns["factory_rows"] = lambda: ([], [])
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(ns["factory_section"](), "")

        ns["factory_rows"] = lambda: ([{"status": "stuck"}], [])
        with contextlib.redirect_stdout(io.StringIO()):
            out = ns["factory_section"]()
        self.assertIn(">Factory</h3>", out)
        self.assertIn("Waiting for you: nothing<br>Stuck: 1", out)
        for bad in ("\u2014", "&mdash;"):
            self.assertNotIn(bad, out)


class AppleSecretCountdown(unittest.TestCase):
    """The daily email warns before the Apple sign-in secret expires."""

    def _fn(self):
        ns = {}
        exec(_extract("cost-report.py", "APPLE_SECRET_EXPIRES = ", "def ratings_email_line"), ns)
        return ns["apple_secret_html"]

    def test_silent_until_45_days_out(self):
        from datetime import date
        f = self._fn()
        self.assertEqual(f(date(2027, 3, 7), "2027-04-22"), "")
        self.assertIn("expires in 45 days", f(date(2027, 3, 8), "2027-04-22"))

    def test_red_in_the_last_two_weeks_and_after(self):
        from datetime import date
        f = self._fn()
        self.assertIn("#d29922", f(date(2027, 4, 1), "2027-04-22"))
        self.assertIn("#f85149", f(date(2027, 4, 8), "2027-04-22"))
        late = f(date(2027, 4, 25), "2027-04-22")
        self.assertIn("EXPIRED", late)
        self.assertIn("#f85149", late)


class TickArchiveRetention(unittest.TestCase):
    """scripts/tick_archive.py: 30 days in the database, everything on disk."""

    @classmethod
    def setUpClass(cls):
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "tick_archive", os.path.join(os.path.dirname(os.path.abspath(__file__)), "tick_archive.py"))
        cls.ta = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.ta)

    def test_cutoff_is_thirty_days_back(self):
        from datetime import datetime, timezone
        now = datetime(2026, 12, 12, 18, 0, 0, tzinfo=timezone.utc)
        self.assertEqual(self.ta.cutoff_iso(now), "2026-11-12T18:00:00")

    def test_summary_rows_are_never_deletable(self):
        rows = [{"id": 1, "messages": '{"type":"session_summary","user_id":"x"}'},
                {"id": 2, "messages": "[TGALGO] tick"},
                {"id": 3, "messages": None}]
        self.assertTrue(self.ta.is_summary(rows[0]["messages"]))
        self.assertFalse(self.ta.is_summary(None))
        self.assertEqual(self.ta.deletable_ids(rows), [2, 3])

    def test_a_row_not_on_disk_blocks_the_delete(self):
        self.assertEqual(self.ta.missing_from_archive([1, 2, 3], {1, 3}), [2])
        self.assertEqual(self.ta.missing_from_archive([1, 3], {1, 2, 3}), [])

    def test_merge_cuts_both_sides_at_the_watermark(self):
        archived = [{"id": 5, "created_at": "2026-07-30T00:00:00"},      # before the era
                    {"id": 10, "created_at": "2026-08-05T00:00:00"},
                    {"id": 12, "created_at": "2026-08-06T00:00:00"}]
        live = [{"id": 12, "created_at": "2026-08-06T00:00:00"},         # a kept summary, also on disk
                {"id": 20, "created_at": "2026-12-01T00:00:00"}]
        out = self.ta.merge_rows(archived, live, "2026-08-02T00:00:00", 12)
        self.assertEqual([r["id"] for r in out], [10, 12, 20])

    def test_chunks_and_months(self):
        self.assertEqual(self.ta.chunks([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]])
        self.assertEqual(self.ta.month_of({"created_at": "2026-09-14T03:00:00+00:00"}), "2026-09")
        self.assertEqual(self.ta.month_of({}), "unknown")


if __name__ == "__main__":
    unittest.main(verbosity=2)
