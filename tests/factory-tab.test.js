// Admin → Factory tab (AI factory, Phase 1): the status line and the three lists.
// Both helpers are VERBATIM mirrors of index.html (tests/mirror-drift.test.js).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { factoryStatusLine, factoryGroups, factoryWorking, factoryClock, factoryStatusLabel, factoryPrUrl, factoryItemNote, factoryPlanSteps, FACTORY_STATUS_LABELS, _adminTimeAgo,
  factoryShipLine, factoryShippedBy, factoryAutoShip, factoryCanDropShipping, factoryIsOld } from '../wrotate_test.js';

const NOW = Date.parse('2026-12-19T12:00:00Z');
const ago = mins => new Date(NOW - mins * 60000).toISOString();
const ahead = mins => new Date(NOW + mins * 60000).toISOString();
// A stand-in for the viewer's clock, so the expected text does not depend on the time zone.
const clock = ms => 'T' + new Date(ms).toISOString().slice(11, 16);
const list = (state = {}, today = {}) => ({
  state: { paused: false, max_builds: null, heartbeat_at: ago(3), auth_ok: true, ...state },
  today: { builds: 2, max_builds: null, ...today },
});

describe('factoryStatusLine', () => {
  it('reads the brief example: checked in, signed in, builds today', () => {
    expect(factoryStatusLine(list(), NOW)).toEqual({ text: 'Factory checked in 3 minutes ago. Signed in. Today: 2 builds.', warn: false });
  });

  it('counts against the cap when one is set', () => {
    expect(factoryStatusLine(list({ max_builds: 3 }, { max_builds: 3 }), NOW).text).toBe('Factory checked in 3 minutes ago. Signed in. Today: 2 of 3 builds.');
    // today.max_builds missing: the state row's cap is used
    expect(factoryStatusLine(list({ max_builds: 1 }, { max_builds: undefined, builds: 0 }), NOW).text).toBe('Factory checked in 3 minutes ago. Signed in. Today: 0 of 1 build.');
  });

  it('says build in the singular for one', () => {
    expect(factoryStatusLine(list({}, { builds: 1 }), NOW).text).toBe('Factory checked in 3 minutes ago. Signed in. Today: 1 build.');
  });

  it('words the time since the check-in', () => {
    const at = mins => factoryStatusLine(list({ heartbeat_at: ago(mins) }), NOW).text.split('. ')[0];
    expect(at(0)).toBe('Factory checked in just now');
    expect(at(1)).toBe('Factory checked in 1 minute ago');
    expect(at(59)).toBe('Factory checked in 59 minutes ago');
    expect(at(60)).toBe('Factory checked in 1 hour ago');
    expect(at(150)).toBe('Factory checked in 2 hours ago');
    expect(at(2880)).toBe('Factory checked in 2 days ago');
    // a heartbeat a little ahead of this device's clock reads as just now
    expect(factoryStatusLine(list({ heartbeat_at: new Date(NOW + 90000).toISOString() }), NOW).text).toMatch(/^Factory checked in just now\./);
  });

  it('warns once the check-in is older than 15 minutes', () => {
    expect(factoryStatusLine(list({ heartbeat_at: ago(15) }), NOW).warn).toBe(false);
    expect(factoryStatusLine(list({ heartbeat_at: ago(16) }), NOW).warn).toBe(true);
  });

  it('warns when the factory never checked in', () => {
    const s = factoryStatusLine(list({ heartbeat_at: null, auth_ok: null }), NOW);
    expect(s).toEqual({ text: 'The factory has not checked in yet. Today: 2 builds.', warn: true });
    expect(factoryStatusLine(list({ heartbeat_at: 'not a time' }), NOW).warn).toBe(true);
  });

  it('warns when the factory could not sign in to Claude', () => {
    expect(factoryStatusLine(list({ auth_ok: false }), NOW)).toEqual({ text: 'Factory checked in 3 minutes ago. The factory could not sign in to Claude. Today: 2 builds.', warn: true });
  });

  it('warns when paused', () => {
    expect(factoryStatusLine(list({ paused: true }), NOW)).toEqual({ text: 'Factory checked in 3 minutes ago. Paused. Signed in. Today: 2 builds.', warn: true });
  });

  it('copes with no data at all', () => {
    expect(factoryStatusLine(null, NOW)).toEqual({ text: 'The factory has not checked in yet. Today: 0 builds.', warn: true });
    expect(factoryStatusLine({}, NOW).text).toBe('The factory has not checked in yet. Today: 0 builds.');
  });
});

