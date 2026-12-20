// WristLog — Extracted pure-logic functions for testability
// These are the core business logic functions extracted from app.html.

// Mirrors window.safeLS in index.html (audit finding R1): storage access can THROW
// rather than return null in locked-down browsers, so every read/write is guarded.
// Resolves globalThis.localStorage lazily on each call so tests can install their
// stub after this module is imported.
export const safeLS = {
  get available() {
    try { globalThis.localStorage.getItem('__probe__'); return true; } catch (e) { return false; }
  },
  get(k) {
    try { return globalThis.localStorage.getItem(k); } catch (e) { return null; }
  },
  set(k, v) {
    try { globalThis.localStorage.setItem(k, v); return true; } catch (e) { return false; }
  },
  remove(k) {
    try { globalThis.localStorage.removeItem(k); } catch (e) { /* ignore */ }
  },
};

// ══════════════════════════════════════════
//  UTILITIES
// ══════════════════════════════════════════

export function todayStr(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

// index.html picks this from the chosen language; the tests run the English app.
const I18N_LOCALE = 'en-US';

export function fmtDate(d) {
  const dt = new Date(d + 'T12:00:00');
  return dt.toLocaleDateString(I18N_LOCALE, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function fmtMonYear(d) {
  if (!d) return null;
  const dt = new Date(d + 'T12:00:00');
  return dt.toLocaleDateString(I18N_LOCALE, { month: 'short', year: 'numeric' });
}

export function addDaysStr(dateStr, delta) {
  const d = new Date(dateStr + 'T12:00:00'); // noon-anchored to avoid DST/midnight drift
  d.setDate(d.getDate() + delta);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Profile-load guard: only PGRST116 ("0 rows") from PostgREST means the
// profile row is genuinely absent. Any other error (expired JWT, network
// failure, 5xx) must NOT enter the auto-create path — creating there has
// overwritten a real user's username/display name/privacy settings before.
export function classifyProfileLoad(data, error) {
  if (data) return 'ok';
  if (!error || error.code === 'PGRST116') return 'missing';
  return 'error';
}

// The brand picker is NOT user-editable. What a user sees is the canonical list
// plus any non-canonical brand already present in their own collection — so a
// user who typed "Rolex op blue" keeps seeing it, and nobody else does.
export function buildBrandList(canonical, ownWatches, ownWishlist) {
  const out = [];
  const seen = new Set();
  const add = (raw) => {
    if (!raw) return;
    const n = String(raw).trim();
    if (!n) return;
    const k = n.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push(n);
  };
  // Canonical first so its spelling wins over a user's casing variant.
  for (const b of canonical || []) add(b);
  for (const w of ownWatches || []) add(w && w.brand);
  for (const w of ownWishlist || []) add(w && w.brand);
  return out.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

// The feedback title the auto-add-brand edge function parses. Deliberately NOT
// HTML-escaped: this goes into a form field's .value, and escaping turned
// "Marole & Wood" into "Marole &amp; Wood", which the function's
// isValidBrandName() rejects (';'), silently dropping the request.
// Must stay in sync with parseBrandRequest() in
// supabase/functions/auto-add-brand/lib.ts.
export function brandRequestTitle(name) {
  return `Please add "${String(name || '').trim()}" to the WRotate brand list.`;
}

// ── Admin → Traffic → "By Campaign" ────────────────────────────────────────
// Collapses subjects that vary per recipient into one campaign key, so they read
// as campaigns rather than dozens of one-off rows in "Older campaigns". Two
// families need this: per-actor social notifications ("masont mentioned you"),
// and campaigns whose subject line is personalized with the recipient's own
// watch ("A fun fact about your Seiko Sekonda" — the day-3 onboarding drip).
export const CAMPAIGN_FUNFACT_DRIP = 'A fun fact about your watch';
export const CAMPAIGN_WINBACK_FUNFACT = 'Your watches miss you';
// Emails tagged by their sender arrive keyed 'msg:<id>' instead of by subject
// (email_events.msg_key, sql/2026-11-13-email-msg-key.sql), because a subject
// may be written in the recipient's language. Each id maps onto the same row
// its English subject always landed in. An id missing here shows as itself.
const CAMPAIGN_MSG_KEYS = {
  follow: 'Connections', follow_request: 'Connections', follow_accepted: 'Connections',
  friend_request: 'Connections', friend_accepted: 'Connections', message_request: 'Connections',
  comment: 'Comments', comment_also: 'Comments',
  mention: 'Mentions',
  club_invite: 'Clubs', club_join_request: 'Clubs', club_join_accepted: 'Clubs', club_promoted: 'Clubs',
  wear_reminder: "What's on your wrist today?",
  remeasure_d7: 'Did it hold its rate?', remeasure_d3: 'Did it hold its rate?', remeasure_d14: 'Did it hold its rate?',
  share_comment: 'Comments on shared pages',
  wrist_test: 'Wear test reminders', wrist_test_expiring: 'Wear test reminders',
  // A broadcast with a queue row is counted under its label in the Broadcast rows, whatever its tag;
  // this row holds only one sent without the queue. Test sends and one-off cohort emails have their own.
  broadcast: 'Broadcasts sent directly', broadcast_test: 'Broadcast tests', cohort_blast: 'Cohort emails',
};
export function campaignSubject(subj) {
  if (typeof subj === 'string' && subj.startsWith('msg:')) {
    const k = subj.slice(4);
    // A translated onboarding drip is tagged drip_d<day>; it belongs in the
    // row of that day's English subject.
    const drip = /^drip_d(\d+)$/.exec(k);
    if (drip) {
      const i = CAMPAIGN_DRIP_DAYS.indexOf(+drip[1]);
      return i >= 0 ? CAMPAIGN_ONBOARDING[i] : subj;
    }
    return Object.prototype.hasOwnProperty.call(CAMPAIGN_MSG_KEYS, k) ? CAMPAIGN_MSG_KEYS[k] : subj;
  }
  const t = (subj || '').toLowerCase();
  if (t.includes('mentioned you')) return 'Mentions';
  if (t.includes('commented')) return 'Comments';
  // One bucket for the whole follow/friend graph. "accepted your friend
  // request" matches neither 'follow' nor 'close friend', so it used to escape
  // into "Older campaigns" as a lone 1-delivered row.
  if (t.includes('follow') || t.includes('friend request') || t.includes('close friend')) return 'Connections';
  // Anchored, not substring: the win-back broadcast subject also contains "fun
  // fact about", and folding it into the onboarding drip would double-count two
  // separate campaigns. Order doesn't matter given both are anchored, but the
  // anchors do.
  if (/^your watches miss you/.test(t)) return CAMPAIGN_WINBACK_FUNFACT;
  if (/^a fun fact about /.test(t)) return CAMPAIGN_FUNFACT_DRIP;
  return subj;
}

// The ten live onboarding drips, in send order (days below; expanded
// 2026-10-17, sql/2026-10-17-onboarding-drip-expansion.sql). The
// fun-fact entry is email_campaigns "Onboarding 2 — Start your streak" (subject
// "A fun fact about {{watchPhrase}}"), which replaced "Start tracking your
// wears" — that one is retired now and belongs in "Older campaigns" with its
// history. The day-5 share email deliberately uses a DIFFERENT subject from the
// 2026-08-28 broadcast ("Show your collection to anyone, with one link") so the
// two don't merge into one row.
const CAMPAIGN_ONBOARDING = [
  '3 things you can do with WRotate',
  'Add your first watch',
  CAMPAIGN_FUNFACT_DRIP,
  'What are your watches worth today?',
  'Look up any watch',
  'How accurate is your watch?',
  'See how every watch you own is running',
  'Two photos show how accurate your watch is',
  'Look up your own watch',
  'Let us fill in the details of your watches',
  'Add a watch with one photo',
];
// The day each of those drips is sent (email_campaigns.delay_days), same order.
// Retargeted 2026-11-21 (sql/2026-11-21-onboarding-drip-targeting.sql): each
// drip now has an audience, so no member receives all ten. Days 5, 12, 14 and 21
// were rewritten 2026-11-26 (sql/2026-11-26-onboarding-drip-rewrite.sql).
const CAMPAIGN_DRIP_DAYS = [1, 3, 4, 5, 6, 7, 9, 10, 12, 14, 21];
// Connections / Comments / Mentions — the recurring social notifications. Their
// own section: they are ongoing and comparable to each other, unlike finished sends.
const CAMPAIGN_NOTIFICATIONS = ['Connections', 'Comments', 'Mentions'];
// Scheduled system email that sends every day, forever — not a campaign with a
// beginning and an end. The wear reminder (send-wear-reminders, fired hourly by
// the send-wear-reminders-hourly cron and delivered when each user's LOCAL hour
// hits 5pm) has never been in broadcast_queue, so nothing could ever promote it
// out of "Older campaigns" — it sat there posting fresh sends every day while
// filed as history. Its own group, because it is neither a finished send nor a
// per-actor social notification.
const CAMPAIGN_RECURRING = ["What's on your wrist today?"];
export const CAMPAIGN_GROUP_LABELS = [
  'Onboarding', 'Notifications', 'Broadcast — in progress', 'Recurring', 'Older campaigns',
];

// `activeKeys` is the set of campaign keys still draining from broadcast_queue,
// built by the caller from the RPC's active_broadcasts. This used to be a
// hardcoded subject list, which meant a finished broadcast kept claiming the
// "in progress" section until someone edited the array by hand.
export function campaignGroupOf(subj, activeKeys) {
  let i = CAMPAIGN_ONBOARDING.indexOf(subj);
  if (i >= 0) return { group: 0, rank: i };
  i = CAMPAIGN_NOTIFICATIONS.indexOf(subj);
  if (i >= 0) return { group: 1, rank: i };
  // activeKeys is checked BEFORE the recurring list: a broadcast genuinely in
  // flight must always win the "in progress" slot, even in the unlikely event
  // someone labels one after a recurring subject. Losing sight of a draining
  // send is the worse failure — that is the bug the label keying already fixed.
  if (activeKeys && activeKeys.has(subj)) return { group: 2, rank: 0 };
  i = CAMPAIGN_RECURRING.indexOf(subj);
  if (i >= 0) return { group: 3, rank: i };
  return { group: 4, rank: 0 };
}

// ── Campaign token substitution (admin preview / test send) ────────────────
// run-campaign fills {{watch}}/{{watchPhrase}}/{{fact}} per recipient from their
// own collection. The admin preview and "Send Test to Me" have no recipient, so
// they substitute a sample — without this the raw braces shipped in the test
// email. Mirrors fillCampaignTokens in index.html.
export function fillCampaignTokens(text, vars, esc) {
  return String(text || '')
    .replace(/\{\{name\}\}/g, 'Ozgur')
    .replace(/\{\{watchPhrase\}\}/g, esc(vars.watchPhrase))
    .replace(/\{\{watch\}\}/g, esc(vars.watch))
    .replace(/\{\{fact\}\}/g, esc(vars.fact));
}

// ── Login fun-fact modal ───────────────────────────────────────────────────
// Spec: docs/superpowers/specs/2026-07-27-login-fun-fact-modal-design.md
// Fun facts are only reachable after logging a wear, so the people who most
// need the nudge never see one. This shows one, once, to a user who hasn't
// logged that day. factReady is false when the fact would need a ~10-15s
// generation — we skip entirely rather than show a spinner.
export function shouldShowFactModal({ loggedIn, isDemo, watchCount, loggedToday, alreadyShown, factReady }) {
  return !!loggedIn && !isDemo && (watchCount || 0) >= 1 && !loggedToday && !alreadyShown && !!factReady;
}

// Which watch to feature: most-worn, tie-broken by most recently added, falling
// back to most recently added when there are no wears at all — the lapsed and
// never-logged case, which is most of the audience. Mirrors how the emails pick
// (pickFeaturedWatch), so the same person sees a consistent "their watch"
// across channels. Measurement shares are not wears and don't count.
export function pickFactModalWatch(watches, logs) {
  const usable = (watches || []).filter(w => w && (w.brand || '').trim() && (w.name || '').trim());
  if (!usable.length) return null;
  const wearCount = new Map();
  for (const l of (logs || [])) {
    if (!l || !l.watchId || l.useCase === 'measurement') continue;
    wearCount.set(l.watchId, (wearCount.get(l.watchId) || 0) + 1);
  }
  return usable.slice().sort((a, b) => {
    const d = (wearCount.get(b.id) || 0) - (wearCount.get(a.id) || 0);
    if (d !== 0) return d;
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  })[0];
}

// ── Wear leaderboard ───────────────────────────────────────────────────────
// Spec: docs/superpowers/specs/2026-07-19-wear-leaderboard-design.md
// An all-time ranking permanently punishes recently acquired watches, so the
// leaderboard supports shorter windows.

// Is the image at `idx` the measurement accuracy card? Those are wide, compact
// graphics that must render whole (object-fit:contain), not cropped into the
// 4:5 photo slot. Keyed off use_case rather than the filename: the single-image
// upload path names the file `_accuracy.jpg`, but as soon as a second photo is
// attached the multi-image path names files `_0.jpg` / `_1.jpg`, and the card
// silently lost its uncropped styling. The card is always the first image —
// the composer prefills it as file 0 and any wrist shots are appended after.
export function isMeasurementCardImage(useCase, urls, idx) {
  const url = (urls || [])[idx];
  if (!url) return false;
  if (/_accuracy\.jpg(\?|$)/.test(url)) return true; // legacy single-image posts
  return useCase === 'measurement' && idx === 0;
}

// The single definition of "this log is a wear". A measurement share is NOT a
// wear — it may still count towards streaks and badges (which read the raw logs
// array), but it must never read as "you wore this".
export function isWearEntry(l) {
  return !!(l && l.watchId) && l.useCase !== 'measurement';
}

// Explicit "no watch today" entries (useCase 'no_watch', watchId null, private):
// a deliberate record that nothing was worn, so an empty day can't read as
// "forgot to log". isWearEntry() is false for them, so they never touch wear
// stats; they DO count as logged days for the streak (logging is the habit).
export function noWatchEntry(logs, date) {
  return (logs || []).find(l => l && l.useCase === 'no_watch' && l.date === date) || null;
}

// Track-tab row state for `today`: 'hidden' once a real wear is logged (the
// question is answered), 'logged' when a no-watch entry exists, else 'offer'.
export function noWatchRowState(logs, today) {
  if ((logs || []).some(l => l && l.date === today && isWearEntry(l))) return 'hidden';
  return noWatchEntry(logs, today) ? 'logged' : 'offer';
}

// One-tap wear log on Collection (2026-12-03). Today's wear of one watch: the
// LAST matching entry, so a second wear logged from Track is the one acted on.
export function todayWearFor(logs, watchId, today) {
  let found = null;
  for (const l of logs || []) {
    if (l && l.watchId === watchId && l.date === today && isWearEntry(l)) found = l;
  }
  return found;
}

// Undo is one tap with no "Sure?", so it is only offered on a bare quick log.
// A wear carrying a photo, notes, an occasion, a strap or a club is a post someone made.
export function wearUndoAllowed(log) {
  if (!log || log.photoUrl || log.clubId || log.strapId) return false;
  if ((log.notes || '').trim()) return false;
  return !log.useCase || log.useCase === 'unspecified';
}

// Who a one-tap wear is shown to: the narrower of the watch's own privacy and the
// member's default for new posts. A Public watch never makes a one-tap post wider
// than the member's default (it did from 2026-12-06 to 12-12); a watch with no
// privacy of its own follows the default.
export function wearDefaultVis(watch, fallback) {
  const order = ['public', 'followers', 'friends', 'private'];
  const p = watch && watch.watchPrivacy === 'friends_only' ? 'friends' : (watch && watch.watchPrivacy);
  if (!order.includes(p)) return fallback;
  return order.indexOf(fallback) > order.indexOf(p) ? fallback : p;
}

// The wear mark shows on cards and gallery tiles only: compact tiles are too
// small for it, and Share's select mode and What-if own the tap on a watch.
export function collWearMarkShown(s) {
  if (!s || s.selecting || s.sim) return false;
  return s.view !== 'compact' && s.view !== 'rows' && s.view !== 'folders';
}

// Can this no-watch entry move to newDate? null = fine, else why not:
// 'future' (tomorrow is unknowable), 'duplicate' (that day is already noted),
// 'wear_exists' (a real wear is logged there — the note would contradict it).
export function noWatchDateIssue(logs, entryId, newDate, today) {
  if (newDate > today) return 'future';
  for (const l of logs || []) {
    if (!l || l.date !== newDate || l.id === entryId) continue;
    if (l.useCase === 'no_watch') return 'duplicate';
    if (isWearEntry(l)) return 'wear_exists';
  }
  return null;
}

// Dates whose ONLY entries are no-watch — the streak calendar shows these as a
// distinct muted cell instead of a gold "logged" one.
export function noWatchOnlyDates(logs) {
  const other = new Set(), noWatch = new Set();
  for (const l of logs || []) {
    if (!l || !l.date) continue;
    if (l.useCase === 'no_watch') noWatch.add(l.date); else other.add(l.date);
  }
  return new Set([...noWatch].filter(d => !other.has(d)));
}

// VERBATIM mirror of wrotate_test.js — keep byte-identical (see mirror-drift.test.js).
// Compare the native app version componentwise. parseFloat() was used at four
// feature gates until 2026-07-25, which breaks the moment a version has a
// two-digit minor: parseFloat('2.10') === 2.1, so a 2.10 build would silently
// FAIL a `>= 2.3` gate and quietly lose the push primer, the Pro V2 beat-error
// readout and the V2 convergence path — no error, just features vanishing on the
// newest build. Absent/garbage versions compare as 0 (web, older shells).
export function iosAtLeast(ver, min) {
  const parts = (s) => String(s == null ? '' : s).split('.').map((n) => parseInt(n, 10) || 0);
  const a = parts(ver), b = parts(min);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0, y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return true;
}

// Platform-neutral capability gate. Reads _nativeAppVersion (set by the iOS and
// Android shells on the shared version line), falling back to _iosAppVersion so
// iOS builds predating the shell edit keep passing. VERBATIM mirror in index.html.
export function nativeAtLeast(min) {
  var w = (typeof window !== 'undefined') ? window : null;
  var ver = (w && (w._nativeAppVersion || w._iosAppVersion)) || '';
  return iosAtLeast(ver, min);
}

// Which shell is running: the explicit flag, else inferred iOS, else plain web.
export function nativePlatform() {
  var w = (typeof window !== 'undefined') ? window : null;
  if (w && w._nativePlatform) return w._nativePlatform;
  if (w && w._iosAppVersion) return 'ios';
  return 'web';
}

// Period value -> inclusive cutoff date (YYYY-MM-DD), or null for all time.
// Unknown values fall back to all-time rather than throwing.
export function periodCutoff(period, today) {
  if (!period || period === 'all') return null;
  const base = new Date(today + 'T12:00:00'); // noon-anchored, avoids DST drift
  if (period === 'ytd') return `${base.getFullYear()}-01-01`;
  const days = parseInt(period, 10);
  if (!Number.isFinite(days)) return null;
  base.setDate(base.getDate() - days);
  return `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, '0')}-${String(base.getDate()).padStart(2, '0')}`;
}

// Ranked rows: [{ id, wears, pct, rank }], most-worn first, zero-wear watches
// last. A wear is a UNIQUE DATE on which a watch was logged; measurement shares
// are not wears (they may still count towards streaks/badges elsewhere).
export function wearLeaderboard(watches, logs, cutoff) {
  const list = watches || [];
  if (!list.length) return [];
  const owned = new Set(list.map(w => w.id));
  const days = new Map(); // watchId -> Set of dates

  for (const l of logs || []) {
    if (!isWearEntry(l) || !l.date) continue;
    if (!owned.has(l.watchId)) continue;
    if (cutoff && l.date < cutoff) continue;
    if (!days.has(l.watchId)) days.set(l.watchId, new Set());
    days.get(l.watchId).add(l.date);
  }

  const rows = list.map(w => ({
    id: w.id,
    wears: (days.get(w.id) || new Set()).size,
    name: `${w.brand || ''} ${w.name || ''}`.trim().toLowerCase(),
  }));
  const total = rows.reduce((s, r) => s + r.wears, 0);

  rows.sort((a, b) => (b.wears - a.wears) || a.name.localeCompare(b.name));

  // Competition ranking: equal wear counts share a rank, the next distinct
  // count skips ahead (1, 2, 2, 4).
  let lastWears = null, lastRank = 0;
  return rows.map((r, i) => {
    const rank = r.wears === lastWears ? lastRank : i + 1;
    lastWears = r.wears; lastRank = rank;
    return {
      id: r.id,
      wears: r.wears,
      // null (not 0) when the watch has no wears, so the UI can show an em dash
      // and keep "genuinely unworn" distinct from "rounds down to 0%".
      pct: r.wears > 0 && total > 0 ? Math.round(r.wears / total * 100) : null,
      rank,
    };
  });
}

export function computeStreaksFrozen(logs, today, weekendEarn) {
  const dates = [...new Set((logs || []).map(l => l.date).filter(Boolean))].sort();
  if (dates.length === 0) return { current: 0, best: 0, status: 'none', frozen: [], freezes: 2, restDays: [] };
  const loggedSet = new Set(dates);
  const dow = (s) => new Date(s + 'T12:00:00').getDay();
  const restSet = new Set();
  if (weekendEarn) {
    for (const ds of dates) {
      if (dow(ds) !== 5) continue;
      if (loggedSet.has(addDaysStr(ds, -4)) && loggedSet.has(addDaysStr(ds, -3)) && loggedSet.has(addDaysStr(ds, -2)) && loggedSet.has(addDaysStr(ds, -1))) {
        const sat = addDaysStr(ds, 1), sun = addDaysStr(ds, 2);
        if (!loggedSet.has(sat)) restSet.add(sat);
        if (!loggedSet.has(sun)) restSet.add(sun);
      }
    }
  }
  const nonRest = (a, b) => {
    let n = 0, x = addDaysStr(a, 1);
    while (x < b) { if (!restSet.has(x)) { n += 1; if (n > 1) break; } x = addDaysStr(x, 1); }
    return n;
  };
  const firstNonRest = (a, b) => {
    let x = addDaysStr(a, 1);
    while (x < b) { if (!restSet.has(x)) return x; x = addDaysStr(x, 1); }
    return null;
  };
  const frozen = [];
  let best = 0, runLen = 0, loggedInRun = 0, freezesAvail = 2, lastPresent = null;
  for (const d of dates) {
    if (lastPresent === null) {
      runLen = 1; loggedInRun = 1; freezesAvail = 2;
    } else {
      const nr = nonRest(lastPresent, d);
      if (nr === 0) {
        runLen += 1; loggedInRun += 1;
        if (loggedInRun % 7 === 0 && freezesAvail < 2) freezesAvail += 1;
      } else if (nr === 1 && freezesAvail > 0) {
        frozen.push(firstNonRest(lastPresent, d));
        freezesAvail -= 1; runLen += 2; loggedInRun += 1;
        if (loggedInRun % 7 === 0 && freezesAvail < 2) freezesAvail += 1;
      } else {
        best = Math.max(best, runLen);
        runLen = 1; loggedInRun = 1; freezesAvail = 2;
      }
    }
    lastPresent = d;
    best = Math.max(best, runLen);
  }
  let current, status;
  if (lastPresent === today) { current = runLen; status = 'active'; }
  else if (restSet.has(today)) { current = runLen; status = 'active'; }
  else {
    const nr = nonRest(lastPresent, today);
    if (nr === 0) { current = runLen; status = 'at_risk'; }
    else if (nr === 1 && freezesAvail > 0) {
      frozen.push(firstNonRest(lastPresent, today));
      freezesAvail -= 1; runLen += 1; current = runLen; status = 'at_risk';
    } else { current = 0; status = 'none'; }
  }
  best = Math.max(best, runLen);
  return { current, best, status, frozen, freezes: status === 'none' ? 2 : freezesAvail, restDays: [...restSet] };
}

export function streakChipState(sk, flagOn) {
  if (!flagOn || !sk) return { visible: false, count: null, dim: false, atRisk: false, invite: false };
  if (sk.status === 'active') return { visible: true, count: sk.current, dim: false, atRisk: false, invite: false };
  if (sk.status === 'at_risk') return { visible: true, count: sk.current, dim: true, atRisk: true, invite: false };
  if (sk.status === 'none' && sk.best >= 1) return { visible: true, count: null, dim: true, atRisk: false, invite: true };
  return { visible: false, count: null, dim: false, atRisk: false, invite: false };
}

// The watches worn on each day: date -> distinct watch ids, in the order logged.
export function streakCalDayWatches(logs) {
  const out = {};
  for (const l of logs || []) {
    if (!isWearEntry(l) || !l.date) continue;
    const ids = out[l.date] || (out[l.date] = []);
    if (!ids.includes(l.watchId)) ids.push(l.watchId);
  }
  return out;
}

export function streakCalendarGrid(loggedDates, year, monthIndex, today) {
  const has = (d) => (loggedDates instanceof Set ? loggedDates.has(d) : (loggedDates || []).includes(d));
  const pad = (n) => String(n).padStart(2, '0');
  const startDow = new Date(year, monthIndex, 1).getDay();
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const cells = [];
  for (let i = 0; i < startDow; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) {
    const date = `${year}-${pad(monthIndex + 1)}-${pad(d)}`;
    cells.push({ day: d, date, logged: has(date), isToday: date === today, isFuture: date > today });
  }
  return cells;
}

export function fmtMoney(n) {
  return n ? '$' + Number(n).toLocaleString() : '—';
}

export function initials(b, n) {
  return ((b[0] || '') + (n[0] || '')).toUpperCase();
}

export function escHtml(s) {
  return (s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
export function escAttr(s) {
  return escHtml(s).replace(/'/g, '&#39;');
}
export function wishlistViewFromStore(raw) {
  return raw === 'gallery' || raw === 'folders' || raw === 'compact' ? raw : 'list';
}
// Ring order for the single view button: list → folders → gallery → compact → list
export function nextWishlistView(v) {
  return v === 'list' ? 'folders' : v === 'folders' ? 'gallery' : v === 'gallery' ? 'compact' : 'list';
}
// Collection view persisted in localStorage: 'grid' (full cards), 'rows' (the
// dense list), 'folders' (the list in brand folders), 'gallery' (images only,
// same tiles as the wishlist gallery) or 'compact' (tiny image-only tiles, the
// whole collection on one screen). Anything else → 'grid'.
export function collViewFromStore(raw) {
  return raw === 'rows' || raw === 'folders' || raw === 'gallery' || raw === 'compact' ? raw : 'grid';
}
// Ring order for the single view button: grid → rows → folders → gallery → compact → grid
export function nextCollView(v) {
  return v === 'grid' ? 'rows' : v === 'rows' ? 'folders' : v === 'folders' ? 'gallery' : v === 'gallery' ? 'compact' : v === 'compact' ? 'grid' : 'rows';
}
// Collection simulation ("what-if", shipped to everyone 2026-09-28): the scenario is
// persisted per-user as {hidden:[], added:[]} — watch ids marked as potential
// sales, wishlist ids tried in the collection. Anything unexpected in storage
// collapses to an empty scenario.
export function simStateFromStore(raw) {
  const ids = (v) => Array.isArray(v) ? [...new Set(v.filter(x => typeof x === 'string' && x))] : [];
  return { hidden: ids(raw && raw.hidden), added: ids(raw && raw.added) };
}
// Splits the collection into kept vs selling and resolves added wishlist ids to
// items. Ids that no longer exist are ignored, so a deleted watch or a wishlist
// item since moved to the collection can never corrupt the scenario.
export function simulatedCollection(watches, wishlist, sim) {
  const hidden = new Set((sim && sim.hidden) || []);
  const addedIds = new Set((sim && sim.added) || []);
  const all = (watches || []).filter(Boolean);
  const kept = all.filter(w => !hidden.has(w.id));
  const selling = all.filter(w => hidden.has(w.id));
  const added = (wishlist || []).filter(w => w && addedIds.has(w.id));
  return { kept, selling, added, list: kept.concat(added) };
}
// Value of a (hypothetical) collection: market price when saved, else what was
// paid — wishlist items carry the same two fields, so one rule covers both.
export function simCollectionValue(list) {
  const num = (v) => (v == null || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
  let total = 0, valuedCount = 0;
  const items = (list || []).filter(Boolean);
  items.forEach(w => {
    const v = num(w.marketPrice) ?? num(w.price);
    if (v == null) return;
    valuedCount++; total += v;
  });
  return { total, valuedCount, unvaluedCount: items.length - valuedCount };
}
// "Recommend me (from wishlist)" — shipped to everyone 2026-09-28. Compact
// payload for the recommend-wishlist edge function: the collection with wear
// stats (unique dates, like wearLeaderboard) plus the wishlist. Only fields the
// prompt uses travel; the server clamps everything again.
export function buildRecommendPayload(watches, logs, wishlist, nowMs) {
  const cutoff = new Date(nowMs - 90 * 86400000).toISOString().slice(0, 10);
  const days90 = new Map(), daysAll = new Map(), uses = new Map();
  for (const l of logs || []) {
    if (!isWearEntry(l) || !l.date) continue;
    if (!daysAll.has(l.watchId)) { daysAll.set(l.watchId, new Set()); days90.set(l.watchId, new Set()); uses.set(l.watchId, {}); }
    daysAll.get(l.watchId).add(l.date);
    if (l.date >= cutoff) days90.get(l.watchId).add(l.date);
    const uc = l.useCase;
    if (uc === 'work' || uc === 'leisure' || uc === 'dinner' || uc === 'travel') {
      const u = uses.get(l.watchId); u[uc] = (u[uc] || 0) + 1;
    }
  }
  const collection = (watches || []).filter(Boolean).slice(0, 300).map(w => ({
    brand: w.brand || '', name: w.name || '', ref: w.ref || '',
    tags: (w.tags || []).slice(0, 6), movement: w.movementType || w.movement || '',
    size: w.caseDiameter ? String(w.caseDiameter) : '',
    price: w.marketPrice ?? w.price ?? null,
    wears90: (days90.get(w.id) || new Set()).size,
    wearsTotal: (daysAll.get(w.id) || new Set()).size,
    useCases: uses.get(w.id) || {},
  }));
  const wishItems = (wishlist || []).filter(w => w && w.id).slice(0, 100).map(w => ({
    id: w.id, brand: w.brand || '', name: w.name || '', ref: w.ref || '',
    price: w.marketPrice ?? w.price ?? null, tags: (w.tags || []).slice(0, 6),
  }));
  return { collection, wishlist: wishItems };
}
// Cache key for a recommendation payload (djb2 over the JSON + length): any
// change in collection, wear counts or wishlist busts the cached result.
export function recommendCacheKey(payload) {
  const s = JSON.stringify(payload);
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36) + '-' + s.length;
}
// Groups wishlist items by brand (trimmed, case-insensitive). Brands with 2+
// watches become folders; single-watch and blank-brand items stay standalone.
export function groupWishlistByBrand(items) {
  const byKey = new Map();
  const singles = [];
  for (const it of (items || [])) {
    const key = String(it.brand || '').trim().toLowerCase();
    if (!key) { singles.push(it); continue; }
    if (!byKey.has(key)) byKey.set(key, { key, brand: String(it.brand).trim(), items: [] });
    byKey.get(key).items.push(it);
  }
  const cmp = (a, b) => String(a).localeCompare(String(b), undefined, { sensitivity: 'base' });
  // Every named brand gets a folder, even a one-watch one — a lone card sitting
  // between folders read as a different kind of thing. Only blank brands, which
  // have no name to put on a folder, stay loose.
  const folders = [];
  for (const g of byKey.values()) {
    g.items.sort((a, b) => cmp(a.name || '', b.name || ''));
    folders.push(g);
  }
  folders.sort((a, b) => cmp(a.brand, b.brand));
  singles.sort((a, b) => cmp(a.brand || '', b.brand || '') || cmp(a.name || '', b.name || ''));
  return { folders, singles };
}

// ══════════════════════════════════════════
//  WISHLIST SHARING — selection model
// ══════════════════════════════════════════
// Selection is a Set of wishlist ids. Every helper returns a NEW Set: renders
// compare identities to decide whether to redraw, and a mutated Set would look
// unchanged.

export function toggleWishSelection(selected, id) {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id); else next.add(id);
  return next;
}

// A brand folder's checkbox is tri-state, so it needs the whole folder's answer
// rather than any one item's.
export function folderSelectionState(selected, items) {
  const list = items || [];
  if (!list.length) return 'none';
  const n = list.filter(i => selected.has(i.id)).length;
  if (n === 0) return 'none';
  return n === list.length ? 'all' : 'some';
}

// Half-selected means "the user wants this folder" — completing it is the
// useful move, so only a fully-selected folder empties.
export function toggleWishFolderSelection(selected, items) {
  const list = items || [];
  const next = new Set(selected);
  const state = folderSelectionState(selected, list);
  for (const it of list) {
    if (state === 'all') next.delete(it.id); else next.add(it.id);
  }
  return next;
}

// THE PRIVACY BOUNDARY on the client. Five fields go into a share link and
// nothing else — price, market value, notes, tags and the saved URL never
// leave the device. Never widen this to spread the source object.
export function wishShareItems(wishlist, selected) {
  return (wishlist || [])
    .filter(w => selected.has(w.id))
    .map(w => ({
      id: w.id,
      brand: w.brand || '',
      name: w.name || '',
      ref: w.ref || '',
      image: w.image || null,
    }));
}

// Informational only: the share sheet says how many non-public items are in the
// selection. It never blocks — an explicit tick outranks a passive setting.
export function wishSharePrivateCount(wishlist, selected) {
  return (wishlist || []).filter(w =>
    selected.has(w.id) && w.wishPrivacy && w.wishPrivacy !== 'public'
  ).length;
}

// How a minted link is named in the shared-links list.
export function wishShareLinkLabel(share) {
  const raw = ((share && share.label) || '').trim();
  if (raw) return raw;
  const d = share && share.created_at ? String(share.created_at).slice(0, 10) : '';
  return d ? `Link from ${fmtDate(d)}` : 'Untitled link';
}

// ══════════════════════════════════════════
//  COLLECTION SHARING — same model as the wishlist (selection helpers above
//  are reused as-is; only the item mapping differs, because a watch carries
//  far more private data than a wishlist entry)
// ══════════════════════════════════════════

// THE PRIVACY BOUNDARY on the client. Five fields go into a collection share
// link and nothing else — paid price, market value, wears, notes, tags, straps,
// box/papers, insurance and the saved URL never leave the device. Never widen
// this to spread the source object.
export function collShareItems(watches, selected) {
  return (watches || [])
    .filter(w => selected.has(w.id))
    .map(w => ({
      id: w.id,
      brand: w.brand || '',
      name: w.name || '',
      ref: w.ref || '',
      image: w.image || null,
    }));
}

// Informational only, like wishSharePrivateCount: an explicit tick outranks a
// passive per-watch privacy setting.
export function collSharePrivateCount(watches, selected) {
  return (watches || []).filter(w =>
    selected.has(w.id) && w.watchPrivacy && w.watchPrivacy !== 'public'
  ).length;
}

// Comments on share links, grouped per link for the Shared-links list. Soft-
// deleted rows are dropped here so every caller sees the same thread.
export function groupCommentsByToken(rows) {
  const map = new Map();
  for (const r of (rows || [])) {
    if (!r || r.deleted_at) continue;
    if (!map.has(r.token)) map.set(r.token, []);
    map.get(r.token).push(r);
  }
  return map;
}

export function urlDomain(url) {
  if (!url) return '';
  try { return new URL(url).hostname.replace(/^www\./, ''); }
  catch (e) { return ''; }
}

export function profileInitials(p) {
  if (!p) return '?';
  const name = (p.display_name || p.username || '').trim();
  const parts = name.split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase() || '?';
}

export function formatFeedDate(dateStr, createdAt, now = new Date()) {
  if (!dateStr) return '';
  const d = (dateStr.includes('T') || dateStr.includes('Z'))
    ? new Date(dateStr)
    : new Date(dateStr + 'T00:00:00');
  const dayStart = new Date(d); dayStart.setHours(0, 0, 0, 0);
  // If we have a full timestamp try relative time within 18 h — only when the entry was
  // posted on the day it is FOR, so a backdated wear doesn't read "Just now".
  const tsStr = createdAt || ((dateStr.includes('T') || dateStr.includes('Z')) ? dateStr : null);
  if (tsStr) {
    const ts = new Date(tsStr);
    const tsDay = new Date(ts); tsDay.setHours(0, 0, 0, 0);
    if (tsDay.getTime() === dayStart.getTime()) {
      const diffH = (now - ts) / 3600000;
      if (diffH < 1)  return 'Just now';
      if (diffH < 18) return `${Math.floor(diffH)}h ago`;
    }
  }
  // Fall back to day-level comparison
  const todayNorm = new Date(now); todayNorm.setHours(0, 0, 0, 0);
  const diff = Math.round((todayNorm - dayStart) / 86400000);
  if (diff <= 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  if (diff < 7)  return `${diff} day${diff === 1 ? '' : 's'} ago`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function formatCommentTime(createdAt, now = new Date()) {
  if (!createdAt) return '';
  const ts  = new Date(createdAt);
  const diffMs = now - ts;
  const diffM  = Math.floor(diffMs / 60000);
  if (diffM < 1)  return 'Just now';
  if (diffM < 60) return `${diffM}m ago`;
  const diffH = Math.floor(diffM / 60);
  if (diffH < 24) return `${diffH}h ago`;
  const diffD = Math.floor(diffH / 24);
  if (diffD < 7)  return `${diffD}d ago`;
  return ts.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// ══════════════════════════════════════════
//  USERNAME VALIDATION
// ══════════════════════════════════════════

export function validateUsername(raw) {
  const val = raw.toLowerCase().replace(/[^a-z0-9_]/g, '');
  if (val.length < 2) return { valid: false, clean: val, error: 'At least 2 characters' };
  if (val.length > 30) return { valid: false, clean: val, error: 'Max 30 characters' };
  if (!/^[a-z][a-z0-9_]*$/.test(val)) return { valid: false, clean: val, error: 'Must start with a letter' };
  return { valid: true, clean: val, error: null };
}

// ══════════════════════════════════════════
//  PRICE FORMATTING
// ══════════════════════════════════════════

export function formatPriceString(value) {
  const raw = value.replace(/[^\d.]/g, '');
  const dotIdx = raw.indexOf('.');
  const intPart = dotIdx >= 0 ? raw.slice(0, dotIdx) : raw;
  const decPart = dotIdx >= 0 ? raw.slice(dotIdx) : '';
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + decPart;
}

export function parsePrice(formattedValue) {
  return parseFloat(formattedValue.replace(/,/g, '')) || 0;
}

// ══════════════════════════════════════════
//  DATA SERIALIZATION
// ══════════════════════════════════════════

export function watchToRow(w, userId, eloRatings = {}) {
  return {
    id: w.id, user_id: userId,
    brand: w.brand || null, name: w.name || null, ref: w.ref || null,
    movement: w.movement || null,
    price: w.price || null, purchase_date: w.purchaseDate || null,
    color: w.color || null, image: w.image || null, url: w.url || null,
    tags: w.tags || [], straps: w.straps || [], owner: w.owner || null,
    market_price: w.marketPrice || null, market_price_date: w.marketPriceDate || null,
    market_price_src: w.marketPriceSrc || null, watch_charts_url: w.watchChartsUrl || null,
    price_history: w.priceHistory || [], warranty_expiry: w.warrantyExpiry || null,
    has_box: w.hasBox === 'yes' ? true : w.hasBox === 'no' ? false : null,
    has_papers: w.hasPapers === 'yes' ? true : w.hasPapers === 'no' ? false : null,
    insurance: w.insurance || null, insured_value: w.insuredValue || null,
    insurance_notes: w.insuranceNotes || null, receipts: w.receipts || [],
    elo_rating: eloRatings[w.id] || 1000,
    watch_privacy: w.watchPrivacy ?? null,
    year_range: w.yearRange||null, movement_type: w.movementType||null,
    caliber: w.caliber||null, case_material: w.caseMaterial||null,
    case_diameter: w.caseDiameter||null, case_length: w.caseLength||null,
    case_thickness: w.caseThickness||null, weight: w.weight||null,
    water_resistance: w.waterResistance||null, crystal_type: w.crystalType||null,
    gender: w.gender||null, origin: w.origin||null,
    description: w.description||null, background: w.background||null,
    functions: w.functions||null, bph: w.bph||null,
    nickname: (w.nickname||'').trim().slice(0, 40)||null,
    notes: (w.notes||'').trim().slice(0, 2000)||null,
    next_service: w.nextService||null, insurance_cost: w.insuranceCost||null,
    past_reason: w.pastReason||null, past_date: w.pastReason ? (w.pastDate||null) : null,
    sold_price: w.pastReason === 'sold' && w.soldPrice != null && w.soldPrice !== '' ? Number(w.soldPrice) : null,
  };
}

// The browser reads this from design-system.css (--watch-default) via dsToken(); tests have no stylesheet.
const DEFAULT_WATCH_COLOR = '#c9a84c';
// dsColor() reads a colour token from design-system.css in the browser; these are its exact values there.
const _DS_COLORS = { '--black': '#000', '--white': '#fff', '--tg-ink': '#4ade80', '--status-warn': '#eab308', '--danger': '#e05555' };
const dsColor = (name) => _DS_COLORS[name];

export function rowToWatch(r) {
  return {
    id: r.id, createdAt: r.created_at || null, brand: r.brand || '', name: r.name || '', ref: r.ref || '',
    movement: r.movement || '',
    price: r.price || null, purchaseDate: r.purchase_date || null,
    color: r.color || DEFAULT_WATCH_COLOR,
    image: r.image ? r.image.replace(/^http:\/\//i, 'https://') : null,
    url: r.url || null,
    tags: r.tags || [], straps: r.straps || [], owner: r.owner || null,
    marketPrice: r.market_price || null, marketPriceDate: r.market_price_date || null,
    marketPriceSrc: r.market_price_src || null, watchChartsUrl: r.watch_charts_url || null,
    priceHistory: r.price_history || [], warrantyExpiry: r.warranty_expiry || null,
    hasBox: r.has_box === true ? 'yes' : r.has_box === false ? 'no' : null,
    hasPapers: r.has_papers === true ? 'yes' : r.has_papers === false ? 'no' : null,
    insurance: r.insurance || null, insuredValue: r.insured_value || null,
    insuranceNotes: r.insurance_notes || null, receipts: r.receipts || [],
    watchPrivacy: r.watch_privacy ?? null,
    modelId: r.model_id ?? null,
    yearRange: r.year_range||null, movementType: r.movement_type||null,
    caliber: r.caliber||null, caseMaterial: r.case_material||null,
    caseDiameter: r.case_diameter||null, caseLength: r.case_length||null,
    caseThickness: r.case_thickness||null, weight: r.weight||null,
    waterResistance: r.water_resistance||null, crystalType: r.crystal_type||null,
    gender: r.gender||null, origin: r.origin||null,
    description: r.description||null, background: r.background||null,
    functions: r.functions||null, bph: r.bph||null,
    nickname: r.nickname||'',
    notes: r.notes||'',
    nextService: r.next_service||null, insuranceCost: r.insurance_cost||null,
    pastReason: r.past_reason||null, pastDate: r.past_date||null, soldPrice: r.sold_price != null ? Number(r.sold_price) : null,
  };
}

export function logToRow(l, userId) {
  const vis = l.visibility || 'public';
  return {
    id: l.id, user_id: userId, watch_id: l.watchId,
    date: l.date, use_case: l.useCase || 'unspecified',
    notes: l.notes || null, strap_id: l.strapId || null,
    photo_url: l.photoUrl || null,
    visibility: vis,
    club_id: l.clubId || null,
  };
}

export function rowToLog(r) {
  return {
    id: r.id, watchId: r.watch_id, date: r.date,
    useCase: r.use_case || 'unspecified', notes: r.notes || null,
    strapId: r.strap_id || null, photoUrl: r.photo_url || null,
    visibility: r.visibility || 'public',
    location: r.location || null,
    clubId: r.club_id || null,
    badgeRefs: r.badge_refs || null,
    factId: r.fact_id || null,
  };
}

export function wishToRow(w, userId, idx) {
  return {
    id: w.id, user_id: userId,
    brand: w.brand || null, name: w.name || null, ref: w.ref || null,
    price: w.price || null, url: w.url || null, image: w.image || null,
    notes: w.notes || null, color: w.color || null, tags: w.tags || [],
    market_price: w.marketPrice || null, market_price_date: w.marketPriceDate || null,
    market_price_src: w.marketPriceSrc || null, watch_charts_url: w.watchChartsUrl || null,
    wish_privacy: w.wishPrivacy || null,
    added_date: w.addedDate || null,
    description: w.description || null, background: w.background || null,
    functions: w.functions && w.functions.length ? w.functions : null,
    sort_order: typeof idx === 'number' ? idx : (w._rank ?? 0),
    elo_rating: w.elo ?? null,
  };
}

export function rowToWish(r) {
  return {
    id: r.id, brand: r.brand || '', name: r.name || '', ref: r.ref || '',
    price: r.price || null, url: r.url || null, image: r.image || null,
    notes: r.notes || null, color: r.color || DEFAULT_WATCH_COLOR, tags: r.tags || [],
    marketPrice: r.market_price || null, marketPriceDate: r.market_price_date || null,
    marketPriceSrc: r.market_price_src || null, watchChartsUrl: r.watch_charts_url || null,
    wishPrivacy: r.wish_privacy || null,
    addedDate: r.added_date || null,
    description: r.description || null, background: r.background || null,
    functions: r.functions || null,
    _rank: r.sort_order ?? 0,
    elo: r.elo_rating ?? null,
  };
}

// Extract a single watch's identity from an identify-watch `mode:'identify'`
// response, for prefilling the wishlist modal. Returns { brand, model,
// reference, color } (strings, empty when absent) or null when there's no
// usable brand/model. A literal "Unknown" brand/model is treated as empty so
// we never prefill junk or create an "Unknown" brand.
export function pickIdentifiedWatch(data) {
  if (!data) return null;
  const w = Array.isArray(data.watches) ? data.watches[0]
          : (data.watch || (data.brand || data.model || data.name ? data : null));
  if (!w) return null;
  const clean = v => {
    const s = (v == null ? '' : String(v)).trim();
    return s.toLowerCase() === 'unknown' ? '' : s;
  };
  const brand     = clean(w.brand);
  const model     = clean(w.model != null ? w.model : w.name);
  const reference = clean(w.reference != null ? w.reference : w.ref);
  const color     = clean(w.estimatedColor);
  if (!brand && !model) return null;
  return { brand, model, reference, color };
}

// ══════════════════════════════════════════
//  ELO RANKING
// ══════════════════════════════════════════

const ELO_DEFAULT = 1000;
const ELO_K = 32;

export function eloExpected(a, b) {
  return 1 / (1 + Math.pow(10, (b - a) / 400));
}

export function buildGameQueue(watchList) {
  const n = watchList.length;
  const totalPairs = n * (n - 1) / 2;
  const cap = Math.min(totalPairs, n * 3);  // cap at 3× collection size

  if (cap >= totalPairs) {
    // Small collection — generate all pairs, shuffle
    const pairs = [];
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++)
        pairs.push({ aId: watchList[i].id, bId: watchList[j].id });
    for (let i = pairs.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pairs[i], pairs[j]] = [pairs[j], pairs[i]];
    }
    return pairs;
  }
  // Large collection — sample random unique pairs
  const seen = new Set();
  const pairs = [];
  while (pairs.length < cap) {
    const a = Math.floor(Math.random() * n);
    let b = Math.floor(Math.random() * (n - 1));
    if (b >= a) b++;
    const key = a < b ? a * n + b : b * n + a;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push({ aId: watchList[a].id, bId: watchList[b].id });
  }
  return pairs;
}

// Wishlist "Save Ranking": highest Elo first (unrated = 1000, ties keep the
// current order), and _rank rewritten so sort_order persists the new order.
export function rankWishlistByElo(list) {
  return (list || [])
    .map((w, i) => ({ w, i }))
    .sort((a, b) => ((b.w.elo ?? ELO_DEFAULT) - (a.w.elo ?? ELO_DEFAULT)) || (a.i - b.i))
    .map(({ w }, i) => ({ ...w, _rank: i }));
}

export function computeEloUpdate(winnerId, loserId, ratings) {
  const wElo = ratings[winnerId] ?? ELO_DEFAULT;
  const lElo = ratings[loserId] ?? ELO_DEFAULT;
  const exp = eloExpected(wElo, lElo);
  return {
    [winnerId]: Math.round(wElo + ELO_K * (1 - exp)),
    [loserId]: Math.round(lElo + ELO_K * (0 - (1 - exp))),
  };
}

// ══════════════════════════════════════════
//  WATCH RECOMMENDATION
// ══════════════════════════════════════════

// Weather × color matching removed 2026-09-29: w.color is the UI accent swatch
// (defaults to gold, no user-facing picker), so it never described the watch's tone.
const DEFAULT_REC_SETTINGS = { excluded: [], prioritizeUnworn: true, anniversaryPicks: true, useCaseMatch: true };
export { DEFAULT_REC_SETTINGS };

export function computeWatchRec({ watches, logs, skipSet, eloRatings = {}, recSettings = DEFAULT_REC_SETTINGS, now = new Date() }) {
  if (!watches.length) return null;
  const rs = { ...DEFAULT_REC_SETTINGS, ...recSettings };
  const excludedSet = new Set(rs.excluded || []);
  const today = todayStr(now);
  const todayDOW = now.getDay();
  const isWeekend = todayDOW === 0 || todayDOW === 6;

  // Tag-to-occasion mapping for smarter tag matching
  const WORK_TAGS   = new Set(['Dress','Chronograph','GMT','Complication']);
  const CASUAL_TAGS = new Set(['Daily Beater','Field','Sport','Dive','Pilot']);
  const DRESSY_TAGS = new Set(['Dress','Sport-Luxury','Complication','Skeleton','Vintage']);

  // Fair-share baseline: expected wears per watch if collection were rotated evenly
  const totalLogs = logs.length;
  const fairShare = watches.length > 0 ? totalLogs / watches.length : 0;

  const candidates = watches.map(w => {
    if (skipSet && skipSet.has(w.id)) return null;
    if (excludedSet.has(w.id)) return null;
    const wLogs = logs.filter(l => l.watchId === w.id);

    // Single pass over logs: check today, find last date, count DOW matches, count use cases
    let wornToday = false, lastDate = '', dowCount = 0;
    let dinnerWears = 0, workWears = 0, leisureWears = 0, travelWears = 0;
    for (let i = 0; i < wLogs.length; i++) {
      const l = wLogs[i];
      if (l.date === today) { wornToday = true; break; }
      if (l.date > lastDate) lastDate = l.date;
      if (new Date(l.date + 'T12:00:00').getDay() === todayDOW) dowCount++;
      if (l.useCase === 'dinner') dinnerWears++;
      else if (l.useCase === 'work') workWears++;
      else if (l.useCase === 'leisure') leisureWears++;
      else if (l.useCase === 'travel') travelWears++;
    }
    if (wornToday) return null;
    const daysSince = lastDate ? Math.floor((now - new Date(lastDate + 'T12:00:00')) / 86400000) : 999;

    // 1. Recency (capped at 90)
    const recencyScore = Math.min(daysSince, 90);

    // 2. Day-of-week habit matching
    const dowScore = dowCount * 8;

    // 3. Weather × color matching
    // 4. Weekend/dinner bonus
    const hasDressTag = (w.tags || []).includes('Dress');
    const weekendScore = isWeekend ? Math.min(dinnerWears * 5 + (hasDressTag ? 10 : 0), 30) : 0;
    const weekendReason = isWeekend && (dinnerWears > 0 || hasDressTag)
      ? (hasDressTag && dinnerWears === 0 ? 'Dress watch — perfect for the weekend' : `Worn to dinner ${dinnerWears}× — great for the weekend`)
      : null;

    // 5. Elo ranking boost (0-20 pts)
    let eloScore = 0, eloReason = null;
    const elo = eloRatings[w.id];
    if (elo != null) {
      eloScore = Math.max(0, Math.min(Math.round((elo - ELO_DEFAULT) / 10), 20));
      if (eloScore >= 10) eloReason = 'One of your top-ranked watches';
    }

    // 6. Use case × day type matching
    let useCaseScore = 0, useCaseReason = null;
    const totalUC = workWears + leisureWears + dinnerWears + travelWears;
    if (rs.useCaseMatch && totalUC > 0) {
      if (!isWeekend) {
        const workRatio = workWears / totalUC;
        useCaseScore = Math.round(workRatio * 15);
        if (workRatio >= 0.5 && workWears >= 3) useCaseReason = 'Your go-to work watch';
      } else {
        const leisureRatio = (leisureWears + dinnerWears) / totalUC;
        useCaseScore = Math.round(leisureRatio * 15);
        if (leisureRatio >= 0.5 && (leisureWears + dinnerWears) >= 3) useCaseReason = 'A weekend favorite';
      }
    }

    // 7. Honeymoon boost for recently purchased watches
    let honeymoonScore = 0, honeymoonReason = null;
    if (w.purchaseDate) {
      const daysSincePurchase = Math.floor((now - new Date(w.purchaseDate + 'T12:00:00')) / 86400000);
      if (daysSincePurchase <= 30 && daysSincePurchase >= 0) {
        honeymoonScore = 20;
        honeymoonReason = 'New addition — break it in';
      } else if (daysSincePurchase <= 60 && daysSincePurchase > 30) {
        honeymoonScore = 10;
        honeymoonReason = 'Still getting to know this one';
      }
    }

    // 8. Neglected watch nudge
    let neglectedScore = 0, neglectedReason = null;
    if (rs.prioritizeUnworn && fairShare > 2 && wLogs.length < fairShare * 0.4) {
      neglectedScore = Math.min(Math.round((fairShare - wLogs.length) * 2), 25);
      if (wLogs.length === 0) neglectedReason = 'Never worn — give it a chance';
      else neglectedReason = 'Underrepresented in your rotation';
    }

    // 9. Tag-based occasion matching
    let tagScore = 0, tagReason = null;
    const wTags = new Set(w.tags || []);
    if (wTags.size > 0) {
      if (!isWeekend) {
        for (const t of wTags) {
          if (WORK_TAGS.has(t)) { tagScore = Math.max(tagScore, 8); }
          if (CASUAL_TAGS.has(t) && workWears === 0) { tagScore = Math.max(tagScore, 3); }
        }
        if (tagScore >= 8) tagReason = 'Tagged for the office';
      } else {
        for (const t of wTags) {
          if (CASUAL_TAGS.has(t)) { tagScore = Math.max(tagScore, 8); }
          if (DRESSY_TAGS.has(t)) { tagScore = Math.max(tagScore, 6); }
        }
        if (tagScore >= 8) tagReason = 'Perfect weekend watch';
        else if (tagScore >= 6) tagReason = 'Dress it up this weekend';
      }
    }

    // 10. Anniversary override
    let anniversaryScore = 0, anniversaryReason = null, anniversaryYears = 0;
    if (rs.anniversaryPicks && w.purchaseDate) {
      const pd = new Date(w.purchaseDate + 'T12:00:00');
      if (pd.getMonth() === now.getMonth() && pd.getDate() === now.getDate()) {
        anniversaryYears = now.getFullYear() - pd.getFullYear();
        if (anniversaryYears >= 1) {
          anniversaryScore = 9999; // force to top
          anniversaryReason = `${anniversaryYears} year${anniversaryYears !== 1 ? 's' : ''} in your collection today`;
        }
      }
    }

    const score = recencyScore + dowScore + weekendScore
                + eloScore + useCaseScore + honeymoonScore + neglectedScore + tagScore + anniversaryScore;
    return { w, daysSince, dowCount, weekendScore, weekendReason,
             eloScore, eloReason, useCaseScore, useCaseReason,
             honeymoonScore, honeymoonReason, neglectedScore, neglectedReason,
             tagScore, tagReason, anniversaryScore, anniversaryReason, anniversaryYears, score };
  }).filter(Boolean);
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0];
}

// ══════════════════════════════════════════
//  SAVE WATCH LOGIC (pure data transform)
// ══════════════════════════════════════════

export function buildSaveWatchData({ formData, editingId, watches, todayFn = todayStr }) {
  const { brand, name } = formData;
  if (!brand || brand === '__new__') return { error: 'Please select or add a brand' };
  if (!name) return { error: 'Model name is required' };

  const data = {
    brand,
    name,
    ref: formData.ref || '',
    price: formData.price || 0,
    purchaseDate: formData.purchaseDate || '',
    url: formData.url || '',
    color: formData.color || DEFAULT_WATCH_COLOR,
    insurance: formData.insurance || null,
    insuredValue: formData.insurance === 'insured' ? (formData.insuredValue || null) : null,
    insuranceNotes: formData.insurance === 'not_insured' ? (formData.insuranceNotes || '') : '',
    warrantyExpiry: formData.warrantyExpiry || null,
    hasBox: formData.hasBox || null,
    hasPapers: formData.hasPapers || null,
    watchChartsUrl: formData.watchChartsUrl || null,
    tags: formData.tags || [],
    straps: formData.straps || [],
    ...(formData.image ? { image: formData.image } : {}),
    movementType: formData.movementType || null,
    caliber: formData.caliber || null,
    caseDiameter: formData.caseDiameter || null,
    caseLength: formData.caseLength || null,
    caseThickness: formData.caseThickness || null,
    caseMaterial: formData.caseMaterial || null,
    crystalType: formData.crystalType || null,
    waterResistance: formData.waterResistance || null,
    weight: formData.weight || null,
    yearRange: formData.yearRange || null,
    gender: formData.gender || null,
    origin: formData.origin || null,
    functions: formData.functions || null,
    description: formData.description || null,
    background: formData.background || null,
  };

  // Market price logic
  const manualMp = formData.manualMp || 0;
  // The field is pre-filled with the price on file: untouched means not typed.
  const mpOnFile = editingId ? Number((watches.find(x => x.id === editingId) || {}).marketPrice) : NaN;

  if (manualMp && manualMp !== mpOnFile) {
    data.marketPrice = manualMp;
    data.marketPriceDate = todayFn();
    data.marketPriceSrc = 'User Entry';
  }

  if (editingId) {
    const existing = watches.find(x => x.id === editingId);
    if (!existing) return { error: 'Watch not found' };
    if (data.marketPrice && existing.marketPrice && existing.marketPrice !== data.marketPrice) {
      data.priceHistory = [
        ...(existing.priceHistory || []),
        { price: existing.marketPrice, date: existing.marketPriceDate || todayFn(), src: existing.marketPriceSrc || 'WatchCharts' }
      ];
    } else if (!data.marketPrice) {
      data.priceHistory = existing.priceHistory;
    }
    return { data: { ...existing, ...data }, isNew: false };
  } else {
    return { data: { id: null, ...data }, isNew: true };
  }
}

// ══════════════════════════════════════════
//  WEAR LOG LOGIC (pure data transforms)
// ══════════════════════════════════════════

export function validateLog({ date, watchId }) {
  if (!date) return 'Please select a date';
  if (!watchId) return 'Please select a watch';
  return null;
}

export function buildLogEntry({ id, watchId, date, useCase, notes, strapId, photoUrl }) {
  const entry = { id, watchId, date, useCase: useCase || 'unspecified', notes: notes || null, photoUrl: photoUrl || null };
  if (strapId) entry.strapId = strapId;
  return entry;
}

// Track date picker: which of the Today / Yesterday / Pick chips is active for a
// given date value. Empty value defaults to Today (date is required, seeds today).
export function trackDateChipState(value, today) {
  if (!value || value === today) return 'today';
  if (value === addDaysStr(today, -1)) return 'yesterday';
  return 'pick';
}

// Post composer: the occasion + strap "Details" block appears only when a watch
// is tagged, and never for measurement shares (those are not wears).
export function npShouldShowDetails({ watchId, source }) {
  return !!watchId && source !== 'measurement';
}

// Post composer: resolve the use_case saved for a new post. Measurement shares
// stay 'measurement'; a tagged watch carries the chosen occasion; otherwise the
// post stays 'unspecified' (unchanged from before the harmonize).
export function newPostUseCase({ source, watchId, occasion }) {
  if (source === 'measurement') return 'measurement';
  if (!watchId) return 'unspecified';
  return occasion || 'unspecified';
}

export function applyStrapSelection(watches, watchId, strapId) {
  if (!strapId) return watches;
  return watches.map(w => {
    if (w.id !== watchId || !(w.straps || []).length) return w;
    return { ...w, straps: w.straps.map(s => ({ ...s, isOn: s.id === strapId })) };
  });
}

// ══════════════════════════════════════════
//  STATISTICS (pure computations)
// ══════════════════════════════════════════

export function filterLogsByPeriod(logs, period, now = new Date()) {
  if (period === 'all') return logs;
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - parseInt(period));
  const cs = cutoff.toISOString().split('T')[0];
  return logs.filter(l => l.date >= cs);
}

export function computeStats(filteredLogs, watches) {
  const total = filteredLogs.length;
  const days = new Set(filteredLogs.map(l => l.date)).size;
  const unique = new Set(filteredLogs.map(l => l.watchId)).size;

  const wm = {};
  filteredLogs.forEach(l => { wm[l.watchId] = (wm[l.watchId] || 0) + 1; });
  const favId = Object.keys(wm).sort((a, b) => wm[b] - wm[a])[0];
  const fav = favId ? watches.find(x => x.id === favId) : null;

  const collectionValue = watches.reduce((s, w) => s + (w.price || 0), 0);

  return { total, days, unique, collectionSize: watches.length, favourite: fav, collectionValue };
}

export function computeCollectionReport(filteredLogs, allLogs, watches) {
  const wm = {};
  filteredLogs.forEach(l => { wm[l.watchId] = (wm[l.watchId] || 0) + 1; });

  return watches.map(w => {
    const cnt = wm[w.id] || 0;
    const cpw = (w.price && cnt) ? w.price / cnt : null;
    const paid = w.price || null;
    const mp = w.marketPrice || null;
    const delta = (mp != null && paid != null) ? mp - paid : null;
    const pct = (delta != null && paid) ? delta / paid * 100 : null;
    const pdate = w.purchaseDate || null;

    const allWLogs = allLogs.filter(l => l.watchId === w.id).map(l => l.date).sort();
    let avgFreq = null;
    if (allWLogs.length >= 2) {
      let totalGap = 0;
      for (let i = 1; i < allWLogs.length; i++) {
        totalGap += (new Date(allWLogs[i] + 'T12:00:00') - new Date(allWLogs[i - 1] + 'T12:00:00')) / 86400000;
      }
      avgFreq = Math.round(totalGap / (allWLogs.length - 1));
    }
    return { w, cnt, cpw, paid, mp, delta, pct, pdate, avgFreq };
  });
}

export function computeReportTotals(rows) {
  const totWears = rows.reduce((s, r) => s + r.cnt, 0);
  const totPaidAll = rows.reduce((s, r) => s + (r.paid || 0), 0);
  const rowsWDelta = rows.filter(r => r.delta != null);
  const totMktSum = rows.reduce((s, r) => s + (r.mp || 0), 0);
  const totGain = rowsWDelta.reduce((s, r) => s + r.delta, 0);
  const paidWMkt = rowsWDelta.reduce((s, r) => s + (r.paid || 0), 0);
  const totGainPct = paidWMkt > 0 ? totGain / paidWMkt * 100 : null;
  const avgCpw = totWears > 0 && totPaidAll > 0 ? totPaidAll / totWears : null;

  return { totWears, totPaidAll, totMktSum, totGain, totGainPct, avgCpw };
}

export function sortReportRows(rows, sortSpec) {
  const [sortField, sortDir] = sortSpec.split('-');
  const asc = sortDir === 'asc';
  const numSort = (va, vb) => {
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    return asc ? va - vb : vb - va;
  };
  return [...rows].sort((a, b) => {
    switch (sortField) {
      case 'watch': {
        const sa = (a.w.brand + ' ' + a.w.name).toLowerCase();
        const sb = (b.w.brand + ' ' + b.w.name).toLowerCase();
        return asc ? sa.localeCompare(sb) : sb.localeCompare(sa);
      }
      case 'wears':  return numSort(a.cnt, b.cnt);
      case 'cpw':    return numSort(a.cpw, b.cpw);
      case 'paid':   return numSort(a.paid, b.paid);
      case 'market': return numSort(a.mp, b.mp);
      case 'delta':  return numSort(a.delta, b.delta);
      case 'pct':    return numSort(a.pct, b.pct);
      case 'pdate': {
        if (!a.pdate && !b.pdate) return 0;
        if (!a.pdate) return 1;
        if (!b.pdate) return -1;
        return asc ? a.pdate.localeCompare(b.pdate) : b.pdate.localeCompare(a.pdate);
      }
      case 'freq': return numSort(a.avgFreq, b.avgFreq);
      default: return 0;
    }
  });
}

// ══════════════════════════════════════════
//  YEAR-IN-REVIEW (pure computation)
// ══════════════════════════════════════════

export function computeYearInReview(year, watches, logs) {
  const yr = String(year);
  const watchIds = new Set(watches.map(w => w.id));
  const yLogs = logs.filter(l => l.date.startsWith(yr) && watchIds.has(l.watchId));

  const totalWears = yLogs.length;
  const wearDays = new Set(yLogs.map(l => l.date)).size;
  const newWatches = watches.filter(w => w.purchaseDate && w.purchaseDate.startsWith(yr)).length;
  const wornSet = new Set(yLogs.map(l => l.watchId));
  const unworn = watches.filter(w => !wornSet.has(w.id)).length;

  const wearMap = {};
  yLogs.forEach(l => { wearMap[l.watchId] = (wearMap[l.watchId] || 0) + 1; });
  const topWatchId = Object.keys(wearMap).sort((a, b) => wearMap[b] - wearMap[a])[0] || null;
  const topWatch = topWatchId ? watches.find(w => w.id === topWatchId) : null;

  const ucMap = {};
  yLogs.forEach(l => { ucMap[l.useCase] = (ucMap[l.useCase] || 0) + 1; });
  const topUC = Object.keys(ucMap).sort((a, b) => ucMap[b] - ucMap[a])[0] || null;

  const mMap = {};
  yLogs.forEach(l => { const m = l.date.slice(0, 7); mMap[m] = (mMap[m] || 0) + 1; });
  const topMonth = Object.keys(mMap).sort((a, b) => mMap[b] - mMap[a])[0] || null;
  const topMonthLabel = topMonth ? new Date(topMonth + '-15').toLocaleDateString('en-US', { month: 'long' }) : null;

  return {
    totalWears, wearDays, newWatches, unworn,
    topWatch, topWatchWears: topWatchId ? wearMap[topWatchId] : 0,
    topUC, topUCWears: topUC ? ucMap[topUC] : 0,
    topMonth, topMonthLabel, topMonthWears: topMonth ? mMap[topMonth] : 0,
  };
}

// ══════════════════════════════════════════
//  MONTHLY REVIEW (pure computation)
// ══════════════════════════════════════════

export function computeMonthlyReview(year, month, watches, logs) {
  const watchIds = new Set(watches.map(w => w.id));
  const prefix = `${year}-${String(month + 1).padStart(2, '0')}`;
  const mLogs = logs.filter(l => l.date.startsWith(prefix) && watchIds.has(l.watchId));

  if (!mLogs.length) return { totalWears: 0, wearDays: 0, uniqueCount: 0, topWatch: null, topUC: null, topDow: null };

  const totalWears = mLogs.length;
  const wearDays = new Set(mLogs.map(l => l.date)).size;
  const uniqueCount = new Set(mLogs.map(l => l.watchId)).size;

  const wm = {}; mLogs.forEach(l => { wm[l.watchId] = (wm[l.watchId] || 0) + 1; });
  const topWId = Object.keys(wm).sort((a, b) => wm[b] - wm[a])[0];
  const topWatch = topWId ? watches.find(w => w.id === topWId) : null;
  const topWatchWears = topWId ? wm[topWId] : 0;

  const ucm = {}; mLogs.forEach(l => { ucm[l.useCase] = (ucm[l.useCase] || 0) + 1; });
  const topUC = Object.keys(ucm).sort((a, b) => ucm[b] - ucm[a])[0] || null;
  const topUCWears = topUC ? ucm[topUC] : 0;

  const dowm = {}; mLogs.forEach(l => { const d = new Date(l.date + 'T12:00:00').getDay(); dowm[d] = (dowm[d] || 0) + 1; });
  const topDow = Object.keys(dowm).sort((a, b) => dowm[b] - dowm[a])[0];
  const topDowWears = topDow !== undefined ? dowm[topDow] : 0;

  return { totalWears, wearDays, uniqueCount, topWatch, topWatchWears, topUC, topUCWears, topDow: Number(topDow), topDowWears };
}

// ══════════════════════════════════════════
//  MONTH NAVIGATION
// ══════════════════════════════════════════

export function monthRevNav(year, month, dir) {
  let m = month + dir;
  let y = year;
  if (m < 0)  { m = 11; y--; }
  if (m > 11) { m = 0;  y++; }
  return { year: y, month: m };
}

// What a sale made or lost against the price paid; null unless both are known.
export function saleResult(w) {
  if (!w || w.pastReason !== 'sold' || w.soldPrice == null || w.soldPrice === '') return null;
  const paid = Number(w.price), sold = Number(w.soldPrice);
  if (!(paid > 0) || !Number.isFinite(sold)) return null;
  return sold - paid;
}
// The closed "Past watches" row: how many, how many sold, and what the sales made in all.
export function pastSummary(list) {
  const sold = (list || []).filter(w => w.pastReason === 'sold');
  const results = sold.map(saleResult).filter(r => r != null);
  return { count: (list || []).length, sold: sold.length, result: results.length ? results.reduce((t, r) => t + r, 0) : null };
}

// Next service date, the warranty's twin: a card line in the last 60 days and after the
// date has passed, nothing before that.
export function serviceStatus(w, today = new Date()) {
  if (!w.nextService) return null;
  const todayNorm = new Date(today); todayNorm.setHours(0, 0, 0, 0);
  // Midnight to midnight, so the count is whole days whatever the hour.
  const due = new Date(w.nextService + 'T00:00:00');
  const days = Math.round((due - todayNorm) / 86400000);
  if (isNaN(days)) return null;
  if (days < 0)   return { days, text: 'Service overdue' };
  if (days <= 60) return { days, text: `Service due: ${days}d` };
  return null;
}

// ══════════════════════════════════════════
//  WARRANTY STATUS
// ══════════════════════════════════════════

export function warrantyStatus(w, today = new Date()) {
  if (!w.warrantyExpiry) return null;
  const todayNorm = new Date(today); todayNorm.setHours(0, 0, 0, 0);
  const exp = new Date(w.warrantyExpiry + 'T12:00:00');
  const days = Math.round((exp - todayNorm) / 86400000);
  if (days < 0)   return { cls: 'warranty-expired', text: 'Warranty expired' };
  if (days <= 60) return { cls: 'warranty-expiring', text: `Warranty: ${days}d left` };
  const mo = Math.round(days / 30);
  return { cls: 'warranty-active', text: `✓ Warranty: ${mo}mo left` };
}

// ══════════════════════════════════════════
//  WISHLIST REORDER (pure array logic)
// ══════════════════════════════════════════

export function reorderList(list, fromId, toId) {
  if (!fromId || !toId || fromId === toId) return list;
  const fromIdx = list.findIndex(x => x.id === fromId);
  const toIdx = list.findIndex(x => x.id === toId);
  if (fromIdx < 0 || toIdx < 0) return list;
  const result = [...list];
  const [item] = result.splice(fromIdx, 1);
  result.splice(toIdx, 0, item);
  return result;
}

// ══════════════════════════════════════════
//  FRIEND REQUEST STATE MACHINE
// ══════════════════════════════════════════

export function computeFriendState(sentRequests, receivedRequests) {
  const friends = new Set();
  for (const [, req] of sentRequests) {
    if (req.status === 'accepted') friends.add(req.receiver_id || req.userId);
  }
  for (const [, req] of receivedRequests) {
    if (req.status === 'accepted') friends.add(req.sender_id || req.userId);
  }
  return friends;
}

export function getFriendStatus(userId, { friends, sentRequests, receivedRequests }) {
  if (friends.has(userId)) return 'friends';
  const sent = sentRequests.get(userId);
  if (sent && sent.status === 'pending') return 'pending_sent';
  const received = receivedRequests.get(userId);
  if (received && received.status === 'pending') return 'pending_received';
  return 'none';
}

/**
 * Does following a profile need the owner's approval?
 * `followers`, `private` and `friends_only` profiles take a follow request;
 * `public` (or an unset value) can be followed directly.
 *
 * @param {string|null|undefined} privacy - profiles.profile_privacy
 * @returns {boolean}
 */
export function followNeedsRequest(privacy) {
  return privacy === 'followers' || privacy === 'private' || privacy === 'friends_only';
}

/**
 * Compute the set of user IDs who are mutual friends with currentUserId.
 * A friendship is active when BOTH sides of the friend_request row are verified
 * AND the current user follows the other person (mutual-follow prerequisite).
 *
 * @param {Array}  friendRequests  - array of friend_request rows from DB
 *                                   each row: { initiator_id, target_id,
 *                                               initiator_verified, target_verified }
 * @param {Set}    followingSet    - set of user IDs the current user follows
 * @param {string} currentUserId  - the current user's ID
 * @returns {Set<string>}
 */
export function computeFriendships(friendRequests, followingSet, currentUserId) {
  const friendships = new Set();
  for (const r of friendRequests) {
    if (r.status === 'accepted') {
      const otherId = r.initiator_id === currentUserId ? r.target_id : r.initiator_id;
      if (followingSet.has(otherId)) friendships.add(otherId);
    }
  }
  return friendships;
}

// ══════════════════════════════════════════
//  FEED LIKES AGGREGATION
// ══════════════════════════════════════════

export function aggregateLikes(likesData, logIds, currentUserId) {
  const feedLikes = {};
  logIds.forEach(id => feedLikes[id] = { count: 0, liked: false });
  (likesData || []).forEach(l => {
    if (feedLikes[l.log_id]) {
      feedLikes[l.log_id].count++;
      if (l.user_id === currentUserId) feedLikes[l.log_id].liked = true;
    }
  });
  return feedLikes;
}

export function aggregateCommentCounts(commentData) {
  const counts = {};
  (commentData || []).forEach(c => { counts[c.log_id] = (counts[c.log_id] || 0) + 1; });
  return counts;
}

// ══════════════════════════════════════════
//  COLLECTION VALUE CHART DATA
// ══════════════════════════════════════════

export function computeCollectionValuePoints(watches) {
  let cum = 0;
  const wWithDate = watches
    .filter(w => w.purchaseDate && w.price)
    .sort((a, b) => a.purchaseDate.localeCompare(b.purchaseDate));
  return wWithDate.map(w => {
    cum += w.price;
    return { x: w.purchaseDate, y: cum, label: w.brand + ' ' + w.name, price: w.price };
  });
}

// ══════════════════════════════════════════
//  DAY-OF-WEEK REPORT (pure computation)
// ══════════════════════════════════════════

export function computeDowReport(logs, watches) {
  const DOW_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return DOW_NAMES.map((dayName, dow) => {
    const dayLogs = logs.filter(l => new Date(l.date + 'T12:00:00').getDay() === dow);
    if (!dayLogs.length) return { dayName, dow, w: null, cnt: 0, total: 0 };
    const wm = {}; dayLogs.forEach(l => { wm[l.watchId] = (wm[l.watchId] || 0) + 1; });
    const topId = Object.keys(wm).sort((a, b) => wm[b] - wm[a])[0];
    return { dayName, dow, w: watches.find(x => x.id === topId) || null, cnt: wm[topId], total: dayLogs.length };
  });
}

// ══════════════════════════════════════════
//  AUTO-SUGGEST TAGS (pure pattern matching)
// ══════════════════════════════════════════

export function autoSuggestTags(brand, name, ref) {
  const t = `${brand} ${name} ${ref || ''}`.toLowerCase();
  const r = [];
  if (/sub(mariner)?|dive|aqua|sea|marine|diver|fathom/.test(t)) r.push('Dive');
  if (/chrono(graph)?/.test(t)) r.push('Chronograph');
  if (/\bgmt\b|dual.?time/.test(t)) r.push('GMT');
  if (/pilot|aviator|navitimer|fli[ei]ger/.test(t)) r.push('Pilot');
  if (/\bfield\b|military/.test(t)) r.push('Field');
  if (/dress|calatrava|\btank\b|senator|datejust/.test(t)) r.push('Dress');
  if (/skeleton|squelette/.test(t)) r.push('Skeleton');
  if (/vintage/.test(t)) r.push('Vintage');
  if (/tourbillon|perpetual|moonphase|complication/.test(t)) r.push('Complication');
  if (/aquanaut|nautilus|royal.?oak|sport.?lux/.test(t)) r.push('Sport-Luxury');
  else if (/sport/.test(t)) r.push('Sport');
  return r;
}

// ══════════════════════════════════════════
//  OEM STRAP GUESSER (pure pattern matching)
// ══════════════════════════════════════════

export function guessOEMStrap(w) {
  const ref   = (w.ref   || '').toLowerCase();
  const brand = (w.brand || '').toLowerCase();
  const name  = (w.name  || '').toLowerCase();

  // Specific ref matches
  if (ref.includes('77451or') || ref.includes('1361or'))
    return { name: 'Integrated Pink Gold Bracelet', material: '18K Pink Gold' };
  if (ref.includes('26715st') || ref.includes('1356st'))
    return { name: 'Integrated Steel Bracelet', material: 'Steel' };
  if (ref.includes('5010') && (ref.includes('b64') || brand.includes('blancpain')))
    return { name: 'Black Rubber Strap', material: 'Rubber' };
  if (ref.includes('77605ok') || ref.includes('a101ca'))
    return { name: 'Grey Rubber Strap', material: 'Rubber' };
  if (brand.includes('kurono') && name.includes('jubilee'))
    return { name: 'Black Calfskin Leather Strap', material: 'Calf Leather' };

  // Brand + model keyword fallbacks
  if (brand.includes('audemars')) {
    if (name.includes('offshore'))  return { name: 'Rubber Strap', material: 'Rubber' };
    if (name.includes('royal oak')) return { name: 'Integrated Steel Bracelet', material: 'Steel' };
  }
  if (brand.includes('blancpain') && (name.includes('fathom') || name.includes('fifty')))
    return { name: 'Rubber Strap', material: 'Rubber' };
  if (brand.includes('rolex')) {
    if (name.includes('cellini') || name.includes('day-date'))
      return { name: 'Leather Strap', material: 'Leather' };
    return { name: 'Oyster Bracelet', material: 'Steel' };
  }
  if (brand.includes('omega')) {
    if (name.includes('de ville')) return { name: 'Leather Strap', material: 'Leather' };
    return { name: 'Metal Bracelet', material: 'Steel' };
  }
  if (brand.includes('tudor')) {
    if (name.includes('black bay') || name.includes('pelagos')) return { name: 'Fabric Strap', material: 'Fabric' };
    return { name: 'Steel Bracelet', material: 'Steel' };
  }
  if (brand.includes('tag heuer')) return { name: 'Rubber Strap', material: 'Rubber' };
  if (brand.includes('patek')) {
    if (name.includes('aquanaut') || name.includes('nautilus')) return { name: 'Rubber Strap', material: 'Rubber' };
    return { name: 'Leather Strap', material: 'Leather' };
  }
  if (brand.includes('cartier') || brand.includes('vacheron') || brand.includes('jaeger'))
    return { name: 'Leather Strap', material: 'Leather' };
  if (brand.includes('iwc')) {
    if (name.includes('aquatimer')) return { name: 'Rubber Strap', material: 'Rubber' };
    return { name: 'Leather Strap', material: 'Leather' };
  }
  if (brand.includes('panerai'))  return { name: 'Leather Strap', material: 'Leather' };
  if (brand.includes('grand seiko') || brand.includes('seiko') || brand.includes('orient'))
    return { name: 'Leather Strap', material: 'Leather' };

  // Generic name-keyword fallback
  if (/sub(mariner)?|dive|diver|fathom|pelagos|aqua/.test(name))
    return { name: 'Rubber Strap', material: 'Rubber' };
  if (/pilot|aviator|field|explorer/.test(name))
    return { name: 'Leather Strap', material: 'Leather' };

  return null;
}

// ══════════════════════════════════════════
//  MARKET PRICE ROW HTML (pure formatter)
// ══════════════════════════════════════════

export function marketPriceRowHTML(w) {
  const mp = w.marketPrice;
  if (!mp) return '';
  const delta = w.price ? mp - w.price : null;
  const pct   = delta != null && w.price ? (delta / w.price * 100).toFixed(0) : null;
  const sign  = delta >= 0 ? '+' : '-';
  const deltaHTML = delta != null
    ? `<span class="mp-delta ${delta >= 0 ? 'mp-up' : 'mp-down'}">${sign}${fmtMoney(Math.abs(delta))} (${sign}${Math.abs(pct)}%)</span>`
    : '';
  const srcHTML = w.marketPriceDate ? `<span class="mp-src">${fmtDate(w.marketPriceDate)}</span>` : '';
  return `<div class="market-price-row" onclick="openEditWatch('${w.id}')">
    <span class="mp-label">Market</span>
    <span class="mp-value">${fmtMoney(mp)}</span>
    ${deltaHTML}
    ${srcHTML}
  </div>`;
}

// ══════════════════════════════════════════
//  @MENTION HELPERS
// ══════════════════════════════════════════

/**
 * Given a text input element, return the @-query string immediately before
 * the cursor (e.g. "jo" if the text before cursor ends in "@jo"), or null
 * if the cursor is not in an active mention context.
 */
export function getMentionQuery(inputValue, cursorPos) {
  const before = inputValue.slice(0, cursorPos);
  const m = before.match(/@([\w.]*)$/);
  return m ? m[1] : null;
}

/**
 * Extract all @mentioned usernames from a comment body string.
 * Returns a de-duped array of username strings (without the @).
 */
export function extractMentionedUsernames(text) {
  if (!text) return [];
  return [...new Set((text.match(/@([\w.]+)/g) || []).map(m => m.slice(1)))];
}

/**
 * Render a comment body: escapes HTML then wraps @username tokens in
 * a clickable <span class="mention-link"> element.
 * onClickFn is a string like "viewUserByUsername" injected into onclick.
 */
export function renderCommentBody(body, onClickFn = 'viewUserByUsername') {
  if (!body) return '';
  return escHtml(body).replace(/@([\w.]+)/g, (match, username) =>
    `<span class="mention-link" onclick="${onClickFn}('${escAttr(username)}')">@${escHtml(username)}</span>`
  );
}

// ══════════════════════════════════════════
//  NOTIFICATION HELPERS
// ══════════════════════════════════════════

/**
 * Returns the human-readable body text for a notification.
 * actorName is the display_name or username of the actor.
 */
export function notificationBody(type, actorName, opts = {}) {
  const nm = actorName || 'Someone';
  switch (type) {
    case 'follow_request':     return `${nm} wants to follow you`;
    case 'follow_accepted':    return `${nm} accepted your follow request`;
    case 'follow':             return `${nm} started following you`;
    case 'like':               return `${nm} liked your post`;
    case 'comment':            return `${nm} commented on your post`;
    case 'comment_also':       return `${nm} also commented on a post you liked or commented on`;
    case 'comment_like':       return `${nm} liked your comment`;
    case 'mention':            return `${nm} mentioned you`;
    case 'club_join_request':  return `${nm} wants to join your club`;
    case 'club_join_accepted': return `${nm} approved your club request`;
    case 'club_invite':        return `${nm} invited you to join a club`;
    case 'club_promoted':        return `${nm} made you an owner of a club`;
    case 'friend_request':       return `${nm} wants to be close friends`;
    case 'friend_accepted':      return `You and ${nm} are now close friends`;
    case 'badge_earned':
      return opts.badgeName
        ? `You earned the ${opts.badgeName} badge`
        : 'You earned a new badge';
    case 'share_comment':
      return `${nm} commented on your shared ${opts.shareKind === 'collection' ? 'collection' : 'wishlist'} link`;
    default:                     return '';
  }
}

/**
 * Returns true for notification types that have Accept/Decline action buttons
 * and must NOT be auto-marked as read when the panel opens.
 */
export function notificationIsActionable(type) {
  return type === 'follow_request' || type === 'club_join_request' || type === 'club_invite' || type === 'friend_request';
}

/**
 * Returns true for types that tap-navigate to a feed post via scrollToFeedPost.
 * ref_id for these is a log/post ID.
 */
export function notificationScrollsToPost(type) {
  return type === 'like' || type === 'comment' || type === 'comment_also' || type === 'comment_like' || type === 'mention';
}

/**
 * Returns true for types that tap-navigate to a club detail view.
 * ref_id for these is a club ID.
 */
export function notificationOpensClub(type) {
  return type === 'club_join_accepted' || type === 'club_promoted';
}

/**
 * Returns true for types that tap-navigate to the actor's profile.
 */
export function notificationOpensProfile(type) {
  return type === 'follow' || type === 'follow_accepted'
      || type === 'friend_accepted';
}

/**
 * Returns true for types that tap-open the Shared-links modal (share-link comments).
 */
export function notificationOpensShareLinks(type) {
  return type === 'share_comment';
}

/**
 * Returns true for types that tap-navigate to the badge wall.
 */
export function notificationOpensBadgeWall(type) {
  return type === 'badge_earned';
}

/**
 * Types that survive the panel's auto mark-all-read. Badge rows are the
 * unseen-badge nudge — merely opening the bell shouldn't extinguish them; only
 * reaching the badge wall (or an explicit "Mark all read") does.
 */
export function notifStaysUnreadOnPanelOpen(type) {
  return type === 'badge_earned';
}

/**
 * Fold the separately-fetched unread badge rows into the recency window, deduped
 * and newest-first. Chronological order is kept deliberately: an old badge row
 * sorted to the top would sit above today's notifications and read as a bug.
 */
export function mergeBadgeNotifs(recent, badgeRows) {
  const have = new Set((recent || []).map(n => n && n.id));
  const extra = (badgeRows || []).filter(n => n && !have.has(n.id));
  if (!extra.length) return recent || [];
  return [...(recent || []), ...extra]
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
}

/**
 * Shape the notif_poll() RPC payload (one-request bell poll, audit CLIENT-4)
 * into what the client used to assemble from six requests: window + badge
 * top-up merged via mergeBadgeNotifs, enrichment under the client's names
 * (share_comment -> shareComment, absent -> null), unread count, DM count.
 * Returns null on a malformed payload so the bell keeps its last state.
 */
export function shapeNotifPoll(payload) {
  if (!payload || !Array.isArray(payload.notifications)) return null;
  const topup = Array.isArray(payload.badge_topup) ? payload.badge_topup : [];
  const notifs = mergeBadgeNotifs(payload.notifications, topup).map(n => ({
    id: n.id, type: n.type, actor_id: n.actor_id, ref_id: n.ref_id,
    is_read: n.is_read, created_at: n.created_at,
    actor: n.actor || null, club: n.club || null, shareComment: n.share_comment || null,
  }));
  return {
    notifs,
    unread: notifs.filter(n => !n.is_read).length,
    dmUnread: Number(payload.dm_unread) || 0,
  };
}

/**
 * Build the bell-inbox rows for a set of newly-earned badges.
 * Self-addressed (recipient = earner) and actor-less, like 'system'.
 * badges: [{ ref, name }]. ref_id is the badge ref as a string.
 */
export function buildBadgeNotificationRows(badges, userId) {
  return (badges || []).map(b => ({
    user_id: userId,
    type: 'badge_earned',
    actor_id: null,
    ref_id: String(b.ref),
    is_read: false,
  }));
}

/**
 * Returns true for types that must include a ref_id when inserted.
 * Follow types don't need one; all feed + club types do.
 */
export function notificationRequiresRefId(type) {
  return notificationScrollsToPost(type) || notificationOpensClub(type) || type === 'club_invite' || type === 'club_join_request';
}

/**
 * Format the bell badge count. Returns '9+' for counts over 9,
 * the count as a string for 1-9, and null (hidden) for 0 or below.
 */
export function formatBadgeCount(n) {
  if (n <= 0) return null;
  return n > 9 ? '9+' : String(n);
}

/**
 * Compute the set of user IDs that should receive a `comment_also` notification
 * when a new comment is posted. Excludes the current commenter and the post owner
 * (who gets a separate `comment` notification).
 */
export function buildCommentAlsoTargets(likerIds, commenterIds, currentUserId, postOwnerId) {
  return [...new Set([...likerIds, ...commenterIds])].filter(
    uid => uid !== currentUserId && uid !== postOwnerId
  );
}

// Instagram/Strava model: you can delete a comment if you wrote it, or if you
// own the post it's on. Mirrors the RLS DELETE policy on the comments table.
export function canDeleteComment(comment, post, userId) {
  if (!userId || !comment || !post) return false;
  return comment.user_id === userId || post.user_id === userId;
}

// ══════════════════════════════════════════
//  ONBOARDING CHECKLIST STATE
// ══════════════════════════════════════════

export function onboardingChecklistState(earnedRefs, opts = {}) {
  const has = (r) => (earnedRefs instanceof Set ? earnedRefs.has(r) : (earnedRefs || []).includes(r));
  const steps = [
    { key: 'watch',   label: 'Add your first watch',  ref: 1, done: has(1) },
    { key: 'wear',    label: 'Log a wear',            ref: 3, done: has(3) },
    // Measure step completes when the user *tries* a measurement (taps Start
    // Listening), not only on save. The First Measurement badge (ref 2) still
    // requires a saved reading and also satisfies this step.
    { key: 'measure', label: 'Measure accuracy', ref: 2, done: has(2) || !!opts.triedMeasure },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  const complete = doneCount === steps.length;
  // `visible` is the render gate. `opts.loaded` says whether the earned-badge
  // list has actually come back from the DB: before it has (or if the query
  // failed), an empty list would read as "0/3 — brand-new user" and the card
  // would flash for everyone on a slow connection. Unknown → hidden.
  const visible = opts.loaded !== false && !complete;
  return { steps, doneCount, total: steps.length, complete, visible };
}

// Whether to auto-open the first-wear-log onboarding compose. Fires once ever,
// for a genuinely NEW user (recent account, >=1 watch, no wear-logs yet) who
// hasn't been shown it. isNewAccount (account age within a window) excludes
// pre-existing silent watch-owners; logCount===0 excludes anyone already logging;
// alreadyShown (a per-user flag) enforces once-ever. Pure — caller passes state.
export function shouldPromptFirstWear(state) {
  const { loggedIn, isDemo, isNewAccount, watchCount, logCount, alreadyShown } = state;
  return !!loggedIn && !isDemo && !!isNewAccount && watchCount >= 1 && logCount === 0 && !alreadyShown;
}

// True if this watch already has a WEAR entry logged today (measurement shares
// don't count — see isWearEntry). Used to suppress the post-measurement
// "log a wear" prompt so repeat-measurers aren't nagged twice in one day.
export function hasWornToday(logs, watchId, today) {
  return (logs || []).some(l => l && l.watchId === watchId && l.date === today && isWearEntry(l));
}

// Label for one unsaved measurement session row (measurement_sessions) shown in the
// watch accuracy panel's "Unsaved readings" block.
export function unsavedReadingLabel(row, now = new Date()) {
  const r = Number(row.rate);
  // Sign derived AFTER rounding (audit F7): -0.04 used to render as "-0.0 s/d"
  const mag = Math.abs(r).toFixed(1);
  const rateStr = (mag === '0.0' ? '' : r > 0 ? '+' : '-') + mag + ' s/d';
  const ampStr = row.amplitude ? 'Amp: ' + row.amplitude + '°' : '';
  const d = new Date(row.created_at);
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  const dateStr = diff <= 0 ? 'Today' : diff === 1 ? 'Yesterday' : diff + ' days ago';
  return { rateStr, dateStr, ampStr };
}

// Which watch to offer as a one-tap "wearing it again?" log. Same audience rule as the
// server-side wear reminder: a log in the last `lookbackDays`, none today, past `minHour`.
export function logAgainCandidate({ logs, watches, today, hour, minHour = 17, lookbackDays = 14 }) {
  if (hour < minHour) return null;
  if ((logs || []).some(l => l && l.date === today)) return null;
  const cutoff = new Date(today + 'T00:00:00'); cutoff.setDate(cutoff.getDate() - lookbackDays);
  const cutoffStr = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, '0')}-${String(cutoff.getDate()).padStart(2, '0')}`;
  const recent = (logs || []).filter(l => l && l.date && l.date >= cutoffStr && l.date < today)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  if (!recent.length) return null;
  return (watches || []).find(w => w.id === recent[0].watchId) || null;
}

// Auto-keep gate: write a converged, plausible measurement to history without a Save tap.
// Rejected sessions stay in the "Unsaved readings" tray. `ticks` = accepted ticks (the weekly
// review's 'good' proxy is >= 40); |rate| > 60 s/d is a mis-lock; a near-identical retry on the
// same watch inside 10 minutes adds nothing.
export function shouldAutoKeepReading({ converged, rate, ticks, watchId, loggedIn, demo, runnerActive, lastKept, nowMs, maxAbsRate = 60, minTicks = 40, dupWindowMs = 600000, dupDelta = 0.5 }) {
  if (!loggedIn || demo || runnerActive || !watchId) return false;
  if (!converged) return false;
  if (rate == null) return false;
  const r = Number(rate);
  if (!Number.isFinite(r) || Math.abs(r) > maxAbsRate) return false;
  if (!(Number(ticks) >= minTicks)) return false;
  if (lastKept && lastKept.watchId === watchId && (nowMs - lastKept.atMs) < dupWindowMs && Math.abs(Number(lastKept.rate) - r) <= dupDelta) return false;
  return true;
}

// Accuracy history — per-day grouping and the trend chart (Measure hint card + History page).
export function groupReadingsByDay(rows) {
  const byDay = new Map();
  (rows || []).forEach(r => {
    if (!r || r.rate == null || !Number.isFinite(Number(r.rate))) return;
    const d = new Date(r.created_at);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(r);
  });
  return [...byDay.keys()].sort().map(date => {
    const list = byDay.get(date).slice().sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    const rates = list.map(r => Number(r.rate)).sort((a, b) => a - b);
    const mid = Math.floor(rates.length / 2);
    const median = rates.length % 2 ? rates[mid] : (rates[mid - 1] + rates[mid]) / 2;
    return { date, median, min: rates[0], max: rates[rates.length - 1], n: rates.length, rows: list };
  });
}

export function filterDaysByRange(days, range, now = new Date()) {
  const months = { '1M': 1, '3M': 3, '1Y': 12 }[range];
  if (!months) return days || [];
  const cutoff = new Date(now.getFullYear(), now.getMonth() - months, now.getDate());
  const c = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, '0')}-${String(cutoff.getDate()).padStart(2, '0')}`;
  return (days || []).filter(d => d.date >= c);
}

// Dot sizes in the two accuracy charts below. They build SVG as plain strings (no page to read a token from), so
// the numbers are repeated here: each must equal its design-system.css token (--chart-dot, --chart-dot-focus,
// --chart-dot-row); tests/chart-tokens.test.js fails when one moves without the other.
export const CHART_DOT_R = { day: 3.5, focus: 5, row: 4.5 };

// Rate-over-time SVG: one dot per day (that day's median), a thin min–max bar when n>1,
// guide bands at ±5 (green) and ±15 (amber), zero line, newest dot emphasised. Time-
// proportional x axis; a single day sits in the middle. Pure string, no DOM.
export function accuracyTrendSvg(days, { width = 320, height = 120, pad = 10, labels = false } = {}) {
  if (!days || !days.length) return '';
  const t = days.map(d => new Date(d.date + 'T12:00:00').getTime());
  const t0 = Math.min(...t), t1 = Math.max(...t);
  const lo = Math.max(-60, Math.min(-6, ...days.map(d => d.min)) - 1);
  const hi = Math.min(60, Math.max(6, ...days.map(d => d.max)) + 1);
  const x = (ms) => t1 === t0 ? width / 2 : pad + (ms - t0) / (t1 - t0) * (width - 2 * pad);
  const y = (v) => pad + (hi - Math.max(lo, Math.min(hi, v))) / (hi - lo) * (height - 2 * pad);
  const band = (a, b, cls) => `<rect class="${cls}" x="0" y="${y(b).toFixed(1)}" width="${width}" height="${(y(a) - y(b)).toFixed(1)}"/>`;
  let s = `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Accuracy over time" class="u-maxw-100pct u-d-block">`;
  s += band(-15, 15, 'acc-band-15') + band(-5, 5, 'acc-band-5');
  s += `<line class="acc-zero" x1="0" x2="${width}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}"/>`;
  if (labels) [15, 5, 0, -5, -15].filter(v => v > lo && v < hi).forEach(v => { s += `<text class="acc-label" x="${width - 2}" y="${(y(v) - 2).toFixed(1)}" text-anchor="end">${v > 0 ? '+' : ''}${v}</text>`; });
  if (days.length > 1) {
    s += `<polyline class="acc-line" fill="none" points="${days.map((d, i) => `${x(t[i]).toFixed(1)},${y(d.median).toFixed(1)}`).join(' ')}"/>`;
  }
  days.forEach((d, i) => {
    const cx = x(t[i]).toFixed(1);
    if (d.n > 1) s += `<line class="acc-range" data-day="${d.date}" x1="${cx}" x2="${cx}" y1="${y(d.max).toFixed(1)}" y2="${y(d.min).toFixed(1)}"/>`;
    const latest = i === days.length - 1;
    s += `<circle class="acc-dot${latest ? ' acc-dot-latest' : ''}" data-day="${d.date}" cx="${cx}" cy="${y(d.median).toFixed(1)}" r="${latest ? CHART_DOT_R.focus : CHART_DOT_R.day}"/>`;
  });
  return s + '</svg>';
}

// Accuracy overview (every watch on one screen): green within ±5 s/d, amber within ±15, red beyond.
export function accuracyStatus(rate) {
  const a = Math.abs(Number(rate));
  return a <= 5 ? 'good' : a <= 15 ? 'warn' : 'bad';
}

// One watch's line in the overview. `latest` is the newest usable reading whatever the range;
// `inRange` (count, spread, mean of the day medians — the per-watch page's own average) is
// null when nothing falls in the range.
export function summarizeWatchAccuracy(rows, range, now = new Date()) {
  const valid = (rows || []).filter(r => r.rate != null && Number.isFinite(Number(r.rate)));
  if (!valid.length) return { latest: null, inRange: null };
  const top = valid.reduce((a, b) => (new Date(b.created_at) > new Date(a.created_at) ? b : a));
  const latest = { rate: Number(top.rate), created_at: top.created_at };
  const days = filterDaysByRange(groupReadingsByDay(valid), range, now);
  if (!days.length) return { latest, inRange: null };
  return { latest, inRange: {
    n: days.reduce((s, d) => s + d.n, 0),
    min: Math.min(...days.map(d => d.min)),
    max: Math.max(...days.map(d => d.max)),
    avg: days.reduce((s, d) => s + d.median, 0) / days.length,
  } };
}

// Every watch in the collection with its summary, measured ones first in the chosen order
// ('accurate' | 'recent' | 'name'), never-measured ones last by name. Readings on a watch
// that is no longer in the collection are dropped.
export function buildAccuracyOverview(watches, rows, range, sort, now = new Date()) {
  const by = new Map();
  (rows || []).forEach(r => { if (!by.has(r.watch_id)) by.set(r.watch_id, []); by.get(r.watch_id).push(r); });
  const list = (watches || []).map(w => ({ id: w.id, label: `${w.brand || ''} ${watchModelName(w)}`.trim(), ...summarizeWatchAccuracy(by.get(w.id), range, now) }));
  const byLabel = (a, b) => a.label.localeCompare(b.label);
  const cmp = sort === 'recent' ? (a, b) => new Date(b.latest.created_at) - new Date(a.latest.created_at)
    : sort === 'name' ? byLabel
    : (a, b) => Math.abs(a.latest.rate) - Math.abs(b.latest.rate);
  return [...list.filter(w => w.latest).sort((a, b) => cmp(a, b) || byLabel(a, b)), ...list.filter(w => !w.latest).sort(byLabel)];
}

// A watch's model line on its owner's own screens: the model, then the private nickname the
// owner gave it, after a middle dot, so two of the same model can be told
// apart. Never used where anyone else can see it: the nickname is not shared.
export function watchModelName(w) {
  const name = (w && w.name) || '';
  const nick = String((w && w.nickname) || '').trim();
  return nick ? (name ? `${name} · ${nick}` : nick) : name;
}

// The Measure watch picker: the collection with each watch's newest reading, recently measured
// first, then never-measured watches in collection order. `query` keeps watches whose brand +
// model contain every word typed, case ignored. Readings with no rate are skipped.
export function msrPickerList(watches, rows, query = '') {
  const latest = new Map();
  (rows || []).forEach(r => {
    if (!r || r.rate == null || !Number.isFinite(Number(r.rate))) return;
    const cur = latest.get(r.watch_id);
    if (!cur || new Date(r.created_at) > new Date(cur.created_at)) latest.set(r.watch_id, r);
  });
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const age = (x) => (x.latest ? new Date(x.latest.created_at).getTime() : -Infinity);
  return (watches || []).map((w, i) => ({ w, i, latest: latest.get(w.id) || null }))
    .filter(({ w }) => { const t = `${w.brand || ''} ${w.name || ''} ${w.nickname || ''}`.toLowerCase(); return words.every(x => t.includes(x)); })
    .sort((a, b) => (age(b) - age(a)) || (a.i - b.i));
}

// The overview's strip: every watch on the same -limit..+limit s/d scale, so rows compare by
// eye. Bands at ±5 / ±15, dot = latest reading, bar = spread in the range; a reading beyond
// the scale is an arrow pinned to that edge. `label` must already be escaped. Pure string.
export function accuracyStripSvg(summary, { width = 300, height = 18, limit = 30, label = '' } = {}) {
  const pad = 6, cy = height / 2;
  const x = (v) => pad + (Math.max(-limit, Math.min(limit, v)) + limit) / (2 * limit) * (width - 2 * pad);
  const f = (n) => n.toFixed(1);
  let s = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${label}" class="acc-strip">`;
  s += `<rect class="acc-band-15" x="${f(x(-15))}" y="2" width="${f(x(15) - x(-15))}" height="${height - 4}"/>`;
  s += `<rect class="acc-band-5" x="${f(x(-5))}" y="2" width="${f(x(5) - x(-5))}" height="${height - 4}"/>`;
  s += `<line class="acc-zero" x1="${f(x(0))}" x2="${f(x(0))}" y1="1" y2="${height - 1}"/>`;
  const latest = summary.latest;
  if (!latest) return s + '</svg>';
  const st = accuracyStatus(latest.rate);
  if (summary.inRange) s += `<line class="acc-strip-bar acc-s-${st}" x1="${f(x(summary.inRange.min))}" x2="${f(x(summary.inRange.max))}" y1="${cy}" y2="${cy}"/>`;
  if (Math.abs(latest.rate) > limit) {
    const e = x(latest.rate), dir = latest.rate > 0 ? 1 : -1;
    s += `<path class="acc-strip-arrow acc-s-${st}" data-x="${f(e)}" d="M${f(e - 5 * dir)} ${f(cy - 5)} L${f(e + 3 * dir)} ${f(cy)} L${f(e - 5 * dir)} ${f(cy + 5)} Z"/>`;
  } else {
    s += `<circle class="acc-strip-dot acc-s-${st}" cx="${f(x(latest.rate))}" cy="${cy}" r="${CHART_DOT_R.row}"/>`;
  }
  return s + '</svg>';
}

// Collection value summary (Stats card + monthly digest): sums SAVED market values only.
// What the app cost each month, newest first, for the admin Cost tab. `google`
// and `anthropic` are daily rows ({day, total}); `monthly` are typed bills
// ({label, month, amount, once, ads}), where an amount stands for later months until a newer
// one is entered and 0 ends it, except a one-time fee (`once`) or advertising (`ads`), which
// count in their own month only; `active` is [{month, active}]. A month with no
// rows from a daily source has null there and the total leaves it out.
export function costOverview({ google, anthropic, monthly, active, today }) {
  const ym = v => String(v).slice(0, 7);
  const cur = ym(today);
  const next = m => { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; };
  const byMonth = rows => { const o = {}; (rows || []).forEach(r => { if (r && r.day) o[ym(r.day)] = (o[ym(r.day)] || 0) + (+r.total || 0); }); return o; };
  const g = byMonth(google), a = byMonth(anthropic);
  const act = {};
  (active || []).forEach(r => { if (r && r.month) act[ym(r.month)] = +r.active || 0; });
  const entries = (monthly || []).filter(r => r && r.label && r.month)
    .map(r => ({ label: r.label, month: ym(r.month), amount: +r.amount || 0, ads: !!r.ads, once: !!(r.once || r.ads) }))
    .sort((x, y) => (x.month < y.month ? -1 : 1));
  const adRows = entries.filter(e => e.ads);
  const oneOffs = entries.filter(e => e.once && !e.ads);
  const labels = [...new Set(entries.filter(e => !e.once).map(e => e.label))].sort();
  const first = [...Object.keys(g), ...Object.keys(a), ...entries.map(e => e.month), cur].sort()[0];
  const months = [];
  for (let m = first; m <= cur && months.length < 60; m = next(m)) months.push(m);
  return months.reverse().map(m => {
    const bills = labels.map(label => {
      const e = entries.filter(x => !x.once && x.label === label && x.month <= m).pop();
      return e && e.amount > 0 ? { label, amount: e.amount, carried: e.month !== m } : null;
    }).filter(Boolean).concat(oneOffs.filter(e => e.month === m && e.amount > 0).map(e => ({ label: e.label, amount: e.amount, carried: false, once: true })));
    const billsTotal = bills.reduce((s, b) => s + b.amount, 0);
    const mine = adRows.filter(e => e.month === m);
    const ads = mine.length ? mine.reduce((s, e) => s + e.amount, 0) : null;
    const total = (g[m] || 0) + (a[m] || 0) + billsTotal + (ads || 0);
    const users = m in act ? act[m] : null;
    return { month: m, partial: m === cur, google: m in g ? g[m] : null, anthropic: m in a ? a[m] : null,
      bills, billsTotal, ads, total, active: users, perActive: users ? total / users : null };
  });
}

// Google's bill by day for the admin Cost tab. `rows` are google_cost_daily
// rows (any order); `today` is YYYY-MM-DD. Costs are after credits. `months`
// covers only the days the rows hold, so the oldest month can be partial.
export function googleCostSummary(rows, today) {
  const days = (rows || []).filter(r => r && r.day)
    .map(r => ({ day: r.day, total: +r.total || 0, search: +r.search_cost || 0, searches: +r.searches || 0 }))
    .sort((a, b) => (a.day < b.day ? 1 : -1));
  const sum = list => list.reduce((a, d) => ({ total: a.total + d.total, search: a.search + d.search, searches: a.searches + d.searches, days: a.days + 1 }),
    { total: 0, search: 0, searches: 0, days: 0 });
  const months = [];
  days.forEach(d => {
    const m = d.day.slice(0, 7);
    if (!months.length || months[months.length - 1].month !== m) months.push({ month: m, list: [] });
    months[months.length - 1].list.push(d);
  });
  return {
    days,
    latest: days[0] || null,
    last7: sum(days.slice(0, 7)),
    mtd: sum(days.filter(d => d.day.slice(0, 7) === String(today).slice(0, 7))),
    months: months.map(m => ({ month: m.month, ...sum(m.list) })),
  };
}

// The admin Factory tab's status line, from factory_list(): when the runner on the Mac
// Mini last checked in (or, while `working`, which step is running: see factoryWorking),
// the pause switch, a wait for the plan limit (its end on the viewer's clock: `clock`,
// factoryClock when not given), whether it is signed in to Claude (null = not known yet,
// so nothing is said; false = it could not sign in, and the wait is when it tries again),
// today's builds against the cap, and the runner's own note (written by the runner: the
// caller shows the line as text). A wait the runner set for the Mac itself (its note
// starts "Waiting 15 minutes") is said by that note alone, never as the plan limit.
// `warn` = show it in the danger colour (no check-in for more than 15 minutes, or none
// yet, while no step is running; a wait; a failed sign-in; paused; or a note). `nowMs`
// is the current time.
export function factoryStatusLine(data, nowMs, working, clock) {
  const state = (data && data.state) || {};
  const today = (data && data.today) || {};
  const n = (k, unit) => k + ' ' + unit + (k === 1 ? '' : 's');
  const hb = state.heartbeat_at ? Date.parse(state.heartbeat_at) : NaN;
  const parts = [];
  const doing = { planning: 'Working on a plan.', building: 'Building a change.', reviewing: 'Reviewing a change.', shipping: 'Putting a change live.' };
  if (working) parts.push(doing[working] || 'Working.');
  else if (Number.isNaN(hb)) parts.push('The factory has not checked in yet.');
  else {
    const mins = Math.max(0, Math.floor((nowMs - hb) / 60000));
    const ago = mins < 1 ? 'just now' : mins < 60 ? n(mins, 'minute') + ' ago'
      : mins < 2880 ? n(Math.floor(mins / 60), 'hour') + ' ago' : n(Math.floor(mins / 1440), 'day') + ' ago';
    parts.push('Factory checked in ' + ago + '.');
  }
  if (state.paused) parts.push('Paused.');
  const until = state.backoff_until ? Date.parse(state.backoff_until) : NaN;
  const waiting = until > nowMs;
  const at = waiting ? (clock || factoryClock)(until) : '';
  const note = typeof state.note === 'string' ? state.note.trim() : '';
  // A failed sign-in also sets a wait: then it is the next try, not the plan limit.
  if (state.auth_ok === false) {
    parts.push('The factory could not sign in to Claude.');
    if (waiting) parts.push('Trying again at ' + at + '.');
  } else {
    if (waiting && !note.startsWith('Waiting 15 minutes')) parts.push('Waiting for the plan limit until ' + at + '.');
    if (state.auth_ok === true) parts.push('Signed in.');
  }
  const builds = Number(today.builds) || 0;
  const max = today.max_builds != null ? today.max_builds : state.max_builds;
  parts.push('Today: ' + (max != null ? builds + ' of ' + n(Number(max), 'build') : n(builds, 'build')) + '.');
  if (note) parts.push(note);
  const stale = !working && (Number.isNaN(hb) || nowMs - hb > 15 * 60000);
  const warn = stale || waiting || state.auth_ok === false || !!state.paused || !!note;
  return { text: parts.join(' '), warn };
}

// What the factory is doing right now: the status of the first item whose step started
// less than its time limit plus 5 minutes ago (the runner's limits: plan 15, build 90,
// review 20, release 30), or '' when nothing runs. A review counts only before its pull
// request exists: waiting for GitHub's tests is not the factory working. The runner does
// not check in while an agent runs, so an older check-in then does not mean it stopped.
export function factoryWorking(items, nowMs) {
  const limit = { planning: 20, building: 95, reviewing: 25, shipping: 35 };
  const busy = (Array.isArray(items) ? items : []).find(it => !!it && Object.prototype.hasOwnProperty.call(limit, it.status)
    && !!it.step_started_at && !(it.status === 'reviewing' && factoryPrUrl(it))
    && nowMs - Date.parse(it.step_started_at) < limit[it.status] * 60000);
  return busy ? busy.status : '';
}

// What each item status is called on the Factory tab (see factoryStatusLabel).
export const FACTORY_STATUS_LABELS = {
  idea: 'Waiting for a plan', planning: 'Being planned', planned: 'Plan ready', queued: 'Approved, waiting to be built',
  building: 'Being built', reviewing: 'Being reviewed', ready: 'Built, ready to ship', shipping: 'Going live',
  live: 'Live', stuck: 'Stuck', dropped: 'Dropped',
};

// What an item's status line says. A reviewing item has three stages: waiting for its
// reviewer (no start time), the reviewer reading it (a start time), then its pull request
// (a GitHub link, as factoryPrUrl) waiting for the tests on GitHub.
export function factoryStatusLabel(it) {
  const s = it && it.status;
  if (s === 'reviewing') return factoryPrUrl(it) ? 'Waiting for the tests on GitHub' : it.step_started_at ? 'Being reviewed' : 'Waiting for review';
  return Object.prototype.hasOwnProperty.call(FACTORY_STATUS_LABELS, s) ? FACTORY_STATUS_LABELS[s] : String(s || '');
}

// The pull request to link on an item, or '': only a GitHub link, and only from review
// on (reviewing, ready, shipping, live, stuck), when there is one to look at.
export function factoryPrUrl(it) {
  const shows = ['reviewing', 'ready', 'shipping', 'live', 'stuck'];
  return !!it && shows.includes(it.status) && typeof it.pr_url === 'string' && it.pr_url.startsWith('https://github.com/') ? it.pr_url : '';
}

// The runner's sentence under an item (its last_error), or '': why a stuck item stopped,
// and on a ready, reviewing, shipping, dropped or live item what the owner should know
// (GitHub refused a Ship, a pull request not opened yet, a ship held because the live site
// is failing its check, one that could not be closed, a change that stays live). On any
// other status it is an old sentence a later step has answered.
export function factoryItemNote(it) {
  const shows = ['stuck', 'ready', 'reviewing', 'shipping', 'dropped', 'live'];
  return !!it && shows.includes(it.status) && typeof it.last_error === 'string' ? it.last_error.trim() : '';
}

// Whether a shipping item may still be dropped: only while its change cannot be on main
// yet. The database's own rule (factory_decide in sql/2026-12-20-factory-phase3.sql): not
// while an undo is asked for (plan.undo true) or under way (a ship record with an `undo`
// key), not once a push may have started (a `pushing` key, whatever its value), and not
// at a stage past 'start' and 'checks'. False for any item that is not shipping.
export function factoryCanDropShipping(it) {
  if (!it || it.status !== 'shipping') return false;
  const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
  const plan = obj(it.plan);
  if (plan && plan.undo === true) return false;
  const ship = obj(it.ship);
  if (!ship) return true;
  const has = k => Object.prototype.hasOwnProperty.call(ship, k);
  if (has('pushing') || has('undo')) return false;
  return ship.stage == null || ship.stage === 'start' || ship.stage === 'checks';
}

// Where a shipping item stands, in plain words, from the runner's ship record (its stage,
// a push in flight) and an undo in progress (plan.undo from the owner's tap, or ship.undo
// once the runner started one); '' for an item that is not shipping. Anything missing or
// unexpected reads as a ship that is just starting.
export function factoryShipLine(it) {
  if (!it || it.status !== 'shipping') return '';
  const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
  const ship = obj(it.ship) || {};
  const plan = obj(it.plan) || {};
  if (plan.undo === true || obj(ship.undo)) return 'Undoing';
  if (ship.pushing === true || ship.stage === 'deploying') return 'Going live';
  if (ship.stage === 'checks') return 'Waiting for the tests';
  if (ship.stage === 'watching') return 'Checking the live site';
  return 'Getting ready to go live';
}

// How a live item got there: `label` "Shipped by itself" when it went out with no tap,
// else "Shipped by you" (also every item shipped before the switch existed); `failure` the
// first sentence of a check on the live site that failed, or ''. Both '' on any other status.
export function factoryShippedBy(it) {
  if (!it || it.status !== 'live') return { label: '', failure: '' };
  const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
  const ship = obj(it.ship) || {};
  const check = obj(ship.check);
  const first = check && check.ok === false && Array.isArray(check.failures)
    ? check.failures.find(f => typeof f === 'string' && f.trim()) : undefined;
  return { label: ship.auto === true ? 'Shipped by itself' : 'Shipped by you', failure: first ? first.trim() : '' };
}

// The "Ship safe changes by itself" switch, from factory_list(): null when the state has
// no such switch (a database from before it), else whether it is on, the words for its
// state and its button, and while on this week's count ("3 of 10 shipped by itself this
// week"; '' when either number is missing).
export function factoryAutoShip(data) {
  const state = data && data.state;
  if (!state || typeof state.auto_ship !== 'boolean') return null;
  const today = data.today || {};
  const num = v => typeof v === 'number' && Number.isFinite(v);
  const on = state.auto_ship;
  const week = on && num(today.auto_week) && num(today.auto_week_max)
    ? today.auto_week + ' of ' + today.auto_week_max + ' shipped by itself this week' : '';
  return { on, state: on ? 'On' : 'Off', button: on ? 'Turn off' : 'Turn on', week };
}

// A finished item to fold away: live or dropped, last changed more than 7 days before
// `nowMs`. Any other status, and an item with no readable last-changed time, always shows.
export function factoryIsOld(it, nowMs) {
  if (!it || (it.status !== 'live' && it.status !== 'dropped')) return false;
  return typeof it.updated_at === 'string' && nowMs - Date.parse(it.updated_at) > 7 * 86400000;
}

// A plan's steps as its pull request will number them ("1. ..."), so the owner approves
// exactly what is published: text steps only, each on one line, blank ones left out.
export function factoryPlanSteps(plan) {
  const steps = plan && Array.isArray(plan.steps) ? plan.steps : [];
  return steps.filter(s => typeof s === 'string').map(s => s.split(/\s+/).filter(Boolean).join(' '))
    .filter(Boolean).map((s, i) => (i + 1) + '. ' + s);
}

// How long ago a time was, in short words ("just now", "5m ago", "2h ago", "3d ago",
// "1mo ago"): the "Updated ..." line on a Factory item.
export function _adminTimeAgo(dateStr) {
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return mins + 'm ago';
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return hrs + 'h ago';
  const days = Math.floor(hrs / 24);
  if (days < 30) return days + 'd ago';
  const months = Math.floor(days / 30);
  return months + 'mo ago';
}

// A time on the viewer's own clock, 24-hour: "07:05".
export function factoryClock(ms) {
  const d = new Date(ms);
  const two = v => String(v).padStart(2, '0');
  return two(d.getHours()) + ':' + two(d.getMinutes());
}

// The admin Factory tab's three lists, newest first: waiting for the owner (a plan to
// approve, a build to ship), in progress (the agents' turn), and done (live, stuck,
// dropped; the newest 20). An item with a status none of them knows is left out.
export function factoryGroups(items) {
  const where = { planned: 'waiting', ready: 'waiting', idea: 'progress', planning: 'progress', queued: 'progress',
    building: 'progress', reviewing: 'progress', shipping: 'progress', live: 'done', stuck: 'done', dropped: 'done' };
  const groups = { waiting: [], progress: [], done: [] };
  const sorted = (Array.isArray(items) ? items : []).filter(Boolean)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  for (const it of sorted) { const list = groups[where[it.status]]; if (list) list.push(it); }
  groups.done = groups.done.slice(0, 20);
  return groups;
}

// Days before a price on file can be looked up again: 30 for one we looked up, 7 for one
// the member typed. The same rule as freshDays() in supabase/functions/watch-value/lib.ts.
export function priceFreshDays(w) {
  return w && w.marketPriceSrc === 'User Entry' ? 7 : 30;
}

export function collectionValueSummary(watches, today, staleDays = 60) {
  const list = (watches || []).filter(Boolean);
  const num = (v) => (v == null || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
  let total = 0, pricedCount = 0, gain = 0, paidOfGain = 0, gainN = 0, lastChecked = null, staleCount = 0;
  const cutoff = new Date(today + 'T00:00:00'); cutoff.setDate(cutoff.getDate() - staleDays);
  const cutoffStr = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, '0')}-${String(cutoff.getDate()).padStart(2, '0')}`;
  list.forEach(w => {
    const mp = num(w.marketPrice);
    if (mp == null) return;
    pricedCount++; total += mp;
    const paid = num(w.price);
    if (paid != null && paid > 0) { gain += mp - paid; paidOfGain += paid; gainN++; }
    const d = w.marketPriceDate || null;
    if (d) { if (!lastChecked || d > lastChecked) lastChecked = d; if (d < cutoffStr) staleCount++; }
    else staleCount++;
  });
  const daysSinceChecked = lastChecked ? Math.round((new Date(today + 'T00:00:00') - new Date(lastChecked + 'T00:00:00')) / 86400000) : null;
  return { watchCount: list.length, pricedCount, unpricedCount: list.length - pricedCount, total, gain, gainN,
    gainPct: paidOfGain > 0 ? gain / paidOfGain * 100 : null, lastChecked, daysSinceChecked, staleCount };
}

// Watches not worn in a while (Track strip): days since last wear, or since added if never worn.
export function neglectedWatches({ watches, logs, today, minDays = 30, limit = 5, excluded = null }) {
  const day = (s) => new Date(String(s).slice(0, 10) + 'T00:00:00').getTime();
  const t0 = day(today);
  const last = {};
  (logs || []).forEach(l => { if (isWearEntry(l) && l.date && (!last[l.watchId] || l.date > last[l.watchId])) last[l.watchId] = l.date; });
  const out = [];
  (watches || []).forEach(w => {
    if (!w || (excluded && excluded.has(w.id))) return;
    const since = last[w.id] || (w.createdAt ? String(w.createdAt).slice(0, 10) : null);
    if (!since) return;
    const days = Math.round((t0 - day(since)) / 86400000);
    if (days >= minDays) out.push({ w, days, neverWorn: !last[w.id] });
  });
  return out.sort((a, b) => b.days - a.days).slice(0, limit);
}

// Whether to pop the badge-reveal modal on app open: only when there are unseen
// earned badges AND the earned count has grown since the last reveal (a localStorage
// high-water mark), so it fires once per new-badge batch and never re-nags a user
// who dismissed (the persistent dot covers ongoing awareness).
export function shouldRevealBadges({ earnedCount, unseenCount, lastRevealedCount }) {
  return unseenCount > 0 && earnedCount > (lastRevealedCount || 0);
}

// VERBATIM mirror of wrotate_test.js — keep byte-identical (see mirror-drift.test.js).
// Names line for the reveal modal, capped to the number of medallions shown so the
// two never disagree. Beyond the cap it degrades to "… and N more".
export function badgeRevealNames(names, shown = 8) {
  const list = (names || []).filter(Boolean);
  if (list.length <= shown) return list.join(' · ');
  return list.slice(0, shown).join(' · ') + ' · and ' + (list.length - shown) + ' more';
}

// The one-shot OS dialog: 'dialog' when the user has ACTED on a quiet (provisional)
// notification, 'card' (benefit card first, once) at the next wear log / kept reading while
// delivery is still quiet, null otherwise. Never at sign-in.
export function deferredPushAskMode({ authStatus, openedFromPush, iosVersion, asked, cardSeen }) {
  if (asked) return null;
  if (authStatus !== 'provisional') return null;
  if (!iosAtLeast(iosVersion, '2.6')) return null;
  if (openedFromPush) return 'dialog';
  return cardSeen ? null : 'card';
}
export function wearPushAskShows({ authStatus, platform, iosVersion, asked, seen }) {
  if (asked || seen) return false;
  if (authStatus !== 'provisional' && authStatus !== 'notDetermined') return false;
  return platform === 'android' || iosAtLeast(iosVersion, '2.6');
}

// Did this measurement run end without a reading in a way that counts toward the
// troubleshoot tips? A weak or lost signal does not.
export function msrRunFailed(stopReason) {
  return stopReason === 'no_ticks' || stopReason === 'no_ticks_after_recal' || stopReason === 'duration_timeout' || stopReason === 'duration_cap';
}

// Suggested follows (A/B follow_suggest). Reason line under each tile.
export function followSuggestReason(s) {
  if (!s) return '';
  if (s.reason === 'same_model') {
    const w = [s.model_brand, s.model_name].filter(Boolean).join(' ').trim();
    return w ? 'Also owns the ' + w : 'Owns the same watch';
  }
  if (s.reason === 'liked') return Number(s.likes) === 1 ? '1 like this month' : Number(s.likes) + ' likes this month';
  if (s.reason === 'followed') return Number(s.followers) === 1 ? 'Followed by 1 member' : 'Followed by ' + Number(s.followers) + ' members';
  return '';
}
// Feed card gate: treatment only, something to show, not yet a heavy follower, not dismissed in 14 days.
export function followSuggestVisible({ variant, count, followingCount, dismissedAt, now }) {
  if (variant !== 'treatment') return false;
  if (!count) return false;
  if (followingCount >= 10) return false;
  if (dismissedAt && now - dismissedAt < 14 * 86400000) return false;
  return true;
}

// ══════════════════════════════════════════
//  RESILIENCE UTILITIES
// ══════════════════════════════════════════

/**
 * Safely parse JSON from a string. Returns fallback on parse failure.
 * Used for localStorage reads that may contain corrupted data.
 */
export function safeParseJSON(str, fallback = null) {
  if (!str) return fallback;
  try { return JSON.parse(str); } catch (e) { return fallback; }
}

/**
 * Add one or more IDs to a dirty-tracking Set.
 * id can be a single string or an array of strings.
 */
export function markDirty(dirtyState, type, id) {
  const s = dirtyState[type];
  if (!s) return;
  if (Array.isArray(id)) id.forEach(i => s.add(i));
  else s.add(id);
}

/**
 * Filter an array of items to only those whose .id is in the dirtyIds set/array.
 * Used by cloudSync to upsert only changed items.
 */
export function filterDirtyItems(items, dirtyIds) {
  const idSet = dirtyIds instanceof Set ? dirtyIds : new Set(dirtyIds);
  return items.filter(item => idSet.has(item.id));
}

/**
 * Determine if a Supabase query error indicates auth expiry,
 * meaning notification polling should be stopped.
 */
export function shouldStopNotifPolling(error) {
  if (!error) return false;
  if (error.code === 'PGRST301') return true;
  if (error.status === 401) return true;
  if (error.message && error.message.includes('JWT')) return true;
  return false;
}

// ══════════════════════════════════════════
//  CONTENT FILTERING
// ══════════════════════════════════════════

const OBJECTIONABLE_PATTERNS = [
  /\b(?:f+[u*]+[c*]+[k*]+|sh[i*]+[t*]+|a[s*]+h[o*]+le|b[i*]+tch|d[i*]+ck|c[u*]+nt)\b/i,
  /\b(?:kill\s+your|go\s+die|kys|stfu)\b/i,
  /\b(?:buy\s+now|click\s+here|free\s+money|act\s+now)\b/i,
  /\b(?:n[i1]+[gq]+[e3]*r|f+[a@]+[gq]+[o0]*t|tr[a@]+nn)/i,
];

/**
 * Check if text contains objectionable content.
 * Returns { clean: boolean, matches: string[] }
 */
export function checkContent(text) {
  if (!text) return { clean: true, matches: [] };
  const matches = [];
  for (const pattern of OBJECTIONABLE_PATTERNS) {
    const m = text.match(pattern);
    if (m) matches.push(m[0]);
  }
  return { clean: matches.length === 0, matches };
}

// ── Timegrapher ──

/**
 * Compute timegrapher results from an array of tick timestamps.
 * @param {number[]} ticks - Array of tick timestamps in ms (e.g., performance.now() values)
 * @param {number} bph - Beats per hour (e.g., 28800)
 * @returns {{ rate: number|null, beatError: number|null, tickCount: number }}
 */
export function computeTgResults(ticks, bph) {
  if (ticks.length < 2) return { rate: null, beatError: null, tickCount: ticks.length, debug: 'Need more ticks' };
  const expectedInterval = 3600000 / bph;
  const intervals = [];
  for (let i = 1; i < ticks.length; i++) intervals.push(ticks[i] - ticks[i - 1]);

  // Two-pass filtering:
  // Pass 1: Keep intervals within generous range (0.3x–3x expected)
  let filtered = intervals.filter(iv => iv > expectedInterval * 0.3 && iv < expectedInterval * 3);

  // If strict filter fails, try statistical approach (IQR-based)
  if (filtered.length < 2) {
    const sorted = [...intervals].sort((a, b) => a - b);
    const q1 = sorted[Math.floor(sorted.length * 0.25)];
    const q3 = sorted[Math.floor(sorted.length * 0.75)];
    const iqr = q3 - q1;
    filtered = intervals.filter(iv => iv >= q1 - 1.5 * iqr && iv <= q3 + 1.5 * iqr);
  }

  const sorted = [...intervals].sort((a, b) => a - b);
  const medianIv = sorted[Math.floor(sorted.length / 2)];
  const debug = `${intervals.length} ivs, median=${Math.round(medianIv)}ms, kept=${filtered.length}`;

  if (filtered.length < 2) return { rate: null, beatError: null, tickCount: ticks.length, debug };

  const avgInterval = filtered.reduce((a, b) => a + b, 0) / filtered.length;
  const rate = ((avgInterval - expectedInterval) / expectedInterval) * 86400;
  let beatError = null;
  if (filtered.length >= 4) {
    const odds = filtered.filter((_, i) => i % 2 === 0);
    const evens = filtered.filter((_, i) => i % 2 === 1);
    if (odds.length && evens.length) {
      const avgOdd = odds.reduce((a, b) => a + b, 0) / odds.length;
      const avgEven = evens.reduce((a, b) => a + b, 0) / evens.length;
      beatError = Math.abs(avgOdd - avgEven);
    }
  }
  return { rate: Math.round(rate * 10) / 10, beatError: beatError !== null ? Math.round(beatError * 100) / 100 : null, tickCount: ticks.length, debug };
}

// ══════════════════════════════════════════
//  ROBUST RATE (quality v2) — stability-gated rate from cumulative-dev stream
// ══════════════════════════════════════════

function _median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Theil-Sen slope+intercept of y vs x. Caps pair count for large N (deterministic stride).
function _theilSen(xs, ys) {
  const n = xs.length;
  if (n < 2) return { slope: 0, intercept: ys[0] || 0 };
  const slopes = [];
  const maxPairs = 200000;
  const total = (n * (n - 1)) / 2;
  const stride = total > maxPairs ? Math.ceil(total / maxPairs) : 1;
  let k = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (stride === 1 || (k++ % stride === 0)) {
        const dx = xs[j] - xs[i];
        if (dx !== 0) slopes.push((ys[j] - ys[i]) / dx);
      }
    }
  }
  const slope = _median(slopes);
  const intercept = _median(xs.map((x, i) => ys[i] - slope * x));
  return { slope, intercept };
}

// Note: `converged` is a hard gate (residualSd<=maxResidualMs etc.); `quality`/`label` is an independent soft score — near thresholds they can disagree, by design.
export function computeRobustRate(samples, bph, opts = {}) { // bph: reserved for future BPH/harmonic checks (not yet used)
  const o = {
    minTicks: 60, convergeSday: 3, maxResidualMs: 2.0, madMult: 4,
    suspectSday: 60, suspectResidualMs: 3, residualRefMs: 3, outlierFloorMs: 5, ...opts,
  };
  const pts = (samples || []).filter(p => p && isFinite(p.t) && isFinite(p.cd));
  const nTicks = pts.length;
  const durationSec = nTicks ? pts[nTicks - 1].t - pts[0].t : 0;
  const weak = {
    rate: null, quality: 0, label: 'weak', nTicks, durationSec,
    residualSd: 0, subWindowDelta: 0, bphSuspect: false, converged: false,
  };
  if (nTicks < o.minTicks) return weak;

  const xs = pts.map(p => p.t), ys = pts.map(p => p.cd);
  let { slope, intercept } = _theilSen(xs, ys);

  // MAD outlier rejection on residuals, then refit.
  let res = ys.map((y, i) => y - (slope * xs[i] + intercept));
  const medRes = _median(res);
  const mad = _median(res.map(r => Math.abs(r - medRes)));
  // Robust scale: MAD-based, but floored (outlierFloorMs) so sparse spikes in an
  // otherwise-clean stream are still rejected — MAD collapses to 0 when fewer than
  // ~half the points are outliers, which is the common real-world case.
  const cutoff = Math.max(o.madMult * 1.4826 * (mad || 0), o.outlierFloorMs);
  const keep = res.map(r => Math.abs(r) <= cutoff);
  let ix = xs.filter((_, i) => keep[i]);
  let iy = ys.filter((_, i) => keep[i]);
  if (ix.length >= 2) ({ slope, intercept } = _theilSen(ix, iy));

  const rate = slope * 86.4;
  const inRes = iy.map((y, i) => y - (slope * ix[i] + intercept));
  const meanRes = inRes.reduce((a, b) => a + b, 0) / (inRes.length || 1);
  const residualSd = Math.sqrt(inRes.reduce((a, b) => a + (b - meanRes) ** 2, 0) / (inRes.length || 1));

  // Sub-window agreement: rate over the last half of the (time) window.
  const halfT = pts[0].t + durationSec / 2;
  const lhx = [], lhy = [];
  for (let i = 0; i < nTicks; i++) if (xs[i] >= halfT) { lhx.push(xs[i]); lhy.push(ys[i]); }
  const rateLastHalf = lhx.length >= 2 ? _theilSen(lhx, lhy).slope * 86.4 : rate;
  const subWindowDelta = Math.abs(rate - rateLastHalf);

  const bphSuspect = Math.abs(rate) > o.suspectSday && residualSd > o.suspectResidualMs;
  const quality = Math.max(0, Math.min(1,
    0.6 * (1 - subWindowDelta / o.convergeSday) + 0.4 * (1 - residualSd / o.residualRefMs)));
  const label = quality >= 0.7 ? 'solid' : quality >= 0.4 ? 'fair' : 'weak';
  const converged = nTicks >= o.minTicks && subWindowDelta <= o.convergeSday && residualSd <= o.maxResidualMs;

  return {
    rate: Math.round(rate * 10) / 10, quality: Math.round(quality * 100) / 100, label,
    nTicks, durationSec: Math.round(durationSec * 10) / 10,
    residualSd: Math.round(residualSd * 1000) / 1000,
    subWindowDelta: Math.round(subWindowDelta * 10) / 10, bphSuspect, converged,
  };
}

// ══════════════════════════════════════════
//  INCREMENTAL-STABILITY SETTLE TEST (quality v2 adaptive stop)
// ══════════════════════════════════════════

// Least-squares slope of cd vs t over [t0,t1], in s/day (slope_ms_per_s * 86.4). null if <8 pts.
export function _q2Ls(pts, t0, t1) {
  let sx = 0, sy = 0, n = 0;
  for (const p of pts) if (p.t >= t0 && p.t <= t1) { sx += p.t; sy += p.cd; n++; }
  if (n < 8) return null;
  const mx = sx / n, my = sy / n;
  let sxx = 0, sxy = 0;
  for (const p of pts) if (p.t >= t0 && p.t <= t1) { const dx = p.t - mx; sxx += dx * dx; sxy += dx * (p.cd - my); }
  if (sxx === 0) return null;
  return sxy / sxx * 86.4;
}

// Settled when the from-start LS rate stops moving: |rate[start,t] - rate[start,t-look]| <= eps
// held for `hold` consecutive 1s steps (`look` is a lag on the SAME from-start window, not a rolling
// window). Assumes `samples` are time-ordered. `band` = worst drift across the hold window (error bar).
export function incrSettle(samples, params = {}) {
  const o = { eps: 0.4, look: 20, hold: 8, minTicks: 40, ...params };
  const pts = (samples || []).filter(p => p && isFinite(p.t) && isFinite(p.cd));
  const n = pts.length;
  const lastT = n ? pts[n - 1].t : 0;
  if (n < o.minTicks) return { settled: false, rate: null, band: null, t: lastT, nTicks: n };
  const start = pts[0].t;
  let consec = 0, bandMax = 0;
  for (let t = start + o.look + 1; t <= lastT + 1e-6; t += 1) {
    const a = _q2Ls(pts, start, t);
    const b = _q2Ls(pts, start, t - o.look);
    if (a == null || b == null) { consec = 0; bandMax = 0; continue; }
    const diff = Math.abs(a - b);
    if (diff <= o.eps) {
      consec += 1; bandMax = Math.max(bandMax, diff);
      if (consec >= o.hold) {
        return { settled: true, rate: Math.round(a * 10) / 10, band: Math.round(bandMax * 1000) / 1000, t: Math.round(t * 10) / 10, nTicks: n };
      }
    } else { consec = 0; bandMax = 0; }
  }
  const last = _q2Ls(pts, start, lastT);
  return { settled: false, rate: last == null ? null : Math.round(last * 10) / 10, band: null, t: lastT, nTicks: n };
}

// Effective tickDetectMult: local override (>0) wins, else table value (>0), else default.
export function resolveTdm(override, table, def) {
  const o = parseFloat(override);
  if (isFinite(o) && o > 0) return o;
  const t = parseFloat(table);
  if (isFinite(t) && t > 0) return t;
  return def;
}

// Maps a friendly sweep-knob name to its hidden tuning input id (or null if unknown).
export function resolveSweepKnob(name) {
  const map = {
    tickDetectMult: 'msr-tune-tick-detect-mult',
    maxPairThresh: 'msr-tune-max-pair-thresh',
    pairMadMult: 'msr-tune-pair-mad-mult',
    maxTickDevMs: 'msr-tune-max-tick-dev',
    coldStartThresh: 'msr-tune-cold-start',
    calibMultiplier: 'msr-tune-calib-multiplier',
    noiseFloorMult: 'msr-tune-noise-floor-mult',
  };
  return map[name] || null;
}

// Parses a comma-separated list into positive finite numbers (drops junk/zero/negatives).
export function parseSweepValues(str) {
  return String(str || '').split(',').map(s => parseFloat(s.trim())).filter(v => isFinite(v) && v > 0);
}

// Median + population std of a numeric array (rounded). { median, std, n }.
export function medianStd(arr) {
  const a = (arr || []).filter(x => isFinite(x));
  const n = a.length;
  if (!n) return { median: null, std: null, n: 0 };
  const s = [...a].sort((x, y) => x - y);
  const m = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  const mean = a.reduce((x, y) => x + y, 0) / n;
  const std = Math.sqrt(a.reduce((x, y) => x + (y - mean) ** 2, 0) / n);
  return { median: Math.round(m * 10) / 10, std: Math.round(std * 100) / 100, n };
}

// Harvest calm sub-run segments ("chunks") from a tick stream [{t,cd}], skipping the warm-up
// transient and disturbances. Returns [{t0,t1,rate,residualSd,nTicks}] (rate = robust slope ×86.4;
// residualSd = spread of the local rate across the segment in s/day — small means a calm, steady run).
export function extractCleanChunks(samples, opts = {}) {
  const o = { warmupLook: 20, warmupEps: 0.5, warmupFloor: 15, win: 10,
              bandSday: 1, segMinSec: 15, rateStdMax: 0.3, ...opts };
  const pts = (samples || []).filter(p => p && isFinite(p.t) && isFinite(p.cd));
  if (pts.length < 8) return [];
  const start = pts[0].t, lastT = pts[pts.length - 1].t;
  let settleT = null;
  for (let t = start + o.warmupLook + 1; t <= lastT + 1e-6; t += 1) {
    const a = _q2Ls(pts, start, t), b = _q2Ls(pts, start, t - o.warmupLook);
    if (a != null && b != null && Math.abs(a - b) <= o.warmupEps) { settleT = t; break; }
  }
  const warmupEnd = settleT != null ? Math.max(settleT, start + o.warmupFloor) : start + o.warmupFloor;
  const series = [];
  for (let t = warmupEnd + o.win; t <= lastT + 1e-6; t += 1) {
    const r = _q2Ls(pts, t - o.win, t);
    if (r != null) series.push({ t, r });
  }
  const med = a => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const chunks = [];
  let seg = [];
  const flush = () => {
    if (seg.length >= 2) {
      const t0 = seg[0].t - o.win, t1 = seg[seg.length - 1].t;
      if (t1 - t0 >= o.segMinSec) {
        const rate = _q2Ls(pts, t0, t1);
        if (rate != null) {
          // residualSd = stability of the local (rolling-window) rate across the segment, in s/day.
          // A constant-rate run yields ~0; a boundary-contaminated or noisy run yields a large spread.
          const rs = seg.map(s => s.r);
          const rmean = rs.reduce((a, b) => a + b, 0) / rs.length;
          const resStd = Math.sqrt(rs.reduce((a, b) => a + (b - rmean) ** 2, 0) / rs.length);
          const w = pts.filter(p => p.t >= t0 && p.t <= t1);
          if (resStd <= o.rateStdMax) {
            chunks.push({ t0: Math.round(t0 * 10) / 10, t1: Math.round(t1 * 10) / 10, rate: Math.round(rate * 10) / 10, residualSd: Math.round(resStd * 1000) / 1000, nTicks: w.length });
          }
        }
      }
    }
    seg = [];
  };
  for (const pt of series) {
    if (!seg.length) { seg.push(pt); continue; }
    if (Math.abs(pt.r - med(seg.map(s => s.r))) <= o.bandSday) seg.push(pt);
    else flush();
  }
  flush();
  return chunks;
}

// ══════════════════════════════════════════
//  SEARCH & INPUT SANITIZATION
// ══════════════════════════════════════════

export function sanitizeSearch(s) {
  return (s || '').replace(/[%_(),.*\\]/g, '').trim();
}

// ══════════════════════════════════════════
//  IMAGE / URL UTILITIES
// ══════════════════════════════════════════

export function sanitizeImageUrl(url, baseUrl) {
  if (!url) return null;
  url = url.trim();
  if (url.startsWith('//'))    return 'https:' + url;
  if (url.startsWith('/'))     return new URL(baseUrl).origin + url;
  if (url.startsWith('https://')) return url;
  // Block javascript:, data:, http:, and anything else
  return null;
}

export function storagePathFrom(url) {
  if (!url) return null;
  const marker = '/storage/v1/object/public/media/';
  const idx = url.indexOf(marker);
  if (idx < 0) return null;
  const path = url.slice(idx + marker.length);
  // Strip query params (cache-bust ?v=...) to get clean storage path
  const qIdx = path.indexOf('?');
  return qIdx >= 0 ? path.slice(0, qIdx) : path;
}

// ── Thumbnails ───────────────────────────────────────────────────────────────
// Folders whose images are rendered as small chips/avatars and therefore get a
// `_thumb.jpg` sibling on upload (and via scripts/backfill-thumbs.py for older
// files). Log/post photos are hero-sized and deliberately excluded.
export const THUMB_FOLDERS = ['watches/', 'avatars/', 'wishlist/', 'clubs/'];
export const THUMB_MAX = 240;       // px, longest side — 72 px CSS at 3x stays sharp
export const THUMB_QUALITY = 0.82;
export const THUMB_SUFFIX = '_thumb';

// Storage path of the thumbnail for a media path, or null when that folder has
// no thumbs / the path is already a thumb / it has no extension.
export function thumbPathFor(path) {
  if (!path || !THUMB_FOLDERS.some(f => path.startsWith(f))) return null;
  const dot = path.lastIndexOf('.');
  const slash = path.lastIndexOf('/');
  if (dot < 0 || dot < slash) return null;
  const stem = path.slice(0, dot);
  if (stem.endsWith(THUMB_SUFFIX)) return null;
  return stem + THUMB_SUFFIX + path.slice(dot);
}

// Public URL of the thumbnail for a media URL (query string such as the ?v=
// cache-bust is preserved), or null when the URL is not one of our storage
// files with a thumb (external image URLs, data: URLs, log photos).
export function thumbUrlFor(url) {
  const path = storagePathFrom(url);
  const tp = thumbPathFor(path);
  if (!tp) return null;
  const marker = '/storage/v1/object/public/media/';
  const idx = url.indexOf(marker);
  const qIdx = url.indexOf('?', idx);
  const query = qIdx >= 0 ? url.slice(qIdx) : '';
  return url.slice(0, idx + marker.length) + tp + query;
}

// `src="…" data-full="…"` attributes for a small <img>. When the thumb 404s
// (not yet backfilled, generation failed) the document-level capture listener
// in initThumbFallback swaps in data-full and stops the event, so the tag's
// own onerror only runs if the original fails too.
export function thumbSrcAttrs(url) {
  const t = thumbUrlFor(url);
  return t ? `src="${escHtml(t)}" data-full="${escHtml(url)}"` : `src="${escHtml(url)}"`;
}

// ── Card images ──────────────────────────────────────────────────────────────
// Post photos render as the feed card hero (≤ 470 CSS px wide) yet were served
// as the 1280 px / ~400 KB originals — the single largest byte cost of a boot
// (2.5 MB of images against 240 KB of data in the 09-01 trace). Uploads to
// logs/ now also write a `<name>_card.jpg` sibling (1000 px longest side,
// ~95 KB) that the card uses; the original still opens in the viewer. Same
// fallback as thumbs: initThumbFallback swaps in data-full when the sibling
// 404s (not yet backfilled — scripts/backfill-card-images.py covers history).
export const CARD_FOLDERS = ['logs/'];
export const CARD_MAX = 1000;       // px, longest side — a 470 px column at 2x
export const CARD_QUALITY = 0.72;
export const CARD_SUFFIX = '_card';

// Storage path of the card-size sibling for a post-photo path, or null when it
// is not a logs/ image (videos, posters keep their own handling), already a
// sibling, or has no image extension.
export function cardPathFor(path) {
  if (!path || !CARD_FOLDERS.some(f => path.startsWith(f))) return null;
  const dot = path.lastIndexOf('.');
  const slash = path.lastIndexOf('/');
  if (dot < 0 || dot < slash) return null;
  const ext = path.slice(dot).toLowerCase();
  if (ext !== '.jpg' && ext !== '.jpeg' && ext !== '.png' && ext !== '.webp') return null;
  const stem = path.slice(0, dot);
  if (stem.endsWith(CARD_SUFFIX) || stem.endsWith(THUMB_SUFFIX) || stem.endsWith('_poster')) return null;
  return stem + CARD_SUFFIX + '.jpg';
}

export function cardUrlFor(url) {
  const path = storagePathFrom(url);
  const cp = cardPathFor(path);
  if (!cp) return null;
  const marker = '/storage/v1/object/public/media/';
  const idx = url.indexOf(marker);
  const qIdx = url.indexOf('?', idx);
  const query = qIdx >= 0 ? url.slice(qIdx) : '';
  return url.slice(0, idx + marker.length) + cp + query;
}

export function cardSrcAttrs(url) {
  const c = cardUrlFor(url);
  return c ? `src="${escHtml(c)}" data-full="${escHtml(url)}"` : `src="${escHtml(url)}"`;
}

export function parsePhotoUrl(photoUrl) {
  if (!photoUrl) return [];
  if (photoUrl.startsWith('[')) {
    try { return JSON.parse(photoUrl); } catch (e) { return [photoUrl]; }
  }
  return [photoUrl];
}

export function isVideoUrl(url) {
  if (!url) return false;
  const path = (url.split('?')[0] || '').toLowerCase();
  return path.endsWith('.mp4') || path.endsWith('.webm') || path.endsWith('.mov') || path.endsWith('.m3u8');
}

// A "video post" for the First Video Post badge (ref 8): a non-private post
// (public/followers/friends — matches First Post) whose media includes a video.
export function isVideoPostLog(l) {
  return !!(l && l.visibility && l.visibility !== 'private'
    && parsePhotoUrl(l.photoUrl).some(isVideoUrl));
}

export function posterUrlFor(videoUrl) {
  if (!videoUrl) return '';
  const [base, query] = videoUrl.split('?');
  const posterBase = base.replace(/\.(mp4|webm|mov)$/i, '_poster.jpg');
  return query ? `${posterBase}?${query}` : posterBase;
}

// Pick a displayable still image from a post's photo_url (single URL or JSON
// array of mixed images/videos): first non-video URL (an extracted frame is
// stored alongside videos), else the first video's poster, else nothing.
// Used by the shared-post viewer (/p/) to render a still preview.
export function displayImageFor(photoUrl) {
  const urls = parsePhotoUrl(photoUrl).filter(Boolean);
  if (!urls.length) return '';
  const firstImage = urls.find(u => !isVideoUrl(u));
  if (firstImage) return firstImage;
  return posterUrlFor(urls[0]);
}

// ══════════════════════════════════════════
//  VISIT ATTRIBUTION
// ══════════════════════════════════════════

// Pulls the signed-in user id out of the stored Supabase session so a
// page_visit can be attributed at INSERT time. supabase-js >= 2.6x stores the
// session base64url-encoded behind a "base64-" prefix; a bare JSON.parse throws
// on it, which is why visits were landing with user_id NULL.
// What the boot does once getSession() settles, given whether the app already
// booted from the session stored in localStorage (see the optimistic boot).
//   boot        — a session with a user came back: bootApp (no-op if same user)
//   keep        — booted from storage and the refresh failed with a RETRYABLE
//                 (network) error: supabase-js kept the stored session, stay up
//   sign_out    — booted from storage but there is definitively no session
//   auth_screen — nothing booted and nothing came back: show the login screen
export function sessionSettleAction({ session, error, optimistic, retryable }) {
  if (session && session.user) return 'boot';
  if (optimistic) return (error && retryable) ? 'keep' : 'sign_out';
  return 'auth_screen';
}

export function decodeAuthUser(raw) {
  try {
    let t = raw;
    if (!t) return null;
    if (t.startsWith('base64-')) {
      const b64 = t.slice(7).replace(/-/g, '+').replace(/_/g, '/');
      const bin = atob(b64 + '='.repeat((4 - b64.length % 4) % 4));
      const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
      t = new TextDecoder().decode(bytes);
    }
    const u = JSON.parse(t).user;
    return u && typeof u === 'object' && u.id ? u : null;
  } catch(e) { return null; }
}
export function decodeAuthUserId(raw) {
  return decodeAuthUser(raw)?.id || null;
}

// ══════════════════════════════════════════
//  WATCH IDENTIFICATION MATCHING
// ══════════════════════════════════════════

// Photo recognition can land on a model the member owns more than once: two of one brand and
// model, or two with one reference. The photo alone cannot say which (two Aquanaut Travel Times,
// blue and black), so the caller asks. Returns the matched watches that look like the best
// match, best match first, when there are two or more; otherwise an empty list.
export function lookAlikeMatches(matches) {
  const top = matches && matches[0] && matches[0].watch;
  if (!top) return [];
  const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const ref = (s) => String(s || '').toLowerCase().replace(/[\s-]/g, '');
  const same = (w) => (!!norm(w.name) && norm(w.brand) === norm(top.brand) && norm(w.name) === norm(top.name))
    || (!!ref(w.ref) && ref(w.ref) === ref(top.ref));
  const out = matches.map(m => m && m.watch).filter(w => w && same(w));
  return out.length > 1 ? out : [];
}

export function matchIdentifiedToCollection(identifiedWatches, watches) {
  const results = [];
  const seen = new Set();
  for (const identified of identifiedWatches) {
    const idBrand = (identified.brand || '').toLowerCase().trim();
    const idModel = (identified.model || '').toLowerCase().trim();
    const idRef = (identified.reference || '').toLowerCase().trim().replace(/[\s\-]/g, '');
    // Tier 1: exact reference match
    if (idRef) {
      for (const w of watches) {
        const wRef = (w.ref || '').toLowerCase().trim().replace(/[\s\-]/g, '');
        if (wRef && wRef === idRef && !seen.has(w.id)) {
          results.push({ watch: w, matchType: 'reference', confidence: identified.confidence || 'high' });
          seen.add(w.id);
        }
      }
    }
    // Tier 2: brand + model name match
    if (idBrand && idModel) {
      const idWords = idModel.split(/\s+/).filter(Boolean);
      for (const w of watches) {
        if (seen.has(w.id)) continue;
        const wBrand = (w.brand || '').toLowerCase().trim();
        const wName = (w.name || '').toLowerCase().trim();
        if (wBrand !== idBrand) continue;
        const wWords = wName.split(/\s+/).filter(Boolean);
        const idInW = idWords.every(word => wWords.includes(word));
        const wInId = wWords.every(word => idWords.includes(word));
        if (idInW || wInId) {
          results.push({ watch: w, matchType: 'brand+model', confidence: identified.confidence || 'medium' });
          seen.add(w.id);
        }
      }
    }
    // Tier 2.5: dial text match
    const idDial = (identified.dialText || '').toLowerCase().trim();
    if (idDial && idBrand) {
      const dialWords = idDial.split(/[\s,;.·]+/).filter(w => w.length > 1);
      for (const w of watches) {
        if (seen.has(w.id)) continue;
        const wBrand = (w.brand || '').toLowerCase().trim();
        if (wBrand !== idBrand) continue;
        const wName = (w.name || '').toLowerCase().trim();
        const nameWords = `${wBrand} ${wName}`.split(/\s+/).filter(w => w.length > 1);
        const matchCount = nameWords.filter(nw => dialWords.some(dw => dw.includes(nw) || nw.includes(dw))).length;
        if (matchCount >= 2 && matchCount >= nameWords.length * 0.5) {
          results.push({ watch: w, matchType: 'dial-text', confidence: identified.confidence || 'medium' });
          seen.add(w.id);
        }
      }
    }
    // Tier 3: brand-only if exactly one watch of that brand
    if (idBrand && results.length === 0) {
      const brandMatches = watches.filter(w => (w.brand || '').toLowerCase().trim() === idBrand && !seen.has(w.id));
      if (brandMatches.length === 1) {
        results.push({ watch: brandMatches[0], matchType: 'brand-only', confidence: 'low' });
        seen.add(brandMatches[0].id);
      }
    }
  }
  const typeOrder = { 'reference': 0, 'brand+model': 1, 'dial-text': 1.5, 'brand-only': 2 };
  const confOrder = { 'high': 0, 'medium': 1, 'low': 2 };
  results.sort((a, b) => (typeOrder[a.matchType] - typeOrder[b.matchType]) || (confOrder[a.confidence] - confOrder[b.confidence]));
  return results;
}

// ══════════════════════════════════════════
//  ASYNC UTILITIES
// ══════════════════════════════════════════

export function withTimeout(promise, ms = 10000) {
  let tid;
  return Promise.race([
    promise,
    new Promise((_, rej) => { tid = setTimeout(() => rej(new Error('Query timed out')), ms); })
  ]).finally(() => clearTimeout(tid));
}

// ══════════════════════════════════════════
//  WATCHCHARTS URL UTILITIES
// ══════════════════════════════════════════

export function normalizeWatchChartsUrl(url) {
  return url.replace(/\/(overview|prices|history|specs|charts?)(\?.*)?$/, '').replace(/\/$/, '');
}

export function extractMarketPriceFromHtml(html) {
  const fastMatch = html.match(/Market Price\.\s*\$([\d,]+)/);
  if (fastMatch) {
    const price = parseInt(fastMatch[1].replace(/,/g, ''), 10);
    if (price > 100 && price < 10_000_000) return { price, src: 'WatchCharts' };
  }
  return null;
}

export function buildWatchSearchQueries(brand, name, ref) {
  const queries = [];
  if (ref && ref.trim()) {
    queries.push(ref.trim());
  }
  if (!queries.length) {
    const nameWords = name.trim().split(/\s+/);
    queries.push(`${brand} ${nameWords.slice(0, 3).join(' ')}`);
  }
  return queries;
}

export function filterWatchChartsUrls(html, brandKey) {
  const allLinks = [...html.matchAll(/href="(https:\/\/watchcharts\.com\/watch_model\/[^"]+)"/g)]
    .map(m => m[1]);
  const modelUrl = allLinks.find(u => u.toLowerCase().includes(brandKey));
  return modelUrl ? modelUrl.replace(/\/[^/]+$/, '') : null;
}

// ══════════════════════════════════════════
//  BROADCAST EMAIL HELPERS
// ══════════════════════════════════════════

// Build inline image HTML snippet for email
export function imgSnippet(img, link) {
  return `</div></td></tr><tr><td style="padding:8px 28px;">
    <a href="${link}" style="text-decoration:none;display:block;"><img src="${escHtml(img.src)}" alt="" style="max-width:100%;border-radius:8px;display:block;border:0;"></a>
    ${img.caption ? `<div style="font-size:12px;color:#888;margin-top:4px;text-align:center;">${escHtml(img.caption)}</div>` : ''}
  </td></tr><tr><td style="padding:0 28px;"><div style="font-size:14px;color:#555;line-height:1.6;">`;
}

// Replace [img1], [img2] etc. markers in body HTML with inline images
export function inlineImages(bodyHtml, images, link) {
  for (let i = 0; i < images.length; i++) {
    const marker = `[img${i + 1}]`;
    if (bodyHtml.includes(marker) && images[i]) {
      bodyHtml = bodyHtml.replace(marker, imgSnippet(images[i], link));
    }
  }
  return bodyHtml;
}

// Build share post URL.
// Public posts use the anonymous, server-rendered edge function (rich chat-link
// preview). Non-public posts (followers/friends/private) use the same-origin
// in-app viewer, where the recipient's logged-in session lets RLS decide whether
// they're allowed to see it — and the anonymous link preview can't leak content.
// Legacy null/undefined visibility is treated as public.
export function sharePostUrl(logId, visibility) {
  return (visibility && visibility !== 'public')
    ? `https://wrotate.com/p/?id=${logId}`
    : `https://api.wrotate.com/functions/v1/share-post?id=${logId}`;
}

// ══════════════════════════════════════════
//  WEAR DEDUP
// ══════════════════════════════════════════

/** Count unique wear days for a single watch from its logs */
export function wearsForWatchFromLogs(watchLogs) {
  if (watchLogs.length <= 1) return watchLogs.length;
  const dates = new Set();
  for (const l of watchLogs) if (l.date) dates.add(l.date);
  return dates.size;
}

/** Count unique wear days across all logs (composite key: watchId|date) */
export function uniqueWears(logArr) {
  if (logArr.length <= 1) return logArr.length;
  const dates = new Set();
  for (const l of logArr) if (l.date) dates.add(l.date + '|' + (l.watchId || ''));
  return dates.size;
}

// ══════════════════════════════════════════
//  DELETE ACCOUNT TABLE COLUMNS
// ══════════════════════════════════════════

/** Returns the delete filter for each table used by deleteAccount */
export function deleteAccountFilters(uid) {
  return {
    club_invites: { or: `invited_by.eq.${uid},invitee_id.eq.${uid}` },
    club_join_requests: { eq: ['user_id', uid] },
    content_reports: { eq: ['reporter_id', uid] },
    device_tokens: { eq: ['user_id', uid] },
    official_drafts: { eq: ['created_by', uid] },
  };
}

// ══════════════════════════════════════════
//  PROFILE COUNT PARSING
// ══════════════════════════════════════════

/**
 * Parse a Supabase count response (head: true query).
 * Returns the count value, defaulting to 0 on missing/null.
 * Used by loadAndRenderProfile for follower/following counts.
 */
export function parseCountResponse(response) {
  return response.count || 0;
}

// ══════════════════════════════════════════
//  PRICE UPDATE TOAST MESSAGE
// ══════════════════════════════════════════

/**
 * Build the toast message for saveUpdatedPrices.
 * @param {number} saved - number of successfully saved prices
 * @param {string[]} failed - names of watches that failed to save
 * @returns {{ message: string, type: string }}
 */
export function formatPriceUpdateToast(saved, failed) {
  if (failed.length) {
    return {
      message: `Updated ${saved} price${saved !== 1 ? 's' : ''}, ${failed.length} failed: ${failed.slice(0, 3).join(', ')}${failed.length > 3 ? '...' : ''}`,
      type: 'error',
    };
  }
  return {
    message: `Updated ${saved} watch price${saved !== 1 ? 's' : ''}.`,
    type: 'success',
  };
}

// ══════════════════════════════════════════
//  DELETE ACCOUNT ERROR MESSAGE
// ══════════════════════════════════════════

/**
 * Build the error message when a deleteAccount phase fails.
 * The del() helper throws new Error(tableName), so e.message is the table name.
 * @param {string} tableName - the name of the table that failed
 * @returns {string}
 */
export function formatDeleteError(tableName) {
  return `Delete failed at ${tableName}. Please try again — already-deleted data will be skipped.`;
}

export function sanitizeHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object[\s\S]*?<\/object>/gi, '')
    .replace(/<embed[\s\S]*?>/gi, '')
    .replace(/<form[\s\S]*?<\/form>/gi, '')
    .replace(/\son\w+\s*=\s*["'][^"']*["']/gi, '')
    .replace(/\son\w+\s*=\s*[^\s>]+/gi, '')
    .replace(/javascript\s*:/gi, 'blocked:')
    .replace(/vbscript\s*:/gi, 'blocked:');
}

export function capScatterData(data, limit = 2000) {
  return data.length > limit ? data.slice(-limit) : data;
}

// ══════════════════════════════════════════
//  TIMEGRAPHER ADVANCED SETTINGS
// ══════════════════════════════════════════

export const TG_ALG_VERSION = 2;
export const TG_PRESETS = {
  default: { sensitivity: 5, noiseTolerance: 5, outlierStrictness: 5, convergenceSpeed: 5, maxDuration: 45, recalibrationAttempts: 4 },
  quiet:   { sensitivity: 4, noiseTolerance: 3, outlierStrictness: 7, convergenceSpeed: 7, maxDuration: 30, recalibrationAttempts: 2 },
  noisy:   { sensitivity: 6, noiseTolerance: 8, outlierStrictness: 4, convergenceSpeed: 4, maxDuration: 60, recalibrationAttempts: 6 },
  weak:    { sensitivity: 9, noiseTolerance: 7, outlierStrictness: 3, convergenceSpeed: 3, maxDuration: 90, recalibrationAttempts: 8 }
};

export function tgMapSliderToEngine(values) {
  const lerp = (a, b, t) => a + (t - 1) / 9 * (b - a);
  const lerpInv = (a, b, t) => a - (t - 1) / 9 * (a - b);
  return {
    calibMultiplier: lerpInv(2.0, 0.2, values.sensitivity),
    noiseFloorMult: lerpInv(3.2, 0.5, values.noiseTolerance),
    outlierMargin: lerp(0.08, 0.2375, values.outlierStrictness),
    stabilityThreshold: lerp(1.0, 5.5, values.convergenceSpeed),
    maxDuration: values.maxDuration,
    maxRecalibrations: values.recalibrationAttempts
  };
}

export function tgSaveSettings(preset, values) {
  safeLS.set('tg_advanced_settings', JSON.stringify({
    algVersion: TG_ALG_VERSION, preset: preset, values: values
  }));
}

export function tgLoadSettings() {
  try {
    const raw = safeLS.get('tg_advanced_settings');
    if (!raw) return { preset: 'default', values: { ...TG_PRESETS.default }, wasReset: false };
    const parsed = JSON.parse(raw);
    if (!parsed.algVersion || parsed.algVersion < TG_ALG_VERSION) {
      safeLS.remove('tg_advanced_settings');
      return { preset: 'default', values: { ...TG_PRESETS.default }, wasReset: true };
    }
    return { preset: parsed.preset || 'default', values: parsed.values || { ...TG_PRESETS.default }, wasReset: false };
  } catch (e) {
    return { preset: 'default', values: { ...TG_PRESETS.default }, wasReset: false };
  }
}

// Builds the advanced-mode tracking fields written into a measurement's
// session_summary. advanced_used is false only when the session ran on the
// untouched Default preset, so admin can distinguish deliberate tuning from
// never-opened-the-page. Mirrors the copy in index.html.
export function tgAdvancedSummaryFields(s) {
  if (!s) return { advanced_used: false, preset: null, settings: null };
  const v = s.values || {};
  const def = TG_PRESETS.default;
  const isDefault = s.preset === 'default' &&
    Object.keys(def).every(k => v[k] === def[k]);
  return { advanced_used: !isDefault, preset: s.preset || null, settings: v };
}

// ══════════════════════════════════════════
//  MEASUREMENT SHARE CARD (pure helpers)
//  Mirrors copies in index.html.
// ══════════════════════════════════════════

// Minimum scatter dots before a measurement is worth rendering as a graph card.
export const MSR_CARD_MIN_DOTS = 11;

// True when a measurement has enough dot data to render a meaningful graph card.
export function msrCardHasEnoughData(scatterData) {
  return Array.isArray(scatterData) && scatterData.length >= MSR_CARD_MIN_DOTS;
}

// Formats the result values shown on the share card.
export function msrCardResultText({ rate, beatError, bph }) {
  const out = {};
  const r = Number(rate);
  const rOk = rate != null && rate !== '' && isFinite(r);
  out.rate = (rOk ? (r > 0 ? '+' : '') + r.toFixed(1) : '—') + ' s/d';
  const be = Number(beatError);
  out.beatError = beatError != null && beatError !== '' && isFinite(be) ? be.toFixed(1) + ' ms' : null;
  const b = Number(bph);
  out.bph = bph != null && isFinite(b) && b > 0 ? Math.round(b).toLocaleString() + ' bph' : null;
  return out;
}

// True when the Pro V2 (tg) tick/tock beat scope should be added to the share
// card: the run used the tg engine AND we captured a usable folded waveform.
// Mirrors the live gate at the native message handler (algo==='tg' && wave>8).
export function msrCardShowScope({ algo, wave }) {
  return algo === 'tg' && Array.isArray(wave) && wave.length > 8;
}

// Formats the amplitude readout for the Pro V2 share card, with the same color
// thresholds as the live readout (≥250 green, ≥200 yellow, else red). Returns
// null when there's no valid amplitude so the caller draws nothing.
export function msrCardAmpText(amp) {
  const a = Number(amp);
  if (amp == null || amp === '' || !isFinite(a)) return null;
  const deg = Math.round(a);
  const color = a >= 250 ? dsColor('--tg-ink') : (a >= 200 ? dsColor('--status-warn') : dsColor('--danger'));
  return { text: 'Amplitude ' + deg + '°', color };
}

// ══════════════════════════════════════════
//  POST LOCATION (pure helpers) — mirrors index.html
// ══════════════════════════════════════════

// Normalize a post location: trim, collapse whitespace, cap 60 chars, empty->null.
export function normalizeLocation(v) {
  if (v == null) return null;
  const s = String(v).replace(/\s+/g, ' ').trim().slice(0, 60);
  return s || null;
}

// Grayscale location-pin icon (inherits currentColor — i.e. the muted meta text
// color — so it blends in instead of the attention-grabbing red 📍 emoji).
const LOCATION_PIN_SVG = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1px;"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle></svg>';

export function badgePostPlan(newlyEarned, context, postId) {
  const notable = (newlyEarned || []).filter(b => b && b.category !== 'onboarding' && !b.isHidden).map(b => b.ref);
  if (!notable.length || context === 'retroactive') return { inline: [], standalone: [] };
  if (postId) return { inline: notable, standalone: [] };
  return { inline: [], standalone: notable };
}

// Pin the active featured post to the top of the feed (admin spotlight).
// Pure: removes any existing copy of featuredId, then prepends the pin marked __featured.
export function pinFeatured(rawLogs, featuredId, featuredLog) {
  if (!featuredId) return rawLogs.slice();
  const rest = rawLogs.filter(l => l.id !== featuredId);
  const pin = rawLogs.find(l => l.id === featuredId) || featuredLog;
  if (!pin) return rest;
  return [{ ...pin, __featured: true }, ...rest];
}

// ── Feed pagination ("load more" / infinite scroll) ──────────────────────────
// Build the PostgREST `.or()` filter that fetches posts strictly OLDER than the
// current oldest post, keyed on a composite (date, created_at) cursor so many
// posts sharing one date paginate correctly. Returns null when there's no valid
// cursor (nothing to page from).
export function feedKeysetFilter(cursor) {
  if (!cursor || !cursor.date || !cursor.created_at) return null;
  // created_at.LTE, not lt (audit F8): rows sharing the cursor row's exact
  // date+created_at (bulk-imported logs) were on no page at all. The cursor row
  // and its ties are re-fetched and dropped by dedupeNewFeedLogs(shownIds, …),
  // so nothing renders twice and a fully-deduped page still reads as 'end'.
  return `date.lt.${cursor.date},and(date.eq.${cursor.date},created_at.lte.${cursor.created_at})`;
}

// Given the ids already shown (Set or array) and an incoming batch of logs,
// return only the brand-new rows — deduped against what's shown AND against
// duplicates within the batch itself. An empty result means "no more pages."
// VERBATIM mirror of wrotate_test.js — keep byte-identical (see mirror-drift.test.js).
// What loadMoreFeed() should do with a fetched page, given how many rows survived the
// blocked/club/visibility filters. Before 2026-07-26 a page that filtered to nothing
// set feedHasMore=false, dead-ending infinite scroll while older VISIBLE posts were
// still behind it (e.g. 50 consecutive public posts from a blocked user) — and it
// looked exactly like reaching the end of the feed.
//   end    — no new rows at all; genuinely nothing older left
//   render — something survived; show it
//   skip   — page fully filtered; step the cursor past it and look further back
//   pause  — out of attempts; keep feedHasMore true and resume on the next scroll
export function feedPageOutcome({ pageLength, visibleLength, attempt, maxAttempts }) {
  if (!pageLength) return 'end';
  if (visibleLength > 0) return 'render';
  return (attempt + 1 >= maxAttempts) ? 'pause' : 'skip';
}

// Rebuild commentLikes entries for exactly these comment ids from fresh comment_likes rows.
// Resets each id first: every loader used to `count++` onto the existing entry, and
// fetchComments() re-runs on each card expansion, so 2 real likes displayed as 8.
export function applyCommentLikes(map, commentIds, rows, uid) {
  const wanted = new Set(commentIds);
  commentIds.forEach(id => map[id] = { count: 0, liked: false });
  (rows || []).forEach(cl => {
    if (!wanted.has(cl.comment_id)) return;
    map[cl.comment_id].count++;
    if (uid && cl.user_id === uid) map[cl.comment_id].liked = true;
  });
  return map;
}

export function dedupeNewFeedLogs(existingIds, incoming) {
  const seen = existingIds instanceof Set ? new Set(existingIds) : new Set(existingIds || []);
  const out = [];
  for (const row of (incoming || [])) {
    if (!row || seen.has(row.id)) continue;
    seen.add(row.id);
    out.push(row);
  }
  return out;
}

// ── Feed ordering: clamp a wear date to the viewer's own "today" ─────────────
// The feed's primary sort key is `logs.date` — the POSTER's local calendar wear
// date — with created_at only breaking ties. Someone in a timezone ahead of the
// viewer stamps a date the viewer hasn't reached yet (Sydney is +17h from
// Vancouver), so their post sat above everything on the viewer's feed all day,
// including posts made hours later. Clamping the sort key to the viewer's today
// collapses those into normal created_at order. A BACKDATED post is untouched
// and still sinks — which is the reason the feed keys on `date` at all.
//
// This cannot shrink the fetched page: the queries page by raw date desc, and
// clamping maps future dates onto today, the largest non-future date, so the
// ">= today" group — and therefore the top-N set — is identical either way.
export function feedSortDate(date, today) {
  if (!date) return '';
  return (today && date > today) ? today : date;
}

// Feed comparator: clamped date desc, then created_at desc. Pass one `today`
// for a whole sort pass so the ordering can't shift mid-sort across midnight.
export function compareFeedLogs(a, b, today) {
  const d = feedSortDate(b && b.date, today).localeCompare(feedSortDate(a && a.date, today));
  return d !== 0 ? d : ((b && b.created_at) || '').localeCompare((a && a.created_at) || '');
}

// ── "You're all caught up" divider ───────────────────────────────────────────
// Index in `items` to insert the divider at, or null for no divider.
// The line's only promise is that NOTHING BELOW IT IS NEW, so it goes after the
// LAST new post rather than after a count of them: the feed sorts by wear date
// (see compareFeedLogs), not created_at, so a backdated new post can sit below
// older ones and a count would strand it underneath the line.
// Own posts never count as new — you just wrote them.
export function feedCaughtUpIndex({ items, cutoff, myUserId }) {
  if (!cutoff || !Array.isArray(items) || !items.length) return null;
  let lastNew = -1;
  for (let i = 0; i < items.length; i++) {
    const it = items[i] || {};
    if (myUserId && it.user_id === myUserId) continue;
    if ((it.created_at || '') > cutoff) lastNew = i;
  }
  const idx = lastNew + 1;
  // A line pinned to the very bottom says nothing: everything loaded is new,
  // and load-more will drop older posts underneath it anyway.
  return idx >= items.length ? null : idx;
}

// Newest created_at in the feed — the watermark stored as "seen up to here".
export function feedMaxCreatedAt(items) {
  let max = '';
  for (const it of (items || [])) {
    const c = (it && it.created_at) || '';
    if (c > max) max = c;
  }
  return max || null;
}

// ── Feed cache: "show what you saw last time, then quietly refresh" ──────────
// The last fully-rendered feed (items with profile/watch/fact merged, plus the
// like / comment state behind the cards) is persisted per user so a returning
// user sees content at DOM-ready instead of after the boot waterfall. These are
// the pure parts; the read/write wiring lives in restoreFeedCache/saveFeedCache.

export function feedCacheKey(userId) {
  return userId ? 'wrotate_feed_cache_' + userId : null;
}

// JSON for localStorage, or null when there is nothing worth storing. Only the
// first screenful is kept (load-more pages are cheap to refetch and would bloat
// the write), and the side maps are trimmed to the logs that survive the cap.
export function serializeFeedCache({ userId, items, likes, comments, commentCounts, commentLikes, caughtUpIdx, savedAt }) {
  if (!userId || !Array.isArray(items) || !items.length) return null;
  const kept = items.slice(0, 30);
  const ids = new Set(kept.map(i => i.id));
  const pick = (m) => Object.fromEntries(Object.entries(m || {}).filter(([id]) => ids.has(id)));
  const cm = pick(comments);
  const commentIds = new Set(Object.values(cm).flat().map(c => c && c.id));
  const cl = Object.fromEntries(Object.entries(commentLikes || {}).filter(([id]) => commentIds.has(id)));
  return JSON.stringify({
    v: 1, userId, savedAt, caughtUpIdx: caughtUpIdx == null ? null : caughtUpIdx,
    items: kept, likes: pick(likes), comments: cm, commentCounts: pick(commentCounts), commentLikes: cl,
  });
}

// Trust a stored cache only for the same user, within maxAgeMs, with a sane
// shape; anything else → null (boot falls through to the normal skeleton path).
// ── Boot timing ──────────────────────────────────────────────────────────────
// One `boot_timing` event per page load so first-load work is measured on real
// devices instead of guessed from one local trace. `marks` are performance.now()
// stamps (ms since navigation start): script = the boot script began running
// (the whole inline block has downloaded and parsed), session = getSession()
// resolved, cached_paint = last visit's feed drawn, first_live = Phase-1 render,
// enriched = Phase-2 render. `nav` is the PerformanceNavigationTiming entry (or
// null). transferSize 0 on a navigation means the document came from the
// service worker / HTTP cache rather than the network.
// Admin → Traffic → "First load": one row per UTC day from
// admin_boot_timing_daily() (first-party copy of the boot_timing event, internal
// accounts excluded). Times are median / 90th percentile, in seconds since the
// page started loading.
export function firstLoadCardHtml(days) {
  const rows = Array.isArray(days) ? days.filter(d => d && d.day) : [];
  if (!rows.length) return '';
  const num = v => (v == null || v === '' || !isFinite(Number(v))) ? null : Number(v);
  const secs = v => num(v) == null ? '–' : (num(v) / 1000).toFixed(1) + 's';
  const pct = v => num(v) == null ? '–' : Math.round(num(v)) + '%';
  const pair = (p50, p90) => `${secs(p50)} <span class="text-muted">/ ${secs(p90)}</span>`;
  const td = (html, left) => `<td style="padding:var(--space-1) var(--space-2);border-bottom:var(--bw-1) solid var(--border);white-space:nowrap;text-align:${left ? 'left' : 'right'};">${html}</td>`;
  const th = (label, left) => `<th style="padding:var(--space-1) var(--space-2);border-bottom:var(--bw-1) solid var(--border);white-space:nowrap;font-weight:var(--fw-semibold);color:var(--muted);text-align:${left ? 'left' : 'right'};">${label}</th>`;
  const body = rows.map(d => '<tr>'
    + td(escHtml(String(d.day).slice(5)), true)
    + td(escHtml(String(num(d.loads) == null ? '–' : num(d.loads))))
    + td(pair(d.script_p50, d.script_p90))
    + td(secs(d.cached_paint_p50))
    + td(pair(d.first_live_p50, d.first_live_p90))
    + td(pair(d.enriched_p50, d.enriched_p90))
    + td(pct(d.cached_pct))
    + td(pct(d.early_pct))
    + td(pct(d.error_pct))
    + '</tr>').join('');
  return `<div class="admin-card">
        <div class="eyebrow stack-2">First load (last ${rows.length} days, UTC)</div>
        <div style="overflow-x:auto;"><table class="u-w-100pct u-bc-collapse u-fs-sm u-fvn-tabular-nums">
          <thead><tr>${th('Day', true)}${th('Loads')}${th('Page ready')}${th('Cached feed')}${th('First posts')}${th('Feed complete')}${th('Had cache')}${th('Early fetch')}${th('Errors')}</tr></thead>
          <tbody>${body}</tbody>
        </table></div>
        <div class="text-meta u-mt-2">Seconds since the page started loading, median / 90th percentile. Signed-in loads only; internal accounts excluded.</div>
      </div>`;
}

// ── Refresh the login token on the way OUT (iOS 2.7+) ────────────────────────
// Every real app open on 2026-09-18 spent ~0.9 s refreshing an expired token
// before a single feed request could leave. Refreshing at launch cannot fix
// that (the refresh takes longer than the page takes to load), so the token is
// renewed when the app is BACKGROUNDED instead: native asks iOS for a few
// seconds of background time and calls _nativeRefreshSession(). Only a token
// issued more than minAgeSec ago is renewed, so a quick app-switch never
// rotates anything. Age comes from the JWT's own iat; expires_at − expires_in
// is the fallback.
export function shouldRefreshOnBackground(session, nowSec, minAgeSec = 3600) {
  if (!session || !session.refresh_token || !session.access_token) return false;
  let iat = null;
  try {
    const part = String(session.access_token).split('.')[1] || '';
    iat = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))).iat;
  } catch (e) { iat = null; }
  if (typeof iat !== 'number') {
    if (typeof session.expires_at !== 'number' || typeof session.expires_in !== 'number') return false;
    iat = session.expires_at - session.expires_in;
  }
  return nowSec - iat >= minAgeSec;
}

