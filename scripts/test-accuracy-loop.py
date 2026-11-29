#!/usr/bin/env python3
"""Tests for scripts/accuracy_loop.py — the Sunday job's judge/pick rules.
Run: npm run test:scripts   (or: python3 scripts/test-accuracy-loop.py)"""
import os, sys, unittest
from datetime import datetime
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import accuracy_loop as al

TUNE_25 = ("[TGTUNE] regSkip=3 wallMin=15.0 stabWin=15.0 tgKnobs=0.0003/6.0/15.0/3.0 maxWin=16.0 agreeBand=12.0 "
           "lift=52.0 periodFit=2 holdOnLock=true ampMin=90.0 confirmBand=999.0 guardMode=1 gateMaxRej=1.0 acquireMax=15.0")
TUNE_24 = "[TGTUNE] regSkip=3 tgKnobs=0.0003/6.0/15.0/3.0 maxWin=16.0 agreeBand=12.0 lift=53.0 periodFit=2 holdOnLock=true ampMin=90.0"


def sess(arm_tune, outcome, conv, uid="u1", t="2026-08-31T10:00:00", precision="balanced"):
    return dict(tune=arm_tune, outcome=outcome, conv=conv, uid=uid, t=t, precision=precision)


def arms(c_n, c_wrong, t_n, t_wrong, c_users=20, t_users=20, c_conv=None, t_conv=None, c_none=0, t_none=0):
    c_conv = c_n if c_conv is None else c_conv
    t_conv = t_n if t_conv is None else t_conv
    return {"control": dict(n=c_n, users=c_users, conv=c_conv, wrong_conv=c_wrong, none=c_none, sane=0),
            "treatment": dict(n=t_n, users=t_users, conv=t_conv, wrong_conv=t_wrong, none=t_none, sane=0)}


class Keys(unittest.TestCase):
    def test_parse_int_and_decimal(self):
        self.assertEqual(al.parse_trial_key("tgknob_stabwin_8"), ("tg_stabwin", 8.0))
        self.assertEqual(al.parse_trial_key("tgknob_sigma_0p0005"), ("tg_sigma", 0.0005))
        self.assertEqual(al.parse_trial_key("tgknob_guardmode_0"), ("tg_guardmode", 0.0))
    def test_rejects_non_trial_keys(self):
        for k in ("enhance_nudge", "tgknob_", "tgknob_stabwin", "tgknob_stabwin_x", None, ""):
            self.assertIsNone(al.parse_trial_key(k))
    def test_roundtrip(self):
        for knob, v in (("tg_stabwin", 8), ("tg_sigma", 0.0005), ("tg_guardmode", 0), ("tg_gatemaxrej", 0.5)):
            self.assertEqual(al.parse_trial_key(al.trial_key(knob, v)), (knob, float(v)))
    def test_gate_label(self):
        self.assertEqual(al.parse_gate_label("tg_stabwin=8"), ("tg_stabwin", 8.0))
        self.assertIsNone(al.parse_gate_label("(no knob)"))
        self.assertIsNone(al.parse_gate_label("(native, no knob)"))


