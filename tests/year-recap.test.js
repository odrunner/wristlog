import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { scriptStrings, languages } from '../scripts/i18n.mjs';
import {
  YEAR_RECAP_YEAR, YEAR_RECAP_TAKEOVER_UNTIL,
  yearRecapDeck, yearRecapShouldAutoOpen, yearRecapTypeCopy,
  yearCardLines, yearRecapShareUrl, yearPreviewPlan, yearPreviewAllowed, yearShareRoute,
} from '../wrotate_test.js';

// "Year on the Wrist": the full-screen story (Task 5).
// Spec: docs/superpowers/specs/2026-12-05-year-recap-design.md
//
// The server stores each member's year frozen; the page only wraps the stored
// slides with the four it adds itself and decides when the story may open by
// itself. Those two decisions and the type copy are the pure part.

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const idx = readFileSync(join(root, 'index.html'), 'utf8');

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
        { label: 'Watches', value: '7' }, { label: 'Most accurate', value: '+1.4 s/day' },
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
    expect(rate(-3.26)).toEqual({ label: 'Most accurate', value: '-3.3 s/day' });
    expect(rate(0)).toEqual({ label: 'Most accurate', value: '0.0 s/day' });
    expect(rate(-0.04)).toEqual({ label: 'Most accurate', value: '0.0 s/day' });
    expect(rate(12)).toEqual({ label: 'Most accurate', value: '+12.0 s/day' });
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
    expect(l.numbers).toEqual([{ label: 'Readings', value: '31' }, { label: 'Likes', value: '88' }]);
  });

  it('every number key has the label the public page uses', () => {
    const keys = ['wears', 'days', 'watches', 'arrivals', 'readings', 'best_rate', 'kudos'];
    const labels = keys.map((key) => yearCardLines({ hero: null, numbers: [{ key, value: 3 }] }, 'daily', 0).numbers[0].label);
    expect(labels).toEqual(['Wears', 'Days', 'Watches', 'Watches added', 'Readings', 'Most accurate', 'Likes']);
    // Same words as the page the link opens (share-strings.ts, English: [one, many]).
    const strings = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'supabase/functions/_shared/share-strings.ts'), 'utf8');
    expect(strings).toContain('wears: ["Wear", "Wears"], days: ["Day", "Days"], watches: ["Watch", "Watches"], arrivals: ["Watch added", "Watches added"],');
    expect(strings).toContain('readings: ["Reading", "Readings"], best_rate: ["Most accurate", "Most accurate"], kudos: ["Like", "Likes"],');
    expect(strings).toContain('headline: "{y} on the wrist"');
  });

  it('a count of one takes the singular label, like the public page', () => {
    const keys = ['wears', 'days', 'watches', 'arrivals', 'readings', 'kudos'];
    const one = keys.map((key) => yearCardLines({ hero: null, numbers: [{ key, value: 1 }] }, 'daily', 0).numbers[0]);
    expect(one).toEqual([
      { label: 'Wear', value: '1' }, { label: 'Day', value: '1' }, { label: 'Watch', value: '1' },
      { label: 'Watch added', value: '1' }, { label: 'Reading', value: '1' }, { label: 'Like', value: '1' },
    ]);
    // What is drawn decides: 1.2 is drawn as 1, 0.6 as 1, 1.6 as 2.
    const label = (value) => yearCardLines({ hero: null, numbers: [{ key: 'watches', value }] }, 'daily', 0).numbers[0].label;
    expect([label(1.2), label(0.6), label(1.6), label(0), label(2)]).toEqual(['Watch', 'Watch', 'Watches', 'Watches', 'Watches']);
    // The singular goes through the translator too.
    const seen = [];
    yearCardLines({ hero: null, numbers: [{ key: 'arrivals', value: 1 }] }, 'daily', 0, (s) => { seen.push(s); return s; });
    expect(seen).toContain('Watch added');
  });

  it('the arrivals label on the picture is the public page\'s in every language', () => {
    const strings = readFileSync(join(root, 'supabase/functions/_shared/share-strings.ts'), 'utf8');
    for (const lang of ['es', 'it', 'fr', 'tr', 'de', 'pt']) {
      const d = JSON.parse(readFileSync(join(root, `i18n/${lang}.json`), 'utf8'));
      expect(strings, lang).toContain(`arrivals: [${JSON.stringify(d['Watch added'])}, ${JSON.stringify(d['Watches added'])}],`);
    }
  });

  it('a plural label is asked for as a count label, so Turkish can keep its noun singular after a number', () => {
    const t = (s, v, ctx) => (ctx ? s + '@' + ctx : s);
    const label = (key) => yearCardLines({ hero: null, numbers: [{ key, value: 12 }] }, 'daily', 0, t).numbers[0].label;
    expect(['watches', 'arrivals', 'readings'].map(label)).toEqual(['Watches@count', 'Watches added@count', 'Readings@count']);
    // Turkish: the picture says what the public page says (share-strings.ts tr year.stat), "12 Saat", never "12 Saatler".
    const tr = JSON.parse(readFileSync(join(root, 'i18n/tr.json'), 'utf8'));
    // 'Watches added' is already singular in Turkish, so it needs no '@count' entry.
    expect([tr['Watches@count'], tr['Watches added'], tr['Readings@count']]).toEqual(['Saat', 'Eklenen saat', 'Ölçüm']);
    expect(tr).not.toHaveProperty(['Watches added@count']);
    const strings = readFileSync(join(root, 'supabase/functions/_shared/share-strings.ts'), 'utf8');
    expect(strings).toContain('watches: ["Saat", "Saat"], arrivals: ["Eklenen saat", "Eklenen saat"],');
    expect(strings).toContain('readings: ["Ölçüm", "Ölçüm"],');
    // The app-wide headings keep their plural.
    expect(tr['Watches']).toBe('Saatler');
  });

  it('an unknown key is dropped, a fifth number is not drawn, counts are whole and never negative', () => {
    const l = yearCardLines({ hero: null, numbers: [
      { key: 'price', value: 9000 }, null, { key: 'wears', value: 10.6 }, { key: 'days', value: -4 },
      { key: 'watches', value: 2 }, { key: 'kudos', value: 1 }, { key: 'readings', value: 5 },
    ] }, 'daily', 0, null, 'en-US');
    expect(l.numbers.map((n) => n.label)).toEqual(['Wears', 'Days', 'Watches', 'Like']);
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
    const t = (s, v) => { seen.push(s); return '[' + s.replace(/\{(\w+)\}/g, (m, k) => (v ? v[k] : '')) + ']'; };
    const l = yearCardLines(PUB, 'rotator', 12, t, 'en-US');
    expect(l.title).toBe('[2026 ON THE WRIST]');
    expect(l.type.name).toBe('[The Rotator]');
    expect(l.numbers.map((n) => n.label)).toEqual(['[Wears]', '[Days]', '[Watches]', '[Most accurate]']);
    // The rate's unit is a translated phrase too ("s/day", never the short "s/d").
    expect(seen).toContain('{rate} s/day');
    expect(l.numbers[3].value).toBe('[+1.4 s/day]');
    expect(seen).toContain('{year} on the wrist');
    // The watch is the member's own text: never translated.
    expect(l.hero).toEqual({ brand: 'Omega', name: 'Speedmaster' });
  });

  it('digits follow the locale it is given', () => {
    const l = yearCardLines({ hero: null, numbers: [{ key: 'wears', value: 1214 }, { key: 'best_rate', value: -2.5 }] }, 'daily', 0, null, 'de');
    expect(l.numbers.map((n) => n.value)).toEqual(['1.214', '-2,5 s/day']);
  });
});