// ── feed_page() → feed state ─────────────────────────────────────────────────
// One request (sql/2026-09-18-feed-page.sql) returns what loadFeed() used to
// assemble from five post queries and 5–7 enrichment queries. This turns that
// payload into exactly the state the classic path builds: display order and the
// featured pin stay client-side (compareFeedLogs / pinFeatured), like counts
// arrive already counted. Returns null for anything that isn't a feed_page
// payload, so the caller falls back to the classic path.
export function feedPageToState(j, today) {
  if (!j || !Array.isArray(j.logs)) return null;
  const arr = a => Array.isArray(a) ? a : [];
  let logs = j.logs.slice().sort((a, b) => compareFeedLogs(a, b, today));
  logs = pinFeatured(logs, j.featured_id || null, j.featured_log || null);
  const prof = Object.fromEntries(arr(j.profiles).map(p => [p.id, p]));
  const wat = Object.fromEntries(arr(j.watches).map(w => [w.id, w]));
  const fac = Object.fromEntries(arr(j.facts).map(f => [f.id, f.fact]));
  const items = logs.map(l => ({
    ...l,
    profile: prof[l.user_id] || null,
    watch: l.watch_id ? (wat[l.watch_id] || null) : null,
    fact: l.fact_id ? (fac[l.fact_id] || '') : '',
  }));
  const rawLikes = (j.likes && typeof j.likes === 'object') ? j.likes : {};
  const likes = {}, comments = {}, commentCounts = {};
  logs.forEach(l => {
    const k = rawLikes[l.id];
    likes[l.id] = { count: k ? (Number(k.count) || 0) : 0, liked: !!(k && k.liked) };
  });
  const shown = new Set(logs.map(l => l.id));
  const commentIds = [];
  arr(j.comments).forEach(c => {
    if (!c || !shown.has(c.log_id)) return;
    (comments[c.log_id] = comments[c.log_id] || []).push({ ...c, profile: prof[c.user_id] || null });
    commentIds.push(c.id);
  });
  logs.forEach(l => { commentCounts[l.id] = (comments[l.id] || []).length; });
  return { items, likes, comments, commentCounts, commentIds, commentLikeRows: arr(j.comment_likes) };
}