class Arms(unittest.TestCase):
    def test_tune_values(self):
        self.assertEqual(al.tune_value(TUNE_25, "tg_stabwin"), 6.0)
        self.assertEqual(al.tune_value(TUNE_25, "tg_wallmin"), 15.0)
        self.assertEqual(al.tune_value(TUNE_25, "tg_sigma"), 0.0003)
        self.assertEqual(al.tune_value(TUNE_25, "tg_guardmode"), 1.0)
        self.assertEqual(al.tune_value(TUNE_25, "tg_maxwin"), 16.0)
        self.assertIsNone(al.tune_value(TUNE_24, "tg_guardmode"))    # 2.4 build lacks the knob
        self.assertIsNone(al.tune_value(None, "tg_stabwin"))
        self.assertIsNone(al.tune_value(TUNE_25, "tg_nonsense"))
        self.assertIsNone(al.tune_value("[TGTUNE] tgKnobs=0.0003/6.0", "tg_wallmin"))
        self.assertIsNone(al.tune_value("[TGTUNE] maxWin=abc", "tg_maxwin"))
    def test_android_trailing_cap_model_tokens(self):
        # Android engine appends " cap=<src> model=<model>" to [TGTUNE]; knob extraction must not care.
        android = TUNE_25 + " cap=AAudio model=Pixel 7"
        for knob in ("tg_stabwin", "tg_wallmin", "tg_sigma", "tg_guardmode", "tg_maxwin"):
            self.assertEqual(al.tune_value(android, knob), al.tune_value(TUNE_25, knob))
        self.assertEqual(al.tune_value(android, "tg_guardmode"), 1.0)
        self.assertEqual(al.session_arm(android, "tg_stabwin", 6.0, 15.0), "treatment")
    def test_phaselock_bool_echo(self):
        # Every shipped build echoes phaseLock=<Bool>/<window>; tune_value maps the Bool to
        # 1/0 so a tgknob_phaselock_1 trial reads arms without a new binary.
        pl = TUNE_25 + " phaseLock=false/0.4"
        self.assertEqual(al.tune_value(pl, "tg_phaselock"), 0.0)
        self.assertEqual(al.tune_value(pl.replace("phaseLock=false", "phaseLock=true"), "tg_phaselock"), 1.0)
        self.assertEqual(al.session_arm(pl, "tg_phaselock", 1.0, 0.0), "control")
        self.assertIsNone(al.tune_value(TUNE_25, "tg_phaselock"))

    def test_rev2_knob_tokens(self):
        # TG_ENGINE_REV 2 (2026-10-25) appends stabFresh= and bphDecisive=; pre-2.10 builds
        # lack them, so their sessions fall out of those trials' arms.
        rev2 = TUNE_25 + " stabFresh=1 bphDecisive=1.5"
        self.assertEqual(al.tune_value(rev2, "tg_stabfresh"), 1.0)
        self.assertEqual(al.tune_value(rev2, "tg_bphdecisive"), 1.5)
        self.assertIsNone(al.tune_value(TUNE_25, "tg_stabfresh"))
        self.assertIsNone(al.tune_value(TUNE_25, "tg_bphdecisive"))

    def test_platform_of(self):
        self.assertEqual(al.platform_of(TUNE_25), "ios")
        self.assertEqual(al.platform_of(TUNE_25 + " cap=vrec model=Pixel_7"), "android")
        self.assertIsNone(al.platform_of(None))

    def test_driftband_from_js_echo(self):
        # tg_driftband (2026-10-04) is a JS-side gate: the client appends its own
        # [TGDRIFT] line to the tick log (native TGTUNE can't know it), and the
        # weekly script hands tune_value the TGTUNE and TGDRIFT lines joined.
        drift = TUNE_25 + " [TGDRIFT] driftBand=6.0 fires=1 drift2h=7.2"
        self.assertEqual(al.tune_value(drift, "tg_driftband"), 6.0)
        self.assertIsNone(al.tune_value(TUNE_25, "tg_driftband"))   # pre-gate JS lacks the echo
        self.assertEqual(al.FLEET_DEFAULTS["tg_driftband"], 999)    # off by default; --start needs it
    def test_driftband_session_arm(self):
        treat = TUNE_25 + " [TGDRIFT] driftBand=6.0 fires=0 drift2h=0.4"
        ctl = TUNE_25 + " [TGDRIFT] driftBand=999.0 fires=0 drift2h=0.4"
        self.assertEqual(al.session_arm(treat, "tg_driftband", 6, 999), "treatment")
        self.assertEqual(al.session_arm(ctl, "tg_driftband", 6, 999), "control")
        self.assertIsNone(al.session_arm(TUNE_25, "tg_driftband", 6, 999))  # old JS: excluded
    def test_session_arm(self):
        self.assertEqual(al.session_arm(TUNE_25, "tg_guardmode", 0, 1), "control")
        self.assertEqual(al.session_arm(TUNE_25.replace("guardMode=1", "guardMode=0"), "tg_guardmode", 0, 1), "treatment")
        self.assertIsNone(al.session_arm(TUNE_24, "tg_guardmode", 0, 1))
        self.assertIsNone(al.session_arm(TUNE_25.replace("lift=52.0", "lift=57.0"), "tg_lift", 60, 52))  # personal override
    def test_arm_table_counts_and_filters(self):
        t = TUNE_25.replace("guardMode=1", "guardMode=0")
        S = [sess(TUNE_25, "wrong", True, "a"), sess(TUNE_25, "sane", True, "b"), sess(TUNE_25, "none", False, "b"),
             sess(t, "sane", True, "c"), sess(t, "wrong", True, "d"), sess(t, "none", False, "d"),
             sess(TUNE_24, "wrong", True, "e"),                                # no knob → dropped
             sess(TUNE_25, "wrong", True, "f", t="2026-08-01T00:00:00")]        # before start → dropped
        a = al.arm_table(S, "tg_guardmode", 0, 1, since="2026-08-30T00:00:00")
        self.assertEqual((a["control"]["n"], a["control"]["users"], a["control"]["conv"], a["control"]["wrong_conv"], a["control"]["none"], a["control"]["sane"]), (3, 2, 2, 1, 1, 1))
        self.assertEqual((a["treatment"]["n"], a["treatment"]["users"], a["treatment"]["conv"], a["treatment"]["wrong_conv"]), (3, 2, 2, 1))
    def test_preset_knob_uses_balanced_sessions_only(self):
        t8 = TUNE_25.replace("tgKnobs=0.0003/6.0/15.0/3.0", "tgKnobs=0.0003/8.0/15.0/3.0")
        S = [sess(t8, "sane", True, "a", precision="strict"), sess(t8, "sane", True, "b", precision="balanced"),
             sess(TUNE_25, "sane", True, "c", precision=None)]
        a = al.arm_table(S, "tg_stabwin", 8, 6)
        self.assertEqual(a["treatment"]["n"], 1)
        self.assertEqual(a["control"]["n"], 1)
        # a non-preset knob does not filter on precision
        a2 = al.arm_table([sess(TUNE_25, "sane", True, "a", precision="strict")], "tg_guardmode", 0, 1)
        self.assertEqual(a2["control"]["n"], 1)
    def test_effective_defaults_fold_in_won_trials(self):
        d = al.effective_defaults([{"key": "tgknob_stabwin_8", "status": "won"}, {"key": "tgknob_lift_60", "status": "killed"},
                                   {"key": "enhance_nudge", "status": "won"}])
        self.assertEqual(d["tg_stabwin"], 8.0)
        self.assertEqual(d["tg_lift"], 52)
        self.assertEqual(al.effective_defaults(None)["tg_guardmode"], 1)

    def test_effective_defaults_fold_in_archived_won(self):
        # Archive = tidy, not undo (sql/2026-10-25-archive-keeps-wins.sql): an archived-won
        # trial still serves, so it is still the control baseline.
        d = al.effective_defaults([
            {"key": "tgknob_driftband_6", "status": "archived", "archived_from": "won"},
            {"key": "tgknob_stabwin_8", "status": "archived", "archived_from": "killed"}])
        self.assertEqual(d["tg_driftband"], 6.0)
        self.assertEqual(d["tg_stabwin"], 6)


