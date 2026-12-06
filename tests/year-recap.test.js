import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import {
  YEAR_RECAP_YEAR, YEAR_RECAP_TAKEOVER_UNTIL,
  yearRecapDeck, yearRecapShouldAutoOpen, yearRecapTypeCopy,
  yearCardLines, yearRecapShareUrl,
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

// ── The share picture (Task 6) ──────────────────────────────────────────────
// The picture is public, so its words come from recap.pub alone. yearCardLines
// is the whole of what is written on it; the canvas only places the lines.
const HERO = { id: 'a', brand: 'Omega', name: 'Speedmaster', image: 'https://x.test/a.jpg', private: false };
const BLANK = { id: '', brand: '', name: '', image: null, private: true };
const PUB = {
  hero: HERO,
  numbers: [
    { key: 'wears', value: 1214 }, { key: 'days', value: 198 },
    { key: 'watches', value: 7 }, { key: 'best_rate', value: 1.44 },
  ],
  slides: [],
};

describe('yearCardLines', () => {
  it('a full public year: title, hero, type with its share, four numbers', () => {
    expect(yearCardLines(PUB, 'rotator', 12, null, 'en-US')).toEqual({
      title: '2026 ON THE WRIST',
      hero: { brand: 'Omega', name: 'Speedmaster' },
      type: { name: 'The Rotator', share: 12 },
      numbers: [
        { label: 'Wears', value: '1,214' }, { label: 'Days', value: '198' },
        { label: 'Watches', value: '7' }, { label: 'Best rate', value: '+1.4 s/d' },
      ],
    });
  });

  it('no hero: null, and the rest still stands', () => {
    const l = yearCardLines({ ...PUB, hero: null }, 'daily', 30, null, 'en-US');
    expect(l.hero).toBeNull();
    expect(l.type).toEqual({ name: 'The Daily', share: 30 });
    expect(l.numbers).toHaveLength(4);
  });

  it('a hero that arrives blanked (a private watch) is never named', () => {
    expect(yearCardLines({ ...PUB, hero: BLANK }, 'daily', 30).hero).toBeNull();
    expect(yearCardLines({ ...PUB, hero: { ...HERO, private: true } }, 'daily', 30).hero).toBeNull();
    // A watch with a brand and no name (or the other way round) still shows.
    expect(yearCardLines({ ...PUB, hero: { ...HERO, name: '' } }, 'daily', 30).hero).toEqual({ brand: 'Omega', name: '' });
    expect(yearCardLines({ ...PUB, hero: { ...HERO, brand: null } }, 'daily', 30).hero).toEqual({ brand: '', name: 'Speedmaster' });
  });

  it('best rate carries its sign and unit; zero has no sign', () => {
    const rate = (value) => yearCardLines({ hero: null, numbers: [{ key: 'best_rate', value }] }, 'regulator', 5, null, 'en-US').numbers[0];
    expect(rate(-3.26)).toEqual({ label: 'Best rate', value: '-3.3 s/d' });
    expect(rate(0)).toEqual({ label: 'Best rate', value: '0.0 s/d' });
    expect(rate(-0.04)).toEqual({ label: 'Best rate', value: '0.0 s/d' });
    expect(rate(12)).toEqual({ label: 'Best rate', value: '+12.0 s/d' });
  });

  it('a rate that is not a number, or past the sane limit, is left off', () => {
    const nums = (value) => yearCardLines({ hero: null, numbers: [{ key: 'wears', value: 9 }, { key: 'best_rate', value }] }, 'daily', 0).numbers;
    expect(nums(75)).toHaveLength(1);
    expect(nums(-61)).toHaveLength(1);
    expect(nums(null)).toHaveLength(1);
    expect(nums('fast')).toHaveLength(1);
    expect(nums(60)).toHaveLength(2);
  });

  it('only two numbers: two lines, in the stored order', () => {
    const l = yearCardLines({ hero: null, numbers: [{ key: 'readings', value: 31 }, { key: 'kudos', value: 88 }] }, 'regulator', 4, null, 'en-US');
    expect(l.numbers).toEqual([{ label: 'Readings', value: '31' }, { label: 'Kudos', value: '88' }]);
  });

  it('every number key has the label the public page uses', () => {
    const keys = ['wears', 'days', 'watches', 'arrivals', 'readings', 'best_rate', 'kudos'];
    const labels = keys.map((key) => yearCardLines({ hero: null, numbers: [{ key, value: 3 }] }, 'daily', 0).numbers[0].label);
    expect(labels).toEqual(['Wears', 'Days', 'Watches', 'New watches', 'Readings', 'Best rate', 'Kudos']);
    // Same words as the page the link opens (share-strings.ts, English).
    const strings = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'supabase/functions/_shared/share-strings.ts'), 'utf8');
    expect(strings).toContain('wears: "Wears", days: "Days", watches: "Watches", arrivals: "New watches",');
    expect(strings).toContain('readings: "Readings", best_rate: "Best rate", kudos: "Kudos",');
    expect(strings).toContain('headline: "{y} on the wrist"');
  });

  it('an unknown key is dropped, a fifth number is not drawn, counts are whole and never negative', () => {
    const l = yearCardLines({ hero: null, numbers: [
      { key: 'price', value: 9000 }, null, { key: 'wears', value: 10.6 }, { key: 'days', value: -4 },
      { key: 'watches', value: 2 }, { key: 'kudos', value: 1 }, { key: 'readings', value: 5 },
    ] }, 'daily', 0, null, 'en-US');
    expect(l.numbers.map((n) => n.label)).toEqual(['Wears', 'Days', 'Watches', 'Kudos']);
    expect(l.numbers.map((n) => n.value)).toEqual(['11', '0', '2', '1']);
  });

  it('no share before launch (null, 0, junk): the picture leaves the line off', () => {
    for (const share of [null, undefined, 0, -3, 'x', NaN]) {
      expect(yearCardLines(PUB, 'collector', share).type).toEqual({ name: 'The Collector', share: null });
    }
    expect(yearCardLines(PUB, 'collector', 7.6).type.share).toBe(8);
  });

  it('an unknown type reads as the newcomer; a missing pub gives an empty picture, not a throw', () => {
    expect(yearCardLines(PUB, 'sommelier', 3).type.name).toBe('The Newcomer');
    expect(yearCardLines(null, 'daily', 3)).toEqual({
      title: '2026 ON THE WRIST', hero: null, type: { name: 'The Daily', share: 3 }, numbers: [],
    });
    expect(yearCardLines({ hero: null, numbers: 'none' }, 'daily', 3).numbers).toEqual([]);
  });

  it('every word goes through the translator it is given', () => {
    const seen = [];
    const t = (s, v) => { seen.push(s); return '[' + s.replace('{year}', v ? v.year : '') + ']'; };
    const l = yearCardLines(PUB, 'rotator', 12, t, 'en-US');
    expect(l.title).toBe('[2026 ON THE WRIST]');
    expect(l.type.name).toBe('[The Rotator]');
    expect(l.numbers.map((n) => n.label)).toEqual(['[Wears]', '[Days]', '[Watches]', '[Best rate]']);
    expect(seen).toContain('{year} on the wrist');
    // The watch is the member's own text: never translated.
    expect(l.hero).toEqual({ brand: 'Omega', name: 'Speedmaster' });
  });

  it('digits follow the locale it is given', () => {
    const l = yearCardLines({ hero: null, numbers: [{ key: 'wears', value: 1214 }, { key: 'best_rate', value: -2.5 }] }, 'daily', 0, null, 'de');
    expect(l.numbers.map((n) => n.value)).toEqual(['1.214', '-2,5 s/d']);
  });
});

