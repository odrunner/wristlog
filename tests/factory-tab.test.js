// Admin → Factory tab (AI factory, Phase 1): the status line and the three lists.
// Both helpers are VERBATIM mirrors of index.html (tests/mirror-drift.test.js).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { factoryStatusLine, factoryGroups } from '../wrotate_test.js';

const NOW = Date.parse('2026-12-19T12:00:00Z');
const ago = mins => new Date(NOW - mins * 60000).toISOString();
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

  it('warns when not signed in to Claude', () => {
    expect(factoryStatusLine(list({ auth_ok: false }), NOW)).toEqual({ text: 'Factory checked in 3 minutes ago. Not signed in to Claude. Today: 2 builds.', warn: true });
  });

  it('warns when paused', () => {
    expect(factoryStatusLine(list({ paused: true }), NOW)).toEqual({ text: 'Factory checked in 3 minutes ago. Paused. Signed in. Today: 2 builds.', warn: true });
  });

  it('copes with no data at all', () => {
    expect(factoryStatusLine(null, NOW)).toEqual({ text: 'The factory has not checked in yet. Today: 0 builds.', warn: true });
    expect(factoryStatusLine({}, NOW).text).toBe('The factory has not checked in yet. Today: 0 builds.');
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
});