class Judge(unittest.TestCase):
    def test_too_early_then_inconclusive_when_thin(self):
        a = arms(30, 10, 30, 5)
        self.assertEqual(al.judge(a, 1)["verdict"], "too_early")
        self.assertEqual(al.judge(a, 1)["action"], "none")
        r = al.judge(a, al.MAX_WEEKS)
        self.assertEqual((r["verdict"], r["action"]), ("inconclusive", "killed"))
    def test_too_early_on_users(self):
        r = al.judge(arms(200, 60, 200, 30, c_users=14), 1)
        self.assertEqual(r["verdict"], "too_early")
    def test_promote_on_clear_win(self):
        r = al.judge(arms(150, 50, 150, 25), 1)   # 33% → 17%
        self.assertEqual((r["verdict"], r["action"]), ("promote", "won"))
        self.assertLess(r["stats"]["p_primary"], 0.05)
    def test_revert_when_worse(self):
        r = al.judge(arms(150, 40, 150, 55), 1)   # 27% → 37%
        self.assertEqual((r["verdict"], r["action"]), ("revert", "killed"))
    def test_guardrail_convergence_drop_beats_a_primary_win(self):
        # treatment blocks bad locks by blocking convergence altogether: conv 60% → 40%
        a = arms(300, 60, 300, 20, c_conv=180, t_conv=120)
        r = al.judge(a, 1)
        self.assertEqual(r["verdict"], "revert")
        self.assertIn("converged", r["reason"])
    def test_guardrail_no_reading_rise(self):
        a = arms(300, 60, 300, 40, c_conv=180, t_conv=170, c_none=60, t_none=110)
        r = al.judge(a, 1)
        self.assertEqual(r["verdict"], "revert")
        self.assertIn("no-reading", r["reason"])
    def test_extend_then_inconclusive(self):
        a = arms(120, 36, 120, 33)
        self.assertEqual(al.judge(a, 1)["verdict"], "extend")
        self.assertEqual(al.judge(a, 2)["verdict"], "extend")
        r = al.judge(a, 3)
        self.assertEqual((r["verdict"], r["action"]), ("inconclusive", "killed"))
    # ── people as well as sessions (2026-11-29) ──
    @staticmethod
    def _with_users(a, c_rows, t_rows):
        a["control"]["by_user"], a["treatment"]["by_user"] = c_rows, t_rows
        return a
    def test_one_heavy_user_cannot_revert_a_trial(self):
        # tgknob_phaselock_1 as it stood on 2026-11-29: by sessions the treatment looks worse
        # (40% vs 33%), but one person supplied 114 of its 192 wrong readings.
        c_rows = [[128, 6, 4, 111]] + [[9, 6, 1, 2], [9, 6, 3, 2]] * 18
        t_rows = [[320, 208, 114, 30]] + [[17, 8, 1, 5], [17, 8, 3, 5]] * 16
        tot = lambda rows, i: sum(r[i] for r in rows)
        a = self._with_users(arms(tot(c_rows, 0), tot(c_rows, 2), tot(t_rows, 0), tot(t_rows, 2), c_users=37, t_users=33,
                                  c_conv=tot(c_rows, 1), t_conv=tot(t_rows, 1), c_none=tot(c_rows, 3), t_none=tot(t_rows, 3)),
                             c_rows, t_rows)
        r = al.judge(a, 2)
        self.assertLess(r["stats"]["p_primary_worse_sessions"], al.REVERT_P)     # sessions alone would revert
        self.assertGreater(r["stats"]["p_primary_worse_users"], al.REVERT_P)     # people do not agree
        self.assertEqual((r["verdict"], r["action"]), ("extend", "none"))
        self.assertIn("by people", r["reason"])
    def test_one_heavy_user_cannot_promote_a_trial(self):
        c_rows = [[10, 10, 1, 0], [10, 10, 5, 0]] * 10
        t_rows = [[200, 200, 2, 0]] + ([[10, 10, 1, 0], [10, 10, 5, 0]] * 10)[:19]         # the win is one person's 200 clean readings
        tot = lambda rows, i: sum(r[i] for r in rows)
        a = self._with_users(arms(tot(c_rows, 0), tot(c_rows, 2), tot(t_rows, 0), tot(t_rows, 2)), c_rows, t_rows)
        r = al.judge(a, 1)
        self.assertLess(r["stats"]["p_primary_sessions"], al.PROMOTE_P)
        self.assertEqual(r["verdict"], "extend")
    def test_a_win_shared_by_everyone_still_promotes(self):
        c_rows = [[10, 10, 4, 0]] * 10 + [[10, 10, 3, 0]] * 10
        t_rows = [[10, 10, 1, 0]] * 10 + [[10, 10, 2, 0]] * 10
        tot = lambda rows, i: sum(r[i] for r in rows)
        a = self._with_users(arms(tot(c_rows, 0), tot(c_rows, 2), tot(t_rows, 0), tot(t_rows, 2)), c_rows, t_rows)
        r = al.judge(a, 1)
        self.assertEqual((r["verdict"], r["action"]), ("promote", "won"))
        self.assertIn("by people", r["reason"])
    def test_guardrail_needs_people_too(self):
        # no-reading looks far worse by sessions, but it is one person's 150 failed attempts
        c_rows = [[10, 8, 2, 1]] * 20
        t_rows = [[160, 8, 2, 151]] + [[10, 8, 2, 1]] * 19
        tot = lambda rows, i: sum(r[i] for r in rows)
        a = self._with_users(arms(tot(c_rows, 0), tot(c_rows, 2), tot(t_rows, 0), tot(t_rows, 2), c_conv=tot(c_rows, 1),
                                  t_conv=tot(t_rows, 1), c_none=tot(c_rows, 3), t_none=tot(t_rows, 3)), c_rows, t_rows)
        r = al.judge(a, 1)
        self.assertLess(r["stats"]["p_none_worse_sessions"], al.GUARD_P)
        self.assertNotEqual(r["verdict"], "revert")
    def test_by_user_p_helper(self):
        f = al.two_prop_p_less_by_user
        self.assertIsNone(f([[5, 5, 1, 0]], [[5, 5, 1, 0]] * 3, 2, 1))          # one person in an arm
        self.assertIsNone(f([[5, 0, 0, 5]] * 3, [[5, 5, 1, 0]] * 3, 2, 1))      # nothing converged
        self.assertIsNone(f([[5, 5, 1, 0]] + [[5, 0, 0, 5]] * 3, [[5, 5, 1, 0]] * 3, 2, 1))  # only one person converged
        self.assertIsNone(f(None, [[5, 5, 1, 0]] * 3, 2, 1))
        self.assertEqual(f([[5, 5, 1, 0]] * 3, [[5, 5, 1, 0]] * 3, 2, 1), 0.5)  # no spread at all
        self.assertLess(f([[10, 10, 1, 0], [10, 10, 2, 0]] * 8, [[10, 10, 6, 0], [10, 10, 5, 0]] * 8, 2, 1), 0.001)
        self.assertIsNone(al._both(None, 0.5))
        self.assertEqual(al._both(0.01, None), 0.01)
        self.assertEqual(al._both(0.01, 0.4), 0.4)
    def test_arm_table_keeps_per_person_counts_without_ids(self):
        t = TUNE_25.replace("guardMode=1", "guardMode=0")
        S = [sess(TUNE_25, "wrong", True, "a"), sess(TUNE_25, "sane", True, "b"), sess(TUNE_25, "none", False, "b"),
             sess(t, "none", False, None), sess(t, "none", False, None)]
        a = al.arm_table(S, "tg_guardmode", 0, 1)
        self.assertEqual(a["control"]["by_user"], [[2, 1, 0, 1], [1, 1, 1, 0]])   # heaviest first
        self.assertEqual(a["treatment"]["by_user"], [[1, 0, 0, 1], [1, 0, 0, 1]])  # no uid → each its own person
        L = al.fmt_arm_table(a)
        self.assertTrue(any("counting people" in ln for ln in L))
        self.assertEqual([ln for ln in L if "heaviest" in ln][0].split()[-2:], ["67%", "50%"])
    # ── second way to win: fewer no-readings (2026-11-29) ──
    def test_promote_on_fewer_no_readings_when_wrong_is_no_worse(self):
        a = arms(300, 40, 300, 44, c_conv=160, t_conv=200, c_none=120, t_none=70)   # wrong-of-conv 25% vs 22%
        a["control"]["sane"], a["treatment"]["sane"] = 130, 170
        r = al.judge(a, 1)
        self.assertEqual((r["verdict"], r["action"]), ("promote", "won"))
        self.assertIn("no-reading", r["reason"])
    def test_fewer_no_readings_does_not_win_when_they_became_wrong_readings(self):
        a = arms(300, 40, 300, 54, c_conv=160, t_conv=200, c_none=120, t_none=70)   # 25% vs 27%: slightly worse
        a["control"]["sane"], a["treatment"]["sane"] = 130, 150
        self.assertEqual(al.judge(a, 1)["verdict"], "extend")
        b = arms(300, 40, 300, 44, c_conv=160, t_conv=200, c_none=120, t_none=70)
        b["control"]["sane"], b["treatment"]["sane"] = 130, 120                      # fewer sane numbers
        self.assertEqual(al.judge(b, 1)["verdict"], "extend")
    def test_p_helpers(self):
        self.assertIsNone(al.two_prop_p_less(0, 0, 1, 10))
        self.assertEqual(al.two_prop_p_less(0, 10, 0, 10), 0.5)
        self.assertLess(al.two_prop_p_less(5, 100, 30, 100), 0.001)
    def test_weeks_since(self):
        now = datetime(2026, 9, 6, 8, 0)
        self.assertEqual(al.weeks_since("2026-08-30T20:00:00+00:00", now), 1)
        self.assertEqual(al.weeks_since("2026-08-23T08:00:00.123456+00:00", now), 2)
        self.assertEqual(al.weeks_since("garbage", now), 1)
        self.assertEqual(al.weeks_since(None, now), 1)