describe('yearRecapShareUrl', () => {
  it('is the share-recap page with the token, like the monthly link', () => {
    expect(yearRecapShareUrl('abc123')).toBe('https://api.wrotate.com/functions/v1/share-recap?t=abc123');
    expect(yearRecapShareUrl('a b&c')).toBe('https://api.wrotate.com/functions/v1/share-recap?t=a%20b%26c');
    expect(idx).toContain('`https://api.wrotate.com/functions/v1/share-recap?t=${encodeURIComponent(token)}`');
  });
});

// Task 13: the Android app's share sheet takes the picture where the WebView
// cannot; everywhere else Share does what it did before.
describe('yearShareRoute', () => {
  const r = (o) => yearShareRoute({ hasFile: true, share: false, canShareFile: false, appShare: false, ...o });
  it('a share sheet that takes the file keeps it, bridge or not', () => {
    expect(r({ share: true, canShareFile: true })).toBe('file');
    expect(r({ share: true, canShareFile: true, appShare: true })).toBe('file');
  });
  it('the app bridge takes the picture where the browser cannot', () => {
    expect(r({ appShare: true })).toBe('app');
    expect(r({ share: true, canShareFile: false, appShare: true })).toBe('app');
  });
  it('without the bridge: link alone, or a copied link, as before', () => {
    expect(r({ share: true })).toBe('link');
    expect(r({})).toBe('copy');
  });
  it('no picture yet: never the bridge or the file', () => {
    expect(r({ hasFile: false, share: true, canShareFile: true, appShare: true })).toBe('link');
    expect(r({ hasFile: false, appShare: true })).toBe('copy');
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

  it('the promo action opens the story as the card, or as a link when a go link fired it, and the composer can pick it', () => {
    expect(idx).toMatch(/\n\s+open_year_recap:\s+\(slot\) => openYearRecapWhenLoaded\(slot \? 'card' : 'link'\),/);
    expect(idx).toMatch(/open_year_recap: 'Open the year recap story'/);
  });

  it('the promo context says whether the member has a year loaded', () => {
    expect(fnBody('promoCtx')).toMatch(/hasYearRecap:\s+!!_yearRecap,/);
  });

  it('the Stats row is the first thing on the Stats page, hidden until a year loads', () => {
    const m = idx.match(/<div id="page-stats" class="page">\s*(?:<!--[\s\S]*?-->\s*)?<div id="year-recap-entry"([^>]*)>([\s\S]*?)<\/div>\s*<div class="stats-top">/);
    expect(m).not.toBeNull();
    expect(m[1]).toMatch(/class="[^"]*\bhidden\b/);
    expect(m[2]).toContain('Your 2026 on the wrist');
    expect(m[2]).toMatch(/<button type="button" class="btn btn-primary btn-sm" onclick="openYearRecap\('stats'\)">Open<\/button>/);
  });

  it('a year that loads after the feed brings the card and the row in; an account switch takes the row away', () => {
    const load = fnBody('loadYearRecap');
    expect(load).toMatch(/injectPromoCards\(\);/);
    expect(load).toMatch(/renderYearRecapEntry\(\);/);
    expect(fnBody('resetYearRecap')).toMatch(/renderYearRecapEntry\(\);/);
    expect(fnBody('renderYearRecapEntry')).toMatch(/classList\.toggle\('hidden', !_yearRecap \|\|/);
    // The What's New note also waits for the launch (the experiment existing).
    expect(fnBody('renderYearRecapEntry')).toMatch(/id === 'wn-year-recap' && !launched/);
    expect(fnBody('renderYearRecapEntry')).toMatch(/launched = !!\(EXPERIMENTS && EXPERIMENTS\.year_recap\)/);
  });

  it('a go link that lands before the year waits for it; a member with no year gets nothing', () => {
    const when = fnBody('openYearRecapWhenLoaded');
    expect(when).toMatch(/if \(_yearRecapLoaded\) \{ openYearRecap\(source\); return; \}/);
    expect(when).toMatch(/_yearRecapOpenWanted = source;/);
    // Only a year that loaded opens it; the wish is dropped either way, and on sign-out.
    expect(fnBody('loadYearRecap')).toMatch(/_yearRecapOpenWanted = null;[\s\S]*if \(_yearRecap\) \{[^\n]*if \(wanted\) openYearRecap\(wanted\);/);
    expect(fnBody('resetYearRecap')).toMatch(/_yearRecapOpenWanted = null;/);
  });

  it('the story names its year from the constant, not from the markup', () => {
    expect(fnBody('openYearRecap')).toMatch(/setAttribute\('aria-label', yearRecapTitle\(YEAR_RECAP_YEAR\)\)/);
  });
});

// Task 9: the Help entry and the What's New note. Both are about a feature a
// member without a year never sees, so both stay hidden until the year loads.
describe('Help and What\'s New', () => {
  it('both sit in the page hidden, and come and go with the year', () => {
    expect(idx).toMatch(/<div class="help-step hidden" id="help-year-recap">/);
    expect(idx).toMatch(/<div class="stack-3 hidden" id="wn-year-recap">/);
    const body = idx.slice(idx.indexOf('function renderYearRecapEntry('), idx.indexOf('function openYearRecapWhenLoaded('));
    expect(body).toMatch(/\['year-recap-entry', 'help-year-recap', 'wn-year-recap'\]/);
    expect(body).toMatch(/updateWnBadge\(\);/);
  });
  it('the What\'s New note sits in December by its launch day (2026-12-10), above the older notes that stay English', () => {
    const modal = /<div id="whats-new-modal"[\s\S]*?closeWhatsNew\(\)">Close/.exec(idx)[0];
    const at = modal.indexOf('id="wn-year-recap"');
    expect(at).toBeGreaterThan(modal.indexOf('>December 2026<'));
    expect(at).toBeLessThan(modal.indexOf('>November 2026<'));
    const titles = [...modal.matchAll(/class="item-title">([^<]+)</g)].map((m) => m[1]);
    expect(titles[0]).toBe('Wear Test: A Second Way to Measure');   // the newest note is first
    const y = titles.indexOf('Year on the Wrist');
    expect(titles.slice(y - 1, y + 2)).toEqual(['Nicknames for Your Watches', 'Year on the Wrist', 'Pick Your Watch by Its Photo']);
    expect(at).toBeLessThan(modal.indexOf('<div data-i18n-skip>'));
  });
  it('a hidden note does not light the What\'s New dot', () => {
    const v = idx.slice(idx.indexOf('function wnVersion('), idx.indexOf('function updateWnBadge('));
    expect(v).toMatch(/if \(!withHidden\) copy\.querySelectorAll\('\.hidden'\)\.forEach\(\(n\) => n\.remove\(\)\)/);
  });
  it('a member who read every note, hidden ones too, stays read while the year loads or fails to', () => {
    const seen = idx.slice(idx.indexOf('function wnSeen('), idx.indexOf('function updateWnBadge('));
    expect(seen).toMatch(/return seen === wnVersion\(\) \|\| seen === wnVersion\(true\);/);
    expect(idx.slice(idx.indexOf('function updateWnBadge('), idx.indexOf("document.addEventListener('experiments:loaded', updateWnBadge)"))).toMatch(/!wnSeen\(\)/);
    // Opening What's New while the note is hidden keeps the mark that covers it.
    const open = idx.slice(idx.indexOf('function openWhatsNew('), idx.indexOf('function closeWhatsNew('));
    expect(open).toMatch(/if \(safeLS\.get\('wristlog_wn_seen'\) !== wnVersion\(true\)\) safeLS\.set\('wristlog_wn_seen', wnVersion\(\)\);/);
  });
});

// Every word the story, its picture, its share and its two ways in put on
// screen exists in every language (docs/i18n.md: English is the key; a missing
// entry silently shows English).
describe('year recap: every label is in every language', () => {
  const section = idx.slice(idx.indexOf('// ══ YEAR ON THE WRIST'), idx.indexOf('// ══ end: Year on the Wrist'));
  const decode = (s) => s.replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n)).replace(/&times;/g, '×')
    .replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  // The inner HTML of the first element with this id, as the page's walker reads it.
  const inner = (id) => {
    const m = new RegExp(`<div[^>]* id="${id}"[^>]*>([\\s\\S]*?)\\n {0,10}</div>\\n`).exec(idx);
    expect(m, id).not.toBeNull();
    return m[1];
  };
  const textOf = (html, cls) => {
    const m = new RegExp(`<div class="${cls}">([\\s\\S]*?)</div>`).exec(html);
    expect(m, cls).not.toBeNull();
    return decode(m[1]);
  };
  const overlay = /<div id="year-recap"[^>]*>[\s\S]*?id="year-recap-slide"/.exec(idx)[0];
  const entry = inner('year-recap-entry');
  const help = inner('help-year-recap');
  const wn = inner('wn-year-recap');
  const types = ['daily', 'loyalist', 'weekender', 'rotator', 'regulator', 'collector', 'newcomer'].map(yearRecapTypeCopy);
  const labels = [
    ...scriptStrings(section),                                              // tx() and toast() in the story, the picture and the share
    ...types.flatMap((c) => [c.name, c.why]),                               // tx(copy.name), tx(copy.why)
    ...[...overlay.matchAll(/aria-label="([^"]+)"/g)].map((m) => m[1]),     // the dialog and its close button
    textOf(entry, 'title-sm'), />([^<]+)<\/button>/.exec(entry)[1],          // the Stats row
    textOf(help, 'help-step-title'), textOf(help, 'help-step-desc'),
    textOf(wn, 'item-title'), textOf(wn, 'body-muted'),
  ];

  it('collects what it should', () => {
    for (const k of ['Your {year} on the wrist', 'Tap to continue · tap the left side to go back', '{0}% of members', '{0}% of members got this type', '{n} of {of}', 'Most accurate',
      'Likes', 'likes received', 'Stop sharing', 'The link opens a public page of your year. Private watches are never named.',
      'Your year is in Stats whenever you want it.', 'Sharing stopped. The old link no longer works.',
      'Copy link', 'Link copied!', 'Share link not ready — try again in a moment', '1 wear', 'The Weekender',
      'Your collection grew this year.', 'Your 2026 on the wrist', 'Close', 'Open', 'Year on the Wrist']) expect(labels).toContain(k);
    expect(labels.find((k) => k.startsWith('Your 2026 as a story: tap'))).toMatch(/<strong>Stop sharing<\/strong>/);
    expect(labels.join(' ')).not.toMatch(/kudos/i);
    expect(labels.find((k) => k.startsWith('Your 2026 on WRotate as a story you tap through: your'))).toMatch(/<strong>Share<\/strong>/);
    expect(labels.length).toBeGreaterThan(70);
  });

  it('the extractor lists every one of them', () => {
    const keys = JSON.parse(readFileSync(join(root, 'i18n/en.keys.json'), 'utf8'));
    expect(labels.filter((k) => !keys.includes(k))).toEqual([]);
  });

  for (const lang of languages()) {
    it(`${lang}: has every one`, () => {
      const dict = JSON.parse(readFileSync(join(root, `i18n/${lang}.json`), 'utf8'));
      expect(labels.filter((k) => typeof dict[k] !== 'string' || !dict[k].trim())).toEqual([]);
    });

    it(`${lang}: the story's timegrapher heading is the public page's, in the app's word for it`, () => {
      const dict = JSON.parse(readFileSync(join(root, `i18n/${lang}.json`), 'utf8'));
      const strings = readFileSync(join(root, 'supabase/functions/_shared/share-strings.ts'), 'utf8');
      const block = strings.split(new RegExp(`\\n  ${lang}: \\{`))[1].split(/\n  [a-z]{2}: \{/)[0];
      expect(block.match(/benchTitle: "([^"]+)"/)[1]).toBe(dict['On the timegrapher']);
      // The heading names the feature the way the tab does (Turkish keeps "Timegrapher").
      const word = dict['Timegrapher'].toLowerCase();
      expect(dict['On the timegrapher'].toLowerCase()).toContain(word);
    });
  }
});

// ── The link preview picture (Task 12) ──────────────────────────────────────
// The public year page's og:image as a 1200 x 630 JPEG the app draws and
// uploads: generateYearSvg's summary, built from recap.pub alone. The plan is
// everything drawn on it; the canvas only paints it.
describe('yearPreviewPlan', () => {
  const SECRET = { id: 'p', brand: 'Patek', name: 'Secret Nautilus', image: 'https://x.test/secret.jpg', private: true };
  // The member's own slides name a private watch and the fan; pub does not.
  const yearData = (pub, over = {}) => ({
    recap: {
      year: 2026, type: 'rotator', displayName: 'Test User',
      slides: [{ kind: 'top', top: [{ watch: SECRET, days: 80 }] }, { kind: 'fan', name: 'Fanny Fan', avatar: null, kudos: 3 }],
      pub, ...over,
    },
    type_share: 12,
  });
  const texts = (plan) => plan.texts.map((t) => t.text);

  it('a full public year: hero on the left, the words in the SVG\'s places', () => {
    const plan = yearPreviewPlan(yearData(PUB), null, 'en-US');
    expect(plan.hero).toEqual({ brand: 'Omega', name: 'Speedmaster', image: 'https://x.test/a.jpg', cx: 260, cy: 270 });
    expect(texts(plan)).toEqual([
      'Omega Speedmaster', '2026 ON THE WRIST', 'Test User', 'The Rotator', '12% of members',
      '1,214', 'WEARS', '198', 'DAYS', '7', 'WATCHES', '+1.4 s/day', 'MOST ACCURATE', 'WRotate · wrotate.com',
    ]);
    const at = (text) => plan.texts.find((t) => t.text === text);
    expect(at('Omega Speedmaster')).toMatchObject({ x: 260, y: 450, align: 'center', size: '--card-yp-fs-sub', color: 'ink' });
    expect(at('2026 ON THE WRIST')).toMatchObject({ x: 460, y: 130, align: 'left', size: '--card-yp-fs-label', weight: '--fw-bold', color: 'gold', maxW: 650 });
    expect(at('The Rotator')).toMatchObject({ x: 460, y: 275, size: '--card-yp-fs-type', weight: '--fw-heavy', color: 'gold' });
    expect(at('12% of members')).toMatchObject({ y: 318, color: 'soft' });
    // Four numbers share the column in four.
    expect(['1,214', '198', '7', '+1.4 s/day'].map((v) => at(v).x)).toEqual([460, 623, 785, 948]);
    expect(at('1,214')).toMatchObject({ y: 440, size: '--card-yp-fs-num', maxW: 650 / 4 - 12 });
    expect(at('WEARS')).toMatchObject({ y: 474, size: '--card-yp-fs-stat', color: 'soft' });
    expect(at('WRotate · wrotate.com')).toMatchObject({ x: 460, y: 545 });
    for (const t of plan.texts) {
      expect(t.size).toMatch(/^--card-yp-/);
      expect(t.weight).toMatch(/^--fw-/);
      expect(['gold', 'ink', 'soft']).toContain(t.color);
    }
  });

  it('reads pub only: a private watch, its photo and the fan never reach it', () => {
    // pub's hero is a different, public watch than the private one the slides name.
    const json = JSON.stringify(yearPreviewPlan(yearData(PUB), null, 'en-US'));
    for (const leak of ['Patek', 'Secret', 'Nautilus', 'secret.jpg', 'Fanny']) expect(json).not.toContain(leak);
    // A hero that is private (or blanked) is not drawn, its photo with it, even if pub carried one.
    for (const hero of [SECRET, BLANK, null]) {
      const plan = yearPreviewPlan(yearData({ ...PUB, hero }), null, 'en-US');
      expect(plan.hero).toBeNull();
      expect(JSON.stringify(plan)).not.toMatch(/Patek|Secret|secret\.jpg/);
    }
  });

  it('no hero: the text column takes the card', () => {
    const plan = yearPreviewPlan(yearData({ ...PUB, hero: null }), null, 'en-US');
    expect(plan.hero).toBeNull();
    expect(plan.texts[0]).toMatchObject({ text: '2026 ON THE WRIST', x: 110, maxW: 1000 });
    expect(plan.texts.find((t) => t.text === '1,214').x).toBe(110);
  });

  it('a hero with no photo has a null image (the initials are drawn)', () => {
    expect(yearPreviewPlan(yearData({ ...PUB, hero: { ...HERO, image: '' } }), null, 'en-US').hero.image).toBeNull();
    expect(yearPreviewPlan(yearData({ ...PUB, hero: { ...HERO, brand: '' } }), null, 'en-US').texts[0].text).toBe('Speedmaster');
  });

  it('no type share, no numbers: those lines are left out; no display name reads "Someone", as on the SVG', () => {
    const d = { ...yearData({ hero: null, numbers: [], slides: [] }, { displayName: '' }), type_share: null };
    expect(texts(yearPreviewPlan(d, null, 'en-US'))).toEqual(['2026 ON THE WRIST', 'Someone', 'The Rotator', 'WRotate · wrotate.com']);
    expect(yearPreviewPlan(d, null, 'en-US').texts[1]).toMatchObject({ x: 110, y: 185, size: '--card-yp-fs-name' });
    // In the member's language, through the translator.
    expect(texts(yearPreviewPlan(d, (k) => (k === 'Someone' ? 'Jemand' : k), 'de-DE'))).toContain('Jemand');
  });

  it('nothing to draw from: null', () => {
    expect(yearPreviewPlan(null)).toBeNull();
    expect(yearPreviewPlan({})).toBeNull();
    expect(yearPreviewPlan({ recap: { year: 2026 } })).toBeNull();
  });

  it('the words go through the translator', () => {
    const seen = [];
    const plan = yearPreviewPlan(yearData(PUB), (s, v) => { seen.push(s); return '~' + (v ? s.replace(/\{(\w+)\}/g, (m, k) => v[k]) : s); }, 'en-US');
    expect(seen).toContain('{0}% of members');
    expect(seen).toContain('The Rotator');
    expect(texts(plan)).toContain('~12% of members');
  });
});

// The app sends the picture only while the server would show it: share-recap
// redacts a watch made private or gone, and a top brand no public watch
// carries, and then keeps the SVG. A picture sent anyway would sit at a
// public URL showing what the member has since hidden.
describe('yearPreviewAllowed', () => {
  const W = (id, brand, watchPrivacy = null) => ({ id, brand, name: 'x', watchPrivacy });
  const ref = (id, brand) => ({ id, brand, name: 'x', image: null, private: false });
  const pubOf = (slides, hero = ref('a', 'Omega')) => ({ hero, numbers: [], slides });
  const ALL = [
    { kind: 'top', top: [{ watch: ref('a', 'Omega'), days: 9 }, { watch: BLANK, days: 4 }] },
    { kind: 'day', dow: 2, wears: 4, watch: ref('b', 'Seiko') },
    { kind: 'day', dow: 3, wears: 4, watch: null },
    { kind: 'comeback', watch: ref('c', 'Tudor'), gapDays: 40 },
    { kind: 'accurate', watch: ref('b', 'Seiko'), rate: -1 },
    { kind: 'arrivals', count: 2, watches: [ref('c', 'Tudor'), BLANK] },
    { kind: 'kudos', received: 3, given: 1, post: { logId: 'l', watch: ref('a', 'Omega'), likes: 2, photoUrl: null, public: true } },
    { kind: 'kudos', received: 3, given: 1, post: null },
    { kind: 'brands', brand: ' omega', share: 40, basis: 'wears' },
    { kind: 'numbers', wears: 1, days: 1, watches: 1 },
    null,
  ];
  const COLL = [W('a', 'Omega', 'public'), W('b', 'Seiko', null), W('c', 'Tudor', ''), W('d', 'Patek', 'private')];

  it('every named watch still public and the brand still carried: allowed', () => {
    expect(yearPreviewAllowed(pubOf(ALL), COLL, 'public')).toBe(true);
    expect(yearPreviewAllowed(pubOf([], null), [], 'public')).toBe(true);
    expect(yearPreviewAllowed({ hero: null, numbers: [] }, null, 'public')).toBe(true);
  });

  it('a watch pub names that is now private, followers-only or gone: not allowed', () => {
    for (const [id, privacy] of [['a', 'private'], ['b', 'followers'], ['c', 'private']]) {
      const coll = COLL.map((w) => (w.id === id ? { ...w, watchPrivacy: privacy } : w));
      expect(yearPreviewAllowed(pubOf(ALL), coll, 'public'), id).toBe(false);
    }
    expect(yearPreviewAllowed(pubOf(ALL), COLL.filter((w) => w.id !== 'b'), 'public'), 'gone').toBe(false);
    expect(yearPreviewAllowed(pubOf([]), [W('a', 'Omega', 'private')], 'public'), 'the hero').toBe(false);
    const kudosOnly = [{ kind: 'kudos', received: 1, given: 0, post: { logId: '', watch: ref('z', 'Z'), likes: 1, photoUrl: null, public: false } }];
    expect(yearPreviewAllowed(pubOf(kudosOnly, null), COLL, 'public'), 'the post\'s watch').toBe(false);
  });

  it('the top brand no public watch carries now: not allowed (case and spaces ignored)', () => {
    const coll = [null, W('a', 'Omega', 'public'), W('e', 'OMEGA ', 'private'), W('b', 'Seiko'), W('c', 'Tudor'), { id: 'f', brand: null, watchPrivacy: null }];
    expect(yearPreviewAllowed(pubOf(ALL), coll, 'public')).toBe(true);
    expect(yearPreviewAllowed(pubOf([{ kind: 'brands', brand: 'Patek', share: 50, basis: 'collection' }], null), COLL, 'public')).toBe(false);
    expect(yearPreviewAllowed(pubOf([{ kind: 'brands', brand: null, share: 50, basis: 'collection' }], null), COLL, 'public')).toBe(false);
  });

  it('no pub: not allowed', () => {
    expect(yearPreviewAllowed(null, COLL, 'public')).toBe(false);
    // Only a public collection has public watches: outside one, neither a watch
    // with no setting of its own nor one set to public may be on the picture.
    const dflt = [W('a', 'Omega'), W('b', 'Rolex')];
    const setPublic = [W('a', 'Omega', 'public')];
    for (const vis of ['friends', 'followers', 'private', null, undefined]) {
      expect(yearPreviewAllowed(pubOf([]), dflt, vis), String(vis)).toBe(false);
      expect(yearPreviewAllowed(pubOf([]), setPublic, vis), String(vis)).toBe(false);
    }
  });
});

// The preview's sizes are generateYearSvg's (share-recap/year.ts), which the
// page shows when there is no picture: change one and not the other and this fails.
describe('--card-yp-* tokens and generateYearSvg', () => {
  const css = readFileSync(join(root, 'design-system.css'), 'utf8');
  const svg = readFileSync(join(root, 'supabase/functions/share-recap/year.ts'), 'utf8');
  const fn = svg.slice(svg.indexOf('export function generateYearSvg'));
  const px = (name) => { const m = css.match(new RegExp(`${name}:\\s*(\\d+)px;`)); return m ? Number(m[1]) : null; };
  // The font size on the one <text> line of generateYearSvg that carries `marker`.
  const sizeOn = (marker) => {
    const lines = fn.split('\n').filter((l) => l.includes(marker) && l.includes('font-size='));
    expect(lines, marker).toHaveLength(1);
    return Number(lines[0].match(/font-size="(\d+)"/)[1]);
  };
  it('each text size equals its token', () => {
    expect(px('--card-yp-fs-label')).toBe(sizeOn('Y.headline'));
    expect(px('--card-yp-fs-name')).toBe(sizeOn('S.someone'));
    expect(px('--card-yp-fs-type')).toBe(sizeOn('type.name, 20'));
    expect(px('--card-yp-fs-sub')).toBe(sizeOn('Y.ofMembers'));
    expect(px('--card-yp-fs-sub')).toBe(sizeOn('watchLabel(hero'));
    expect(px('--card-yp-fs-foot')).toBe(sizeOn('wrotate.com'));
    expect(px('--card-yp-fs-initials')).toBe(sizeOn('initials(hero.brand'));
  });
  it('the numbers, their labels and the hero circle match too', () => {
    expect(px('--card-yp-fs-num')).toBe(Number(fn.match(/const valueSize = Math\.min\((\d+),/)[1]));
    expect(px('--card-yp-fs-stat')).toBe(Number(fn.match(/Math\.min\((\d+), spacing \?/)[1]));
    expect(px('--card-yp-hero')).toBe(2 * Number(fn.match(/const cx = \d+, cy = \d+, r = (\d+);/)[1]));
  });
});
