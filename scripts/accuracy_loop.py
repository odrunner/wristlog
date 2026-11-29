"""Self-healing accuracy loop — pure logic shared by the Sunday review.

Imported by scripts/weekly-measurement-review.py (deployed copy sits beside it in
~/.local/bin). No network here: everything is a function of session dicts and
experiment rows, so scripts/test-accuracy-loop.py can exercise every rule.

A knob trial is an `experiments` row keyed `tgknob_<knob>_<value>` (owner
'weekly_review'); the treatment arm runs the knob at <value>, control at the
fleet default. The arm a session ran under is read from its [TGTUNE] echo line —
log truth — never from the assignment table.
"""
import math
import re
from collections import defaultdict
from datetime import datetime, timedelta

# Fleet defaults (mirror index.html: PROV2_DEFAULTS + the _tgKnob literals). A won
# trial replaces its knob's default here via effective_defaults().
FLEET_DEFAULTS = {
    "tg_sigma": 0.0003, "tg_stabwin": 6, "tg_wallmin": 15, "tg_stabth": 3, "tg_maxwin": 16,
    "tg_agreeband": 12, "tg_lift": 52, "tg_ampmin": 90, "tg_confirmband": 999,
    "tg_guardmode": 1, "tg_gatemaxrej": 1, "tg_acquiremax": 15, "tg_periodfit": 2,
    "tg_driftband": 999,   # JS drift gate (2026-10-04); 999 = off
    "tg_regband": 999,     # JS estimate-agreement gate (2026-11-29): hold while |tg − reg| > band; 999 = off
    "tg_phaselock": 0,     # phase-locked tick selection; fleet OFF — the web payload has always sent false (field logs 2026-10-25: 2800/2800 sessions), the engine-source "default ON" never reached users
    "tg_stabfresh": 0,     # stability-honesty (TG_ENGINE_REV 2, builds 2.10+): 1 = fresh-only rate history + stable flag drops across rate gaps
    "tg_bphdecisive": 1.5, # auto-BPH noise gate (TG_ENGINE_REV 2, builds 2.10+): best candidate must beat runner-up by this ratio
}
# Knobs that belong to the precision preset: the client applies a trial on these only
# to users on the default ('balanced') preset, so the analysis must use the same
# population or a strict user's stabWin=8 would be read as treatment.
PRESET_KNOBS = {"tg_stabwin", "tg_wallmin", "tg_stabth", "tg_maxwin"}

# How each knob shows up in the [TGTUNE] echo. tgKnobs=σ/stabwin/wallmin/stabth.
_TUNE_FIELD = {
    "tg_sigma": ("tgKnobs", 0), "tg_stabwin": ("tgKnobs", 1), "tg_wallmin": ("tgKnobs", 2), "tg_stabth": ("tgKnobs", 3),
    "tg_maxwin": ("maxWin", None), "tg_agreeband": ("agreeBand", None), "tg_lift": ("lift", None),
    "tg_ampmin": ("ampMin", None), "tg_confirmband": ("confirmBand", None), "tg_guardmode": ("guardMode", None),
    "tg_gatemaxrej": ("gateMaxRej", None), "tg_acquiremax": ("acquireMax", None), "tg_periodfit": ("periodFit", None),
    # JS-side gate: echoed by the client in its own [TGDRIFT] line (native TGTUNE
    # can't know it); the weekly script hands tune_value both lines joined.
    "tg_driftband": ("driftBand", None),
    "tg_regband": ("regBand", None),     # same [TGDRIFT] line, sessions on the 2026-11-29 page or later
    # phaseLock=true/0.4 — Bool echo, present on every shipped build; tune_value maps
    # true/false to 1/0, so a tgknob_phaselock_1 trial reads arms without a new binary.
    "tg_phaselock": ("phaseLock", 0),
    # Android-port knobs (TG_ENGINE_REV 2): absent from pre-2.10 echoes → session_arm None.
    "tg_stabfresh": ("stabFresh", None), "tg_bphdecisive": ("bphDecisive", None),
}