class Pick(unittest.TestCase):
    ROWS = [
        dict(knob="tg_guardmode=1", desc="guard", bb=66, gb=18, nb=376, ng=561, pb=18, pg=3, ratio=5.5),
        dict(knob="tg_stabwin=8", desc="stab", bb=101, gb=52, nb=376, ng=561, pb=27, pg=9, ratio=2.9),
        dict(knob="tg_gatemaxrej=0.5", desc="gate", bb=2, gb=2, nb=376, ng=561, pb=1, pg=0, ratio=1.5),
        dict(knob="tg_ampmin=135", desc="amp", bb=41, gb=44, nb=376, ng=561, pb=11, pg=8, ratio=1.4),
        dict(knob="(native, no knob)", desc="delta", bb=150, gb=43, nb=376, ng=561, pb=40, pg=8, ratio=5.2),
        dict(knob="tg_confirmband=6", desc="t1", bb=33, gb=90, nb=137, ng=300, pb=24, pg=30, ratio=0.8),
        dict(knob="tg_lift=60", desc="none", bb=1, gb=1, nb=376, ng=561, pb=None, pg=None, ratio=None),
    ]
    def test_skips_live_value_and_no_knob_rows(self):
        got = al.pick_candidate(self.ROWS, [], al.FLEET_DEFAULTS)
        self.assertEqual(got[0], "tgknob_stabwin_8")
    def test_never_retries_a_tried_key(self):
        tried = [{"key": "tgknob_stabwin_8", "status": "killed"}]
        self.assertIsNone(al.pick_candidate(self.ROWS, tried, al.FLEET_DEFAULTS))
    def test_won_value_becomes_live_and_is_skipped(self):
        won = [{"key": "tgknob_stabwin_8", "status": "won"}]
        d = al.effective_defaults(won)
        self.assertIsNone(al.pick_candidate(self.ROWS, won, d))
    def test_prefers_fresh_knob_over_killed_knobs_other_value(self):
        # 2026-10-05: the gate table carries value ladders, so a killed knob still
        # has untried values. A never-trialed knob goes first even at lower
        # separation — one bad outcome on a knob is evidence against its siblings.
        rows = [
            dict(knob="tg_driftband=4", desc="drift", bb=90, gb=30, nb=376, ng=561, pb=24, pg=5, ratio=4.5),
            dict(knob="tg_agreeband=6", desc="agree", bb=70, gb=30, nb=376, ng=561, pb=19, pg=5, ratio=3.5),
        ]
        tried = [{"key": "tgknob_driftband_6", "status": "killed"}]
        self.assertEqual(al.pick_candidate(rows, tried, al.FLEET_DEFAULTS)[0], "tgknob_agreeband_6")
    def test_killed_knobs_other_value_still_pickable_when_alone(self):
        rows = [dict(knob="tg_driftband=4", desc="drift", bb=90, gb=30, nb=376, ng=561, pb=24, pg=5, ratio=4.5)]
        tried = [{"key": "tgknob_driftband_6", "status": "killed"}]
        self.assertEqual(al.pick_candidate(rows, tried, al.FLEET_DEFAULTS)[0], "tgknob_driftband_4")
    def test_best_ratio_wins_among_qualifiers(self):
        rows = self.ROWS + [dict(knob="tg_agreeband=6", desc="x", bb=80, gb=30, nb=376, ng=561, pb=21, pg=5, ratio=4.0)]
        self.assertEqual(al.pick_candidate(rows, [], al.FLEET_DEFAULTS)[0], "tgknob_agreeband_6")
    def test_running_trial(self):
        ex = [{"key": "enhance_nudge", "status": "running"}, {"key": "tgknob_guardmode_0", "status": "running"}]
        self.assertEqual(al.running_trial(ex)["key"], "tgknob_guardmode_0")
        self.assertIsNone(al.running_trial([{"key": "tgknob_guardmode_0", "status": "won"}]))


