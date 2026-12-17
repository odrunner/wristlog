import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { describe, it, expect } from 'vitest';
import {
  campaignSubject, campaignGroupOf, CAMPAIGN_GROUP_LABELS,
  CAMPAIGN_FUNFACT_DRIP, CAMPAIGN_WINBACK_FUNFACT,
} from '../wrotate_test.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');

// Admin → Traffic → "By Campaign". Subjects that vary per recipient must
// collapse into one campaign bucket, and the notification buckets get their own
// section rather than being scattered through "Older campaigns".
//
// Reported 2026-07-19: mentions were landing in "Older campaigns" as individual
// per-actor rows because campaignSubject only collapsed comments and follows.
// Reported 2026-07-27: same class of bug for "X accepted your friend request"
// and for the personalized fun-fact subjects.

describe('campaignSubject — emails tagged with a message id', () => {
  it('lands a tagged email in the row its English subject used', () => {
    expect(campaignSubject('msg:follow')).toBe('Connections');
    expect(campaignSubject('msg:friend_accepted')).toBe('Connections');
    expect(campaignSubject('msg:comment_also')).toBe('Comments');
    expect(campaignSubject('msg:mention')).toBe('Mentions');
    expect(campaignSubject('msg:wear_reminder')).toBe("What's on your wrist today?");
  });
  it('keeps the recurring wear reminder in the Recurring group', () => {
    expect(campaignGroupOf(campaignSubject('msg:wear_reminder'), new Set()).group).toBe(3);
    expect(campaignGroupOf(campaignSubject('msg:mention'), new Set()).group).toBe(1);
  });
  it('files a translated onboarding drip under that day\'s English subject', () => {
    expect(campaignSubject('msg:drip_d1')).toBe('3 things you can do with WRotate');
    expect(campaignSubject('msg:drip_d3')).toBe('Add your first watch');
    expect(campaignSubject('msg:drip_d4')).toBe('A fun fact about your watch');
    expect(campaignSubject('msg:drip_d21')).toBe('Add a watch with one photo');
    expect(campaignGroupOf(campaignSubject('msg:drip_d7'), new Set()).group).toBe(0);
    expect(campaignSubject('msg:drip_d10')).toBe('Two photos show how your watch runs on your wrist');
    expect(campaignSubject('msg:wrist_test')).toBe('Wear test reminders');
    expect(campaignSubject('msg:wrist_test_expiring')).toBe('Wear test reminders');
    expect(campaignSubject('msg:drip_d2')).toBe('msg:drip_d2');
  });
  it('files an English drip under the same row as its subject (drips are tagged in every language)', () => {
    // run-campaign tags every drip drip_d<day> since 2026-12-05; before that only a translated one.
    // The untagged history of each drip is keyed by its English subject and must meet the tagged rows.
    const days = [1, 3, 4, 5, 6, 7, 9, 12, 14, 21];
    const subjects = [
      '3 things you can do with WRotate', 'Add your first watch', 'A fun fact about your Seiko SKX007',
      'What are your watches worth today?', 'Look up any watch', 'How accurate is your watch?',
      'See how every watch you own is running', 'Look up your own watch',
      'Let us fill in the details of your watches', 'Add a watch with one photo',
    ];
    days.forEach((d, i) => expect(campaignSubject(`msg:drip_d${d}`)).toBe(campaignSubject(subjects[i])));
  });
  it('names the broadcast, test and cohort ids', () => {
    expect(campaignSubject('msg:broadcast')).toBe('Broadcasts sent directly');
    expect(campaignSubject('msg:broadcast_test')).toBe('Broadcast tests');
    expect(campaignSubject('msg:cohort_blast')).toBe('Cohort emails');
    // none of them may land in Onboarding, Notifications or Recurring
    for (const k of ['broadcast', 'broadcast_test', 'cohort_blast']) expect(campaignGroupOf(campaignSubject('msg:' + k), new Set()).group).toBe(4);
  });
  it('keeps the two copies of the id table identical, and every id a sender uses is in it', () => {
    const table = src => { const at = src.indexOf('const CAMPAIGN_MSG_KEYS = {'); return src.slice(at, src.indexOf('\n};', at)); };
    const mirror = readFileSync(join(__dirname, '..', 'wrotate_test.js'), 'utf8');
    expect(table(mirror)).toBe(table(html));
    const fn = f => readFileSync(join(__dirname, '..', 'supabase', 'functions', f), 'utf8');
    const ids = [
      ...fn('send-broadcast/lib.ts').matchAll(/_MSG_KEY = "([a-z_0-9]+)"/g),
      ...fn('run-campaign/lib.ts').matchAll(/: "(cohort_blast)"/g),
    ].map(m => m[1]);
    expect(ids.sort()).toEqual(['broadcast', 'broadcast_test', 'cohort_blast']);
    for (const id of ids) expect(table(html)).toMatch(new RegExp(`\\b${id}: '`));
  });
  it('every send in the campaign and broadcast functions carries an id', () => {
    const fn = f => readFileSync(join(__dirname, '..', 'supabase', 'functions', f), 'utf8');
    const sb = fn('send-broadcast/index.ts');
    // three send sites: the drain, the direct send, the test send
    expect((sb.match(/msgKey: BROADCAST_MSG_KEY,/g) || []).length).toBe(2);
    expect((sb.match(/msgKey: BROADCAST_TEST_MSG_KEY/g) || []).length).toBe(1);
    expect((sb.match(/\bsendBatch\(|\bsendProviderEmail\(/g) || []).length).toBe(3);
    const rc = fn('run-campaign/index.ts');
    expect((rc.match(/\bsendBatch\(/g) || []).length).toBe(1);
    expect(rc).toMatch(/msgKey: campaignMsgKey\(campaign\),/);
    expect(rc).not.toMatch(/loc \? \{ msgKey/);
  });
  it('shows an unknown id as itself rather than guessing', () => {
    expect(campaignSubject('msg:brand_new')).toBe('msg:brand_new');
  });
  it('is not fooled by an inherited property name', () => {
    expect(campaignSubject('msg:constructor')).toBe('msg:constructor');
  });
});

describe('campaignSubject', () => {
  it('collapses mentions into one bucket', () => {
    expect(campaignSubject('masont mentioned you')).toBe('Mentions');
    expect(campaignSubject('Call me T mentioned you')).toBe('Mentions');
  });

  it('collapses comments into one bucket', () => {
    expect(campaignSubject('SA commented on your post')).toBe('Comments');
    expect(campaignSubject('SA also commented')).toBe('Comments');
    expect(campaignSubject('masont also commented')).toBe('Comments');
  });

  it('collapses the whole follow graph into Connections', () => {
    expect(campaignSubject('masont wants to follow you')).toBe('Connections');
    expect(campaignSubject('8w46fyrtgg wants to follow you')).toBe('Connections');
    expect(campaignSubject('Dan started following you')).toBe('Connections');
    expect(campaignSubject('SA accepted your follow request')).toBe('Connections');
  });

  it('collapses friend/close-friend requests into Connections too', () => {
    // Regression: "accepted your friend request" contains neither 'follow' nor
    // 'close friend', so it escaped into "Older campaigns" as a 1-delivered row.
    expect(campaignSubject('Dan accepted your friend request')).toBe('Connections');
    expect(campaignSubject('Timur accepted your friend request')).toBe('Connections');
    expect(campaignSubject('OD sent a close friend request')).toBe('Connections');
    expect(campaignSubject('Timur added you as a close friend')).toBe('Connections');
  });

  it('collapses the personalized fun-fact drip subjects', () => {
    expect(campaignSubject('A fun fact about your Seiko Sekonda')).toBe(CAMPAIGN_FUNFACT_DRIP);
    expect(campaignSubject('A fun fact about the Omega Speedmaster')).toBe(CAMPAIGN_FUNFACT_DRIP);
  });

  it('keeps the win-back broadcast separate from the fun-fact drip', () => {
    // Both subjects contain "fun fact about" — an unanchored match would merge
    // two genuinely different campaigns into one row.
    const winback = 'Your watches miss you — here’s a fun fact about the Omega Speedmaster';
    expect(campaignSubject(winback)).toBe(CAMPAIGN_WINBACK_FUNFACT);
    expect(campaignSubject(winback)).not.toBe(CAMPAIGN_FUNFACT_DRIP);
  });

  it('leaves real campaign subjects untouched', () => {
    expect(campaignSubject('Add your first watch')).toBe('Add your first watch');
    expect(campaignSubject('A massive upgrade to measurement accuracy'))
      .toBe('A massive upgrade to measurement accuracy');
    expect(campaignSubject('Start tracking your wears')).toBe('Start tracking your wears');
  });

  it('tolerates null / empty', () => {
    expect(campaignSubject(null)).toBe(null);
    expect(campaignSubject('')).toBe('');
  });
});

describe('campaignGroupOf', () => {
  const ONBOARDING = [
    '3 things you can do with WRotate',
    'Add your first watch',
    CAMPAIGN_FUNFACT_DRIP,
    'What are your watches worth today?',
    'Look up any watch',
    'How accurate is your watch?',
    'See how every watch you own is running',
    'Two photos show how your watch runs on your wrist',
    'Look up your own watch',
    'Let us fill in the details of your watches',
  ];

  it('puts the onboarding drips in group 0, in order', () => {
    ONBOARDING.forEach((s, i) => {
      expect(campaignGroupOf(s).group).toBe(0);
      expect(campaignGroupOf(s).rank).toBe(i);
    });
  });

  it('makes the fun-fact drip an onboarding slot, not an Older campaign', () => {
    // email_campaigns "Onboarding 2 — Start your streak" (active) replaced the
    // retired "Start tracking your wears". Rank 2 = day 3 in the expanded
    // 1/2/3/5/7/10/14/21 schedule.
    expect(campaignGroupOf(campaignSubject('A fun fact about your Seiko Sekonda')))
      .toEqual({ group: 0, rank: 2 });
  });

  it('retires "Start tracking your wears" to Older campaigns', () => {
    expect(campaignGroupOf('Start tracking your wears').group).toBe(4);
  });

  it('puts Connections, Comments and Mentions together in the notifications group', () => {
    for (const s of ['Connections', 'Comments', 'Mentions']) {
      expect(campaignGroupOf(s).group).toBe(1);
    }
  });

  it('orders the notification buckets Connections, Comments, Mentions', () => {
    expect(campaignGroupOf('Connections').rank).toBe(0);
    expect(campaignGroupOf('Comments').rank).toBe(1);
    expect(campaignGroupOf('Mentions').rank).toBe(2);
  });

  it('puts a broadcast in group 2 only while it has pending queue rows', () => {
    const subj = 'Your watch has more to tell you — meet the Pro V2 engine (beta)';
    expect(campaignGroupOf(subj, new Set([subj])).group).toBe(2);
    // Drained: no pending rows, so it falls through to "Older campaigns"
    // instead of claiming the in-progress section forever.
    expect(campaignGroupOf(subj, new Set()).group).toBe(4);
    expect(campaignGroupOf(subj).group).toBe(4);
  });

  it('matches an in-flight broadcast by its queue label', () => {
    // Broadcasts are keyed by broadcast_queue.label — the name the send was
    // given — not by the per-recipient rendered subject.
    const active = new Set(['Your watches miss you — here’s a fun fact about {{watchPhrase}}']);
    expect(campaignGroupOf('Your watches miss you — here’s a fun fact about {{watchPhrase}}', active).group).toBe(2);
  });

  it('a broadcast label sharing a drip prefix is NOT absorbed into Onboarding', () => {
    // Regression guard. "A fun fact about {{watchPhrase}}" was a live broadcast
    // (232 pending) that never appeared in By Campaign: its per-recipient
    // subjects normalized to CAMPAIGN_FUNFACT_DRIP, and campaignGroupOf checks
    // CAMPAIGN_ONBOARDING before activeKeys — so a 266-email send vanished into
    // the day-3 drip row while "Broadcast — in progress" rendered empty.
    const LABEL = 'A fun fact about {{watchPhrase}}';
    const active = new Set([LABEL]);
    expect(campaignGroupOf(LABEL, active).group).toBe(2);
    // The trap: normalizing the label first collapses it onto the drip key.
    expect(campaignSubject(LABEL)).toBe(CAMPAIGN_FUNFACT_DRIP);
    expect(campaignGroupOf(campaignSubject(LABEL), active).group).toBe(0);
    // Drained: falls through to "Older campaigns", still on its own row.
    expect(campaignGroupOf(LABEL, new Set()).group).toBe(4);
  });

  it('files the daily wear reminder under Recurring, not Older campaigns', () => {
    // Regression guard. "What's on your wrist today?" is send-wear-reminders'
    // subject — fired hourly by cron, delivered at each user's local 5pm, so it
    // sends every day, forever. It has no broadcast_queue rows, so nothing could
    // ever promote it out of group 4: it sat in "Older campaigns" logging fresh
    // sends daily (13 of the last 14 days) while filed as history.
    expect(campaignGroupOf("What's on your wrist today?").group).toBe(3);
    expect(campaignGroupOf("What's on your wrist today?", new Set()).group).toBe(3);
  });

  it('an in-flight broadcast still outranks the recurring list', () => {
    // activeKeys is checked first: losing sight of a draining send is the worse
    // failure, so a label collision resolves to "in progress", not "Recurring".
    const subj = "What's on your wrist today?";
    expect(campaignGroupOf(subj, new Set([subj])).group).toBe(2);
  });

  it('the reminder survives the one-inbox filter that only applies to group 4', () => {
    // The filter drops group-4 rows with <=1 delivery; a recurring send sits in
    // group 3, so a quiet day cannot make it disappear from the list.
    expect(campaignGroupOf("What's on your wrist today?").group).not.toBe(4);
  });

  it('drops everything else into "Older campaigns"', () => {
    expect(campaignGroupOf('3 new things in WRotate since you joined').group).toBe(4);
    expect(campaignGroupOf('A massive upgrade to measurement accuracy').group).toBe(4);
  });

  it('mentions no longer land in Older campaigns', () => {
    expect(campaignGroupOf(campaignSubject('masont mentioned you')).group).not.toBe(4);
  });

  it('labels the notifications group distinctly', () => {
    expect(CAMPAIGN_GROUP_LABELS).toHaveLength(5);
    expect(CAMPAIGN_GROUP_LABELS[1]).toMatch(/notification/i);
    expect(CAMPAIGN_GROUP_LABELS[3]).toMatch(/recurring/i);
    expect(CAMPAIGN_GROUP_LABELS[4]).toMatch(/older/i);
  });
});

// mirror-drift.test.js can't byte-compare an array literal, so guard the two
// copies of the label list and the notification bucket list here instead.
describe('index.html mirrors the campaign constants', () => {
  const arrayIn = (name) => {
    const m = html.match(new RegExp(`const ${name}\\s*=\\s*\\[([\\s\\S]*?)\\]`));
    if (!m) return null;
    return m[1].split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
  };

  it('CAMPAIGN_GROUP_LABELS matches wrotate_test.js', () => {
    expect(arrayIn('CAMPAIGN_GROUP_LABELS')).toEqual(CAMPAIGN_GROUP_LABELS);
  });

  it('the collapsed campaign keys match wrotate_test.js', () => {
    // Plain string consts, so mirror-drift.test.js can only assert they exist in
    // both files (ADAPTED). Compare the values here: a drifted key would split
    // one campaign into two rows, or merge two into one.
    const stringIn = (name) => {
      const m = html.match(new RegExp(`const ${name}\\s*=\\s*'([^']*)'`));
      return m ? m[1] : null;
    };
    expect(stringIn('CAMPAIGN_FUNFACT_DRIP')).toBe(CAMPAIGN_FUNFACT_DRIP);
    expect(stringIn('CAMPAIGN_WINBACK_FUNFACT')).toBe(CAMPAIGN_WINBACK_FUNFACT);
  });

  it('the notification bucket list is Connections/Comments/Mentions', () => {
    expect(arrayIn('CAMPAIGN_NOTIFICATIONS')).toEqual(['Connections', 'Comments', 'Mentions']);
  });

  it('the recurring list carries the wear-reminder subject verbatim', () => {
    // Must match send-wear-reminders/lib.ts byte for byte — a typo silently
    // drops the reminder back into "Older campaigns" with no test failure.
    expect(arrayIn('CAMPAIGN_RECURRING')).toEqual(["What's on your wrist today?"]);
  });

  it('the third onboarding slot is the fun-fact drip constant, not a retired subject', () => {
    expect(arrayIn('CAMPAIGN_ONBOARDING')[2]).toBe('CAMPAIGN_FUNFACT_DRIP');
  });

  it('onboarding lists all eleven drips in send order', () => {
    // Order is the display order in the admin Onboarding group — the numbering
    // ("8. Add a watch with one photo") comes from this array's index, so a drip added
    // to email_campaigns but not here renders as an unnumbered "Older campaign".
    // Days 1, 3, 4, 5, 6, 7, 9, 10, 12, 14, 21 (day 10, the wear test, is off until its launch).
    expect(arrayIn('CAMPAIGN_ONBOARDING')).toEqual([
      '3 things you can do with WRotate',
      'Add your first watch',
      'CAMPAIGN_FUNFACT_DRIP',
      'What are your watches worth today?',
      'Look up any watch',
      'How accurate is your watch?',
      'See how every watch you own is running',
      'Two photos show how your watch runs on your wrist',
      'Look up your own watch',
      'Let us fill in the details of your watches',
      'Add a watch with one photo',
    ]);
  });

  it('no hardcoded in-flight broadcast list survives', () => {
    // A finished broadcast should drop out on its own (pending hits zero), with
    // nobody editing an array.
    expect(html).not.toContain('CAMPAIGN_ACTIVE_BROADCASTS');
  });

  it('renderEmailEngagement uses the shared helpers, not a local copy', () => {
    const start = html.indexOf('function renderEmailEngagement(');
    const fn = html.slice(start, html.indexOf('\n}\n', start));
    expect(fn).toContain('campaignGroupOf(');
    expect(fn).not.toMatch(/const campaignSubject\s*=/);
    // The old subject-regex filter is gone; the RPC filters by recipient now.
    expect(fn).not.toContain('weekly measurements|weekly analysis');
    // In-progress comes from the queue, via the RPC's label-keyed broadcasts.
    expect(fn).toContain('data.broadcasts');
    // The label must reach campaignGroupOf raw. Normalizing it through
    // campaignSubject is the bug that hid the fun-fact broadcast.
    expect(fn).not.toMatch(/campaignSubject\(\s*b\.label/);
  });
});

// Admin → Campaigns. The tab shows live drips. Retired ones can't be deleted —
// email_campaign_sends FKs to them and holds the real delivery history — so they
// carry is_archived and drop out of the list instead.
describe('Campaigns tab card filter', () => {
  const m = html.match(/const drips = _campaignsData\.filter\(([\s\S]*?)\);\n/);
  const keep = eval(m[1]);

  it('keeps live drips', () => {
    expect(keep({ campaign_type: 'drip', is_archived: false })).toBe(true);
  });

  it('drops archived drips', () => {
    expect(keep({ campaign_type: 'drip', is_archived: true })).toBe(false);
  });

  it('still drops cohort blasts, archived or not', () => {
    expect(keep({ campaign_type: 'cohort_blast', is_archived: false })).toBe(false);
    expect(keep({ campaign_type: 'cohort_blast', is_archived: true })).toBe(false);
  });

  it('keeps rows predating the column, where is_archived is undefined', () => {
    expect(keep({ campaign_type: 'drip' })).toBe(true);
  });
});