describe('yearRecapShareUrl', () => {
  it('is the share-recap page with the token, like the monthly link', () => {
    expect(yearRecapShareUrl('abc123')).toBe('https://api.wrotate.com/functions/v1/share-recap?t=abc123');
    expect(yearRecapShareUrl('a b&c')).toBe('https://api.wrotate.com/functions/v1/share-recap?t=a%20b%26c');
    expect(idx).toContain('`https://api.wrotate.com/functions/v1/share-recap?t=${encodeURIComponent(token)}`');
  });
});

// Task 8: the two other ways in. Behaviour is driven in e2e/year-recap.mock.spec.js;
// these pin the wiring the e2e cannot see from outside.
describe('the feed card and the Stats row (wiring)', () => {
  const fnBody = (name) => {
    const start = idx.indexOf(`function ${name}(`);
    expect(start, name).toBeGreaterThan(-1);
    return idx.slice(start, idx.indexOf('\n}\n', start));
  };

  it('the promo action opens the story as the card, and the composer can pick it', () => {
    expect(idx).toMatch(/\n\s+open_year_recap:\s+\(\) => openYearRecap\('card'\),/);
    expect(idx).toMatch(/open_year_recap: 'Open the year recap story'/);
  });

  it('the promo context says whether the member has a year loaded', () => {
    expect(fnBody('promoCtx')).toMatch(/hasYearRecap:\s+!!_yearRecap,/);
  });

  it('the Stats row sits directly above the Year in Review, hidden until a year loads', () => {
    const m = idx.match(/<div id="year-recap-entry"([^>]*)>([\s\S]*?)<\/div>\s*<div id="year-in-review"><\/div>/);
    expect(m).not.toBeNull();
    expect(m[1]).toMatch(/class="[^"]*\bhidden\b/);
    expect(m[2]).toContain('Your 2026 on the wrist');
    expect(m[2]).toMatch(/<button type="button" class="btn btn-primary btn-sm" onclick="openYearRecap\('stats'\)">Play<\/button>/);
  });

  it('a year that loads after the feed brings the card and the row in; an account switch takes the row away', () => {
    const load = fnBody('loadYearRecap');
    expect(load).toMatch(/injectPromoCards\(\);/);
    expect(load).toMatch(/renderYearRecapEntry\(\);/);
    expect(fnBody('resetYearRecap')).toMatch(/renderYearRecapEntry\(\);/);
    expect(fnBody('renderYearRecapEntry')).toMatch(/classList\.toggle\('hidden', !_yearRecap\)/);
  });
});