describe('factoryStatusLine: plan-limit wait, runner note, unknown sign-in, a plan running', () => {
  it('names the end of a plan-limit wait in the viewer clock and warns', () => {
    expect(factoryStatusLine(list({ backoff_until: ahead(40) }), NOW, false, clock)).toEqual({
      text: 'Factory checked in 3 minutes ago. Waiting for the plan limit until T12:40. Signed in. Today: 2 builds.', warn: true });
  });

  it('says nothing about a wait that is over, missing or unreadable', () => {
    for (const backoff_until of [ago(1), new Date(NOW).toISOString(), null, 'not a time']) {
      expect(factoryStatusLine(list({ backoff_until }), NOW, false, clock)).toEqual({
        text: 'Factory checked in 3 minutes ago. Signed in. Today: 2 builds.', warn: false });
    }
  });

  it("uses the viewer's 24-hour clock when no formatter is passed", () => {
    const until = ahead(40);
    expect(factoryStatusLine(list({ backoff_until: until }), NOW).text).toContain('until ' + factoryClock(Date.parse(until)) + '.');
  });

  it("appends the runner's note and warns", () => {
    const note = 'The last tick stopped on an error; factory.log on the Mac Mini has the details.';
    expect(factoryStatusLine(list({ note }), NOW)).toEqual({
      text: 'Factory checked in 3 minutes ago. Signed in. Today: 2 builds. ' + note, warn: true });
  });

  it('ignores a blank note or one that is not text', () => {
    for (const note of ['   ', '', 5, null, { a: 1 }]) {
      expect(factoryStatusLine(list({ note }), NOW)).toEqual({ text: 'Factory checked in 3 minutes ago. Signed in. Today: 2 builds.', warn: false });
    }
  });

  it('prints nothing about sign-in while it is unknown, and does not warn for it', () => {
    expect(factoryStatusLine(list({ auth_ok: null }), NOW)).toEqual({ text: 'Factory checked in 3 minutes ago. Today: 2 builds.', warn: false });
    expect(factoryStatusLine(list({ auth_ok: undefined }), NOW).warn).toBe(false);
  });

  it('while a plan runs: "Working on a plan." in place of the check-in, and no warning for its age', () => {
    expect(factoryStatusLine(list({ heartbeat_at: ago(18) }), NOW, 'planning')).toEqual({ text: 'Working on a plan. Signed in. Today: 2 builds.', warn: false });
    expect(factoryStatusLine(list({ heartbeat_at: null }), NOW, 'planning').warn).toBe(false);
    // the other warnings still count
    expect(factoryStatusLine(list({ heartbeat_at: ago(18), paused: true }), NOW, 'planning').warn).toBe(true);
    expect(factoryStatusLine(list({ heartbeat_at: ago(18), auth_ok: false }), NOW, 'planning').warn).toBe(true);
    // not working: the same heartbeat warns
    expect(factoryStatusLine(list({ heartbeat_at: ago(18) }), NOW, false).warn).toBe(true);
  });

  it('while a build, a review or a release runs: says which, and no warning for the check-in age', () => {
    expect(factoryStatusLine(list({ heartbeat_at: ago(80) }), NOW, 'building')).toEqual({ text: 'Building a change. Signed in. Today: 2 builds.', warn: false });
    expect(factoryStatusLine(list({ heartbeat_at: ago(18) }), NOW, 'reviewing')).toEqual({ text: 'Reviewing a change. Signed in. Today: 2 builds.', warn: false });
    expect(factoryStatusLine(list({ heartbeat_at: ago(25) }), NOW, 'shipping')).toEqual({ text: 'Putting a change live. Signed in. Today: 2 builds.', warn: false });
    // any other truthy value still counts as working, in general words
    expect(factoryStatusLine(list({ heartbeat_at: ago(18) }), NOW, true)).toEqual({ text: 'Working. Signed in. Today: 2 builds.', warn: false });
    // '' (what factoryWorking gives when nothing runs): the check-in line and its warning
    expect(factoryStatusLine(list({ heartbeat_at: ago(18) }), NOW, '').warn).toBe(true);
  });

  it('keeps one order: check-in, paused, wait or sign-in then retry, builds, note', () => {
    expect(factoryStatusLine(list({ paused: true, backoff_until: ahead(90), note: 'Disk full.' }), NOW, false, clock).text)
      .toBe('Factory checked in 3 minutes ago. Paused. Waiting for the plan limit until T13:30. Signed in. Today: 2 builds. Disk full.');
    expect(factoryStatusLine(list({ paused: true, backoff_until: ahead(90), auth_ok: false, note: 'Disk full.' }), NOW, false, clock).text)
      .toBe('Factory checked in 3 minutes ago. Paused. The factory could not sign in to Claude. Trying again at T13:30. Today: 2 builds. Disk full.');
  });
});

describe('factoryStatusLine: a failed sign-in (Phase 2)', () => {
  it('says the factory could not sign in and when it tries again, never "plan limit"', () => {
    const s = factoryStatusLine(list({ auth_ok: false, backoff_until: ahead(40) }), NOW, false, clock);
    expect(s).toEqual({ text: 'Factory checked in 3 minutes ago. The factory could not sign in to Claude. Trying again at T12:40. Today: 2 builds.', warn: true });
    expect(s.text).not.toContain('plan limit');
  });

  it('gives no retry time when the wait is over, missing or unreadable', () => {
    for (const backoff_until of [ago(1), new Date(NOW).toISOString(), null, 'not a time']) {
      expect(factoryStatusLine(list({ auth_ok: false, backoff_until }), NOW, false, clock)).toEqual({
        text: 'Factory checked in 3 minutes ago. The factory could not sign in to Claude. Today: 2 builds.', warn: true });
    }
  });

  it("uses the viewer's 24-hour clock for the retry when no formatter is passed", () => {
    const until = ahead(40);
    expect(factoryStatusLine(list({ auth_ok: false, backoff_until: until }), NOW).text).toContain('Trying again at ' + factoryClock(Date.parse(until)) + '.');
  });

  it('keeps the plan-limit wording while the sign-in is fine or not known', () => {
    for (const auth_ok of [true, null, undefined]) {
      const s = factoryStatusLine(list({ auth_ok, backoff_until: ahead(40) }), NOW, false, clock);
      expect(s.text).toContain('Waiting for the plan limit until T12:40.');
      expect(s.text).not.toContain('Trying again');
      expect(s.text).not.toContain('could not sign in');
      expect(s.warn).toBe(true);
    }
  });

  it('while a plan runs, a refused sign-in still shows and warns', () => {
    expect(factoryStatusLine(list({ auth_ok: false, backoff_until: ahead(5) }), NOW, 'planning', clock)).toEqual({
      text: 'Working on a plan. The factory could not sign in to Claude. Trying again at T12:05. Today: 2 builds.', warn: true });
  });
});