# Decision rules (spec §3A)
MIN_CONV_PER_ARM = 60
MIN_USERS_PER_ARM = 15
PROMOTE_P = 0.05          # one-sided: treatment wrong-of-converged < control
REVERT_P = 0.20           # one-sided: treatment worse
GUARD_PP = 5.0            # guardrail: converged% or no-reading% worse by more than this
GUARD_P = 0.10
MAX_WEEKS = 3
START_ROLLOUT = 50


# ── keys ─────────────────────────────────────────────────────────────────
def parse_trial_key(key):
    """'tgknob_stabwin_8' → ('tg_stabwin', 8.0); 'tgknob_sigma_0p0005' → ('tg_sigma', 0.0005). None if not a trial key."""
    m = re.fullmatch(r"tgknob_([a-z]+)_(\d+(?:p\d+)?)", key or "")
    if not m:
        return None
    return "tg_" + m.group(1), float(m.group(2).replace("p", "."))


def trial_key(knob, value):
    v = float(value)
    s = str(int(v)) if v == int(v) else repr(v).replace(".", "p")
    return f"tgknob_{knob[3:] if knob.startswith('tg_') else knob}_{s}"


def parse_gate_label(label):
    """Gate-table knob label 'tg_stabwin=8' → ('tg_stabwin', 8.0); None for '(no knob)' rows."""
    m = re.fullmatch(r"(tg_[a-z]+)=([\d.]+)", (label or "").strip())
    return (m.group(1), float(m.group(2))) if m else None


# ── arms from the log ────────────────────────────────────────────────────
def tune_value(tune_line, knob):
    """The knob's effective value echoed in a [TGTUNE] line, or None when the build lacks it."""
    if not tune_line or knob not in _TUNE_FIELD:
        return None
    field, idx = _TUNE_FIELD[knob]
    m = re.search(rf"\b{field}=([^\s]+)", tune_line)
    if not m:
        return None
    raw = m.group(1)
    if idx is not None:
        parts = raw.split("/")
        if len(parts) <= idx:
            return None
        raw = parts[idx]
    if raw in ("true", "false"):   # Swift/Kotlin Bool echo (e.g. phaseLock=true/0.4)
        return 1.0 if raw == "true" else 0.0
    try:
        return float(raw)
    except ValueError:
        return None


def platform_of(tune_line):
    """'android' when the [TGTUNE] echo carries the Android-only model= token, 'ios' for any
    other echo, None when there is no echo at all. A knob trial that spans both platforms is
    judged pooled, but the report must show the split (the engines are 1:1 ports, the
    microphones and audio paths are not)."""
    if not tune_line:
        return None
    return "android" if re.search(r"\bmodel=", tune_line) else "ios"


def _close(a, b):
    return a is not None and b is not None and abs(a - b) <= 1e-6 * max(1.0, abs(b))


def session_arm(tune_line, knob, treat_value, control_value):
    """'treatment' | 'control' | None (build lacks the knob, or a third value — personal override)."""
    v = tune_value(tune_line, knob)
    if v is None:
        return None
    if _close(v, treat_value):
        return "treatment"
    if _close(v, control_value):
        return "control"
    return None


def effective_defaults(experiments):
    """Fleet defaults with every won tgknob_* trial folded in (a won trial serves
    treatment to 100%, so its value IS the control baseline for the next trial).
    An archived-won trial still serves (archive = tidy, not undo; sql/2026-10-25),
    so it folds in the same way — missing this is how tgknob_driftband_6's win was
    judged against the wrong baseline for two weeks."""
    d = dict(FLEET_DEFAULTS)
    for e in experiments or []:
        p = parse_trial_key(e.get("key"))
        won = e.get("status") == "won" or (e.get("status") == "archived" and e.get("archived_from") == "won")
        if p and won:
            d[p[0]] = p[1]
    return d


# ── stats ────────────────────────────────────────────────────────────────
def _norm_sf(z):
    """P(Z > z)."""
    return 0.5 * math.erfc(z / math.sqrt(2))