// Admin → Experiments: load-time per arm for experiments that are ABOUT load time.
// The judge only knows behaviour metrics, so a speed change (feed_rpc) had nothing
// to show on its card. `arms` comes from admin_experiment_speed(): repeat loads
// only, because a boot-time arm takes effect from the user's second visit. Shown
// only for keys in SPEED_EXPERIMENTS — for any other experiment the two arms'
// load times differ by chance alone and would invite a wrong reading.
export const SPEED_EXPERIMENTS = ['feed_rpc'];
export function experimentSpeedHtml(key, arms) {
  if (!SPEED_EXPERIMENTS.includes(key) || !arms || typeof arms !== 'object') return '';
  const num = v => (v == null || v === '' || !isFinite(Number(v))) ? null : Number(v);
  const secs = v => num(v) == null ? '–' : (num(v) / 1000).toFixed(1) + 's';
  const pair = (p50, p90) => `${secs(p50)} <span class="text-muted">/ ${secs(p90)}</span>`;
  const row = (label, a) => {
    if (!a || !num(a.loads)) return `<div class="u-d-contents"><div>${label}</div><div class="u-col-span-3 u-c-muted">no repeat loads yet</div></div>`;
    return `<div class="u-d-contents"><div>${label} <span class="text-muted">(${num(a.loads)} loads, ${num(a.users) == null ? '–' : num(a.users)} users)</span></div><div>${pair(a.first_live_p50, a.first_live_p90)}</div><div>${pair(a.enriched_p50, a.enriched_p90)}</div><div>${num(a.error_pct) == null ? '–' : Math.round(num(a.error_pct)) + '%'}</div></div>`;
  };
  const head = t => `<div class="text-caption-xs u-tt-uppercase u-ls-tight">${t}</div>`;
  return `<div class="adm-exp-speed u-mt-0-5 u-mr-0 u-mb-2-5 u-ml-0 u-pt-2 u-pr-2-5 u-pb-2 u-pl-2-5 u-bd-0p5px-solid-border u-r-btn u-fs-sm u-fvn-tabular-nums">
          <div class="u-cols-minmax-0-1p6fr-repeat-3-minmax-0-1fr u-gap-1-2-5 u-items-baseline u-d-grid">
            ${head('Speed')}${head('Fresh posts')}${head('Feed complete')}${head('Errors')}
            ${row('Control', arms.control)}
            ${row('Treatment', arms.treatment)}
          </div>
          <div class="text-caption u-mt-1-5">Median / 90th percentile, seconds since the page started loading. Repeat loads only: a user's group takes effect from their second visit.</div>
        </div>`;
}
// Admin → Experiments: live sample-size progress for a running knob trial. The
// Sunday job (scripts/accuracy_loop.py) is the only judge, so between Sundays the
// card had no numbers and looked broken. `arms` comes from
// admin_knob_trial_progress(): per assigned arm, users / sessions / converged since
// assignment, shown against the judge's too_early floor (KNOB_TRIAL_MIN, mirrors
// MIN_USERS_PER_ARM / MIN_CONV_PER_ARM). Counts only — no outcome read mid-week.
export const KNOB_TRIAL_MIN = { users: 15, converged: 60 };
export function knobTrialProgressHtml(arms) {
  if (!arms || typeof arms !== 'object') return '';
  const num = v => (v == null || v === '' || !isFinite(Number(v))) ? 0 : Number(v);
  const prog = (v, min) => `${v}<span class="text-muted"> / ${min}</span>${v >= min ? ' ✓' : ''}`;
  const row = (label, a) => `<div class="adm-panel-row"><div>${label}</div><div>${prog(num(a && a.users), KNOB_TRIAL_MIN.users)}</div><div>${prog(num(a && a.converged), KNOB_TRIAL_MIN.converged)}</div><div>${num(a && a.sessions)}</div></div>`;
  const head = t => `<div class="adm-panel-head">${t}</div>`;
  return `<div class="adm-panel adm-exp-progress">
          <div class="adm-panel-grid">
            ${head('Progress')}${head('Users')}${head('Converged')}${head('Sessions')}
            ${row('Control', arms.control)}
            ${row('Treatment', arms.treatment)}
          </div>
          <div class="caption-xs adm-panel-note">Live, provisional: measurements since each user joined an arm, against the minimum the Sunday judge needs per arm. Sunday re-counts from session logs, so its numbers can differ slightly.</div>
        </div>`;
}