describe('factoryStatusLine: a machine wait is not the plan limit', () => {
  it('says no plan-limit sentence when the note starts with "Waiting 15 minutes", and still warns', () => {
    const note = 'Waiting 15 minutes: the build folder could not be made.';
    expect(factoryStatusLine(list({ backoff_until: ahead(15), note }), NOW, false, clock)).toEqual({
      text: 'Factory checked in 3 minutes ago. Signed in. Today: 2 builds. ' + note, warn: true });
  });

  it('keeps the plan-limit sentence beside any other note', () => {
    const s = factoryStatusLine(list({ backoff_until: ahead(15), note: 'Disk full.' }), NOW, false, clock);
    expect(s.text).toBe('Factory checked in 3 minutes ago. Waiting for the plan limit until T12:15. Signed in. Today: 2 builds. Disk full.');
  });
});

describe('factoryItemNote', () => {
  it("shows the runner's sentence on stuck, ready, reviewing, shipping, dropped and live items", () => {
    for (const status of ['stuck', 'ready', 'reviewing', 'shipping', 'dropped', 'live']) {
      expect(factoryItemNote({ status, last_error: '  GitHub would not merge it.  ' })).toBe('GitHub would not merge it.');
    }
  });

  it('shows nothing on the other statuses, where an old sentence has been answered', () => {
    for (const status of ['idea', 'planning', 'planned', 'queued', 'building', 'undo', 'nonsense', undefined]) {
      expect(factoryItemNote({ status, last_error: 'Old.' })).toBe('');
    }
  });

  it('shows nothing for a missing item or a sentence that is not text', () => {
    expect(factoryItemNote(null)).toBe('');
    expect(factoryItemNote(undefined)).toBe('');
    for (const last_error of [null, undefined, 5, { a: 1 }]) expect(factoryItemNote({ status: 'stuck', last_error })).toBe('');
    expect(factoryItemNote({ status: 'stuck', last_error: '   ' })).toBe('');
  });
});

describe('factoryPlanSteps', () => {
  it('numbers the steps as the pull request does, one line each', () => {
    expect(factoryPlanSteps({ steps: ['Add the button.', '  Test\n it   twice. '] })).toEqual(['1. Add the button.', '2. Test it twice.']);
  });

  it('leaves out blank steps and steps that are not text, and numbers what is left', () => {
    expect(factoryPlanSteps({ steps: ['', 'One.', 5, null, '  \n ', { a: 1 }, 'Two.'] })).toEqual(['1. One.', '2. Two.']);
  });

  it('gives no steps for a missing plan or a plan without a list', () => {
    for (const plan of [null, undefined, {}, { steps: 'one' }, { steps: null }]) expect(factoryPlanSteps(plan)).toEqual([]);
  });
});

describe('factoryStatusLabel', () => {
  it('says plainly where a reviewing item is: waiting for review, being reviewed, waiting for the tests', () => {
    const started = ago(3);
    // No start time and no pull request: the reviewer has not started yet.
    expect(factoryStatusLabel({ status: 'reviewing', pr_url: null, step_started_at: null })).toBe('Waiting for review');
    expect(factoryStatusLabel({ status: 'reviewing' })).toBe('Waiting for review');
    // A start time: the reviewer is reading it.
    expect(factoryStatusLabel({ status: 'reviewing', pr_url: null, step_started_at: started })).toBe('Being reviewed');
    // A GitHub pull request: its tests run there, with or without a start time.
    const PR = 'https://github.com/odrunner/wristlog/pull/9';
    expect(factoryStatusLabel({ status: 'reviewing', pr_url: PR, step_started_at: null })).toBe('Waiting for the tests on GitHub');
    expect(factoryStatusLabel({ status: 'reviewing', pr_url: PR, step_started_at: started })).toBe('Waiting for the tests on GitHub');
  });

  it('a pull request link that fails the GitHub test does not count as waiting for the tests', () => {
    for (const pr_url of ['   ', 5, 'http://github.com/x/y/pull/1', 'https://example.com/pull/1']) {
      expect(factoryStatusLabel({ status: 'reviewing', pr_url, step_started_at: ago(3) })).toBe('Being reviewed');
      expect(factoryStatusLabel({ status: 'reviewing', pr_url })).toBe('Waiting for review');
    }
  });

  it('reads every other status from the label list, a pull request or not', () => {
    for (const status of Object.keys(FACTORY_STATUS_LABELS)) {
      if (status === 'reviewing') continue;
      expect(factoryStatusLabel({ status, pr_url: 'https://github.com/odrunner/wristlog/pull/9' })).toBe(FACTORY_STATUS_LABELS[status]);
    }
    expect(factoryStatusLabel({ status: 'building' })).toBe('Being built');
    expect(factoryStatusLabel({ status: 'planning' })).toBe('Being planned');
  });

  it('shows an unknown status as it is, and nothing for no status', () => {
    expect(factoryStatusLabel({ status: 'mystery' })).toBe('mystery');
    expect(factoryStatusLabel({ status: 'toString' })).toBe('toString');
    expect(factoryStatusLabel({})).toBe('');
    expect(factoryStatusLabel(null)).toBe('');
  });
});