def two_prop_p_less(x_t, n_t, x_c, n_c):
    """One-sided p-value that the treatment proportion is LOWER than control. None if either arm is empty."""
    if not n_t or not n_c:
        return None
    pt, pc = x_t / n_t, x_c / n_c
    pool = (x_t + x_c) / (n_t + n_c)
    se = math.sqrt(pool * (1 - pool) * (1 / n_t + 1 / n_c))
    if se == 0:
        return 0.5
    return _norm_sf((pc - pt) / se)


def two_prop_p_less_by_user(users_t, users_c, num, den):
    """Same question as two_prop_p_less, with PEOPLE as the unit instead of sessions.

    users_*: one [n, conv, wrong_conv, none] row per person. num/den index the row. Every
    person with anything in the denominator gets ONE vote — their own num/den share — and
    the arms are compared on the average of those votes (two-sample z on the means, each
    arm's own variance). Someone with 300 sessions weighs the same as someone with 3, so
    one heavy user cannot settle a trial. None when an arm has under two such people (the
    caller then has no by-person reading and falls back to sessions)."""
    def est(users):
        xs = [u[num] / u[den] for u in users or [] if u[den]]
        k = len(xs)
        if k < 2:
            return None
        m = sum(xs) / k
        return m, sum((x - m) ** 2 for x in xs) / (k - 1.0) / k
    et, ec = est(users_t), est(users_c)
    if not et or not ec:
        return None
    se = math.sqrt(et[1] + ec[1])
    if se == 0:
        return 0.5
    return _norm_sf((ec[0] - et[0]) / se)


def _both(p_sessions, p_users):
    """A difference counts only when it shows up counting sessions AND counting people:
    the weaker (larger) of the two p-values decides. No by-person reading → sessions alone."""
    if p_sessions is None:
        return None
    return p_sessions if p_users is None else max(p_sessions, p_users)


def arm_table(sessions, knob, treat_value, control_value, since=None):
    """Bucket sessions into arms by their [TGTUNE] echo and count the outcomes.

    sessions: dicts with keys tune (str), uid, t (iso str), outcome ('sane'|'wrong'|'none'),
    conv (bool), precision (str|None). For a preset knob only 'balanced' sessions count.
    """
    arms = {a: dict(n=0, users=set(), conv=0, wrong_conv=0, none=0, sane=0) for a in ("control", "treatment")}
    per = {a: {} for a in arms}      # uid → [n, conv, wrong_conv, none]; a session with no uid is its own person
    for i, s in enumerate(sessions):
        if since and (s.get("t") or "") < since:
            continue
        if knob in PRESET_KNOBS and (s.get("precision") or "balanced") != "balanced":
            continue
        arm = session_arm(s.get("tune"), knob, treat_value, control_value)
        if not arm:
            continue
        a = arms[arm]
        u = per[arm].setdefault(s.get("uid") or ("anon", i), [0, 0, 0, 0])
        a["n"] += 1
        u[0] += 1
        if s.get("uid"):
            a["users"].add(s["uid"])
        if s.get("conv"):
            a["conv"] += 1
            u[1] += 1
            if s.get("outcome") == "wrong":
                a["wrong_conv"] += 1
                u[2] += 1
        if s.get("outcome") == "none":
            a["none"] += 1
            u[3] += 1
        if s.get("outcome") == "sane":
            a["sane"] += 1
    for name, a in arms.items():
        a["users"] = len(a["users"])
        # No ids leave this function — only each person's four counts, heaviest first.
        a["by_user"] = sorted(per[name].values(), key=lambda r: -r[0])
    return arms


