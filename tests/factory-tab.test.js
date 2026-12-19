// Admin → Factory tab (AI factory, Phase 1): the status line and the three lists.
// Both helpers are VERBATIM mirrors of index.html (tests/mirror-drift.test.js).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { factoryStatusLine, factoryGroups, factoryWorking, factoryClock, factoryStatusLabel, factoryPrUrl, FACTORY_STATUS_LABELS } from '../wrotate_test.js';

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

  it('warns when Claude refused the sign-in', () => {
    expect(factoryStatusLine(list({ auth_ok: false }), NOW)).toEqual({ text: 'Factory checked in 3 minutes ago. Claude refused the sign-in. Today: 2 builds.', warn: true });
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
    expect(factoryStatusLine(list({ heartbeat_at: ago(18) }), NOW, true)).toEqual({ text: 'Working on a plan. Signed in. Today: 2 builds.', warn: false });
    expect(factoryStatusLine(list({ heartbeat_at: null }), NOW, true).warn).toBe(false);
    // the other warnings still count
    expect(factoryStatusLine(list({ heartbeat_at: ago(18), paused: true }), NOW, true).warn).toBe(true);
    expect(factoryStatusLine(list({ heartbeat_at: ago(18), auth_ok: false }), NOW, true).warn).toBe(true);
    // not working: the same heartbeat warns
    expect(factoryStatusLine(list({ heartbeat_at: ago(18) }), NOW, false).warn).toBe(true);
  });

  it('keeps one order: check-in, paused, wait, sign-in, builds, note', () => {
    expect(factoryStatusLine(list({ paused: true, backoff_until: ahead(90), note: 'Disk full.' }), NOW, false, clock).text)
      .toBe('Factory checked in 3 minutes ago. Paused. Waiting for the plan limit until T13:30. Signed in. Today: 2 builds. Disk full.');
    expect(factoryStatusLine(list({ paused: true, backoff_until: ahead(90), auth_ok: false, note: 'Disk full.' }), NOW, false, clock).text)
      .toBe('Factory checked in 3 minutes ago. Paused. Claude refused the sign-in. Trying again at T13:30. Today: 2 builds. Disk full.');
  });
});

describe('factoryStatusLine: a refused sign-in (Phase 2)', () => {
  it('says the sign-in was refused and when it is tried again, never "plan limit"', () => {
    const s = factoryStatusLine(list({ auth_ok: false, backoff_until: ahead(40) }), NOW, false, clock);
    expect(s).toEqual({ text: 'Factory checked in 3 minutes ago. Claude refused the sign-in. Trying again at T12:40. Today: 2 builds.', warn: true });
    expect(s.text).not.toContain('plan limit');
  });

  it('gives no retry time when the wait is over, missing or unreadable', () => {
    for (const backoff_until of [ago(1), new Date(NOW).toISOString(), null, 'not a time']) {
      expect(factoryStatusLine(list({ auth_ok: false, backoff_until }), NOW, false, clock)).toEqual({
        text: 'Factory checked in 3 minutes ago. Claude refused the sign-in. Today: 2 builds.', warn: true });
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
      expect(s.text).not.toContain('refused');
      expect(s.warn).toBe(true);
    }
  });

  it('while a plan runs, a refused sign-in still shows and warns', () => {
    expect(factoryStatusLine(list({ auth_ok: false, backoff_until: ahead(5) }), NOW, true, clock)).toEqual({
      text: 'Working on a plan. Claude refused the sign-in. Trying again at T12:05. Today: 2 builds.', warn: true });
  });
});

describe('factoryStatusLabel', () => {
  it('says plainly where a reviewing item is: being reviewed, then waiting for the tests', () => {
    expect(factoryStatusLabel({ status: 'reviewing', pr_url: null })).toBe('Being reviewed');
    expect(factoryStatusLabel({ status: 'reviewing' })).toBe('Being reviewed');
    expect(factoryStatusLabel({ status: 'reviewing', pr_url: '   ' })).toBe('Being reviewed');
    expect(factoryStatusLabel({ status: 'reviewing', pr_url: 5 })).toBe('Being reviewed');
    expect(factoryStatusLabel({ status: 'reviewing', pr_url: 'https://github.com/odrunner/wristlog/pull/9' })).toBe('Waiting for the tests on GitHub');
    // A reviewing row with no step start time reads the same; no clock is involved.
    expect(factoryStatusLabel({ status: 'reviewing', pr_url: null, step_started_at: null })).toBe('Being reviewed');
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
  const planning = mins => ({ status: 'planning', step_started_at: mins == null ? null : ago(mins) });

  it('is true while a plan started under 20 minutes ago', () => {
    expect(factoryWorking([planning(0)], NOW)).toBe(true);
    expect(factoryWorking([{ status: 'idea' }, planning(19)], NOW)).toBe(true);
  });

  it('is false from 20 minutes, without a start time, or for any other status', () => {
    expect(factoryWorking([planning(20)], NOW)).toBe(false);
    expect(factoryWorking([planning(45)], NOW)).toBe(false);
    expect(factoryWorking([planning(null)], NOW)).toBe(false);
    expect(factoryWorking([{ status: 'planning', step_started_at: 'not a time' }], NOW)).toBe(false);
    expect(factoryWorking([{ status: 'building', step_started_at: ago(2) }], NOW)).toBe(false);
  });

  it('copes with no list and empty rows', () => {
    expect(factoryWorking(null, NOW)).toBe(false);
    expect(factoryWorking({}, NOW)).toBe(false);
    expect(factoryWorking([null, undefined], NOW)).toBe(false);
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

  it("names the planner's refusal lane", () => {
    expect(html).toMatch(/never: 'The factory will not do this'/);
  });

  it('a poll tick tells the render it is a poll, so an open note is not rebuilt', () => {
    const body = name => { const i = html.indexOf('function ' + name); return html.slice(i, html.indexOf('\n}\n', i)); };
    expect(body('_factoryTick')).toContain('loadAdminFactory(true)');
  });
});