describe('factoryPrUrl', () => {
  const URL = 'https://github.com/odrunner/wristlog/pull/7';

  it('gives the GitHub link from review onwards: reviewing, ready, shipping, live, stuck', () => {
    for (const status of ['reviewing', 'ready', 'shipping', 'live', 'stuck']) {
      expect(factoryPrUrl({ status, pr_url: URL })).toBe(URL);
    }
  });

  it('gives nothing for any other status', () => {
    for (const status of ['idea', 'planning', 'planned', 'queued', 'building', 'dropped', 'mystery', undefined]) {
      expect(factoryPrUrl({ status, pr_url: URL })).toBe('');
    }
  });

  it('gives nothing for a link that is missing, not text, or not on GitHub', () => {
    for (const pr_url of [null, undefined, '', 7, 'http://github.com/x/y/pull/1', 'https://github.com.evil.example/x', 'javascript:alert(1)', ' https://github.com/x/y/pull/1']) {
      expect(factoryPrUrl({ status: 'ready', pr_url })).toBe('');
    }
    expect(factoryPrUrl(null)).toBe('');
  });
});

describe('factoryWorking', () => {
  const step = (status, mins, more = {}) => ({ status, step_started_at: mins == null ? null : ago(mins), ...more });
  const PR = 'https://github.com/odrunner/wristlog/pull/9';

  it('names a plan that started under 20 minutes ago (the planner limit is 15)', () => {
    expect(factoryWorking([step('planning', 0)], NOW)).toBe('planning');
    expect(factoryWorking([{ status: 'idea' }, step('planning', 19)], NOW)).toBe('planning');
  });

  it('gives nothing for a plan from 20 minutes, without a start time, or for a status with no step', () => {
    expect(factoryWorking([step('planning', 20)], NOW)).toBe('');
    expect(factoryWorking([step('planning', 45)], NOW)).toBe('');
    expect(factoryWorking([step('planning', null)], NOW)).toBe('');
    expect(factoryWorking([{ status: 'planning', step_started_at: 'not a time' }], NOW)).toBe('');
    for (const status of ['idea', 'planned', 'queued', 'ready', 'live', 'stuck', 'dropped']) {
      expect(factoryWorking([step(status, 2)], NOW)).toBe('');
    }
  });

  it('names a build under 95 minutes (the build limit is 90), so a long build is no stale check-in', () => {
    expect(factoryWorking([step('building', 2)], NOW)).toBe('building');
    expect(factoryWorking([step('building', 80)], NOW)).toBe('building');
    expect(factoryWorking([step('building', 94)], NOW)).toBe('building');
    expect(factoryWorking([step('building', 95)], NOW)).toBe('');
    expect(factoryWorking([step('building', null)], NOW)).toBe('');
  });

  it('names a review under 25 minutes (limit 20) only while no pull request waits for its tests', () => {
    expect(factoryWorking([step('reviewing', 2)], NOW)).toBe('reviewing');
    expect(factoryWorking([step('reviewing', 24, { pr_url: null })], NOW)).toBe('reviewing');
    expect(factoryWorking([step('reviewing', 25)], NOW)).toBe('');
    // waiting for its reviewer: not started
    expect(factoryWorking([step('reviewing', null)], NOW)).toBe('');
    // waiting for GitHub's tests is not the factory working
    expect(factoryWorking([step('reviewing', 2, { pr_url: PR })], NOW)).toBe('');
    // a link that fails the GitHub test is no pull request
    expect(factoryWorking([step('reviewing', 2, { pr_url: 'https://example.com/pull/1' })], NOW)).toBe('reviewing');
  });

  it('names a release under 35 minutes (limit 30), pull request or not', () => {
    expect(factoryWorking([step('shipping', 2, { pr_url: PR })], NOW)).toBe('shipping');
    expect(factoryWorking([step('shipping', 34)], NOW)).toBe('shipping');
    expect(factoryWorking([step('shipping', 35)], NOW)).toBe('');
    expect(factoryWorking([step('shipping', null)], NOW)).toBe('');
  });

  it('names the first item at work when several are', () => {
    expect(factoryWorking([step('building', 200), step('reviewing', 3), step('planning', 1)], NOW)).toBe('reviewing');
  });

  it('copes with no list and empty rows', () => {
    expect(factoryWorking(null, NOW)).toBe('');
    expect(factoryWorking({}, NOW)).toBe('');
    expect(factoryWorking([null, undefined], NOW)).toBe('');
  });
});

describe('factoryClock', () => {
  it('gives the local time as HH:MM on a 24-hour clock', () => {
    expect(factoryClock(new Date(2026, 11, 19, 7, 5).getTime())).toBe('07:05');
    expect(factoryClock(new Date(2026, 11, 19, 23, 59).getTime())).toBe('23:59');
    expect(factoryClock(new Date(2026, 11, 19, 0, 0).getTime())).toBe('00:00');
    expect(factoryClock(new Date(2026, 11, 19, 13, 30).getTime())).toBe('13:30');
  });
});