def judge(arms, weeks_running):
    """Apply the decision rules to an arm table.

    Returns dict(verdict, action, reason, stats). verdict ∈ too_early | promote | revert |
    extend | inconclusive; action ∈ none | won | killed.
    """
    c, t = arms["control"], arms["treatment"]
    uc, ut = c.get("by_user"), t.get("by_user")
    N, CONV, WRONG, NONE = 0, 1, 2, 3
    # Each test is run twice — counting sessions, and counting people — and the weaker
    # answer decides (_both). Sessions alone let one heavy user settle a trial: on
    # 2026-11-29 one person supplied 114 of 192 wrong readings in tgknob_phaselock_1.
    ses = dict(
        p_primary=two_prop_p_less(t["wrong_conv"], t["conv"], c["wrong_conv"], c["conv"]),
        p_primary_worse=two_prop_p_less(c["wrong_conv"], c["conv"], t["wrong_conv"], t["conv"]),
        # guardrails: converged share (treatment lower = worse), no-reading share (treatment higher = worse)
        p_conv_worse=two_prop_p_less(t["conv"], t["n"], c["conv"], c["n"]),
        p_none_worse=two_prop_p_less(c["none"], c["n"], t["none"], t["n"]),
        p_none_better=two_prop_p_less(t["none"], t["n"], c["none"], c["n"]),
    )
    usr = dict(
        p_primary=two_prop_p_less_by_user(ut, uc, WRONG, CONV),
        p_primary_worse=two_prop_p_less_by_user(uc, ut, WRONG, CONV),
        p_conv_worse=two_prop_p_less_by_user(ut, uc, CONV, N),
        p_none_worse=two_prop_p_less_by_user(uc, ut, NONE, N),
        p_none_better=two_prop_p_less_by_user(ut, uc, NONE, N),
    ) if uc is not None and ut is not None else {}
    st = {k: _both(v, usr.get(k)) for k, v in ses.items()}
    st.update({k + "_sessions": v for k, v in ses.items()})
    st.update({k + "_users": usr.get(k) for k in ses})
    def pp(k, fmt="%.2f"):
        """p-value text: the deciding value, plus both readings when a by-person one exists."""
        if st[k + "_users"] is None:
            return "p=" + fmt % st[k]
        return ("p=" + fmt + " by sessions, " + fmt + " by people") % (st[k + "_sessions"], st[k + "_users"])
    def pct(x, n): return 100.0 * x / n if n else None
    st.update(
        wrong_c=pct(c["wrong_conv"], c["conv"]), wrong_t=pct(t["wrong_conv"], t["conv"]),
        conv_c=pct(c["conv"], c["n"]), conv_t=pct(t["conv"], t["n"]),
        none_c=pct(c["none"], c["n"]), none_t=pct(t["none"], t["n"]),
    )
    thin = (min(c["conv"], t["conv"]) < MIN_CONV_PER_ARM or min(c["users"], t["users"]) < MIN_USERS_PER_ARM)
    if thin:
        if weeks_running >= MAX_WEEKS:
            return dict(verdict="inconclusive", action="killed", stats=st,
                        reason=f"still under {MIN_CONV_PER_ARM} converged sessions / {MIN_USERS_PER_ARM} users per arm after {weeks_running} weeks")
        return dict(verdict="too_early", action="none", stats=st,
                    reason=f"needs ≥{MIN_CONV_PER_ARM} converged sessions and ≥{MIN_USERS_PER_ARM} users per arm "
                           f"(control {c['conv']}/{c['users']}, treatment {t['conv']}/{t['users']})")
    guard = []
    if st["conv_t"] is not None and st["conv_c"] - st["conv_t"] > GUARD_PP and (st["p_conv_worse"] or 1) < GUARD_P:
        guard.append(f"converged {st['conv_t']:.0f}% vs {st['conv_c']:.0f}%")
    if st["none_t"] is not None and st["none_t"] - st["none_c"] > GUARD_PP and (st["p_none_worse"] or 1) < GUARD_P:
        guard.append(f"no-reading {st['none_t']:.0f}% vs {st['none_c']:.0f}%")
    if guard:
        return dict(verdict="revert", action="killed", stats=st, reason="guardrail: " + ", ".join(guard))
    if st["wrong_t"] > st["wrong_c"] and (st["p_primary_worse"] or 1) < REVERT_P:
        return dict(verdict="revert", action="killed", stats=st,
                    reason=f"wrong-of-converged {st['wrong_t']:.0f}% vs {st['wrong_c']:.0f}% ({pp('p_primary_worse')})")
    if st["wrong_t"] < st["wrong_c"] and (st["p_primary"] or 1) < PROMOTE_P:
        return dict(verdict="promote", action="won", stats=st,
                    reason=f"wrong-of-converged {st['wrong_t']:.0f}% vs {st['wrong_c']:.0f}% ({pp('p_primary', '%.3f')}), guardrails held")
    # Second way to win (2026-11-29): clearly fewer no-readings, with the extra readings not
    # being wrong ones — wrong-of-converged no higher and a larger share of sane numbers.
    # Without it a knob that only helps people GET a reading could never be promoted.
    sane_c, sane_t = pct(c.get("sane", 0), c["n"]), pct(t.get("sane", 0), t["n"])
    if (st["none_t"] < st["none_c"] and (st["p_none_better"] or 1) < PROMOTE_P
            and st["wrong_t"] <= st["wrong_c"] and sane_t > sane_c):
        return dict(verdict="promote", action="won", stats=st,
                    reason=f"no-reading {st['none_t']:.0f}% vs {st['none_c']:.0f}% ({pp('p_none_better', '%.3f')}), "
                           f"wrong-of-converged not worse ({st['wrong_t']:.0f}% vs {st['wrong_c']:.0f}%), "
                           f"sane {sane_t:.0f}% vs {sane_c:.0f}%, guardrails held")
    if weeks_running >= MAX_WEEKS:
        return dict(verdict="inconclusive", action="killed", stats=st,
                    reason=f"no significant difference after {weeks_running} weeks "
                           f"({st['wrong_t']:.0f}% vs {st['wrong_c']:.0f}%, {pp('p_primary')}); a change that cannot show a win does not stay")
    return dict(verdict="extend", action="none", stats=st,
                reason=f"not decisive yet ({st['wrong_t']:.0f}% vs {st['wrong_c']:.0f}%, {pp('p_primary')}); week {weeks_running} of {MAX_WEEKS}")