class Queue(unittest.TestCase):
    """Queue fallback (2026-11-08): the loop starts a queued trial itself when the gate
    table yields nothing — a free slot never dead-ends while queued work exists."""
    NOW = datetime(2026, 11, 8, 8, 0, 0)
    REV2 = TUNE_25 + " phaseLock=false/0.4 stabFresh=0 bphDecisive=1.5"
    PL_ONLY = TUNE_25 + " phaseLock=false/0.4"

    def _fleet(self, tune, n=40, users=30, t="2026-11-05T10:00:00"):
        return [sess(tune, "sane", True, uid=f"u{i % users}", t=t) for i in range(n)]

    def test_rev2_ready_and_priority(self):
        # Enough REV-2 adoption → stabfresh (most user harm) outranks the always-ready phaselock.
        q = al.pick_queued([], self._fleet(self.REV2), self.NOW)
        self.assertEqual(q["key"], "tgknob_stabfresh_1")
        self.assertEqual((q["knob"], q["value"]), ("tg_stabfresh", 1.0))

    def test_falls_through_to_phaselock_without_rev2_adoption(self):
        q = al.pick_queued([], self._fleet(self.PL_ONLY), self.NOW)
        self.assertEqual(q["key"], "tgknob_phaselock_1")

    def test_tried_key_is_done_and_skipped(self):
        S = self._fleet(self.REV2)
        trials = [{"key": "tgknob_stabfresh_1", "status": "killed"}]
        st = {s["key"]: s for s in al.queued_status(trials, S, self.NOW)}
        self.assertEqual(st["tgknob_stabfresh_1"]["state"], "done")
        self.assertEqual(al.pick_queued(trials, S, self.NOW)["key"], "tgknob_bphdecisive_2")

    def test_adoption_bar(self):
        # 40 converged but only 10 users → waiting; 30 users but under 40 converged → waiting.
        for S in (self._fleet(self.REV2, n=40, users=10), self._fleet(self.REV2, n=30, users=30)):
            st = {s["key"]: s for s in al.queued_status([], S, self.NOW)}
            self.assertFalse(st["tgknob_stabfresh_1"]["startable"])
            self.assertIn("waiting", st["tgknob_stabfresh_1"]["state"])

    def test_only_the_trailing_week_counts(self):
        # A month-old burst of REV-2 sessions proves nothing about filling arms now.
        self.assertIsNone(al.pick_queued([], self._fleet(self.REV2, t="2026-10-01T10:00:00"), self.NOW))