describe('factoryGroups', () => {
  const it_ = (id, status, created_at) => ({ id, status, created_at });

  it('puts each status in its list, newest first', () => {
    const g = factoryGroups([
      it_('a', 'planned', '2026-12-19T10:00:00+00:00'), it_('b', 'ready', '2026-12-19T11:00:00+00:00'),
      it_('c', 'idea', '2026-12-19T09:00:00+00:00'), it_('d', 'planning', '2026-12-19T09:30:00+00:00'),
      it_('e', 'queued', '2026-12-18T09:00:00+00:00'), it_('f', 'building', '2026-12-18T10:00:00+00:00'),
      it_('g', 'reviewing', '2026-12-18T11:00:00+00:00'), it_('h', 'shipping', '2026-12-18T12:00:00+00:00'),
      it_('i', 'live', '2026-12-17T09:00:00+00:00'), it_('j', 'stuck', '2026-12-17T10:00:00+00:00'),
      it_('k', 'dropped', '2026-12-17T11:00:00+00:00'),
    ]);
    expect(g.waiting.map(x => x.id)).toEqual(['b', 'a']);
    expect(g.progress.map(x => x.id)).toEqual(['d', 'c', 'h', 'g', 'f', 'e']);
    expect(g.done.map(x => x.id)).toEqual(['k', 'j', 'i']);
  });

  it('keeps the newest 20 done items', () => {
    const items = Array.from({ length: 25 }, (_, i) => it_('x' + i, 'live', `2026-12-${String(i + 1).padStart(2, '0')}T00:00:00+00:00`));
    const g = factoryGroups(items);
    expect(g.done).toHaveLength(20);
    expect(g.done[0].id).toBe('x24');
    expect(g.done[19].id).toBe('x5');
  });

  it('leaves out unknown statuses and empty rows, and sorts rows with no date last', () => {
    const g = factoryGroups([null, it_('q', 'toString'), it_('r', 'mystery', '2026-12-19'), it_('s', 'idea'), it_('t', 'idea', '2026-12-01')]);
    expect(g.progress.map(x => x.id)).toEqual(['t', 's']);
    expect(g.waiting).toEqual([]);
    expect(g.done).toEqual([]);
  });

  it('copes with no list', () => {
    expect(factoryGroups(null)).toEqual({ waiting: [], progress: [], done: [] });
    expect(factoryGroups({})).toEqual({ waiting: [], progress: [], done: [] });
  });
});

describe('_adminTimeAgo (the age text on a Factory item)', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
  afterEach(() => { vi.useRealTimers(); });

  it('says "just now" under one minute', () => {
    expect(_adminTimeAgo(ago(0))).toBe('just now');
    expect(_adminTimeAgo(new Date(NOW - 59000).toISOString())).toBe('just now');
  });

  it('counts minutes up to 59', () => {
    expect(_adminTimeAgo(ago(1))).toBe('1m ago');
    expect(_adminTimeAgo(ago(5))).toBe('5m ago');
    expect(_adminTimeAgo(ago(59))).toBe('59m ago');
  });

  it('counts hours from 60 minutes to just under a day', () => {
    expect(_adminTimeAgo(ago(60))).toBe('1h ago');
    expect(_adminTimeAgo(ago(24 * 60 - 1))).toBe('23h ago');
  });

  it('counts days from one day to 29 days', () => {
    expect(_adminTimeAgo(ago(24 * 60))).toBe('1d ago');
    expect(_adminTimeAgo(ago(29 * 24 * 60))).toBe('29d ago');
  });

  it('counts months from 30 days', () => {
    expect(_adminTimeAgo(ago(30 * 24 * 60))).toBe('1mo ago');
    expect(_adminTimeAgo(ago(60 * 24 * 60))).toBe('2mo ago');
  });

  it('reads a time slightly ahead of the device clock as "just now"', () => {
    expect(_adminTimeAgo(new Date(NOW + 90000).toISOString())).toBe('just now');
  });
});