// ── Social cache ─────────────────────────────────────────────────────────────
// "Remember who you follow on the device." The feed's first stage needs the ids
// the user follows, has blocked, and is close friends with; fetching them was a
// whole request stage (~0.4–0.5 s on a phone) in front of the posts query. The
// last known sets are stored per user and restored at boot so the posts query
// starts at once; the live lookups still run, and socialSignature() tells the
// boot code whether anything changed (→ one feed reload) or not (→ nothing).
export function socialCacheKey(userId) {
  return userId ? 'wrotate_social_cache_' + userId : null;
}

export function serializeSocialCache({ userId, following, blocked, friends, savedAt }) {
  if (!userId) return null;
  const ids = s => [...(s || [])].filter(x => typeof x === 'string' && x).slice(0, 5000);
  return JSON.stringify({ v: 1, userId, savedAt, following: ids(following), blocked: ids(blocked), friends: ids(friends) });
}

// Trust a stored social cache only for the same user, within maxAgeMs, with the
// expected shape. Returns { following, blocked, friends } as arrays, or null.
export function parseSocialCache(raw, { userId, now, maxAgeMs = 7 * 86400000 }) {
  if (!raw || !userId) return null;
  let c;
  try { c = JSON.parse(raw); } catch (e) { return null; }
  if (!c || c.v !== 1 || c.userId !== userId) return null;
  if (typeof c.savedAt !== 'number' || !(now - c.savedAt < maxAgeMs) || now - c.savedAt < 0) return null;
  const ids = a => Array.isArray(a) ? a.filter(x => typeof x === 'string' && x) : null;
  const following = ids(c.following), blocked = ids(c.blocked), friends = ids(c.friends);
  if (!following || !blocked || !friends) return null;
  return { following, blocked, friends };
}

