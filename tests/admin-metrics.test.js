import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// Guard-rail coverage for two admin metrics shipped this session that compute
// inline inside loadAdminStats (no extractable pure function): the cross-feature
// repeat-user definition and the advanced-mode usage surfacing. These assert the
// wiring stays intact so a refactor can't silently drop them.
// Specs: repeat-user (commit 7278e2d), advanced-mode (commit eed604a).
const __dirname = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');

describe('Admin repeat-user metric (R?)', () => {
  it('reads recent_active_days from admin_user_stats', () => {
    expect(html).toMatch(/recent_active_days/);
  });

  it('marks repeat when active on 2+ days (>1 threshold)', () => {
    expect(html).toMatch(/repeat:\s*\(activeDaysByUser\[[^\]]+\]\s*\|\|\s*0\)\s*>\s*1/);
  });

  it('uses the renamed "repeat" column key (not the stale r7)', () => {
    expect(html).toContain("{ key: 'repeat', label: 'R?' }");
    expect(html).not.toMatch(/key:\s*'r7'/);
  });

  it('detail modal repeat verdict also thresholds on >1 active days', () => {
    expect(html).toMatch(/d\.active_days\s*>\s*1/);
  });
});

describe('Admin advanced-mode surfacing', () => {
  it('counts advanced_used sessions per user from session summaries', () => {
    expect(html).toMatch(/if \(msg\.advanced_used\)/);
  });

  it('shows the 24h advanced-mode rollup on the dashboard', () => {
    expect(html).toContain("statRow('Advanced mode (24h)'");
  });

  it('excludes internal accounts from the advanced-mode rollup', () => {
    expect(html).toMatch(/advEntries\s*=\s*Object\.entries\(advSessionsByUser\)\.filter\(/);
    expect(html).toMatch(/advSessionsByUser\)\.filter\(\(\[uid\]\)\s*=>\s*!INTERNAL_IDS\.has\(uid\)\)/);
  });

  it('shows an Advanced mode line in the per-user detail modal', () => {
    expect(html).toContain("row('Advanced mode'");
    expect(html).toContain('d.advanced_sessions');
  });
});