describe('Factory tab wiring in index.html', () => {
  const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'index.html'), 'utf8');

  it('has the tab, and switching tabs starts and stops the poll', () => {
    expect(html).toContain('data-tab="factory"');
    expect(html).toContain('id="admin-tab-factory"');
    expect(html).toMatch(/if \(tab === 'factory'\) \{ loadAdminFactory\(\); startFactoryPoll\(\); \} else stopFactoryPoll\(\);/);
  });

  it('polls every 30 seconds only while the tab and the page are visible', () => {
    const body = name => { const i = html.indexOf('function ' + name); return html.slice(i, html.indexOf('\n}\n', i)); };
    expect(body('startFactoryPoll')).toContain('setInterval(_factoryTick, 30000)');
    const tick = body('_factoryTick');
    expect(tick).toContain('_factoryTabShown()');
    expect(tick).toContain("document.visibilityState !== 'visible'");
    // An open change note never stops the poll (fix round 1): the status line keeps updating.
    expect(tick).not.toContain('_factoryChangeId');
    expect(body('stopFactoryPoll')).toContain('_factoryChangeId = null');
  });

  it('prints a lane only when it is one of the known ones', () => {
    expect(html).toContain('Object.prototype.hasOwnProperty.call(FACTORY_LANES, laneKey)');
  });

  it('Phase 3: offers Undo on a live item with a commit, and asks first in the page', () => {
    const body = name => { const i = html.indexOf('function ' + name); return html.slice(i, html.indexOf('\n}\n', i)); };
    const row = body('_factoryItemHtml');
    expect(row).toContain("else if (it.status === 'live' && typeof it.commit_sha === 'string' && it.commit_sha.trim()) buttons = `<button type=\"button\" class=\"btn btn-ghost btn-sm\" data-id=\"${id}\" onclick=\"factoryDecide(this.dataset.id, 'undo')\">Undo</button>`;");
    expect(body('factoryDecide')).toContain("if (decision === 'undo' && !await showConfirm('Take this change back off the live site?', { title: 'Undo this change?', confirmLabel: 'Undo' })) return;");
  });

  it('Phase 3: the switch asks before turning on, never before turning off, and is held during its call', () => {
    const body = name => { const i = html.indexOf('function ' + name); return html.slice(i, html.indexOf('\n}\n', i)); };
    const t = body('factoryToggleAutoShip');
    expect(t).toContain("if (on && !await showConfirm('Safe changes will go live with no tap, be checked on the live site, and be undone if the check fails.',");
    expect(t).toContain("{ title: 'Ship safe changes by itself?', confirmLabel: 'Turn on', danger: false })) return;");
    expect(t).toContain("await _factoryCall('factory_set_auto_ship', { p_on: on }");
    expect(t).toContain('_factoryAutoBusy = true;');
    expect(t).not.toMatch(/\bconfirm\(|alert\(/);
    expect(html).toContain('<div>Ship safe changes by itself</div>');
    // No inline style on the new row.
    const i = html.indexOf('id="factory-auto-row"');
    expect(html.slice(i, html.indexOf('id="factory-idea"', i))).not.toContain('style=');
  });

  it('shows the lane only on a planned or refused item, and the steps only on a planned one', () => {
    const body = name => { const i = html.indexOf('function ' + name); return html.slice(i, html.indexOf('\n}\n', i)); };
    const row = body('_factoryItemHtml');
    expect(row).toContain("const lane = (it.status === 'planned' || refused) &&");
    expect(row).toContain("const steps = it.status === 'planned' ? factoryPlanSteps(plan) : [];");
    expect(row).toContain('const note = factoryItemNote(it);');
    expect(row).not.toContain("it.status === 'stuck' && it.last_error");
  });

  it('shows how long ago an item last changed, in a small secondary line under the status', () => {
    const body = name => { const i = html.indexOf('function ' + name); return html.slice(i, html.indexOf('\n}\n', i)); };
    const row = body('_factoryItemHtml');
    // A missing or unreadable time gives no age text, so no line.
    expect(row).toContain("const updated = typeof it.updated_at === 'string' && !isNaN(Date.parse(it.updated_at)) ? _adminTimeAgo(it.updated_at) : '';");
    expect(row).toContain('${updated ? `<div class="text-meta" data-factory-updated>Updated ${text(updated)}</div>` : \'\'}');
    // Directly under the status line, whose own text is unchanged.
    const status = "<div class=\"text-meta\">${text(factoryShipLine(it) || factoryStatusLabel(it))}${shipped.label ? ' · ' + shipped.label : ''}${lane ? ' · ' + lane : ''}</div>";
    expect(row).toContain(status);
    expect(row.slice(row.indexOf(status) + status.length).trimStart().startsWith('${updated ?')).toBe(true);
  });

  it("names the planner's refusal lane", () => {
    expect(html).toMatch(/never: 'The factory will not do this'/);
  });

  it('a poll tick tells the render it is a poll, so an open note is not rebuilt', () => {
    const body = name => { const i = html.indexOf('function ' + name); return html.slice(i, html.indexOf('\n}\n', i)); };
    expect(body('_factoryTick')).toContain('loadAdminFactory(true)');
  });
});

describe('factoryShipLine (Phase 3)', () => {
  const shipping = (ship, plan) => ({ status: 'shipping', ship, plan });

  it('says nothing for an item that is not shipping', () => {
    for (const status of ['live', 'ready', 'stuck', 'dropped', 'reviewing', undefined]) {
      expect(factoryShipLine({ status, ship: { stage: 'watching' } })).toBe('');
    }
    expect(factoryShipLine(null)).toBe('');
    expect(factoryShipLine(undefined)).toBe('');
  });

  it('a ship that is just starting: no record, no stage, or anything unexpected', () => {
    for (const ship of [undefined, null, {}, { stage: null }, { stage: 'start' }, { stage: 'nonsense' }, { stage: 7 }, 'deploying', ['deploying'], 3]) {
      expect(factoryShipLine(shipping(ship))).toBe('Getting ready to go live');
    }
  });

  it('names each stage in plain words', () => {
    expect(factoryShipLine(shipping({ stage: 'checks' }))).toBe('Waiting for the tests');
    expect(factoryShipLine(shipping({ stage: 'deploying' }))).toBe('Going live');
    expect(factoryShipLine(shipping({ stage: 'watching', auto: true }))).toBe('Checking the live site');
  });

  it('a push in flight is going live, whatever the stage says', () => {
    expect(factoryShipLine(shipping({ pushing: true }))).toBe('Going live');
    expect(factoryShipLine(shipping({ stage: 'checks', pushing: true }))).toBe('Going live');
    // only a real true counts
    expect(factoryShipLine(shipping({ stage: 'checks', pushing: 'yes' }))).toBe('Waiting for the tests');
  });

  it('an undo in progress, from the owner tap or the runner, beats every stage', () => {
    expect(factoryShipLine(shipping(null, { undo: true }))).toBe('Undoing');
    expect(factoryShipLine(shipping({ stage: 'watching' }, { undo: true, summary: 'x' }))).toBe('Undoing');
    expect(factoryShipLine(shipping({ stage: 'watching', undo: { stage: 'deploying' } }))).toBe('Undoing');
    expect(factoryShipLine(shipping({ stage: 'deploying', pushing: true, undo: {} }))).toBe('Undoing');
    // not an undo: a plan flag that is not true, a plan that is not an object, an undo that is not an object
    expect(factoryShipLine(shipping({ stage: 'checks' }, { undo: 'true' }))).toBe('Waiting for the tests');
    expect(factoryShipLine(shipping({ stage: 'checks' }, [true]))).toBe('Waiting for the tests');
    expect(factoryShipLine(shipping({ stage: 'checks', undo: true }))).toBe('Waiting for the tests');
    expect(factoryShipLine(shipping({ stage: 'checks', undo: null }))).toBe('Waiting for the tests');
    expect(factoryShipLine(shipping({ stage: 'checks', undo: ['deploying'] }))).toBe('Waiting for the tests');
  });
});