def weeks_since(started_at, now):
    """Review weeks a trial has been running, counting the starting week as 1."""
    s = _parse(started_at)
    if not s:
        return 1
    return max(1, math.ceil(((now - s).total_seconds() / 86400) / 7))


def _parse(s):
    s = (s or "").replace("Z", "").replace("+00:00", "")
    if "." in s:
        head, frac = s.split(".", 1)
        s = f"{head}.{(frac + '000000')[:6]}"
    try:
        return datetime.fromisoformat(s)
    except ValueError:
        return None


# ── candidate selection ──────────────────────────────────────────────────
def pick_candidate(gate_rows, experiments, defaults, min_pb=15, max_pg=10, min_bb=10):
    """The next trial from the whole-era gate table. gate_rows: dicts with knob (label), desc,
    bb, gb, nb, ng, pb, pg, ratio. Skips rows without a real knob, rows whose value is already
    the fleet default (live), and any key that has ever been a trial (won/killed/archived/
    running/draft) — a reverted or refuted change is never retried. The gate table carries
    value LADDERS per knob (2026-10-05), so among qualifiers a never-trialed knob outranks
    another value of a knob that already had a trial (one bad outcome on a knob is evidence
    against its siblings); within each group the best separation wins."""
    tried = {e.get("key") for e in experiments or []}
    tried_knobs = {parse_trial_key(e.get("key"))[0] for e in experiments or [] if parse_trial_key(e.get("key"))}
    ok = []
    for r in gate_rows:
        kv = parse_gate_label(r.get("knob"))
        if not kv:
            continue
        knob, val = kv
        if _close(val, defaults.get(knob)):
            continue
        key = trial_key(knob, val)
        if key in tried:
            continue
        if r.get("pb") is None or r.get("pg") is None:
            continue
        if r["bb"] >= min_bb and r["pb"] >= min_pb and r["pg"] <= max_pg:
            ok.append((key, knob, val, r))
    ok.sort(key=lambda x: (x[1] in tried_knobs, -(x[3].get("ratio") or 0)))
    return ok[0] if ok else None