describe('Totals card day-over-day deltas', () => {
  // Every count metric on the totals card wires a dod.* delta from admin_dod_counts
  // (SECURITY DEFINER RPC, external users only, last 24h). Spec: sql/2026-07-20-admin-dod-full.sql.
  const dodKeys = ['users', 'watches', 'wears', 'priceChecks', 'enhances',
    'measurements', 'wish', 'clubs', 'follows', 'friends', 'likes', 'comments'];

  it.each(dodKeys)('passes dod.%s into a statRow', (key) => {
    expect(html).toContain(`dod.${key}`);
  });

  it('fetches the deltas from the admin_dod_counts RPC', () => {
    expect(html).toContain("db.rpc('admin_dod_counts')");
  });

  it('Advanced mode delta compares 24h vs the prior 24h window', () => {
    expect(html).toMatch(/advDelta\s*=\s*advSessions24h\s*-\s*advSessionsPrev24h/);
    // prior-window advanced sessions parsed identically to the 24h window
    expect(html).toContain('advSessionsPrevByUser');
    expect(html).toMatch(/statRow\('Advanced mode \(24h\)',\s*advSessions24h,\s*advDelta/);
  });

  it('Measurement card splits sessions by engine — Pro V2 and Original, each with users + sessions', () => {
    expect(html).toContain("db.rpc('admin_engine_stats')");
    expect(html).toMatch(/engineRow\('Pro V2 sessions',\s*eng\.prov2_sessions,\s*eng\.prov2_users,\s*eng\.prov2_sessions_24h,\s*eng\.prov2_sessions_prev24h\)/);
    expect(html).toMatch(/engineRow\('Original sessions',\s*eng\.orig_sessions,\s*eng\.orig_users,\s*eng\.orig_sessions_24h,\s*eng\.orig_sessions_prev24h\)/);
  });

  it('engineRow: sessions is the headline, users + 24h change live in the sub', () => {
    // sessions passed as the value with a null delta (no change glued to the all-time
    // total); the 24h-vs-prior change is folded into the sub next to the 24h figure
    expect(html).toMatch(/const engineRow = \(label, sessions, users, s24, sPrev24\) => \{[\s\S]*?statRow\(label, n, null,[\s\S]*?inlineDelta\(h24 - p24, false\)\)/);
  });

  it('Email unsubscribes live on the Traffic tab Email Health card, not Usage (moved 2026-11-07)', () => {
    // The Usage tab no longer fetches or renders unsubs; renderAdminTraffic
    // fetches admin_unsub_stats and renderEmailHealth shows the all-time total
    // with the 24h count beside it.
    expect(html).not.toContain("Email Unsubs (total)");
    expect(html).toMatch(/function renderEmailHealth\(data, unsub\)/);
    expect(html).toMatch(/row\('Unsubscribes \(all time\)',\s*\+u\.unsub_total \|\| 0,\s*\(\+u\.unsub_24h \|\| 0\) \+ ' \(24h\)'/);
  });

  it('Push approvals row: distinct users from admin_push_stats, newly-approved 24h delta', () => {
    // device_tokens is RLS-scoped to the owner, so the count has to come from the
    // SECURITY DEFINER RPC — a client-side select would return only the admin's rows.
    expect(html).toContain("db.rpc('admin_push_stats')");
    expect(html).toMatch(/pushUsers\s*=\s*Number\(push\.push_users\)\s*\|\|\s*0/);
    expect(html).toMatch(/statRow\('Push approved \(users\)',\s*pushUsers,\s*Number\(push\.push_users_24h\)[^\n]*pushSub\)/);
  });

  it('Push approvals sub: share of all users plus the device count', () => {
    expect(html).toMatch(/pushSub\s*=\s*\(extUsers > 0 \? Math\.round\(pushUsers \/ extUsers \* 100\) : 0\) \+ '% of users'/);
    expect(html).toMatch(/pushDevices\s*=\s*Number\(push\.push_devices\)\s*\|\|\s*0/);
  });

  // Regression: extUsers was the length of a profiles fetch capped at .limit(500),
  // so once there were more than 500 profiles the user total froze — it read 498
  // (500 newest, 2 of them internal) while the real external count was 508, and a
  // new signup only pushed an older row out of the window. Counting an array that
  // has a LIMIT on it is the bug; the count has to come over the wire.
  it('the user total comes from an exact count, not the length of a capped fetch', () => {
    expect(html).toContain("db.from('profiles').select('id', { count: 'exact', head: true })");
    expect(html).toContain('const extUsers = Math.max(0, (profileCountR.count || 0) - internalProfiles.length);');
    expect(html).not.toContain("const extUsers = allProfiles.filter(p => !INTERNAL_IDS.has(p.id)).length;");
  });

  it('internal accounts are fetched by id, not filtered out of the capped page', () => {
    // 4 of the 6 internal accounts are older than the 500 newest profiles, so
    // filtering the capped page showed an Internal Accounts table of 2.
    expect(html).toContain(".in('id', [...INTERNAL_IDS])");
    expect(html).toContain('const internalList = internalProfiles.map(toProfileItem);');
  });

  // The users table used to render the newest 500 profiles, so the sortable
  // columns ranked that page instead of the whole user base, and ~95 all-zero
  // signups crowded out everyone with actual activity. Now every profile is
  // fetched (paged) and the table keeps only users with a record.
  it('fetches every profile by paging, not a flat .limit(500)', () => {
    expect(html).toContain('const fetchAllProfiles = async () => {');
    expect(html).toMatch(/\.range\(from, from \+ PAGE - 1\)/);
    expect(html).not.toContain("db.from('profiles').select('id, username, display_name, avatar_url, created_at').order('created_at', { ascending: false }).limit(500)");
  });

  it('keeps users with at least one record (posts included) plus 30-day-new signups', () => {
    // A recent signup with no activity yet must still appear — the admin reads
    // the table to see who just arrived, not only who already did something.
    expect(html).toMatch(/const hasRecord = \(u\) => \(u\.watches \+ u\.wears \+ u\.posts \+ u\.priceChecks \+ u\.enhances \+ u\.measurements\) > 0;/);
    expect(html).toMatch(/const isNewSignup = \(u\) => u\.joinedAt >= Date\.now\(\) - 30 \* 24 \* 3600000;/);
    expect(html).toContain('.map(toProfileItem).filter(u => hasRecord(u) || isNewSignup(u));');
  });

  it('counts standalone posts per user from admin_user_stats', () => {
    // wears counts watch-linked logs only, so without r.posts the users whose
    // only activity is a standalone post would be filtered out of the table.
    expect(html).toMatch(/postByUser\[r\.user_id\] = Number\(r\.posts\) \|\| 0;/);
    expect(html).toMatch(/posts: postByUser\[p\.id\] \|\| 0,/);
  });

  it('the users table heading shows the filtered count against the user total', () => {
    expect(html).toMatch(/usersTitle = `Users with a record or new ≤30d \(\$\{profileList\.length\} of \$\{extUsers\}\)`/);
  });

  it('internal accounts keep their own unfiltered table', () => {
    expect(html).toContain('const internalList = internalProfiles.map(toProfileItem);');
  });

  it('inlineDelta colors an embedded change and inverts when a rise is bad', () => {
    expect(html).toMatch(/const inlineDelta = \(delta, invert\) => \{[\s\S]*?const good = invert \? delta < 0 : delta > 0;/);
  });

  it('statRow renders green only when good, honoring the invert flag', () => {
    expect(html).toMatch(/const good = invert \? delta < 0 : delta > 0;/);
  });

  // Private messaging rows (DMs live for everyone 2026-11-06). The dm tables are
  // participant-RLS'd, so the counts come from the admin_dm_stats SECURITY DEFINER
  // RPC (sql/2026-11-06-admin-dm-stats.sql), which also drops any conversation
  // with an internal account on either side.
  it('fetches DM stats from the admin_dm_stats RPC in batch 2', () => {
    expect(html).toContain("db.rpc('admin_dm_stats')");
    expect(html).toMatch(/snapIdoRes, simRes, wlRecRes, clockRes, wearRes, dmRes, langRes, snapRes\] = await b2P;/);
  });

  it('DM messages row: total stands alone, 24h figure + change vs prior 24h in the sub', () => {
    expect(html).toMatch(/statRow\('DM messages',\s*Number\(dms\.messages_total\)[^\n]*null,/);
    expect(html).toMatch(/dms\.messages_24h[^\n]*' \(24h\)' \+ inlineDelta\([^\n]*dms\.messages_prev24h[^\n]*,\s*false\)/);
  });

  it('DM users row: participants as the value, first-conversation-24h as the delta', () => {
    expect(html).toMatch(/statRow\('DM users',\s*Number\(dms\.users_total\)[^\n]*Number\(dms\.users_24h\)[^\n]*dmUsersSub\)/);
  });

  it('DM users sub names senders, conversations and pending requests', () => {
    expect(html).toMatch(/const dmUsersSub = dmSenders \+ ' sender'/);
    expect(html).toMatch(/dmConvs \+ ' conversation'/);
    expect(html).toMatch(/dmPending > 0 \? ' · ' \+ dmPending \+ ' pending' : ''/);
  });
});

describe('Languages card', () => {
  // How many external members explicitly chose an app language and which, each
  // with the net last-24h change. Spec: sql/2026-11-14-admin-language-stats.sql.
  it('fetches admin_language_stats in batch 2', () => {
    expect(html).toContain("db.rpc('admin_language_stats')");
    expect(html).toMatch(/const langs = \(langRes && langRes\.data\) \|\| \{\};/);
  });

  it('renders a Languages card on the Usage tab, after Social', () => {
    const card = html.indexOf('Languages (explicit choice)');
    expect(card).toBeGreaterThan(html.indexOf("statRow('DM users'"));
    expect(card).toBeLessThan(html.indexOf('Per-User Averages (external)'));
  });

  it('total row: chosen count with its 24h change and share of external users', () => {
    expect(html).toMatch(/statRow\('Chose a language', Number\(langs\.chosen_total\) \|\| 0, Number\(langs\.chosen_24h\) \|\| 0,/);
    expect(html).toMatch(/\(Number\(langs\.chosen_total\) \|\| 0\) \/ extUsers \* 100\) : 0\) \+ '% of users'/);
  });

  it('one row per language, named from I18N_LANGS, users with net 24h change', () => {
    expect(html).toMatch(/\(langs\.by_lang \|\| \[\]\)\.map\(l => statRow\(escHtml\(\(I18N_LANGS\.find\(\(\[c\]\) => c === l\.lang\) \|\| \[, l\.lang\]\)\[1\]\),\s*Number\(l\.users\) \|\| 0, Number\(l\.d1\) \|\| 0\)\)/);
  });
});

describe('Email metrics day-over-day', () => {
  // Email Engagement + By Campaign carry a last-24h delta on every engagement
  // figure, summed from the per-row *_24h fields admin_email_engagement returns.
  // Spec: sql/2026-08-04-email-engagement-dod.sql.
  it('sums the 24h fields alongside the all-time totals', () => {
    expect(html).toMatch(/let delivered24 = 0, opened24 = 0, openedHuman24 = 0, clicked24 = 0, bounced24 = 0;/);
    for (const f of ['delivered_24h', 'opened_24h', 'clicked_24h', 'bounced_24h']) {
      expect(html).toContain(`r.${f}`);
    }
  });

  it('dodDelta hides a zero change and inverts when a rise is bad', () => {
    expect(html).toMatch(/const dodDelta = \(n, invert\) => \{[\s\S]*?if \(!d\) return '';[\s\S]*?const good = invert \? d < 0 : d > 0;/);
  });

  it('headline card shows a delta on delivered, opened, clicked and bounced', () => {
    expect(html).toContain("statRow('Delivered', delivered, null, dodDelta(delivered24))");
    // Opened reports HUMAN opens; prefetch is shown beside it, not folded in.
    expect(html).toContain("statRow('Opened', openedHuman, pct(openedHuman, delivered)");
    expect(html).toContain('dodDelta(openedHuman24)');
    expect(html).toContain("statRow('Clicked', clicked, pct(clicked, delivered), dodDelta(clicked24))");
    // bounces invert: a rise is not a green number
    expect(html).toContain("dodDelta(bounced24, true)");
  });

  it('per-campaign rows carry their own 24h deltas', () => {
    expect(html).toContain('Delivered: ${s.delivered}${dodDelta(s.delivered24)}');
    expect(html).toContain('dodDelta(s.openedHuman24)');
    expect(html).toContain('dodDelta(s.clicked24)');
  });

  it('accumulates per-campaign 24h counts for both subjects and broadcast labels', () => {
    // one accumulator per source: by_subject rows (r.*) and broadcast rows (b.*)
    expect(html).toContain('s.delivered24 += +r.delivered_24h || 0;');
    expect(html).toContain('s.delivered24 += +b.delivered_24h || 0;');
    expect(html).toContain('s.opened24 += +b.opened_24h || 0;');
    expect(html).toContain('s.clicked24 += +b.clicked_24h || 0;');
  });
});

describe('Machine vs human opens', () => {
  // Apple Mail Privacy Protection and Gmail's image proxy fetch the tracking
  // pixel the moment a message is delivered, so a raw open count measures mail
  // clients, not readers: a 50-recipient broadcast logged 11 opens inside 90
  // seconds, 10 of them under 5s. admin_email_engagement now returns
  // opened_human (>= 30s after delivery) alongside opened, and the admin UI
  // leads with the human figure. Spec: sql/2026-08-13-open-split-prefetch.sql.
  it('accumulates opened_human from both by_subject rows and broadcast labels', () => {
    expect(html).toContain('openedHuman += +r.opened_human || 0;');
    expect(html).toContain('s.openedHuman += +r.opened_human || 0;');
    expect(html).toContain('s.openedHuman += +b.opened_human || 0;');
    expect(html).toContain('openedHuman24 += +r.opened_human_24h || 0;');
    expect(html).toContain('s.openedHuman24 += +b.opened_human_24h || 0;');
  });

  it('derives the prefetch count as opened minus human, never negative', () => {
    expect(html).toContain('const prefetch = (total, human) => Math.max(0, (+total || 0) - (+human || 0));');
  });

  it('per-campaign rows show the human open rate, with prefetch beside it', () => {
    expect(html).toContain('Opened: ${s.openedHuman} (${pct(s.openedHuman, base)})');
    expect(html).toContain('prefetch(s.opened, s.openedHuman)');
  });

  it('marks prefetch rows in the recent opens list instead of hiding them', () => {
    // Filtering them out would make a live broadcast read as zero engagement.
    expect(html).toContain("e.machine ? '⟳' : '👁'");
    expect(html).toContain("const dim = e.machine ? 'opacity:var(--opacity-dim);' : '';");
  });

  it('zero-initialises the new fields on every campaign accumulator', () => {
    // A missing key would make the row render "undefined" the first time a
    // campaign is seen; both accumulators (subject and label) seed it.
    const seeds = html.match(/\{ sent: 0, delivered: 0, opened: 0, openedHuman: 0, clicked: 0, delivered24: 0, opened24: 0, openedHuman24: 0, clicked24: 0 \}/g) || [];
    expect(seeds.length).toBe(2);
  });
});

describe('Per-User Averages w/w + m/m', () => {
  // Each average row carries its change vs 7d and 30d ago, computed from
  // admin_per_user_trend snapshots (now/week/month, external only) so both sides
  // of every delta share one definition. Spec: sql/2026-08-15-admin-per-user-trend.sql.
  const keys = ['watches', 'wears', 'price_checks', 'enhances', 'measurements', 'follows'];

  it('fetches the snapshots from the admin_per_user_trend RPC', () => {
    expect(html).toContain("db.rpc('admin_per_user_trend')");
  });

  it.each(keys)('the %s row passes trendSub into its sub slot', (key) => {
    expect(html).toContain(`null, trendSub('${key}'))`);
  });

  it('trendSub computes the % change in the average at 1 decimal for both windows', () => {
    const fn = html.match(/const trendSub = \(key\) => \{[\s\S]*?\n    \};/)[0];
    const trend = { now: { users: 514, watches: 1139 }, week: { users: 487, watches: 1087 }, month: { users: 415, watches: 892 } };
    const trendSub = new Function('trend', fn + ' return trendSub;')(trend);
    const out = trendSub('watches');
    expect(out).toContain('w/w');
    expect(out).toContain('m/m');
    expect(out).toContain('-0.7%'); // 2.2160 / 2.2320 - 1
    expect(out).toContain('+3.1%'); // 2.2160 / 2.1494 - 1
    expect(new Function('trend', fn + ' return trendSub;')({})('watches')).toBe('');
  });
});

describe('Admin stats cache (sql/2026-08-15-admin-stats-cache.sql)', () => {
  const CACHED = ['admin_dod_counts', 'admin_active_dau', 'admin_engine_stats', 'admin_per_user_trend',
    'admin_measurement_counts', 'admin_user_stats', 'admin_last_active',
    'admin_traffic_stats', 'admin_email_engagement', 'admin_email_clickthrough'];
  // The two email keys are the exception since 2026-11-13: the Traffic tab is
  // opened to review a send that just happened, and the 10-min pre-warm hid a
  // broadcast queued seconds after the last refresh. Both measure ~0.2 s forced.
  const FORCED = ['admin_email_engagement', 'admin_email_clickthrough'];
  it('every cached RPC reads the cache except the two email keys, which force', () => {
    for (const fn of CACHED) {
      if (FORCED.includes(fn)) {
        expect(html, fn).toContain(`db.rpc('${fn}', { p_force: true })`);
        expect(html, fn).not.toContain(`db.rpc('${fn}')`);
      } else {
        expect(html, fn).toContain(`db.rpc('${fn}')`);
        expect(html, fn).not.toContain(`db.rpc('${fn}', { p_force`);
      }
      expect(html, fn).not.toContain(`db.rpc('${fn}', cacheArgs)`);
    }
    expect(html).not.toContain('p_force: force');
  });
  it('no ↻ Refresh button forces a recompute; Retry still re-reads the cache', () => {
    expect(html).not.toContain('onclick="loadAdminStats(true)"');
    expect(html).not.toContain('onclick="renderAdminTraffic(true)"');
    expect(html).toContain('onclick="loadAdminStats()">↻ Retry');
  });
  it('no admin tab carries a ↻ Refresh button', () => {
    expect(html).not.toContain('↻ Refresh</button>');
  });
  it('the Usage tab starts all its query batches before awaiting the first', () => {
    const fn = html.slice(html.indexOf('async function loadAdminStats()'), html.indexOf('await idsP;'));
    expect(fn).toContain('const b2P = _adminStatsBatch2();');
    expect(fn).toContain('const b3P = _adminStatsBatch3(idsP);');
  });
  it('the Demo Measure card is gone from Admin → Traffic', () => {
    expect(html).not.toContain("db.rpc('admin_demo_measure_stats'");
    expect(html).not.toContain('Demo Measure (cap:');
  });
  it('the SQL wraps exactly those RPCs and keeps the live ones unwrapped', () => {
    const sql = readFileSync(join(__dirname, '..', 'sql', '2026-08-15-admin-stats-cache.sql'), 'utf8');
    for (const fn of CACHED) {
      expect(sql).toContain(`DROP FUNCTION IF EXISTS public.${fn}();`);
      expect(sql).toContain(`CREATE OR REPLACE FUNCTION public.${fn}(p_force boolean DEFAULT false)`);
    }
    for (const live of ['admin_broadcast_queue_status', 'admin_totals', 'admin_fact_counts']) {
      expect(sql).not.toContain(`FUNCTION public.${live}(p_force`);
    }
    // wrappers must be VOLATILE (default) — PostgREST runs STABLE fns read-only
    expect(sql).not.toMatch(/p_force boolean DEFAULT false\)\s*RETURNS[^;]*STABLE/);
  });
});

// 2026-12-09: the first open after a day away showed a day-old cache snapshot
// with nothing to say so, and Active (24h) read 0 (cached last_active times
// counted against Date.now()). sql/2026-12-09-admin-stats-snapshot-at.sql.
describe('Admin stale-snapshot note', () => {
  const sql = readFileSync(join(__dirname, '..', 'sql', '2026-12-09-admin-stats-snapshot-at.sql'), 'utf8');
  it('the snapshot RPC is admin-only, stamps a dashboard read, and is callable by authenticated only', () => {
    expect(sql).toMatch(/SECURITY DEFINER/);
    expect(sql).toMatch(/is_admin = true/);
    expect(sql).toMatch(/VALUES \('_dashboard_read'/);
    expect(sql).not.toMatch(/\bSTABLE\b\s*\n\s*SECURITY/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.admin_stats_snapshot_at\(text\[\]\) FROM PUBLIC, anon/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.admin_stats_snapshot_at\(text\[\]\) TO authenticated/);
  });
  it('both cached tabs ask for their snapshot time and watch it', () => {
    expect(html).toContain("db.rpc('admin_stats_snapshot_at', { p_keys: ADMIN_USAGE_CACHE_KEYS })");
    expect(html).toContain("db.rpc('admin_stats_snapshot_at', { p_keys: ADMIN_TRAFFIC_CACHE_KEYS })");
    expect(html).toContain("_adminWatchSnapshot('usage', el, ADMIN_USAGE_CACHE_KEYS, usageSnapAt, loadAdminStats)");
    expect(html).toContain("_adminWatchSnapshot('traffic', el, ADMIN_TRAFFIC_CACHE_KEYS, trafficSnapAt, renderAdminTraffic)");
  });
  it('the usage keys are cached keys the refresh job rewarms', () => {
    const keys = html.match(/const ADMIN_USAGE_CACHE_KEYS = \[([\s\S]*?)\];/)[1].match(/'([a-z_]+)'/g).map(k => k.slice(1, -1));
    const prewarm = readFileSync(join(__dirname, '..', 'sql', '2026-08-22-admin-stats-prewarm.sql'), 'utf8');
    for (const k of keys) expect(prewarm, k).toContain(`'${k}'`);
  });
  it('the note shows only when the snapshot is over 15 minutes old', () => {
    const src = html.match(/const ADMIN_STALE_MS = [^\n]+\n/)[0]
      + html.match(/function _adminSnapMs\(res\) \{[\s\S]*?\n\}/)[0] + '\n'
      + html.match(/function _adminStaleNote\(snapAt\) \{[\s\S]*?\n\}/)[0];
    const f = new Function('escHtml', '_shortAgo', src + '; return { _adminSnapMs, _adminStaleNote };')(s => s, () => '1d');
    expect(f._adminStaleNote(null)).toBe('');
    expect(f._adminStaleNote(Date.now() - 5 * 60000)).toBe('');
    const note = f._adminStaleNote(Date.now() - 24 * 3600000);
    expect(note).toContain('data-admin-stale');
    expect(note).toContain('Numbers from');
    expect(f._adminSnapMs({ data: '2026-12-08T05:00:00Z' })).toBe(Date.parse('2026-12-08T05:00:00Z'));
    expect(f._adminSnapMs({ error: { message: 'x' } })).toBe(null);
    expect(f._adminSnapMs(undefined)).toBe(null);
  });
  it('Active rows take the server counts (same snapshot as their deltas), client count only as fallback', () => {
    expect(html).toContain('const activeDau = _snap(dauDod.active_24h, 24 * 3600000);');
    expect(html).toContain('const activeWau = _snap(dauDod.active_7d, 7 * 24 * 3600000);');
    expect(html).toContain('const activeMau = _snap(dauDod.active_30d, 30 * 24 * 3600000);');
  });
});