describe('factoryShippedBy (Phase 3)', () => {
  const live = ship => ({ status: 'live', ship });
  const none = { label: '', failure: '' };

  it('says nothing for an item that is not live', () => {
    for (const status of ['shipping', 'ready', 'stuck', 'dropped', undefined]) {
      expect(factoryShippedBy({ status, ship: { auto: true } })).toEqual(none);
    }
    expect(factoryShippedBy(null)).toEqual(none);
  });

  it('shipped by itself only when the record says auto: true', () => {
    expect(factoryShippedBy(live({ auto: true }))).toEqual({ label: 'Shipped by itself', failure: '' });
    for (const ship of [undefined, null, {}, { auto: false }, { auto: 'true' }, [{ auto: true }], 'auto']) {
      expect(factoryShippedBy(live(ship))).toEqual({ label: 'Shipped by you', failure: '' });
    }
  });

  it('a failed check on the live site gives its first sentence', () => {
    const check = c => factoryShippedBy(live({ auto: true, check: c }));
    expect(check({ ok: false, at: 'x', failures: ['  The feed did not load.  ', 'Stats did not load.'] }).failure).toBe('The feed did not load.');
    // blank and non-text entries are skipped
    expect(check({ ok: false, failures: ['', '   ', 4, null, 'Stats did not load.'] }).failure).toBe('Stats did not load.');
  });

  it('nothing for a passed check, a missing one, or one it cannot read', () => {
    for (const c of [undefined, null, { ok: true, failures: ['Old sentence.'] }, { ok: 'false', failures: ['x'] },
      { ok: false }, { ok: false, failures: 'The feed did not load.' }, { ok: false, failures: [] }, { ok: false, failures: [3, ''] }, ['x']]) {
      expect(factoryShippedBy(live({ auto: false, check: c }))).toEqual({ label: 'Shipped by you', failure: '' });
    }
  });
});

describe('factoryAutoShip (Phase 3)', () => {
  const data = (auto_ship, today) => ({ state: { paused: false, auto_ship }, today });

  it('null when the database has no switch yet, or there is no state', () => {
    expect(factoryAutoShip(null)).toBe(null);
    expect(factoryAutoShip(undefined)).toBe(null);
    expect(factoryAutoShip({})).toBe(null);
    expect(factoryAutoShip({ state: null })).toBe(null);
    expect(factoryAutoShip({ state: { paused: false } })).toBe(null);
    for (const v of [null, 'true', 1, 0]) expect(factoryAutoShip(data(v, {}))).toBe(null);
  });

  it('off: says Off, offers Turn on, and no weekly count', () => {
    expect(factoryAutoShip(data(false, { auto_week: 3, auto_week_max: 10 }))).toEqual({ on: false, state: 'Off', button: 'Turn on', week: '' });
  });

  it('on: says On, offers Turn off, and counts this week', () => {
    expect(factoryAutoShip(data(true, { builds: 1, auto_week: 3, auto_week_max: 10 }))).toEqual({ on: true, state: 'On', button: 'Turn off', week: '3 of 10 shipped by itself this week' });
    expect(factoryAutoShip(data(true, { auto_week: 0, auto_week_max: 10 })).week).toBe('0 of 10 shipped by itself this week');
  });

  it('on, but no count when either number is missing or not a number', () => {
    for (const today of [undefined, null, {}, { auto_week: 3 }, { auto_week_max: 10 }, { auto_week: '3', auto_week_max: 10 },
      { auto_week: 3, auto_week_max: '10' }, { auto_week: NaN, auto_week_max: 10 }, { auto_week: 3, auto_week_max: Infinity }]) {
      expect(factoryAutoShip(data(true, today))).toEqual({ on: true, state: 'On', button: 'Turn off', week: '' });
    }
  });
});

describe('factoryItemNote: an undone item shows the runner sentence (Phase 3)', () => {
  it('a dropped row that was undone by the owner, and a stuck one undone by itself', () => {
    expect(factoryItemNote({ status: 'dropped', last_error: 'Undone on 2026-12-21.' })).toBe('Undone on 2026-12-21.');
    expect(factoryItemNote({ status: 'stuck', last_error: 'Put live and undone by itself: the feed did not load.' })).toBe('Put live and undone by itself: the feed did not load.');
  });
});

describe('factoryItemNote: a held ship says why (final wave T1)', () => {
  it('a shipping item shows the runner sentence', () => {
    expect(factoryItemNote({ status: 'shipping', ship: null, last_error: 'The live site is failing its check; nothing ships until it passes.' }))
      .toBe('The live site is failing its check; nothing ships until it passes.');
  });
});