// Order-independent fingerprint of the three sets the feed is built from.
export function socialSignature({ following, blocked, friends }) {
  const part = s => [...(s || [])].sort().join(',');
  return part(following) + '|' + part(blocked) + '|' + part(friends);
}

// The head's early-fetch script parks the feed_page() call on window.__earlyFeed
// before the boot script has even arrived. It is only trusted for the same user
// and while fresh; anything else → issue the call normally.
export function earlyFeedUsable(early, userId, now, maxAgeMs = 15000) {
  if (!early || !userId || early.uid !== userId) return false;
  if (!early.rpc || typeof early.at !== 'number') return false;
  const age = now - early.at;
  return age >= 0 && age < maxAgeMs;
}

export function bootTimingPayload({ marks, nav, swControlled, feedError, cachedFeed, optimistic, earlyFeed, socialCache, feedRpc }) {
  const ms = v => (typeof v === 'number' && isFinite(v) && v >= 0) ? Math.round(v) : null;
  const m = marks || {};
  const n = nav || null;
  const transfer = n && typeof n.transferSize === 'number' ? n.transferSize : null;
  return {
    script_ms: ms(m.script),
    session_ms: ms(m.session),
    cached_paint_ms: ms(m.cached_paint),
    first_live_ms: ms(m.first_live),
    enriched_ms: ms(m.enriched),
    nav_type: n && n.type ? String(n.type) : null,
    shell_kb: transfer == null ? null : Math.round(transfer / 1024),
    shell_from: transfer == null ? null : (transfer === 0 ? 'cache' : 'network'),
    response_end_ms: n ? ms(n.responseEnd) : null,
    sw_controlled: !!swControlled,
    cached_feed: !!cachedFeed,
    feed_error: !!feedError,
    optimistic_boot: !!optimistic,
    early_feed: !!earlyFeed,
    social_cache: !!socialCache,
    feed_rpc: !!feedRpc,
  };
}