class Steps(unittest.TestCase):
    NOW = datetime(2026, 11, 29, 16, 0)
    TUNE = ("[TGTUNE] tgKnobs=0.0003/6.0/15.0/3.0 maxWin=16.0 agreeBand=12.0 acquireMax=15.0 bphDecisive=2.0 "
            "[TGDRIFT] driftBand=6 fires=0 drift2h=1.0 regBand=999 regFires=0 regDelta=2.0")
    def S(self, tune=None, n=200, users=40):
        return [dict(tune=tune or self.TUNE, uid="u%d" % (i % users), t="2026-11-28T00:00:00", conv=True, outcome="sane")
                for i in range(n)]
    def test_ladder_neighbours(self):
        self.assertEqual(al._ladder_steps([8, 10, 12, 14], 12, -1), [10, 14])
        self.assertEqual(al._ladder_steps([8, 10, 12, 14], 12, 1), [14, 10])
        self.assertEqual(al._ladder_steps([8, 10, 12, 14], 14, 1), [12])       # top of the ladder: only down
        self.assertEqual(al._ladder_steps([8, 10, 12, 14], 8, -1), [10])
        self.assertEqual(al._ladder_steps([8, 10, 12, 14], 11, 1), [12, 10])   # between rungs
        self.assertEqual(al._ladder_steps([6, 8, 10], 999, -1), [])            # gate is off: nothing to step from
        self.assertEqual(al._ladder_steps([6, 8, 10], None, -1), [])
    def test_first_step_with_a_clean_slate(self):
        s = al.pick_step([], al.FLEET_DEFAULTS, self.S(), self.NOW)
        self.assertEqual((s["key"], s["from_value"]), ("tgknob_agreeband_10", 12))
    def test_knobs_take_turns_and_a_loss_closes_only_that_direction(self):
        ex = [{"key": "tgknob_agreeband_10", "status": "killed"}]
        st = al.step_status(ex, al.effective_defaults(ex), self.S(), self.NOW)
        keys = [x["key"] for x in st]
        self.assertEqual(keys[0], "tgknob_stabth_2p5")              # an untouched knob goes before agreeband's 2nd try
        self.assertIn("tgknob_agreeband_14", keys)                  # the other direction is still open
        self.assertNotIn("tgknob_agreeband_10", keys)               # never retried
    def test_a_win_moves_the_default_and_opens_the_next_step(self):
        ex = [{"key": "tgknob_agreeband_10", "status": "won"}]
        keys = [x["key"] for x in al.step_status(ex, al.effective_defaults(ex), self.S(self.TUNE.replace("agreeBand=12.0", "agreeBand=10.0")), self.NOW)]
        self.assertIn("tgknob_agreeband_8", keys)
        self.assertNotIn("tgknob_agreeband_12", keys)               # not back onto the default it just beat
    def test_never_steps_back_to_the_shipped_default(self):
        ex = [{"key": "tgknob_bphdecisive_2", "status": "archived", "archived_from": "won"}]
        keys = [x["key"] for x in al.step_status(ex, al.effective_defaults(ex), self.S(), self.NOW)]
        self.assertIn("tgknob_bphdecisive_2p5", keys)
        self.assertNotIn("tgknob_bphdecisive_1p5", keys)
    def test_gate_that_is_off_has_no_step_until_a_trial_turns_it_on(self):
        keys = [x["key"] for x in al.step_status([], al.FLEET_DEFAULTS, self.S(), self.NOW)]
        self.assertFalse([k for k in keys if "regband" in k or "driftband" in k])
        ex = [{"key": "tgknob_regband_10", "status": "won"}]
        keys = [x["key"] for x in al.step_status(ex, al.effective_defaults(ex), self.S(self.TUNE.replace("regBand=999", "regBand=10")), self.NOW)]
        self.assertIn("tgknob_regband_8", keys)
    def test_step_waits_for_sessions_that_echo_the_knob(self):
        thin = self.S(n=10, users=5)
        st = al.step_status([], al.FLEET_DEFAULTS, thin, self.NOW)
        self.assertTrue(st and all(not x["startable"] and x["state"].startswith("waiting") for x in st))
        self.assertIsNone(al.pick_step([], al.FLEET_DEFAULTS, thin, self.NOW))
    def test_every_step_key_round_trips_and_is_known_to_the_echo(self):
        for st in al.STEP_LADDERS:
            self.assertIn(st["knob"], al._TUNE_FIELD)
            self.assertIn(st["knob"], al.FLEET_DEFAULTS)
            self.assertEqual(st["ladder"], sorted(st["ladder"]))
            for v in st["ladder"]:
                self.assertEqual(al.parse_trial_key(al.trial_key(st["knob"], v)), (st["knob"], float(v)))
    def test_regband_echo_is_read_from_the_js_line(self):
        self.assertEqual(al.tune_value(self.TUNE, "tg_regband"), 999.0)
        self.assertEqual(al.session_arm(self.TUNE.replace("regBand=999", "regBand=10"), "tg_regband", 10, 999), "treatment")
        self.assertIsNone(al.session_arm("[TGTUNE] agreeBand=12.0 [TGDRIFT] driftBand=6 fires=0 drift2h=1.0", "tg_regband", 10, 999))