def running_trial(experiments):
    for e in experiments or []:
        if parse_trial_key(e.get("key")) and e.get("status") == "running":
            return e
    return None


# ── queued trials (picker fallback) ──────────────────────────────────────
# Trials the gate-table picker can never propose: native-engine fixes behind NEW knobs
# (dark default = today's behaviour) and toggles of an existing default with no gate-table
# row. When the gate table yields no candidate, the loop starts the first of these whose
# key was never tried and whose knob has enough recent echo adoption to fill both arms —
# a free slot never dead-ends while queued work exists (added 2026-11-08: that morning's
# run said "nothing started" while tgknob_stabfresh_1 was fillable at 93% REV-2 adoption).
# Order = priority. Remove an entry only once its trial has run (it then lives in the ledger).
QUEUED_TRIALS = [
    dict(key="tgknob_stabfresh_1",
         why="stability-honesty (TG_ENGINE_REV 2, shipped 2026-10-25): 1 = count only fresh tg "
             "computes toward stability + drop the flag across rate gaps. First in the queue — "
             "most user harm."),
    dict(key="tgknob_bphdecisive_2",
         why="auto-BPH noise gate (TG_ENGINE_REV 2, shipped 2026-10-25): best BPH candidate must "
             "beat the runner-up by this ratio (watch false-negatives on real 36000 watches)."),
    dict(key="tgknob_phaselock_1",
         why="phase-locked tick selection ON. Fleet control is OFF — the web payload has always "
             "sent phaseLock=false (field-verified 2026-10-25); every shipped build echoes and "
             "obeys phaseLock. After starting, recheck rollout-check.py's psBE= count (treatment "
             "sessions must still carry psBE= or [TGALGO)."),
]
# Adoption bar: the trailing 7 days alone must supply 1/MAX_WEEKS of the per-arm data bar.
# Starting on a thinner build ramp risks "thin after MAX_WEEKS → killed", which burns the
# key forever (a key that was ever a trial is never retried).
QUEUE_MIN_WEEK_CONV = math.ceil(2 * MIN_CONV_PER_ARM / MAX_WEEKS)
QUEUE_MIN_WEEK_USERS = 2 * MIN_USERS_PER_ARM


def knob_adoption(sessions, knob, since):
    """(converged sessions, distinct users) at/after `since` on builds whose [TGTUNE] echo
    carries the knob at all (any value) — the population that can fill a trial's arms."""
    conv, users = 0, set()
    for s in sessions:
        if since and (s.get("t") or "") < since:
            continue
        if tune_value(s.get("tune"), knob) is None:
            continue
        if s.get("conv"):
            conv += 1
        if s.get("uid"):
            users.add(s["uid"])
    return conv, len(users)