export function parseFeedCache(raw, { userId, now, maxAgeMs = 7 * 86400000 }) {
  if (!raw || !userId) return null;
  let c;
  try { c = JSON.parse(raw); } catch (e) { return null; }
  if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
  if (c.userId !== userId) return null;
  if (typeof c.savedAt !== 'number' || !(now - c.savedAt < maxAgeMs)) return null;
  if (!Array.isArray(c.items) || !c.items.length) return null;
  if (!c.items.every(i => i && typeof i === 'object' && i.id)) return null;
  const obj = (m) => (m && typeof m === 'object' && !Array.isArray(m)) ? m : {};
  return {
    items: c.items,
    likes: obj(c.likes), comments: obj(c.comments), commentCounts: obj(c.commentCounts), commentLikes: obj(c.commentLikes),
    caughtUpIdx: (typeof c.caughtUpIdx === 'number') ? c.caughtUpIdx : null,
  };
}

// Phase-1 state for a refresh: the fresh raw logs, enriched with whatever the
// previous render already knew (author profile, watch display, fun fact, like
// and comment state) so cards do not flash back to placeholders and zero
// counts while Phase 2 is in flight. Unknown authors/watches/logs get the
// same null / zero defaults a cold Phase 1 uses.
export function carryFeedEnrichment({ prevItems, prevLikes, prevComments, prevCommentCounts, rawLogs }) {
  const profiles = {}, watches = {}, facts = {};
  for (const it of (prevItems || [])) {
    if (!it) continue;
    if (it.profile && it.user_id) profiles[it.user_id] = it.profile;
    if (it.watch && it.watch_id) watches[it.watch_id] = it.watch;
    if (it.fact && it.fact_id) facts[it.fact_id] = it.fact;
  }
  const likes = {}, comments = {}, commentCounts = {};
  const items = (rawLogs || []).map(l => {
    likes[l.id] = (prevLikes && prevLikes[l.id]) || { count: 0, liked: false };
    if (prevComments && prevComments[l.id]) comments[l.id] = prevComments[l.id];
    commentCounts[l.id] = (prevCommentCounts && prevCommentCounts[l.id]) || 0;
    return {
      ...l,
      profile: profiles[l.user_id] || null,
      watch: l.watch_id ? (watches[l.watch_id] || null) : null,
      fact: l.fact_id ? (facts[l.fact_id] || '') : '',
    };
  });
  return { items, likes, comments, commentCounts };
}