describe('factoryCanDropShipping (final wave T1, the rule of factory_decide)', () => {
  const shipping = (ship, plan) => ({ status: 'shipping', ship, plan });

  it('false for any item that is not shipping', () => {
    for (const status of ['idea', 'queued', 'ready', 'live', 'stuck', 'dropped', undefined]) {
      expect(factoryCanDropShipping({ status, ship: null })).toBe(false);
    }
    expect(factoryCanDropShipping(null)).toBe(false);
    expect(factoryCanDropShipping(undefined)).toBe(false);
  });

  it('droppable before the push: no ship record, no stage, start or checks', () => {
    for (const ship of [undefined, null, {}, { stage: null }, { stage: 'start' }, { stage: 'checks', tries: 2 }, { auto: true }]) {
      expect(factoryCanDropShipping(shipping(ship))).toBe(true);
    }
  });

  it('a ship record that is not an object counts as none (the database reads only objects)', () => {
    for (const ship of ['deploying', 3, true, ['pushing']]) expect(factoryCanDropShipping(shipping(ship))).toBe(true);
  });

  it('not droppable once a push may have started, whatever its value', () => {
    for (const pushing of [true, false, null]) {
      expect(factoryCanDropShipping(shipping({ stage: 'checks', pushing }))).toBe(false);
    }
  });

  it('not droppable while an undo is under way or asked for', () => {
    for (const undo of [{ stage: 'deploying' }, {}, null, true]) {
      expect(factoryCanDropShipping(shipping({ stage: 'checks', undo }))).toBe(false);
    }
    expect(factoryCanDropShipping(shipping(null, { undo: true }))).toBe(false);
    expect(factoryCanDropShipping(shipping({ stage: 'start' }, { undo: true, summary: 'x' }))).toBe(false);
    // only a real true asks for an undo; a plan that is not an object asks nothing
    for (const plan of [{ undo: 'true' }, { undo: false }, [true], 'undo', null]) {
      expect(factoryCanDropShipping(shipping({ stage: 'checks' }, plan))).toBe(true);
    }
  });

  it('not droppable at a stage past checks, or one it does not know', () => {
    for (const stage of ['deploying', 'watching', 'live', '', 7, true, { a: 1 }]) {
      expect(factoryCanDropShipping(shipping({ stage }))).toBe(false);
    }
  });
});

describe('factoryIsOld (final wave T2: fold by itself)', () => {
  const DAY = 86400000;
  const at = ms => new Date(NOW - ms).toISOString();

  it('a live or dropped item older than 7 days folds; exactly 7 days or newer does not', () => {
    for (const status of ['live', 'dropped']) {
      expect(factoryIsOld({ status, updated_at: at(7 * DAY + 1000) }, NOW)).toBe(true);
      expect(factoryIsOld({ status, updated_at: at(30 * DAY) }, NOW)).toBe(true);
      expect(factoryIsOld({ status, updated_at: at(7 * DAY) }, NOW)).toBe(false);
      expect(factoryIsOld({ status, updated_at: at(7 * DAY - 1000) }, NOW)).toBe(false);
      expect(factoryIsOld({ status, updated_at: at(-DAY) }, NOW)).toBe(false);
    }
  });

  it('any other status always shows, whatever its age', () => {
    for (const status of ['stuck', 'shipping', 'ready', 'planned', 'idea', 'queued', 'building', 'reviewing', 'nonsense', undefined]) {
      expect(factoryIsOld({ status, updated_at: at(60 * DAY) }, NOW)).toBe(false);
    }
    expect(factoryIsOld(null, NOW)).toBe(false);
    expect(factoryIsOld(undefined, NOW)).toBe(false);
  });

  it('an item with no readable last-changed time always shows', () => {
    for (const updated_at of [undefined, null, '', 'not a time', 1700000000000, { a: 1 }]) {
      expect(factoryIsOld({ status: 'live', updated_at }, NOW)).toBe(false);
    }
  });
});

describe('Factory tab wiring: fold by itself (final wave T2)', () => {
  const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'index.html'), 'utf8');
  const body = name => { const i = html.indexOf('function ' + name); return html.slice(i, html.indexOf('\n}\n', i)); };

  it('the choice lives in a page variable only, and the line is a library button', () => {
    expect(body('factoryToggleOld')).toContain('_factoryShowOld = !_factoryShowOld;');
    expect(html).not.toMatch(/localStorage[^\n]*_factoryShowOld|_factoryShowOld[^\n]*localStorage/);
    const r = body('renderAdminFactory');
    expect(r).toContain('<button type="button" class="btn-plain" data-factory-fold onclick="factoryToggleOld()">');
    expect(r).toContain("_factoryShowOld ? 'Hide older' : 'Show older (' + old.length + ')'");
  });
});

describe('Factory tab: the Pause button tooltip', () => {
  const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'index.html'), 'utf8');

  it('the Pause button in the Admin Factory tab has the tooltip text Factory (title attribute) in the page markup', () => {
    const tags = html.match(/<[a-z][^>]*\sid="factory-pause-btn"[^>]*>/g) || [];
    expect(tags).toHaveLength(1);
    expect(tags[0]).toMatch(/^<button\s/);
    expect(tags[0]).toMatch(/\stitle="Factory"/);
  });
});