def queued_status(experiments, sessions, now):
    """Live state of every queued trial: dicts(key, knob, value, why, state, startable).
    state ∈ 'done' (key already ran — see the ledger) | 'ready' | 'waiting — …' (adoption)."""
    tried = {e.get("key") for e in experiments or []}
    since = (now - timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%S")
    out = []
    for q in QUEUED_TRIALS:
        knob, val = parse_trial_key(q["key"])
        conv, users = knob_adoption(sessions, knob, since)
        if q["key"] in tried:
            state, startable = "done", False
        elif conv >= QUEUE_MIN_WEEK_CONV and users >= QUEUE_MIN_WEEK_USERS:
            state, startable = "ready", True
        else:
            state, startable = (f"waiting — last 7 days: {conv} converged sessions "
                                f"(need ≥{QUEUE_MIN_WEEK_CONV}) / {users} users (need ≥{QUEUE_MIN_WEEK_USERS}) "
                                f"on builds echoing {knob}"), False
        out.append(dict(key=q["key"], knob=knob, value=val, why=q["why"], state=state, startable=startable))
    return out


def pick_queued(experiments, sessions, now):
    """The first startable queued trial (queue order = priority), or None."""
    for q in queued_status(experiments, sessions, now):
        if q["startable"]:
            return q
    return None


# ── step queue: the fallback that does not run dry ───────────────────────
# When the gate table proposes nothing and QUEUED_TRIALS is spent, the loop trials ONE
# STEP on a knob every shipped build already obeys: the next value above or below the live
# default on that knob's ladder. No prior evidence is claimed — the A/B is the evidence.
# A win moves the default (effective_defaults), which opens the next step from the new
# value; a loss closes that direction (a key is never retried) and the knob's other
# direction is tried on its next turn. Knobs take turns: the one with the fewest trials
# so far goes first, so no knob is walked while others are untouched.
# Ladders are kept inside ranges the engine has run at (the precision presets, the admin
# panel's step sizes) — a step is a small move, never a new regime. `first` is the
# direction tried first (+1 up, -1 down).
STEP_LADDERS = [
    dict(knob="tg_agreeband", ladder=[8, 10, 12, 14, 16], first=-1,
         why="how far the windows may disagree before the engine refuses a rate (s/d)"),
    dict(knob="tg_stabth", ladder=[2, 2.5, 3, 3.5, 4], first=-1,
         why="how still the rate must sit to count as stable (s/d; strict preset = 2, quick = 4)"),
    dict(knob="tg_sigma", ladder=[0.0002, 0.00025, 0.0003, 0.0004, 0.0005], first=-1,
         why="σ-gate width: how far a tick may sit from the fit before it is thrown out"),
    dict(knob="tg_acquiremax", ladder=[15, 20, 25, 30], first=1,
         why="how long the engine may keep trying to acquire before giving up (s) — aimed at no-readings"),
    dict(knob="tg_bphdecisive", ladder=[1.5, 2, 2.5, 3], first=1,
         why="auto-BPH: how clearly the best beat rate must beat the runner-up"),
    dict(knob="tg_wallmin", ladder=[15, 18, 21, 24], first=1,
         why="earliest moment a reading may settle (s); never below the 16 s window it has to fill"),
    dict(knob="tg_stabwin", ladder=[5, 6, 7, 8], first=1,
         why="how long the rate must stay still (s)"),
    dict(knob="tg_driftband", ladder=[3, 4, 6, 8, 10], first=1,
         why="drift gate band (s/d): hold a reading whose estimate is still moving"),
    dict(knob="tg_regband", ladder=[6, 8, 10, 15], first=-1,
         why="agreement gate band (s/d): hold a reading while the engine's two estimates disagree"),
]


def _ladder_steps(ladder, default, first):
    """The ladder values next to `default`, preferred direction first. A default that is off
    (999) or outside the ladder has no neighbours — stepping needs a live value to step from."""
    if default is None or default < ladder[0] - 1e-9 or default > ladder[-1] + 1e-9:
        return []
    below = [v for v in ladder if v < default and not _close(v, default)]
    above = [v for v in ladder if v > default and not _close(v, default)]
    up, down = (above[0] if above else None), (below[-1] if below else None)
    return [v for v in ((up, down) if first > 0 else (down, up)) if v is not None]


def step_status(experiments, defaults, sessions, now):
    """Every step the queue could take right now, in the order it would take them:
    dicts(key, knob, value, from_value, why, state, startable). Knobs with fewer past trials
    come first (ties: STEP_LADDERS order); within a knob, the preferred direction first."""
    tried = {e.get("key") for e in experiments or []}
    n_trials = defaultdict(int)
    for e in experiments or []:
        kv = parse_trial_key(e.get("key"))
        if kv:
            n_trials[kv[0]] += 1
    since = (now - timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%S")
    out = []
    for i, st in sorted(enumerate(STEP_LADDERS), key=lambda x: (n_trials[x[1]["knob"]], x[0])):
        knob, d = st["knob"], defaults.get(st["knob"])
        conv, users = knob_adoption(sessions, knob, since)
        for v in _ladder_steps(st["ladder"], d, st["first"]):
            key = trial_key(knob, v)
            if key in tried:
                continue
            # The shipped default was the control every earlier trial on this knob beat or
            # failed to beat; stepping back onto it would re-run a decided comparison.
            if not _close(d, FLEET_DEFAULTS.get(knob)) and _close(v, FLEET_DEFAULTS.get(knob)):
                continue
            if conv >= QUEUE_MIN_WEEK_CONV and users >= QUEUE_MIN_WEEK_USERS:
                state, startable = "ready", True
            else:
                state, startable = (f"waiting — last 7 days: {conv} converged sessions (need ≥{QUEUE_MIN_WEEK_CONV}) / "
                                    f"{users} users (need ≥{QUEUE_MIN_WEEK_USERS}) on builds echoing {knob}"), False
            out.append(dict(key=key, knob=knob, value=float(v), from_value=d, why=st["why"], state=state, startable=startable))
    return out


def pick_step(experiments, defaults, sessions, now):
    """The next startable step (see STEP_LADDERS), or None when every neighbour of every
    live default has been tried or lacks sessions."""
    for s in step_status(experiments, defaults, sessions, now):
        if s["startable"]:
            return s
    return None


def trial_name(knob, val, r=None):
    return f"{knob} = {val:g}" + (f" ({r['desc']})" if r else "")


# ── report text ──────────────────────────────────────────────────────────
def fmt_arm_table(arms):
    c, t = arms["control"], arms["treatment"]
    def pc(x, n): return "%.0f%%" % (100.0 * x / n) if n else "—"
    def row(label, cv, tv): return "%-26s%12s%12s" % (label, cv, tv)
    def top(a):
        """Share of the arm's sessions that came from its single heaviest user."""
        bu = a.get("by_user")
        return pc(bu[0][0], a["n"]) if bu and a["n"] else "—"
    def mean(a, num, den):
        """Each person one vote: the average of their own percentages."""
        xs = [u[num] / u[den] for u in a.get("by_user") or [] if u[den]]
        return "%.0f%%" % (100.0 * sum(xs) / len(xs)) if xs else "—"
    extra = [] if "by_user" not in c else [
        row("— counting people (one vote each):", "", ""),
        row("converged", mean(c, 1, 0), mean(t, 1, 0)),
        row("wrong-of-converged ★", mean(c, 2, 1), mean(t, 2, 1)),
        row("no reading", mean(c, 3, 0), mean(t, 3, 0)),
        row("heaviest user's sessions", top(c), top(t)),
    ]
    return [
        row("", "control", "treatment"),
        row("sessions / users", "%d / %d" % (c["n"], c["users"]), "%d / %d" % (t["n"], t["users"])),
        row("converged", pc(c["conv"], c["n"]), pc(t["conv"], t["n"])),
        row("wrong-of-converged ★", pc(c["wrong_conv"], c["conv"]), pc(t["wrong_conv"], t["conv"])),
        row("no reading", pc(c["none"], c["n"]), pc(t["none"], t["n"])),
        row("sane number", pc(c["sane"], c["n"]), pc(t["sane"], t["n"])),
    ] + extra


def fmt_ledger(experiments):
    rows = [e for e in experiments or [] if parse_trial_key(e.get("key"))]
    rows.sort(key=lambda e: (e.get("started_at") or e.get("created_at") or ""))
    if not rows:
        return ["  (no trials yet)"]
    out = []
    for e in rows:
        knob, val = parse_trial_key(e["key"])
        d = (e.get("decided_at") or "")[:10]
        s = (e.get("started_at") or "")[:10]
        verdict = ""
        ev = e.get("last_eval") or {}
        if isinstance(ev, dict) and ev.get("verdict"):
            verdict = f" — {ev['verdict']}"
        when = ("decided " + d) if d else "running"
        out.append("  %-11s%s=%g  %-9s%s%s" % (s or "—", knob, val, e.get("status"), when, verdict))
    return out