// Pick readable initials text color (#000/#fff) for a given avatar background
// via YIQ perceived brightness. Used for watch-color avatars (dark dials vs light).
export function initialsTextColor(bg) {
  if (!bg || typeof bg !== 'string') return dsColor('--black');
  let h = bg.trim().replace(/^#/, '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  if (h.length !== 6 || /[^0-9a-fA-F]/.test(h)) return dsColor('--black');
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 >= 140 ? dsColor('--black') : dsColor('--white');
}

// Ids the finished write actually covered — those whose version still matches
// the snapshot taken when the payload was built.
export function syncedIds(snapshot, versions) {
  return [...snapshot.keys()].filter(id => (versions.get(id) || 0) === snapshot.get(id));
}

// Identification is fire-and-forget — it starts when the photo is attached and
// can take 5s+. saveNewPost used to read npIdentifiedWatchId synchronously, so
// posting before the result landed dropped the watch tag silently (and with it
// the wear attribution and the fun fact). Wait for the in-flight call, capped:
// a slow model must never hold the Post button hostage.
export function npIdentifyWait(inFlight, taggedWatchId, capMs, sleep) {
  if (taggedWatchId || !inFlight) return Promise.resolve();
  return Promise.race([Promise.resolve(inFlight).catch(() => {}), sleep(capMs)]).then(() => {});
}

// Siblings are best-effort, but Promise.all had them on the Posting… critical
// path: on Android WebView the card's decode→re-encode leg measured 4–13 s
// against <0.2 s on iPhone (edge logs, 2026-10-31), so the post save sat behind
// an upload the feed can already live without (missing sibling → onerror
// fallback to the original). Cap the wait instead: the sibling keeps running
// past the cap — it still lands, or its own catch cleans up — the caller just
// stops waiting for it. onLate fires only when the cap genuinely lost; a
// settled sibling must not report late just because its timer also fired.
export function siblingWithCap(p, capMs, sleep, onLate) {
  let settled = false;
  const guarded = Promise.resolve(p).then(v => { settled = true; return v; }, () => { settled = true; });
  return Promise.race([guarded, sleep(capMs).then(() => { if (!settled && onLate) onLate(); })]);
}

// A post can be created untagged and get its watch tagged afterwards (Edit
// post) — most often when the New Post AI identification hadn't landed yet.
// saveNewPost/saveLog/quickLog all attach a fact at creation time, so that
// later tag was the one wear path that left fact_id null forever. Needs a local
// log row: attachFunFact writes factId onto it.
// Also fires when the tag CHANGES: the old watch's fact is wrong for the new one
// (a Rolex fact sat under a Cartier until this clause existed).
export function shouldAttachFactOnEdit(finalWatchId, log, prevWatchId) {
  if (!finalWatchId || !log) return false;
  return !log.factId || prevWatchId !== finalWatchId;
}

// Daily fun-fact delight card, shown after logging a wear (mirrored in index.html).
export function funFactCardHTML({ fact }) {
  if (!fact || !String(fact).trim()) return '';
  const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  return `<div class="funfact-card"><span class="funfact-bulb"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="9" y1="18" x2="15" y2="18"/><line x1="10" y1="22" x2="14" y2="22"/><path d="M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5A4.61 4.61 0 0 1 8.91 14"/></svg></span><span class="funfact-text">${esc(fact)}</span></div>`;
}

// Fun-fact footnote row for the feed card (mirrored in index.html; ADAPTED —
// uses a local esc where index.html uses the global escHtml).
export function funFactRowHTML({ fact, logId }) {
  if (!fact || !String(fact).trim()) return '';
  const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  return `<button type="button" class="funfact-row is-clamped" onclick="toggleFunFact(this)" aria-expanded="false" data-log-id="${esc(logId || '')}"><span class="funfact-clamp"><svg class="funfact-bulb" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="9" y1="18" x2="15" y2="18"/><line x1="10" y1="22" x2="14" y2="22"/><path d="M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5A4.61 4.61 0 0 1 8.91 14"/></svg><span class="funfact-label">Fun fact</span> — ${esc(fact)}</span><span class="funfact-more" aria-hidden="true">more</span></button>`;
}

// One person logging the same watch twice in a day freezes the same fact onto
// both posts, and showing identical trivia twice in one scroll reads as a bug —
// so only the FIRST of that person's posts keeps the footnote.
// Scoped to the poster on purpose: if someone else wore the same reference and
// drew the same fact, THEIR post keeps its footnote too. A post that silently
// has no fun fact looks broken to the person who wrote it, and that is a worse
// failure than a repeat. pick_watch_fact generates a fresh fact for the second
// owner of a watch (sql/2026-08-05-fact-cross-user-desync.sql), so a cross-user
// repeat only happens once a model is at its 10-fact cap.
// Items with no watch are skipped entirely — they never render a footnote, so
// letting one "claim" a fact would hide it from every post that would.
// Mirrored in index.html.
export function showsFunFact(item, items) {
  if (!item || !item.watch) return false;
  const norm = i => (i && i.fact ? String(i.fact) : '').trim().toLowerCase();
  const key = norm(item);
  if (!key) return false;
  const first = (items || []).find(i => i && i.watch && i.user_id === item.user_id && norm(i) === key);
  return !first || first.id === item.id;
}

export const PROMO_AUDIENCES = {
  all:             ()    => true,
  never_logged:    (c)   => (c.wearCount || 0) === 0,
  no_wishlist:     (c)   => (c.wishlistCount || 0) === 0,
  never_measured:  (c)   => !!c.canMeasure && (c.measureCount || 0) === 0,
  has_measured:    (c)   => !!c.canMeasure && (c.measureCount || 0) > 0,
  can_wear_test:   (c)   => !!c.canMeasure && (c.watchCount || 0) > 0,
  no_clubs:        (c)   => (c.clubCount || 0) === 0,
  follows_few:     (c)   => (c.followingCount || 0) < 3,
  never_ranked:    (c)   => !c.rankedEver,
  internal_only:   (c)   => !!c.isInternal,
};

export function promoAudienceMatches(key, ctx) {
  const fn = PROMO_AUDIENCES[key];
  return typeof fn === 'function' ? !!fn(ctx || {}) : false;
}

// Pure: `now` is injected rather than read from Date.now() so the tests are
// deterministic and the caller controls the clock.
// ── "Your month in review" (variant: 'recap') ────────────────────────────────
// Spec: docs/superpowers/specs/2026-08-07-month-in-review-promo-design.md
export const RECAP_WINDOW_DAYS = 10;
export const RECAP_MIN_WEARS   = 3;
export const RECAP_MIN_WATCHES = 2;
export const RECAP_MIN_STREAK  = 3;
export const RECAP_MIN_READINGS  = 2;
export const RECAP_MAX_SANE_RATE = 60;
// The pattern-slide ladder (see the pattern block in monthRecap):
export const RECAP_PATTERN_MIN_DOW       = 3;   // weekday hits for a day signature
export const RECAP_PATTERN_COMEBACK_DAYS = 60;  // days away for a comeback
export const RECAP_PATTERN_MIN_RUN       = 3;   // consecutive days for a one-watch run
export const RECAP_PATTERN_MIN_PAIR      = 3;   // repeats for a follow-up pair

export function promoSlotEpoch(slot, recap) {
  if (slot && slot.variant === 'recap') {
    // The period AND updated_at, not just the period. The period is what
    // re-arms the card on the 1st with nobody touching the row. updated_at is
    // what makes the admin's "Reset impressions" work here too — with the
    // period alone, bumping updated_at changed nothing, so a device that had
    // already recorded impressions kept the card retired for the rest of the
    // month and the button silently did half its job.
    return ((recap && recap.period) || '') + '|' + ((slot.updated_at) || '');
  }
  return (slot && slot.updated_at) || null;
}

export function monthRecap({ now, logs, watches, likes, readings }) {
  const d = new Date(now);
  if (!(d.getDate() >= 1 && d.getDate() <= RECAP_WINDOW_DAYS)) return null;

  // The month that just ENDED, and the start of the window we are in. Both
  // read in local time: "the first week of the month" is a wall-clock idea, and
  // windowStart is compared against promo_events timestamps to scope the cap.
  let year = d.getFullYear(), month = d.getMonth() - 1;
  if (month < 0) { month = 11; year--; }
  const period = `${year}-${String(month + 1).padStart(2, '0')}`;
  const windowStart = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  // The month before THAT — the comparison the "vs. last month" slide makes.
  let pYear = year, pMonth = month - 1;
  if (pMonth < 0) { pMonth = 11; pYear--; }
  const prevPeriod = `${pYear}-${String(pMonth + 1).padStart(2, '0')}`;

  // Same three rules as renderMonthlyReview(): a measurement share is not a
  // wear, a log for a watch no longer in the collection does not count, and a
  // watch worn twice in one day counts once.
  const byId = {};
  for (const w of (watches || [])) if (w && w.id) byId[w.id] = w;
  const monthLogs = (p) => {
    const out = [];
    for (const l of (logs || [])) {
      if (!isWearEntry(l)) continue;
      if (!l.date || String(l.date).slice(0, 7) !== p) continue;
      if (!byId[l.watchId]) continue;
      out.push(l);
    }
    return out;
  };
  // Wear totals dedupe on watch+date; the caller decides what else it needs.
  const tally = (rows) => {
    const perWatch = {}, days = new Set(), seen = new Set();
    for (const l of rows) {
      days.add(l.date);
      const k = l.watchId + '|' + l.date;
      if (seen.has(k)) continue;
      seen.add(k);
      perWatch[l.watchId] = (perWatch[l.watchId] || 0) + 1;
    }
    return { perWatch, days, totalWears: seen.size, uniqueCount: Object.keys(perWatch).length };
  };

  // ── on the timegrapher ──
  // `readings` is the member's KEPT readings ({ watchId, rate, at }), fetched
  // by the caller for the same reason as `likes`. The month is re-checked here
  // in local time, so the caller's query only has to be roughly right. Each
  // watch speaks through its LATEST believable reading — the closest thing to
  // "how it runs now" — and a rate past RECAP_MAX_SANE_RATE is counted as a
  // reading but never quoted. `worst` needs a second watch: with one, it would
  // only repeat `best`.
  let measure = null;
  const mRows = [];
  for (const r of (readings || [])) {
    if (!r || !byId[r.watchId] || r.rate === null || r.rate === undefined) continue;
    const rate = Number(r.rate), t = new Date(r.at);
    if (!Number.isFinite(rate) || isNaN(t.getTime())) continue;
    if (t.getFullYear() !== year || t.getMonth() !== month) continue;
    mRows.push({ watchId: r.watchId, rate, at: t.getTime() });
  }
  if (mRows.length) {
    const latest = {}, measured = new Set();
    for (const r of mRows) {
      measured.add(r.watchId);
      if (Math.abs(r.rate) > RECAP_MAX_SANE_RATE) continue;
      if (!latest[r.watchId] || r.at > latest[r.watchId].at) latest[r.watchId] = r;
    }
    const ranked = Object.keys(latest).sort((a, b) =>
      Math.abs(latest[a].rate) - Math.abs(latest[b].rate) || (a < b ? -1 : 1));
    const pick = (id) => ({ watchId: id, rate: latest[id].rate });
    measure = {
      count: mRows.length, watchCount: measured.size,
      best: ranked.length ? pick(ranked[0]) : null,
      worst: ranked.length >= 2 ? pick(ranked[ranked.length - 1]) : null,
    };
  }

  // Two ways to earn a card: a month of wears, or a month at the timegrapher.
  // A measuring month with too thin a wear log still gets one — shorter, with
  // the wear slides left out (wearOk false) rather than filled with scraps.
  const mLogs = monthLogs(period);
  const { perWatch, days, totalWears, uniqueCount } = tally(mLogs);
  const wearOk = totalWears >= RECAP_MIN_WEARS && uniqueCount >= RECAP_MIN_WATCHES;
  if (!wearOk) {
    if (!measure || measure.count < RECAP_MIN_READINGS) return null;
    return {
      period, year, month, windowStart, wearOk: false,
      totalWears, wearDays: days.size, uniqueCount, top: [],
      topUC: null, topUCWears: 0, topDow: null, topDowWears: 0,
      prev: null, streak: null, arrivals: [], topPost: null, pattern: null, measure,
    };
  }

  // Count desc, then watchId asc. The Stats card's tie-break is Object.keys()
  // insertion order — i.e. arbitrary; a pure function under test needs one that
  // isn't.
  const top = Object.keys(perWatch)
    .sort((a, b) => perWatch[b] - perWatch[a] || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, 3)
    .map((watchId) => ({ watchId, count: perWatch[watchId] }));

  // Use case and day-of-week read RAW rows, NOT the deduped set — matching
  // renderMonthlyReview()'s own asymmetry on purpose. The recap and the Stats
  // card sit one tap apart and get compared; agreeing with the shipped card
  // matters more than internal tidiness.
  const ucm = {};
  for (const l of mLogs) if (l.useCase) ucm[l.useCase] = (ucm[l.useCase] || 0) + 1;
  const topUC = Object.keys(ucm).sort((a, b) => ucm[b] - ucm[a] || (a < b ? -1 : 1))[0] || null;

  const dowm = {};
  for (const l of mLogs) {
    const dow = new Date(l.date + 'T12:00:00').getDay();
    dowm[dow] = (dowm[dow] || 0) + 1;
  }
  const topDowKey = Object.keys(dowm).sort((a, b) => dowm[b] - dowm[a] || a - b)[0];
  const topDow = topDowKey === undefined ? null : Number(topDowKey);

  // ── vs. last month ──
  // Null when the previous month has nothing at all: "up 37 wears on a month
  // you weren't here for" is not a comparison, it's a first month.
  const pLogs = monthLogs(prevPeriod);
  const prev = pLogs.length ? (() => {
    const t = tally(pLogs);
    return { period: prevPeriod, totalWears: t.totalWears, uniqueCount: t.uniqueCount };
  })() : null;

  // ── longest streak ──
  // The longest run of consecutive calendar days with any wear, WITHIN the
  // month — a run that spans the month boundary is still cut at it, because
  // this slide is about that month. Under RECAP_MIN_STREAK it reads as a
  // rebuke rather than an achievement, so it is dropped instead.
  const sortedDays = [...days].sort();
  let best = 0, run = 0, bestEnd = null;
  for (let i = 0; i < sortedDays.length; i++) {
    run = (i > 0 && addDaysStr(sortedDays[i - 1], 1) === sortedDays[i]) ? run + 1 : 1;
    if (run > best) { best = run; bestEnd = sortedDays[i]; }
  }
  const streak = best >= RECAP_MIN_STREAK
    ? { days: best, start: addDaysStr(bestEnd, -(best - 1)), end: bestEnd } : null;

  // ── new arrivals ──
  // createdAt is when the watch was added to WRotate, which is the "joined the
  // rotation" moment; purchaseDate is often blank or historical. It is a UTC
  // timestamp, so a watch added late on the last night of the month can land in
  // the next one — acceptable for a celebration slide, and never wrong enough
  // to be worth a timezone round-trip.
  const arrivals = (watches || [])
    .filter((w) => w && w.id && w.createdAt && String(w.createdAt).slice(0, 7) === period)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
    .slice(0, 3)
    .map((w) => w.id);

  // ── top post ──
  // `likes` is a { [logId]: count } map the caller fetches (promoCtx() and the
  // renderer are both synchronous, so it cannot be fetched here). Absent map =
  // no slide, which is also what happens out of window: the fetch never runs.
  // Zero likes is not a highlight, so the slide needs at least one.
  let topPost = null;
  if (likes) {
    for (const l of mLogs) {
      const n = likes[l.id] || 0;
      if (n < 1) continue;
      // Most likes, then the most recent, then the id — deterministic.
      if (!topPost || n > topPost.likes ||
          (n === topPost.likes && (l.date > topPost.date ||
            (l.date === topPost.date && String(l.id) < String(topPost.logId))))) {
        topPost = { logId: l.id, watchId: l.watchId, likes: n, date: l.date, photoUrl: l.photoUrl || null };
      }
    }
  }

  // ── this month's pattern ──
  // One insight, picked down a fixed ladder — day signature, then comeback,
  // then back-to-back run, then follow-up pair — each rung gated so the claim
  // is never vacuous. null when nothing qualifies: an absent slide beats a
  // weak one. All rungs read the DEDUPED wear days (a watch worn twice in one
  // day is one day of that watch), and iteration is over sorted ids so ties
  // resolve the same way everywhere.
  const wearDates = {};
  for (const l of mLogs) (wearDates[l.watchId] = wearDates[l.watchId] || new Set()).add(l.date);
  const patternIds = Object.keys(wearDates).sort();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  let pattern = null;

  // Day signature: worn on RECAP_PATTERN_MIN_DOW+ of the month's calendar
  // <weekday>s, and disproportionately — the weekday share must be at least
  // DOUBLE the watch's share of the whole month, or a watch worn most days
  // would "own" every weekday, which is no insight at all. Integer-form
  // comparison (hit·daysInMonth ≥ 2·of·wearDays) so no float wobble.
  const dowTotals = [0, 0, 0, 0, 0, 0, 0];
  for (let dd = 1; dd <= daysInMonth; dd++) dowTotals[new Date(year, month, dd).getDay()]++;
  for (const id of patternIds) {
    const perDow = [0, 0, 0, 0, 0, 0, 0];
    for (const dt of wearDates[id]) perDow[new Date(dt + 'T12:00:00').getDay()]++;
    for (let dow = 0; dow < 7; dow++) {
      const hit = perDow[dow], of = dowTotals[dow];
      if (hit < RECAP_PATTERN_MIN_DOW) continue;
      if (hit * daysInMonth < 2 * of * wearDates[id].size) continue;
      if (!pattern || hit > pattern.hit) pattern = { kind: 'dow', watchId: id, dow, hit, of };
    }
  }

  // Comeback: this month's first wear of a watch last worn 60+ days before
  // it. The previous wear is looked up across ALL logs, not just this month's
  // slice — that gap is the whole point of the slide.
  if (!pattern) {
    for (const id of patternIds) {
      const first = [...wearDates[id]].sort()[0];
      let prevWear = null;
      for (const l of (logs || [])) {
        if (!isWearEntry(l) || l.watchId !== id || !l.date) continue;
        if (l.date < first && (!prevWear || l.date > prevWear)) prevWear = l.date;
      }
      if (!prevWear) continue;
      const gap = Math.round((new Date(first + 'T12:00:00') - new Date(prevWear + 'T12:00:00')) / 86400000);
      if (gap < RECAP_PATTERN_COMEBACK_DAYS) continue;
      if (!pattern || gap > pattern.gapDays) pattern = { kind: 'comeback', watchId: id, gapDays: gap };
    }
  }

  // Back-to-back run: the longest stretch of consecutive calendar days on ONE
  // watch. Strict > keeps the earliest run of a length, and the sorted id
  // walk keeps ties deterministic.
  if (!pattern) {
    for (const id of patternIds) {
      let run2 = 0, prevDt = null;
      for (const dt of [...wearDates[id]].sort()) {
        run2 = (prevDt && addDaysStr(prevDt, 1) === dt) ? run2 + 1 : 1;
        prevDt = dt;
        if (run2 >= RECAP_PATTERN_MIN_RUN && (!pattern || run2 > pattern.days)) {
          pattern = { kind: 'run', watchId: id, days: run2, start: addDaysStr(dt, -(run2 - 1)), end: dt };
        }
      }
    }
  }

  // Follow-up pair: "after X you wear Y" over consecutive single-watch wear
  // days. A day wearing two watches breaks the chain rather than guessing,
  // and "most" is enforced — a tied follow-up to the same watch kills the
  // claim instead of arbitrarily picking one.
  if (!pattern) {
    const byDate = {};
    for (const l of mLogs) (byDate[l.date] = byDate[l.date] || new Set()).add(l.watchId);
    const seq = [...days].sort().map((dt) => byDate[dt].size === 1 ? [...byDate[dt]][0] : null);
    const pairs = {};
    for (let i = 1; i < seq.length; i++) {
      if (seq[i] && seq[i - 1] && seq[i] !== seq[i - 1]) {
        const k = seq[i - 1] + '|' + seq[i];
        pairs[k] = (pairs[k] || 0) + 1;
      }
    }
    const ranked = Object.keys(pairs).sort((a, b) => pairs[b] - pairs[a] || (a < b ? -1 : 1));
    const bestPair = ranked[0];
    if (bestPair && pairs[bestPair] >= RECAP_PATTERN_MIN_PAIR) {
      const fromId = bestPair.split('|')[0];
      const rival = ranked.find((k) => k !== bestPair && k.split('|')[0] === fromId && pairs[k] === pairs[bestPair]);
      if (!rival) pattern = { kind: 'pair', fromId, toId: bestPair.split('|')[1], count: pairs[bestPair] };
    }
  }

  return {
    period, year, month, windowStart, wearOk: true,
    totalWears, wearDays: days.size, uniqueCount, top,
    topUC, topUCWears: topUC ? ucm[topUC] : 0,
    topDow, topDowWears: topDow === null ? 0 : dowm[topDow],
    prev, streak, arrivals, topPost, pattern, measure,
  };
}

export function eligiblePromoSlots({ slots, config, ctx, events, now, modalShown, localCounts, owned }) {
  const cfg = config || {};
  if (!cfg.enabled) return [];

  // `owned` is the caller's session budget set (injectPromoCards'
  // _promoBudgetUsed): slots that already paid for their placement and are
  // being RECLAIMED after a DOM wipe, not placed anew. An owned slot skips the
  // two FREQUENCY gates — the impression cap and suppress_after_modal — and
  // nothing else. Without the cap skip, the mount that logs the cap-hitting
  // impression is wiped by the next feed re-render and refused back, so the
  // last allowed showing of every card was a sub-second flash (prod,
  // 2026-11-01). The modal skip mirrors notePromoModalShown(), which
  // deliberately leaves an impressed card in place — a re-render must not
  // undo that. Existence gates (status, window, audience, the recap itself)
  // still apply: ownership never outlives the slot.
  const ownedIds = owned instanceof Set ? owned : new Set(owned || []);

  // Two counts, one pass. `seen` is the all-time count every normal slot is
  // capped against; `seenWindow` counts only impressions inside the CURRENT
  // recap window, which is what re-arms a recap card each month (mirrors the
  // app — see index.html for the full rationale).
  const recap = (ctx && ctx.recap) || null;
  const seen = {}, seenWindow = {};
  for (const e of (events || [])) {
    if (e.event !== 'impression') continue;
    seen[e.slot_id] = (seen[e.slot_id] || 0) + 1;
    const at = Date.parse(e.created_at || '');
    if (!recap || isNaN(at) || at >= recap.windowStart) {
      seenWindow[e.slot_id] = (seenWindow[e.slot_id] || 0) + 1;
    }
  }
  const local = localCounts || {};

  return (slots || []).filter((s) => {
    if (!s) return false;
    // A recap slot's content IS the viewer's month, so it exists only while
    // there is one. Both the window and the volume thresholds live in
    // monthRecap(); this stays one line, and this function stays pure.
    const isRecap = s.variant === 'recap';
    if (isRecap && !recap) return false;
    // The year recap card's button opens the member's own year, so the card
    // exists only once that year has loaded (promoCtx().hasYearRecap).
    if (s.cta_action === 'open_year_recap' && !(ctx && ctx.hasYearRecap)) return false;
    // suppress_after_modal stands every card down once a modal has taken the
    // screen this session. The recap is exempt (mirrors the app — see
    // index.html for the full rationale): the fun-fact modal is daily and the
    // recap comes round twelve times a year.
    // The year recap card is exempt too (three weeks, once a year).
    const isYearRecap = s.cta_action === 'open_year_recap';
    if (cfg.suppress_after_modal && modalShown && !isRecap && !isYearRecap && !ownedIds.has(s.id)) return false;
    // Never trust RLS to have filtered status. The admin's own account matches
    // BOTH the user policy and the is_admin "for all" policy, and policies OR
    // together — so select('*') hands the owner drafts and archives too. Without
    // this the owner publishes every draft to their own feed and archiving never
    // takes a card down. Anything that is not exactly 'active' is out.
    if (s.status !== 'active') return false;
    if (s.starts_at && Date.parse(s.starts_at) > now) return false;
    if (s.ends_at   && Date.parse(s.ends_at)  <= now) return false;
    if (!promoAudienceMatches(s.audience, ctx)) return false;
    const cap = s.max_impressions != null ? s.max_impressions : cfg.default_max_impressions;
    // Local entries carry the epoch they were recorded under ({ n, e }); only
    // honour one that matches this slot's CURRENT updated_at (mirrors the app
    // — see index.html for the full rationale).
    const entry = local[s.id];
    const localEpoch = (entry && typeof entry === 'object') ? (entry.e ?? null) : null;
    const localN     = (entry && typeof entry === 'object') ? (entry.n || 0)
                      : (typeof entry === 'number' ? entry : 0);
    const slotEpoch = promoSlotEpoch(s, recap);
    const effectiveLocal = (localEpoch === slotEpoch) ? localN : 0;
    // The GREATER of the server-derived and local counts: a promo_events
    // insert that failed (and was discarded before this guardrail existed)
    // must not let the cap silently reset every new session — the local
    // mirror stays bounded even when every write this session failed.
    const count = Math.max((isRecap ? seenWindow : seen)[s.id] || 0, effectiveLocal);
    return ownedIds.has(s.id) || count < cap;
  }).sort((a, b) =>
    (b.priority || 0) - (a.priority || 0) ||
    String(b.created_at || '').localeCompare(String(a.created_at || ''))
  );
}

// Slot + position pairs, in placement order. Positions are absolute over the
// whole feed, so an appended page continues the sequence rather than
// restarting it. placedCount is how many cards this session has already
// shown (excluding any slot already covered by rememberedPositions — see
// below). `slots` is the eligible list in priority order (eligiblePromoSlots'
// sort), with any RECLAIMING slot (one this session already placed) pulled to
// the front by the caller so it comes back before a fresh slot spends budget.
//
// `rememberedPositions` is a plain `{ [slotId]: pos }` map the caller keeps
// for the session: the position a slot was assigned the FIRST time it was
// placed. A slot present in it is reclaiming, not freshly placing — its `pos`
// comes straight from the map instead of being recomputed from `first_position
// + repeat_every * i`, which depends on how many OTHER slots happen to be
// placed alongside it this call. Recomputing from `i` is exactly the bug this
// guards against: a lower-priority slot going ineligible shifts `i` for every
// slot placed after it, so a survivor reusing the formula drifts to a new
// position even though nothing about the survivor itself changed. Purity is
// preserved — this reads the map, it never writes it; the caller owns
// remembering a slot's position the first time it appears here.
export function promoSlotPositions({ slots, postCount, config, placedCount, rememberedPositions }) {
  const cfg = config || {};
  const max = cfg.max_per_session || 0;
  const already = placedCount || 0;
  const list = slots || [];
  const remembered = rememberedPositions || {};
  if (max <= 0 || already >= max) return [];

  // Empty feed: below the empty state. Only the highest-priority slot in
  // line gets it — matches the old config-only behavior, which never emitted
  // more than one position for an empty feed regardless of max_per_session.
  if (!postCount) {
    const s0 = list[0];
    return s0 ? [{ id: s0.id, pos: 0 }] : [];
  }

  const step = cfg.repeat_every || 0;
  const taken = new Set();
  const out = [];

  // A feed shorter than the requested base position puts the card at the
  // top rather than trailing off the end — that short feed is exactly where
  // it earns most. Computed once, before the loop, so it doesn't get
  // re-armed by a later append (an appended page continues the sequence
  // rather than restarting it).
  const base = cfg.first_position || 0;
  const first = base > postCount ? 0 : base;

  // `freshIndex` counts formula-grid slots consumed from the START of the
  // session, not from this call, so positions consumed on an earlier page are
  // skipped instead of re-emitted. EVERY placed slot advances it, reclaims
  // included: a reclaiming slot still occupies the grid position it took
  // originally, so a FRESH slot placed later in the same pass must compute
  // the index it would have had were the reclaimer still in the picture.
  // See the note at the `freshIndex++` below — skipping the advance for a
  // reclaim is exactly the bug that collapsed repeat_every spacing.
  let freshIndex = already;
  const limit = max - already;

  for (let n = 0; n < limit; n++) {
    const slot = list[n];
    if (!slot) break;

    const reclaim = Object.prototype.hasOwnProperty.call(remembered, slot.id);
    const explicit = slot.first_position != null;
    let want = reclaim ? remembered[slot.id]
             : explicit ? slot.first_position
             : first + step * freshIndex;

    // Each explicit per-slot override (and a reclaim, which is just as much
    // its own independent placement decision) clamps to the top on overflow
    // like the base case above — that's what handles the feed having shrunk
    // since a reclaimed position was first recorded. A config-driven repeat
    // that runs off the end just stops instead of piling more cards at the top.
    if (want > postCount) {
      if (explicit || reclaim) want = 0;
      else break;
    }

    // Slots arrive in priority order, so a lower-priority slot colliding
    // with an already-placed higher-priority one yields to the next free spot.
    let pos = want;
    while (taken.has(pos) && pos < postCount) pos++;
    taken.add(pos);
    out.push({ id: slot.id, pos });

    // Every PLACED slot occupies a formula slot, reclaim or not — a
    // reclaiming slot's own placement consumed one back when it first
    // formula-placed, and freshIndex must stay in lockstep with that so a
    // FRESH slot processed later in this same call computes the index it
    // would have gotten had the reclaimer never dropped out of the picture.
    // Skipping the advance for a reclaim (an earlier version of this fix)
    // left a fresh slot in the same pass recomputing the reclaimer's own
    // index, guaranteeing a collision that the taken-set resolves with a
    // bare `+1` — destroying repeat_every's spacing instead of preserving it.
    freshIndex++;
    if (!reclaim && !explicit && step <= 0) break;     // no repeat: exactly one FRESH card
  }
  return out;
}

// ══════════════════════════════════════════
//  WATCH MODELS — canonical model keys (mirrors SQL normalize_model_key —
//  keep the two byte-identical; the SQL copy lives in sql/2026-08-23-watch-models.sql)
// ══════════════════════════════════════════

// Filler tokens dropped from names: marketing prefixes that fragment families.
// Conservative on purpose — sibling lines (Date, II, Pro) must survive. The
// alias table, not this list, handles model-specific folding.
export const MODEL_FILLER_TOKENS = ['oyster perpetual', 'cosmograph', 'co axial', 'master chronometer', 'automatic'];

function cleanModelToken(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function normalizeModelKey(brand, name) {
  const b = cleanModelToken(brand);
  let n = cleanModelToken(name);
  if (!b || !n) return '';
  if (n === b || n.startsWith(b + ' ')) n = n.slice(b.length).trim(); // brand typed into name
  n = (' ' + n + ' ').replace(/ auto /g, ' automatic ');
  for (const f of MODEL_FILLER_TOKENS) n = n.split(' ' + f + ' ').join(' ');
  n = n.replace(/\s+/g, ' ').trim();
  return n ? b + ' ' + n : b;
}

export function modelSlug(brand, name) {
  return normalizeModelKey(brand, name).replace(/ /g, '-');
}

// First sentence of a fun fact for the public model page — full facts are an in-app perk.
export function factTeaser(fact, max = 140) {
  const t = String(fact || '').trim();
  if (!t) return '';
  const m = t.match(/^[\s\S]*?[.!?](?=\s|$)/);
  let s = (m ? m[0] : t).trim();
  const truncated = s.length < t.length;
  if (s.length > max) return s.slice(0, max - 2).trimEnd() + ' …';
  return truncated ? s + ' …' : s;
}

// ══════════════════════════════════════════
//  A/B EXPERIMENTS (mirrored verbatim in index.html)
// ══════════════════════════════════════════
// state: {key: 'control'|'treatment'} from get_experiments(); overrides: admin
// Dev-tab forced variants. Anything unknown is false so a deleted row never throws.
export function resolveExperiment(state, overrides, key) {
  const forced = overrides && overrides[key];
  if (forced === 'treatment') return true;
  if (forced === 'control') return false;
  return !!state && state[key] === 'treatment';
}

// ── Knob trials (self-healing accuracy loop; mirrored verbatim in index.html) ──
// An experiment keyed `tgknob_<knob>_<value>` runs its treatment arm with tg_<knob>
// at <value> (integer, or a decimal with 'p' for '.': tgknob_sigma_0p0005). The
// Sunday job creates, judges and closes these rows; the client only reads them.
export function parseTgTrialKey(key) {
  const m = /^tgknob_([a-z]+)_(\d+(?:p\d+)?)$/.exec(key || '');
  if (!m) return null;
  return { knob: 'tg_' + m[1], value: Number(m[2].replace('p', '.')) };
}
// Every knob value the caller is in the treatment arm for: {tg_stabwin: 8, ...}
export function tgTrialKnobs(state, overrides) {
  const out = {};
  for (const key of Object.keys(state || {})) {
    const p = parseTgTrialKey(key);
    if (p && resolveExperiment(state, overrides, key)) out[p.knob] = p.value;
  }
  return out;
}
// Precedence for one knob read. personalRaw = the localStorage string (null when
// unset), trial = the treatment value or null, dflt = the code default.
//   default:    personal > trial > default   (a personal override is deliberate)
//   trialFirst: trial > personal > default   (preset knobs: the preset migration wrote
//               every user's LS, so "personal wins" would exempt the whole fleet)
//   allowZero:  0 is a legal personal value (tg_guardmode 0 = 2.4 median fallback)
export function resolveTgKnob(personalRaw, trial, dflt, opts) {
  const o = opts || {};
  const hasTrial = trial !== null && trial !== undefined && Number.isFinite(trial);
  const v = (personalRaw === null || personalRaw === undefined || personalRaw === '') ? NaN : Number(personalRaw);
  const personal = Number.isFinite(v) && (o.allowZero ? v >= 0 : v > 0) ? v : null;
  if (o.trialFirst && hasTrial) return trial;
  if (personal !== null) return personal;
  if (hasTrial) return trial;
  return dflt;
}
// ── Drift gate (tg_driftband, 2026-10-04) ──
// Mirrors the weekly review's drift2h: range of the tg estimate over the second
// half of the run (max − min, ≥4 samples; Python: tgs[len(tgs)//2:]). A good
// lock sits still (2nd-half range p50 0.7 s/d); a bad one wanders (p50 6.7).
// Gate table 2026-10-04: holding convergence at >6 s/d would have stopped 16%
// of bad locks at 3% good cost — 6.3×, the best row in the table. Runs in JS at
// the tg core's convergence acceptance (JS owns the stop), so no new binary.
export function tgSecondHalfDrift(vals) {
  if (!Array.isArray(vals) || vals.length < 4) return null;
  const half = vals.slice(Math.floor(vals.length / 2));
  return Math.max(...half) - Math.min(...half);
}
// band 999 = off (the optional-gate convention); fails open on short series.
export function tgDriftGateBlocks(vals, band) {
  if (!(band > 0) || band >= 999) return false;
  const d = tgSecondHalfDrift(vals);
  return d !== null && d > band;
}
// ── Estimate-agreement gate (tg_regband, 2026-11-29) ──
// The engine computes the rate two ways and logs both every ~2 s:
// "[TGALGO @ 12s] useTg=true reg=+3.1 tg=+4.0 …". Weekly review gate table,
// whole tg era: "|tg − reg| > 10 s/d at the end" fired on 33% of bad locks vs
// 9% of good ones (3.7×) — the best row in the table, and it had no knob. Like
// the drift gate it runs in JS at convergence acceptance, so no new binary.
// Returns |tg − reg| from one log line, or null when it is not a TGALGO line
// or either estimate is nil.
export function tgRegDeltaFromLog(msg) {
  const m = /\[TGALGO @ \d+s\][^\n]*?\breg=([+\-\d.]+)\s+tg=([+\-\d.]+)/.exec(typeof msg === 'string' ? msg : '');
  if (!m) return null;
  const reg = Number(m[1]), tg = Number(m[2]);
  return Number.isFinite(reg) && Number.isFinite(tg) ? Math.abs(tg - reg) : null;
}
// band 999 = off; fails open when no delta has been seen yet.
export function tgRegGateBlocks(delta, band) {
  if (!(band > 0) || band >= 999) return false;
  return typeof delta === 'number' && Number.isFinite(delta) && delta > band;
}

// JS mirror of the SQL verdict ladder in evaluate_experiment(), so the admin tab can
// re-derive a verdict from a snapshot. Order matters: too_early → guardrail → win → lose.
// Note: A win occurs when (1) lift_pct >= gate AND significant, OR (2) control mean = 0
// AND treatment mean > 0 AND significant (zero-control clause from SQL).
export function experimentVerdict(ev, gates) {
  if (!ev) return 'too_early';
  const users = Math.min(ev.control?.users ?? 0, ev.treatment?.users ?? 0);
  if (users < gates.min_users_per_arm || (ev.days_running ?? 0) < gates.min_days) return 'too_early';
  const g = ev.guardrail || {};
  const p = ev.p_raw ?? ev.p_value;
  const gp = g.p_raw ?? g.p_value;
  if ((g.drop_pct ?? 0) > gates.max_guardrail_drop_pct && gp != null && gp < 0.05) return 'guardrail_breach';
  const sig = p != null && p < 0.05;
  const liftOk = (ev.lift_pct != null && ev.lift_pct >= gates.min_lift_pct) || ((ev.control?.mean ?? 0) === 0 && (ev.treatment?.mean ?? 0) > 0);
  if (liftOk && sig) return 'winning';
  if (ev.lift_pct != null && ev.lift_pct < 0 && sig) return 'losing';
  return 'inconclusive';
}

export function experimentSortRank(status) {
  return { running: 0, won: 1, killed: 2, archived: 3 }[status] ?? 4;
}

// Admin → Experiments: what an experiment actually TESTS. The card answers "how is
// it doing" — status, arms, lift, verdict — but never what the treatment changes or
// who decides it, and the hypothesis column was never rendered anywhere. With eight
// rows and three owners you forget what you set running. Pure text, the caller
// escapes it: three sections in plain language, no dates (those are locale work the
// renderer already does).
export const EXP_OWNER_AUDIENCE = {
  sql: 'Each user lands in a group at login and stays there (hash of user id + key).',
  server: 'The group is picked server-side at the moment the message goes out, so only users who were really eligible get counted.',
  weekly_review: 'A measurement setting: the treatment arm runs the client with one knob changed.',
};
export const EXP_STATUS_AUDIENCE = {
  draft: 'Not started — nobody is assigned yet.',
  won: 'Rolled out: everyone gets the treatment now.',
  killed: 'Killed: everyone is back on control.',
  archived: 'Archived: hidden from the active list. A won experiment keeps serving its winner; Kill is the brake.',
};
export function experimentInfoSections(x, metricLabels) {
  const lbl = k => (metricLabels && metricLabels[k]) || k || '—';
  const pct = x.rollout_pct == null ? NaN : Number(x.rollout_pct);   // a missing % is not 0%
  const split = Number.isFinite(pct) ? `${pct}% treatment / ${100 - pct}% control.` : '';
  const state = EXP_STATUS_AUDIENCE[x.status] || split;
  const audience = [state, EXP_OWNER_AUDIENCE[x.owner] || EXP_OWNER_AUDIENCE.sql].filter(Boolean).join(' ');
  // Knob trials are judged by the Sunday accuracy loop, not the nightly SQL judge,
  // and on a different metric with a different ladder (scripts/accuracy_loop.py) —
  // quoting the row's own gates for them would be wrong.
  const judged = x.owner === 'weekly_review'
    ? 'The Sunday accuracy loop compares wrong readings out of converged sessions between the two arms. It keeps the setting at p < 0.05, reverts it at p < 0.20, and says nothing until each arm has 60 converged sessions and 15 users. Three weeks without an answer and it gives up.'
    : `The nightly judge (06:00 UTC) rolls this out when “${lbl(x.metric_key)}” is at least ${x.min_lift_pct}% higher in treatment with p < 0.05, once each arm has ${x.min_users_per_arm} users and it has run ${x.min_days} days. It kills the experiment if “${lbl(x.guardrail_metric_key)}” drops more than ${x.max_guardrail_drop_pct}% at the same time.`;
  return [
    { h: 'What we’re testing', body: String(x.hypothesis || '').trim() || 'No hypothesis was recorded for this experiment.' },
    { h: 'Who’s in it', body: audience },
    { h: 'How it gets judged', body: judged },
  ];
}

export function fmtExperimentMetric(ev, arm) {
  const a = ev && ev[arm];
  if (!a) return '—';
  // Knob trials (scripts/accuracy_loop.py) store wrong-of-converged counts, not a mean.
  if (a.wrong_conv != null) return a.conv ? `${a.wrong_conv}/${a.conv} wrong (${(100 * a.wrong_conv / a.conv).toFixed(1)}%)` : '—';
  if (ev.metric_kind === 'rate') return `${a.converted}/${a.users} (${(Number(a.mean) * 100).toFixed(1)}%)`;
  return `${Number(a.mean).toFixed(2)} (n=${a.users})`;
}

// ── A/B enhance_nudge ────────────────────────────────────────────────────────
// Gate for the "this watch is missing its details" inline card. Pure so the
// caller supplies the seen-map, the last-nudged day and today's date.
// Mirrored VERBATIM in index.html.
export function shouldNudgeEnhance(watch, { seen, lastNudgeDay, today } = {}) {
  if (!watch || watch.caseDiameter || watch.caliber || watch.background) return false;
  if (seen && seen[watch.id]) return false;
  return lastNudgeDay !== today;
}

// ══════════════════════════════════════════
//  MODEL PAGE — community numbers (model_stats RPC) rendering helpers
// ══════════════════════════════════════════

// Rate phrasing shared by the accuracy tile and the "yours vs community" line.
export function fmtRate(r) {
  const x = Number(r);
  if (!Number.isFinite(x)) return '—';
  // Sign derived AFTER rounding (audit F7): -0.04 used to render as "-0.0 s/d"
  const mag = Math.abs(x).toFixed(1);
  return `${mag === '0.0' ? '' : x > 0 ? '+' : '-'}${mag} s/d`;
}

// Which fun fact leads the teaser band today — rotates daily, stable within a day.
export function featuredFactIndex(count, now = new Date()) {
  const n = Number(count) || 0;
  if (n <= 0) return -1;
  const start = new Date(now.getFullYear(), 0, 0);
  const day = Math.floor((now - start) / 86400000);
  return day % n;
}

// The model page's members' strip: one dot per member (their typical rate),
// the viewer's own last reading, the median. Domain grows from ±5 to cover the
// values, capped at ±30 s/d (outliers pin to the edge, flagged `clamped`);
// ticks every 5 s/d for a span up to 25, else every 10. Dots that would
// overlap (< 3% apart) stack into up to four rows.
export function rateStrip(members, you, med) {
  const vals = (members || []).map(Number).filter(Number.isFinite);
  const y = (you == null || you === '') ? NaN : Number(you);
  const all = Number.isFinite(y) ? vals.concat(y) : vals;
  if (!all.length) return null;
  const lo0 = Math.max(-30, Math.min(-5, ...all)), hi0 = Math.min(30, Math.max(5, ...all));
  const step = hi0 - lo0 <= 25 ? 5 : 10;
  const lo = Math.floor(lo0 / step) * step, hi = Math.ceil(hi0 / step) * step;
  const pct = v => Math.round(((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * 1000) / 10;
  const ticks = [];
  for (let t = lo; t <= hi; t += step) ticks.push({ v: t, pct: pct(t) });
  const rows = [];
  const dots = vals.slice().sort((a, b) => a - b).map(v => {
    const p = pct(v);
    let r = 0;
    while (r < 3 && rows[r] != null && p - rows[r] < 3) r++;
    rows[r] = p;
    return { v, pct: p, row: r, clamped: v < lo || v > hi };
  });
  const m = (med == null || med === '') ? NaN : Number(med);
  return { lo, hi, step, ticks, dots, you: Number.isFinite(y) ? pct(y) : null, med: Number.isFinite(m) ? pct(m) : null };
}

// "Measured 3 days ago" on the model page's your-watch card.
// "Apple" + "Apple Watch" reads "Apple Apple Watch": a model whose name already
// opens with its brand is shown by the name alone.
export function modelFullName(brand, name) {
  const b = String(brand || '').trim(), n = String(name || '').trim();
  if (!b) return n;
  const lb = b.toLowerCase(), ln = n.toLowerCase();
  if (ln === lb || ln.startsWith(lb + ' ')) return n;
  return n ? `${b} ${n}` : b;
}

export function agoText(iso, now = new Date()) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  const d = Math.floor((now - t) / 86400000);
  if (d <= 0) return 'today';
  if (d === 1) return 'yesterday';
  if (d < 14) return `${d} days ago`;
  if (d < 60) return `${Math.round(d / 7)} weeks ago`;
  if (d < 730) return `${Math.round(d / 30)} months ago`;
  return `${Math.round(d / 365)} years ago`;
}

// VERBATIM mirror of wrotate_test.js — keep byte-identical (see mirror-drift.test.js).
// Which comments a card shows, and in what order. Expanded: every comment,
// chronological. Collapsed: the two most recent. A "top comment" is pinned
// first only when it has ≥2 likes AND the thread has ≥4 comments — pinning
// on a single like scrambled short threads (a liked reply jumped above the
// question it answered, reported 2026-09-05). Ties keep the earliest.
export function orderCommentsForDisplay(allComments, likeCounts, showAll) {
  const list = allComments || [];
  let topIdx = -1, topLikes = 0;
  list.forEach((c, i) => {
    const n = (likeCounts && likeCounts[c.id] && likeCounts[c.id].count) || 0;
    if (n > topLikes) { topLikes = n; topIdx = i; }
  });
  const pin = topIdx >= 0 && topLikes >= 2 && list.length >= 4;
  if (showAll) {
    if (!pin || topIdx === 0) return list.slice();
    return [list[topIdx], ...list.filter((_, i) => i !== topIdx)];
  }
  const newest = list[list.length - 1] || null;
  if (pin && newest && list[topIdx].id !== newest.id) return [list[topIdx], newest];
  return list.slice(-2);
}

// App Store rating movement for the admin Traffic tab. `rows` are
// appstore_ratings snapshots (any order, newest-first from PostgREST); the
// delta compares the latest snapshot with the OLDEST one inside the window,
// so a three-day-old history shows movement instead of waiting for day
// `days`. `span` is the real number of days the delta covers.
export function ratingsDelta(rows, days) {
  const list = (rows || []).filter(r => r && r.snapshot_date)
    .sort((a, b) => (a.snapshot_date < b.snapshot_date ? 1 : -1));
  if (list.length < 2) return null;
  const t0 = Date.parse(list[0].snapshot_date + 'T00:00:00Z');
  let base = null;
  for (const r of list.slice(1)) {
    if ((t0 - Date.parse(r.snapshot_date + 'T00:00:00Z')) / 86400000 <= days) base = r;
    else break;
  }
  if (!base) return null;
  return {
    us: list[0].us - base.us,
    total: list[0].total - base.total,
    span: Math.round((t0 - Date.parse(base.snapshot_date + 'T00:00:00Z')) / 86400000),
  };
}

// Private-message helpers (DMs, 2026-11-05). Pure: validation, inbox shaping,
// day grouping, error copy and the profile Message-button gate.
export function dmValidateBody(body, hasLog) {
  const b = typeof body === 'string' ? body.trim() : '';
  if (!b) return hasLog ? { ok: true, body: '' } : { ok: false, error: 'empty' };
  if (b.length > 2000) return { ok: false, error: 'too_long' };
  return { ok: true, body: b };
}

// dm_inbox() jsonb -> UI state. requests_in[].first may be null (the requester
// deleted their first message), so callers must treat `first` as optional.
export function dmInboxToState(raw) {
  const r = raw || {};
  const arr = (v) => (Array.isArray(v) ? v : []);
  const ts = (c) => Date.parse(c && c.last_message_at) || 0;
  return {
    unread: Number(r.unread) || 0,
    requestsIn: arr(r.requests_in).map((x) => ({ ...x, first: x.first || null })),
    requestsOut: arr(r.requests_out),
    conversations: arr(r.conversations).slice().sort((a, b) => ts(b) - ts(a)),
  };
}

// Messages (any order) -> ascending day separators + message items.
export function dmGroupMessages(messages, myId) {
  const list = (messages || []).filter((m) => m && Number.isFinite(Date.parse(m.created_at)))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const out = [];
  let day = '';
  for (const m of list) {
    const d = new Date(m.created_at);
    const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    if (key !== day) { day = key; out.push({ kind: 'day', date: key }); }
    out.push({ kind: 'msg', id: m.id, own: m.sender_id === myId, body: m.body || '', sharedLogId: m.shared_log_id || null, senderId: m.sender_id, createdAt: m.created_at });
  }
  return out;
}

// RPC error code -> plain-language text. dm_blocked is deliberately neutral.
export function dmErrorText(code) {
  switch (code) {
    case 'dm_not_allowed': return "They aren't accepting message requests.";
    case 'dm_rate_limited': return "You're sending too fast. Try again later.";
    case 'dm_pending': return 'Your request is waiting for a reply.';
    case 'dm_declined': return 'This request was declined.';
    case 'dm_bad_body': return 'Message is empty or too long.';
    case 'dm_self': return "You can't message yourself.";
    case 'dm_blocked': return "Couldn't send.";
    default: return "Couldn't send. Try again.";
  }
}

// Whether the profile Message button shows. Missing/unknown privacy = everyone.
export function dmCanMessage(targetProfile, iFollowThem, theyFollowMe) {
  const p = targetProfile && targetProfile.dm_privacy;
  if (p === 'nobody') return false;
  if (p === 'following') return !!theyFollowMe;
  return true;
}

// The "Posts by this member" view bypasses the feed_page() RPC and re-applies
// the feed's visibility ladder client-side. Pure: ctx carries what index.html
// reads from globals ({ myId, myClubIds, blockedUsers, following, friendships }).
// Mirror-drift guards this VERBATIM against index.html.
/**
 * The "Posts by ..." banner label. '@' belongs only to an actual username —
 * a member without one used to render as "@Display Name" with spaces (U8).
 * Returns raw text; the caller escapes.
 */
export function feedFilterLabel(username, displayName) {
  if (username) return '@' + username;
  if (displayName) return displayName;
  return 'this member';
}

export function modelFeedLabel(brand, name) {
  const s = [brand, name].filter(Boolean).join(' ').trim();
  return s || 'this watch';
}

// The feed scope chip's label. Filters (profile → Posts, model → photos) win
// over the selected scope; user filter wins by invariant (each view clears the
// other). Returns raw text; the caller escapes.
// Mirror-drift guards this VERBATIM against index.html.
export function scopeChipLabel(scope, userFilter, modelFilter) {
  if (userFilter) return feedFilterLabel(userFilter.uname, userFilter.dname) + '’s posts';
  if (modelFilter) return modelFeedLabel(modelFilter.brand, modelFilter.name) + ' posts';
  if (scope === 'following') return 'People I follow';
  if (scope === 'friends') return 'Close friends';
  if (scope === 'mine') return 'My posts';
  return 'All posts';
}

export function userFeedStrip(logs, ctx) {
  const myClubIds = ctx.myClubIds || [];
  return (logs || [])
    .filter(l => !ctx.blockedUsers.has(l.user_id))
    .filter(l => !l.club_id || myClubIds.includes(l.club_id))
    .filter(log => {
      if (log.user_id === ctx.myId) return true;
      if (log.club_id && myClubIds.includes(log.club_id)) return log.visibility !== 'private';
      if (log.visibility === 'private')   return false;
      if (log.visibility === 'public')    return true;
      if (log.visibility === 'followers') return ctx.following.has(log.user_id);
      if (log.visibility === 'friends')   return ctx.friendships.has(log.user_id);
      return ctx.following.has(log.user_id);
    });
}

// Full Audit badge (ref 62). Quartz-family movements (quartz, digital, solar,
// Spring Drive) have no escapement tick train, so the timegrapher can never
// measure them — they don't count toward "every watch measured". A blank or
// unrecognized movement type stays eligible: excluding it would award the
// badge to collections that were never typed in. The min-3 gate applies to
// the eligible set. Mirror-drift guards this VERBATIM against index.html.
export function fullAuditEarned(watches, measuredIds) {
  const unmeasurable = ['quartz', 'digital', 'solar', 'spring-drive'];
  const eligible = watches.filter(w => !unmeasurable.includes(w.movementType || ''));
  if (eligible.length < 3) return false;
  return eligible.every(w => measuredIds.has(w.id));
}

// ── Year on the Wrist (the yearly recap story) ──────────────────────────────
// Mirror-drift guards the eight functions VERBATIM against index.html;
// tests/year-recap.test.js pins the two constants in both files.
export const YEAR_RECAP_YEAR = 2026;
export const YEAR_RECAP_TAKEOVER_UNTIL = '2027-01-10';     // local date, inclusive

// The deck the story plays: the stored slides (earned ones only, already in
// order) between the cover and the three closing slides the page adds. The
// community numbers are worked out once, just before launch; until then the
// server sends an empty object and that slide is left out rather than shown empty.
export function yearRecapDeck(data) {
  const slides = data && data.recap && Array.isArray(data.recap.slides) ? data.recap.slides : null;
  if (!slides) return [];
  const c = data.community;
  const hasCommunity = !!c && (!!c.top_brand || c.wears > 0 || c.readings > 0);
  return [{ kind: 'cover' }, ...slides, ...(hasCommunity ? [{ kind: 'community' }] : []), { kind: 'type' }, { kind: 'summary' }];
}

// May the story open by itself on this page load? Once per member (the server
// remembers across devices, this device remembers at once), only inside the
// window, and never over something else: the caller works out `blocked`.
export function yearRecapShouldAutoOpen({ today, data, seenLocal, blocked }) {
  return !!data && !data.seen && !seenLocal && !blocked
    && typeof today === 'string' && today <= YEAR_RECAP_TAKEOVER_UNTIL;
}

// English name and one-line why for a type; both are tx() keys, translated
// where they are shown. An unknown type reads as the newcomer.
export function yearRecapTypeCopy(type) {
  const copy = {
    daily:     { name: 'The Daily',     why: 'You logged a watch most days of the year.' },
    loyalist:  { name: 'The Loyalist',  why: 'One watch took more than half your year.' },
    weekender: { name: 'The Weekender', why: 'Your watches came out on Saturdays and Sundays.' },
    rotator:   { name: 'The Rotator',   why: 'You spread the year across the whole box.' },
    regulator: { name: 'The Regulator', why: 'You kept your watches on the timegrapher.' },
    collector: { name: 'The Collector', why: 'Your collection grew this year.' },
    newcomer:  { name: 'The Newcomer',  why: 'Your first chapter on WRotate.' },
  };
  return Object.prototype.hasOwnProperty.call(copy, type) ? copy[type] : copy.newcomer;
}

// The words on the share picture. The picture is public, so they come from
// the public part of the stored year (recap.pub) and nothing else: a hero
// that is private or blanked is not named, and a number this build does not
// know is not drawn. The labels are the public page's own (share-strings.ts,
// year.stat), so the picture and the page its link opens say the same thing.
// `tx` translates and fills (the page passes its own; without one the words
// stay English); `locale` groups the digits.
export function yearCardLines(pub, type, typeShare, tx, locale) {
  if (typeof tx !== 'function') tx = (s, v) => s.replace(/\{(\w+)\}/g, (m, k) => v[k]);
  // [under a 1, under any other number], as on the page (a glued-on "s" cannot be translated).
  const labels = {
    // 'count': the word after a number, where a language differs from the plain
    // heading (tr '@count' entries keep the noun singular: "12 Saat", not "12 Saatler").
    wears: [tx('Wear'), tx('Wears')], days: [tx('Day'), tx('Days')], watches: [tx('Watch'), tx('Watches', null, 'count')],
    arrivals: [tx('Watch added'), tx('Watches added', null, 'count')], readings: [tx('Reading'), tx('Readings', null, 'count')],
    // '@stat': the label over a rate (a language's plain "Most accurate" is a sort order);
    // '@year': the noun under a count (a language's plain "Like" is the button's verb).
    best_rate: [tx('Most accurate', null, 'stat'), tx('Most accurate', null, 'stat')], kudos: [tx('Like', null, 'year'), tx('Likes', null, 'year')],
  };
  const h = pub && pub.hero;
  const hero = h && !h.private && (h.brand || h.name) ? { brand: h.brand || '', name: h.name || '' } : null;
  const numbers = [];
  for (const n of (pub && Array.isArray(pub.numbers) ? pub.numbers : [])) {
    if (numbers.length === 4 || !n || !Object.prototype.hasOwnProperty.call(labels, n.key)) continue;
    if (n.key === 'best_rate') {
      // Signed like every rate in the app; one past the sane limit is never quoted.
      const r = n.value;
      if (typeof r !== 'number' || !Number.isFinite(r) || Math.abs(r) > RECAP_MAX_SANE_RATE) continue;
      const mag = Math.abs(r);
      const sign = mag.toFixed(1) === '0.0' ? '' : r > 0 ? '+' : '-';
      // The unit as the story's own slide writes it ("s/day"), never the short "s/d".
      numbers.push({ label: labels.best_rate[1], value: tx('{rate} s/day', { rate: sign + mag.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) }) });
    } else {
      const v = Math.max(0, Math.round(Number(n.value) || 0));
      numbers.push({ label: labels[n.key][v === 1 ? 0 : 1], value: v.toLocaleString(locale) });
    }
  }
  // The share of members with this type is worked out just before launch;
  // until then there is none, and the line is left off.
  const share = Math.round(Number(typeShare));
  return {
    title: tx('{year} on the wrist', { year: YEAR_RECAP_YEAR }).toLocaleUpperCase(locale),
    hero,
    type: { name: tx(yearRecapTypeCopy(type).name), share: share > 0 ? share : null },
    numbers,
  };
}

// The link preview of the public year page as a picture (1200 x 630), for the
// apps that show no SVG: the same words in the same places as generateYearSvg
// in share-recap/year.ts. Like the tall picture it reads only the public part
// of the stored year, through yearCardLines, so it names nothing the page does
// not; the hero's photo is pub's own. It returns what gets drawn: the hero (or
// null) and each line of text with where it sits (x and a baseline y, left or
// centred, how wide it may get and how far it may shrink before it is cut).
// Sizes and weights are token names; a colour is one of the picture's three
// inks: 'gold', 'ink', 'soft'.
export function yearPreviewPlan(data, tx, locale) {
  const r = data && data.recap;
  if (!r || !r.pub) return null;
  if (typeof tx !== 'function') tx = (s, v) => s.replace(/\{(\w+)\}/g, (m, k) => v[k]);
  const L = yearCardLines(r.pub, r.type, data.type_share, tx, locale);
  // With a hero the text column starts right of it; without one it takes the card.
  const hero = L.hero ? { brand: L.hero.brand, name: L.hero.name, image: r.pub.hero.image || null, cx: 260, cy: 270 } : null;
  const X0 = hero ? 460 : 110, X1 = 1110;
  const texts = [];
  const add = (text, x, y, size, weight, color, more) =>
    texts.push({ text: String(text), x, y, size, weight, color, align: 'left', maxW: X1 - X0, shrink: 0.7, ...more });
  if (hero) add((hero.brand + ' ' + hero.name).trim(), hero.cx, 450, '--card-yp-fs-sub', '--fw-bold', 'ink', { align: 'center', maxW: 340 });
  add(L.title, X0, 130, '--card-yp-fs-label', '--fw-bold', 'gold');
  add(r.displayName || tx('Someone'), X0, 185, '--card-yp-fs-name', '--fw-bold', 'ink');   // the SVG's fallback too
  add(L.type.name, X0, 275, '--card-yp-fs-type', '--fw-heavy', 'gold', { shrink: 0.6 });
  if (L.type.share) add(tx('{0}% of members', { 0: L.type.share }), X0, 318, '--card-yp-fs-sub', '--fw-medium', 'soft');
  // The numbers share the column equally, each with its label under it.
  const colW = L.numbers.length ? (X1 - X0) / L.numbers.length : 0;
  L.numbers.forEach((n, i) => {
    const x = Math.round(X0 + i * colW);
    add(n.value, x, 440, '--card-yp-fs-num', '--fw-heavy', 'ink', { maxW: colW - 12, shrink: 0.4 });
    add(n.label.toLocaleUpperCase(locale), x, 474, '--card-yp-fs-stat', '--fw-semibold', 'soft', { maxW: colW - 12, shrink: 0.65 });
  });
  add('WRotate · wrotate.com', X0, 545, '--card-yp-fs-foot', '--fw-semibold', 'soft');
  return { hero, texts };
}

// May the link preview be sent now? share-recap shows it only while today's
// privacy removes nothing from pub (redactYear in share-recap/year.ts), so one
// that would be redacted is not sent at all: it would sit at a public URL
// showing what the member has since hidden. The server's rule, on the
// collection this page has loaded: every watch pub names is still there and
// public, and the top brand it shows is still carried by a public watch
// (trimmed, case ignored).
export function yearPreviewAllowed(pub, watches, collectionVisibility) {
  if (!pub) return false;
  const brandKey = (b) => String(b || '').trim().toLowerCase();
  const publicIds = new Set(), publicBrands = new Set();
  for (const w of (Array.isArray(watches) ? watches : [])) {
    // The server's rule: a public collection, and the watch public or with no setting of its own.
    if (!w || collectionVisibility !== 'public' || (w.watchPrivacy && w.watchPrivacy !== 'public')) continue;
    publicIds.add(w.id);
    if (brandKey(w.brand)) publicBrands.add(brandKey(w.brand));
  }
  const named = [];
  const add = (w) => { if (w && w.id) named.push(w.id); };
  add(pub.hero);
  for (const s of (Array.isArray(pub.slides) ? pub.slides : [])) {
    if (!s) continue;
    if (s.kind === 'top') s.top.forEach((t) => add(t.watch));
    else if (s.kind === 'day' || s.kind === 'comeback' || s.kind === 'accurate') add(s.watch);
    else if (s.kind === 'arrivals') s.watches.forEach(add);
    else if (s.kind === 'kudos') add(s.post && s.post.watch);
    else if (s.kind === 'brands' && !publicBrands.has(brandKey(s.brand))) return false;
  }
  return named.every((id) => publicIds.has(id));
}

// The public year page. The token is what authorises it (a year link works
// only with one), the same page and parameter as the monthly link.
export function yearRecapShareUrl(token) {
  return `https://api.wrotate.com/functions/v1/share-recap?t=${encodeURIComponent(token)}`;
}

// How Share sends the year. 'file': the share sheet takes the picture and the
// link. 'app': the Android app's own share sheet takes them (its WebView has no
// navigator.share; a build without the bridge method has no `appShare`).
// 'link': a share sheet that takes no file gets the link alone. 'copy': no
// share sheet at all, so the link is copied.
export function yearShareRoute({ hasFile, share, canShareFile, appShare }) {
  if (hasFile && share && canShareFile) return 'file';
  if (hasFile && appShare) return 'app';
  return share ? 'link' : 'copy';
}

// ── Wear test (two photos) ── the member photographs the watch twice, at least twelve
// hours apart, and enters the time it shows in each photo; the change in the watch's
// error over the true time between the shots is the rate. VERBATIM mirrors in wrotate_test.js.
// twelve hours before a reading is offered
export const WRIST_MIN_GAP_MS = 43200000;
// an unfinished test goes after fourteen days
export const WRIST_EXPIRE_MS = 1209600000;
// beyond this, ask whether the watch stopped or was set
export const WRIST_ASK_RATE = 60;
// or beyond this many seconds of drift in all: five minutes
export const WRIST_ASK_DRIFT_S = 300;
// two readings of a seconds hand, about a second each
export const WRIST_READ_S = 1.4;
// The watch's error at a shot, in ms: the time the member entered minus the true local
// time, on a 12-hour dial, in (-6 h, +6 h]. tzOffsetMin is Date.getTimezoneOffset() there.
export function wristWatchErrorMs(h, m, s, trueMs, tzOffsetMin) {
  const HALF = 43200000;
  const entered = ((h % 12) * 3600 + m * 60 + s) * 1000;
  const local = (((trueMs - tzOffsetMin * 60000) % HALF) + HALF) % HALF;
  let d = (((entered - local) % HALF) + HALF) % HALF;
  if (d > HALF / 2) d -= HALF;
  return d;
}
// Drift between two shots, in ms, on the 12-hour dial: (-6 h, +6 h]. When the phone
// changed time zone between the photos (a trip, daylight saving) the member either set
// the watch to the new time or left it; the smaller of the two drifts is the real one.
// The zones are Date.getTimezoneOffset() at each shot.
export function wristDriftMs(startErrMs, endErrMs, startTzMin, endTzMin) {
  const HALF = 43200000;
  const wrap = (d) => { d = ((d % HALF) + HALF) % HALF; return d > HALF / 2 ? d - HALF : d; };
  const set = wrap(endErrMs - startErrMs), shift = (endTzMin - startTzMin) * 60000;
  if (!shift) return set;
  const left = wrap(set - shift);
  return Math.abs(left) < Math.abs(set) ? left : set;
}
// Rate in s/day with its ±, or null when the finish is not after the start.
export function wristRate(startErrMs, endErrMs, startTrueMs, endTrueMs, startTzMin, endTzMin) {
  const days = (endTrueMs - startTrueMs) / 86400000;
  if (!(days > 0)) return null;
  const driftS = wristDriftMs(startErrMs, endErrMs, startTzMin, endTzMin) / 1000;
  return { rate: driftS / days, driftS, days, pm: WRIST_READ_S / days };
}
// A result this large is asked about before it is shown: a running watch rarely drifts
// more than a minute a day, or five minutes over a test.
export function wristAskStopped(r) {
  return Math.abs(r.rate) > WRIST_ASK_RATE || Math.abs(r.driftS) > WRIST_ASK_DRIFT_S;
}
export function wristTestPhase(startTrueMs, nowMs) {
  const age = nowMs - startTrueMs;
  return age >= WRIST_EXPIRE_MS ? 'expired' : age >= WRIST_MIN_GAP_MS ? 'ready' : 'too_early';
}
// A test's length as whole days and hours, the hours rounded.
export function wristSpanParts(days) {
  let d = Math.floor(days), h = Math.round((days - d) * 24);
  if (h === 24) { d += 1; h = 0; }
  return { d, h };
}
// How the result compares with the watch's microphone reading: null with none to compare.
export function wristCompareLine(rate, pm, micRate) {
  if (typeof micRate !== 'number' || !Number.isFinite(micRate)) return null;
  return Math.abs(rate - micRate) <= pm ? 'match' : 'differ';
}
// The capture time fields of a JPEG's Exif block, as the raw strings. Null when the
// bytes are not a JPEG, carry no Exif block, or the block is cut short.
export function photoExifTimes(buf) {
  try {
    const v = new DataView(buf);
    if (v.byteLength < 4 || v.getUint16(0) !== 0xFFD8) return null;
    let p = 2;
    while (p + 4 <= v.byteLength && v.getUint8(p) === 0xFF) {
      const marker = v.getUint8(p + 1), len = v.getUint16(p + 2);
      if (marker === 0xE1 && p + 10 <= v.byteLength && v.getUint32(p + 4) === 0x45786966) {
        const t = p + 10, end = Math.min(v.byteLength, p + 2 + len);
        const le = v.getUint16(t) === 0x4949;
        const out = {};
        const ascii = (entry) => {
          const count = v.getUint32(entry + 4, le);
          const at = count <= 4 ? entry + 8 : t + v.getUint32(entry + 8, le);
          if (at + count > end) return null;
          let str = '';
          for (let i = 0; i < count; i++) { const c = v.getUint8(at + i); if (c) str += String.fromCharCode(c); }
          return str.trim();
        };
        const walk = (ifd, names) => {
          const n = v.getUint16(ifd, le);
          let sub = null;
          for (let i = 0; i < n; i++) {
            const e = ifd + 2 + i * 12, tag = v.getUint16(e, le);
            if (tag === 0x8769) sub = t + v.getUint32(e + 8, le);
            else if (names[tag] && v.getUint16(e + 2, le) === 2) { const str = ascii(e); if (str !== null) out[names[tag]] = str; }
          }
          return sub;
        };
        const exifIfd = walk(t + v.getUint32(t + 4, le), { 0x010F: 'make', 0x0110: 'model', 0x0132: 'dateTime' });
        if (exifIfd) walk(exifIfd, { 0x9003: 'original', 0x9004: 'digitized', 0x9010: 'offset', 0x9011: 'offsetOriginal', 0x9290: 'subSec', 0x9291: 'subSecOriginal', 0x9292: 'subSecDigitized' });
        return out;
      }
      if (marker === 0xDA) break;
      p += 2 + len;
    }
    return null;
  } catch (e) { return null; }
}
// Epoch ms (device clock) of the shot from those fields, or null: the "taken" time with
// its fraction and zone, else the "saved" one. With no zone it is the phone's local time.
export function photoShotEpoch(x) {
  const m = x && /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(x.original || x.dateTime || '');
  if (!m) return null;
  const sub = x.original ? x.subSecOriginal : x.subSec;
  const frac = sub && /^\d+$/.test(sub) ? Math.round(parseFloat('0.' + sub) * 1000) : 0;
  const z = /^([+-])(\d\d):(\d\d)$/.exec((x.original ? x.offsetOriginal : x.offset) || '');
  if (z) {
    const mins = (z[1] === '-' ? -1 : 1) * (+z[2] * 60 + +z[3]);
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - mins * 60000 + frac;
  }
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() + frac;
}
// A photo from the phone's camera counts only when it was taken after the member
// tapped the button (two seconds of slack) and not in the future. All device-clock ms.
export function photoShotAcceptable(shotMs, tappedMs, nowMs) {
  return shotMs !== null && shotMs >= tappedMs - 2000 && shotMs <= nowMs + 2000;
}

// ── Clock page maths (mirrored in index.html; tests/clock-page.test.js keeps the two in step) ──
// Moon phases after Meeus, Astronomical Algorithms ch. 49: mean phase plus the
// periodic terms for new and full moon. The fourteen small planetary terms are
// left out (together under two minutes). Each row: [new, full, power of E, M, M', F].
const MOON_TERMS = [
  [-0.40720, -0.40614, 0, 0, 1, 0], [0.17241, 0.17302, 1, 1, 0, 0], [0.01608, 0.01614, 0, 0, 2, 0],
  [0.01039, 0.01043, 0, 0, 0, 2], [0.00739, 0.00734, 1, -1, 1, 0], [-0.00514, -0.00515, 1, 1, 1, 0],
  [0.00208, 0.00209, 2, 2, 0, 0], [-0.00111, -0.00111, 0, 0, 1, -2], [-0.00057, -0.00057, 0, 0, 1, 2],
  [0.00056, 0.00056, 1, 1, 2, 0], [-0.00042, -0.00042, 0, 0, 3, 0], [0.00042, 0.00042, 1, 1, 0, 2],
  [0.00038, 0.00038, 1, 1, 0, -2], [-0.00024, -0.00024, 1, -1, 2, 0], [-0.00007, -0.00007, 0, 2, 1, 0],
  [0.00004, 0.00004, 0, 0, 2, -2], [0.00004, 0.00004, 0, 3, 0, 0], [0.00003, 0.00003, 0, 1, 1, -2],
  [0.00003, 0.00003, 0, 0, 2, 2], [-0.00003, -0.00003, 0, 1, 1, 2], [0.00003, 0.00003, 0, -1, 1, 2],
  [-0.00002, -0.00002, 0, -1, 1, -2], [-0.00002, -0.00002, 0, 1, 3, 0], [0.00002, 0.00002, 0, 0, 4, 0],
];
const MOON_MONTH_DAYS = 29.530588861;
// Epoch ms (UTC) of lunation k: a whole number is a new moon, k + 0.5 a full moon
// (k = 0 is the new moon of 6 January 2000). Dynamical time to UTC by a fixed 69 s.
export function moonPhaseTime(k) {
  const T = k / 1236.85, T2 = T * T, T3 = T2 * T, T4 = T3 * T, rad = Math.PI / 180;
  const E = 1 - 0.002516 * T - 0.0000074 * T2;
  const M = (2.5534 + 29.10535670 * k - 0.0000014 * T2 - 0.00000011 * T3) * rad;
  const Mp = (201.5643 + 385.81693528 * k + 0.0107582 * T2 + 0.00001238 * T3 - 0.000000058 * T4) * rad;
  const F = (160.7108 + 390.67050284 * k - 0.0016118 * T2 - 0.00000227 * T3 + 0.000000011 * T4) * rad;
  const Om = (124.7746 - 1.56375588 * k + 0.0020672 * T2 + 0.00000215 * T3) * rad;
  const col = Math.abs(k - Math.round(k)) > 0.25 ? 1 : 0;
  let jde = 2451550.09766 + MOON_MONTH_DAYS * k + 0.00015437 * T2 - 0.000000150 * T3 + 0.00000000073 * T4 - 0.00017 * Math.sin(Om);
  for (const t of MOON_TERMS) jde += t[col] * Math.pow(E, t[2]) * Math.sin(t[3] * M + t[4] * Mp + t[5] * F);
  return (jde - 2440587.5) * 86400000 - 69000;
}
// Lunation number of the latest full (or new) moon at or before `ms`.
function moonLastK(ms, full) {
  const half = full ? 0.5 : 0;
  let k = Math.floor((ms - moonPhaseTime(0)) / (MOON_MONTH_DAYS * 86400000) - half) + half + 1;
  while (moonPhaseTime(k) > ms) k -= 1;
  return k;
}
export function moonLastPhase(ms, full) {
  return moonPhaseTime(moonLastK(ms, full));
}
const MOON_NAMES = [[0.03, 'New moon'], [0.22, 'Waxing crescent'], [0.28, 'First quarter'], [0.47, 'Waxing gibbous'],
  [0.53, 'Full moon'], [0.72, 'Waning gibbous'], [0.78, 'Last quarter'], [0.97, 'Waning crescent'], [2, 'New moon']];
// Where the moon is at `ms`: `fraction` runs 0..1 between the new moons either side,
// `lit` is the lit share of the disc, `name` the usual English phase name.
export function moonInfo(ms) {
  const k = moonLastK(ms, false), lastNew = moonPhaseTime(k);
  const fraction = (ms - lastNew) / (moonPhaseTime(k + 1) - lastNew);
  return {
    lastNew, lastFull: moonLastPhase(ms, true), fraction,
    lit: (1 - Math.cos(2 * Math.PI * fraction)) / 2,
    name: MOON_NAMES.find(n => fraction < n[0])[1],
  };
}
// Whole calendar days from one moment to another, each read on the local calendar
// of its own offset (minutes, as Date.getTimezoneOffset() gives them).
export function daysBetweenLocal(fromMs, toMs, tzOffsetMinFrom, tzOffsetMinTo) {
  return Math.floor((toMs - tzOffsetMinTo * 60000) / 86400000) - Math.floor((fromMs - tzOffsetMinFrom * 60000) / 86400000);
}
// Position on a four-year leap indicator: 0 is the leap year ("L"), then 1, 2, 3.
export function leapCyclePos(year) {
  return ((year % 4) + 4) % 4;
}
// Server clock minus device clock, in ms, from the time check with the shortest
// round trip. A sample: t0 / t1 = performance.now() before and after the request,
// server = the server's epoch ms, local = Date.now() when the answer arrived.
// Null when no sample is usable (none, a trip over two seconds, a broken number).
export function pickClockOffset(samples) {
  let best = null;
  for (const s of samples) {
    const trip = s.t1 - s.t0;
    if (!(trip >= 0 && trip <= 2000) || !Number.isFinite(s.server) || !Number.isFinite(s.local)) continue;
    if (!best || trip < best.trip) best = { trip, offset: s.server + trip / 2 - s.local };
  }
  return best ? best.offset : null;
}
// A full moon within a day and a half of `ms`, before or after (the hidden Full Moon badge).
export function isFullMoonDay(ms) {
  const span = 1.5 * 86400000;
  return Math.abs(ms - moonLastPhase(ms + span, true)) <= span;
}
// ISO 8601 week of the year for a calendar day (month 1 to 12): weeks start on Monday and
// week 1 is the one holding the year's first Thursday, so January 1 can be in week 52 or 53.
export function isoWeek(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day));
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  return Math.ceil(((d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000 + 1) / 7);
}