class Text(unittest.TestCase):
    def test_arm_table_and_ledger_render(self):
        L = al.fmt_arm_table(arms(10, 3, 12, 2, c_conv=8, t_conv=10))
        self.assertEqual(len(L), 6)
        self.assertIn("wrong-of-converged", L[3])
        self.assertIn("38%", L[3]); self.assertIn("20%", L[3])
        self.assertEqual(al.fmt_arm_table(arms(0, 0, 0, 0, c_users=0, t_users=0))[2].split()[-1], "—")
        led = al.fmt_ledger([{"key": "tgknob_confirmband_6", "status": "killed", "started_at": "2026-08-15T00:00:00", "decided_at": "2026-08-23T00:00:00", "last_eval": {"verdict": "refuted"}},
                             {"key": "tgknob_guardmode_0", "status": "running", "started_at": "2026-08-30T09:00:00"},
                             {"key": "enhance_nudge", "status": "running"}])
        self.assertEqual(len(led), 2)
        self.assertIn("refuted", led[0]); self.assertIn("running", led[1])
        self.assertEqual(al.fmt_ledger([]), ["  (no trials yet)"])
        self.assertIn("tg_stabwin = 8", al.trial_name("tg_stabwin", 8.0, {"desc": "d"}))


if __name__ == "__main__":
    unittest.main(verbosity=1)
