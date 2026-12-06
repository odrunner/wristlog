import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import {
  YEAR_RECAP_YEAR, YEAR_RECAP_TAKEOVER_UNTIL,
  yearRecapDeck, yearRecapShouldAutoOpen, yearRecapTypeCopy,
} from '../wrotate_test.js';

// "Year on the Wrist": the full-screen story (Task 5).
// Spec: docs/superpowers/specs/2026-12-05-year-recap-design.md
//
// The server stores each member's year frozen; the page only wraps the stored
// slides with the four it adds itself and decides when the story may open by
// itself. Those two decisions and the type copy are the pure part.

const idx = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'index.html'), 'utf8');

const NUMBERS = { kind: 'numbers', wears: 120, days: 100, watches: 6 };
const BENCH = { kind: 'bench', readings: 14, watches: 3, ticks: 90210 };
const COMMUNITY = { top_brand: 'Seiko', wears: 41000, readings: 9000, members: 640 };
const data = (over = {}) => ({
  recap: { year: 2026, slides: [NUMBERS, BENCH], type: 'rotator' },
  type_share: 12, community: COMMUNITY, seen: false, ...over,
});

describe('year recap constants', () => {
  it('index.html carries the same year and last takeover day', () => {
    expect(idx).toContain(`const YEAR_RECAP_YEAR = ${YEAR_RECAP_YEAR};`);
    expect(idx).toContain(`const YEAR_RECAP_TAKEOVER_UNTIL = '${YEAR_RECAP_TAKEOVER_UNTIL}';`);
    expect(YEAR_RECAP_YEAR).toBe(2026);
    expect(YEAR_RECAP_TAKEOVER_UNTIL).toBe('2027-01-10');
  });
});

describe('yearRecapDeck', () => {
  it('wraps the stored slides: cover first, then community, type, summary', () => {
    expect(yearRecapDeck(data()).map((s) => s.kind))
      .toEqual(['cover', 'numbers', 'bench', 'community', 'type', 'summary']);
  });
  it('passes the stored slides through untouched and in order', () => {
    const deck = yearRecapDeck(data());
    expect(deck[1]).toBe(NUMBERS);
    expect(deck[2]).toBe(BENCH);
  });
  it('leaves the community slide out when the server has no community numbers yet', () => {
    for (const community of [{}, null, undefined, { top_brand: null, wears: 0, readings: 0, members: 0 }]) {
      expect(yearRecapDeck(data({ community })).map((s) => s.kind))
        .toEqual(['cover', 'numbers', 'bench', 'type', 'summary']);
    }
  });
  it('keeps the community slide when any one of its numbers is there', () => {
    for (const community of [{ top_brand: 'Seiko' }, { wears: 5 }, { readings: 2 }]) {
      expect(yearRecapDeck(data({ community })).map((s) => s.kind)).toContain('community');
    }
  });
  it('is an empty deck, not a crash, without a recap', () => {
    expect(yearRecapDeck(null)).toEqual([]);
    expect(yearRecapDeck({})).toEqual([]);
    expect(yearRecapDeck({ recap: { slides: 'nope' } })).toEqual([]);
  });
});

describe('yearRecapShouldAutoOpen', () => {
  const ok = (over = {}) => yearRecapShouldAutoOpen({
    today: '2026-12-14', data: data(), seenLocal: false, blocked: false, ...over,
  });
  it('opens on a plain first open inside the window', () => {
    expect(ok()).toBe(true);
  });
  it('still opens on the last day of the window', () => {
    expect(ok({ today: '2027-01-10' })).toBe(true);
  });
  it('does not open without a recap', () => {
    expect(ok({ data: null })).toBe(false);
  });
  it('does not open once the server says it was seen', () => {
    expect(ok({ data: data({ seen: true }) })).toBe(false);
  });
  it('does not open once this device has seen it', () => {
    expect(ok({ seenLocal: true })).toBe(false);
  });
  it('does not open after the window', () => {
    expect(ok({ today: '2027-01-11' })).toBe(false);
  });
  it('does not open without a date', () => {
    expect(ok({ today: undefined })).toBe(false);
  });
  it('does not open while something else owns the screen', () => {
    expect(ok({ blocked: true })).toBe(false);
  });
});

describe('yearRecapTypeCopy', () => {
  const TYPES = {
    daily: ['The Daily', 'You logged a watch most days of the year.'],
    loyalist: ['The Loyalist', 'One watch took more than half your year.'],
    weekender: ['The Weekender', 'Your watches came out on Saturdays and Sundays.'],
    rotator: ['The Rotator', 'You spread the year across the whole box.'],
    regulator: ['The Regulator', 'You kept your watches on the timegrapher.'],
    collector: ['The Collector', 'Your collection grew this year.'],
    newcomer: ['The Newcomer', 'Your first chapter on WRotate.'],
  };
  it('has a name and a why line for all seven types', () => {
    for (const [type, [name, why]] of Object.entries(TYPES)) {
      expect(yearRecapTypeCopy(type)).toEqual({ name, why });
    }
  });
  it('falls back to the newcomer for an unknown type', () => {
    const newcomer = { name: 'The Newcomer', why: 'Your first chapter on WRotate.' };
    expect(yearRecapTypeCopy('mystery')).toEqual(newcomer);
    expect(yearRecapTypeCopy(undefined)).toEqual(newcomer);
    expect(yearRecapTypeCopy('constructor')).toEqual(newcomer);
  });
});
