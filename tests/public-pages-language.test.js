import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { languages, hashOf, PAGE_RUNTIME, MODEL_PAGES, SNAPSHOTS, LOADS_RUNTIME, inlineScripts, scriptStrings, templateStrings } from '../scripts/i18n.mjs';

// The public model page (/w/?m=), its generated twins (/w/<slug>/) and the brand pages
// (/b/<slug>/) follow the visitor's language like p/ and profile/ do (docs/i18n.md):
// a guard in the head loads the dictionary + /i18n/page.js for a chosen language and
// nothing for English; the stored translations are laid over the English by
// model-page.js with the same rules as inside the app.
const read = (f) => readFileSync(f, 'utf8');
const html = read('index.html');
const wPage = read('w/index.html');
const GUARD = /<!-- Languages \(docs\/i18n\.md\)[\s\S]*?<\/script>/;

function loadRenderer(win = {}) {
  const noop = () => {};
  const doc = { addEventListener: noop, getElementById: () => null, createElement: () => ({}), head: { appendChild: noop } };
  new Function('window', 'document', 'requestAnimationFrame', read('model-page.js'))(win, doc, noop);
  return win.WRModelPage;
}

describe('public pages: the language guard', () => {
  it('the model page and every snapshot are stamped with the dictionaries', () => {
    expect(MODEL_PAGES).toEqual(['w/index.html']);
    expect(SNAPSHOTS.length).toBeGreaterThanOrEqual(130);
    for (const f of [...MODEL_PAGES, ...SNAPSHOTS]) expect(LOADS_RUNTIME).toContain(f);
  });
  const guard = GUARD.exec(wPage)[0];
  it('requests nothing unless a supported language was chosen', () => {
    const loader = /var FILES = \{[^}]*\};[\s\S]*?document\.write\([^\n]*\n/.exec(guard)[0];
    const run = (stored, search = '') => {
      const writes = [], doc = { documentElement: {}, write: (x) => writes.push(x) };
      new Function('localStorage', 'location', 'document', loader)({ getItem: () => stored, setItem: (k, v) => { stored = v; } }, { search }, doc);
      return { writes, lang: doc.documentElement.lang };
    };
    for (const none of [null, 'en', 'xx']) expect(run(none)).toEqual({ writes: [], lang: undefined });
    const de = run('de');
    expect(de.lang).toBe('de');
    expect(de.writes).toHaveLength(1);
    expect(de.writes[0]).toMatch(/^<script src=\/i18n\/de\.js\?v=[0-9a-f]{8}><\/script><script src=\/i18n\/page\.js\?v=[0-9a-f]{8}><\/script>$/);
  });
  it('carries the current hash of every language file and of the runtime', () => {
    for (const lang of languages()) expect(guard).toContain(`'i18n/${lang}.js?v=${hashOf(read(`i18n/${lang}.js`))}'`);
    expect(guard).toContain(`'${PAGE_RUNTIME}?v=${hashOf(read(PAGE_RUNTIME))}'`);
  });
  it('every snapshot has the very same guard, ahead of its stylesheet, and stays English for a crawler', () => {
    for (const f of SNAPSHOTS) {
      const s = read(f);
      expect(GUARD.exec(s)?.[0], f).toBe(guard);
      expect(s.indexOf(guard), f).toBeLessThan(s.indexOf('<link rel="stylesheet"'));
      expect(s, f).toContain('<html lang="en">');
      // What is baked and embedded is English only: no translation travels in the committed page.
      const data = JSON.parse(s.match(/<script id="(?:mp|bp)-data" type="application\/json">([\s\S]*?)<\/script>/)[1]);
      expect((data.m || data.b).translations, f).toBeUndefined();
    }
  });
  it('the generator lifts the guard from w/index.html instead of keeping a copy', () => {
    const gen = read('scripts/gen-sitemap.mjs');
    expect(gen).toContain("could not lift the language guard from w/index.html");
    expect(gen.match(/\$\{LANG_GUARD\[0\]\}/g)).toHaveLength(2);
    expect(gen).not.toContain('var FILES = {');
  });
  it('the page\'s own labels are in the dictionary', () => {
    const keys = JSON.parse(read('i18n/en.keys.json'));
    const src = inlineScripts(wPage);
    for (const k of [...scriptStrings(src), ...templateStrings(src)]) expect(keys, k).toContain(k);
    for (const k of ['Browse all watch models', 'Get the app', 'This model page doesn’t exist (yet).', 'Track yours on WRotate', 'Public collections',
      '{0} — accuracy & who wears it | WRotate', '{0} watches — history, models & real-world accuracy | WRotate']) {
      expect(keys, k).toContain(k);
      for (const lang of languages()) expect(JSON.parse(read(`i18n/${lang}.json`))[k], `${lang}: ${k}`).toBeTruthy();
    }
  });
});

describe('public pages: asking for the text in the visitor\'s language', () => {
  it('an English visitor calls model_page exactly as before; another language adds p_lang and falls back', () => {
    for (const src of [wPage, read(SNAPSHOTS.find((f) => f.startsWith('w/')))]) {
      expect(src).toContain("db.rpc('model_page', { p_slug: ");
      expect(src).toMatch(/LANG !== 'en'[\s\S]{0,120}p_lang: LANG/);
      expect(src).toContain('WRModelPage.translatedModel(data.model, LANG)');
    }
    const brand = read(SNAPSHOTS.find((f) => f.startsWith('b/')));
    expect(brand).toContain('WRModelPage.translatedBrand(data.brand, LANG)');
    expect(brand).toContain("db.rpc('brand_page', { p_slug: SLUG })");
  });
  it('the SQL swaps model_page(text) for model_page(text, text) in one transaction and opens it to logged-out visitors', () => {
    const sql = read('sql/2026-12-05-model-page-languages.sql');
    const tx = sql.slice(sql.indexOf('DROP FUNCTION public.model_page(text);'));
    expect(tx).toMatch(/^DROP FUNCTION public\.model_page\(text\);\s+CREATE FUNCTION public\.model_page\(p_slug text, p_lang text DEFAULT NULL\)/);
    expect(sql.lastIndexOf('BEGIN;', sql.indexOf('DROP FUNCTION public.model_page(text);'))).toBeGreaterThan(sql.indexOf('COMMIT;'));   // its own transaction
    expect(tx.indexOf('GRANT EXECUTE ON FUNCTION public.model_page(text, text) TO anon, authenticated')).toBeLessThan(tx.indexOf('COMMIT;'));
    expect(tx.indexOf("NOTIFY pgrst, 'reload schema';")).toBeGreaterThan(tx.indexOf('COMMIT;'));
    expect(sql).not.toMatch(/DROP FUNCTION[^;]*CASCADE/i);
  });
});

describe('model-page.js lays stored translations over the English like the app does', () => {
  const MP = loadRenderer();
  const appSrc = /const MODEL_COLS_EN = [\s\S]*?\n}\n/.exec(html)[0];
  const app = (lang) => new Function('window', 'i18nLang', appSrc + '; return modelTr;')(lang === 'en' ? {} : { WR_I18N: { lang } }, () => lang);
  const brandSrc = /function brandTr\(b\) \{[\s\S]*?\n}\n/.exec(html)[0];
  const appBrand = (lang) => new Function('i18nLang', brandSrc + '; return brandTr;')(() => lang);
  const m = {
    id: 1, brand: 'Rolex', name: 'Submariner', description: 'A dive watch.', history: 'Born in 1953.',
    specs: { type: 'Dive watch', size: '40mm', materials: 'Steel' },
    refs_by_era: [{ reference: '5513', years: '1962', note: 'No date.' }, { reference: '1680', years: '1969' }],
    calibers_by_era: [{ caliber: 'Automatic', years: '1953' }, { caliber: 'Cal. 3135' }],
    translations: {
      de: { description: 'Eine Taucheruhr.', history: 'Geboren 1953.', extras: 2, specs: { type: 'Taucheruhr', materials: ' ', gone: 'x' }, ref_notes: ['Ohne Datum.', null], cals: { Automatic: 'Automatik' } },
      it: { description: 'Un orologio subacqueo.', specs: { type: 'Subacqueo' }, ref_notes: ['Senza data.', null], cals: { Automatic: 'Automatico' } },   // no marker
      fr: { description: 'Une plongeuse.', extras: 2, ref_notes: ['Sans date.'] },                                                                    // list changed length
      tr: 'broken',
    },
  };
  for (const lang of ['en', 'de', 'it', 'fr', 'tr', 'pt']) it(`${lang}: same result as the app's modelTr`, () => {
    expect(MP.translatedModel(m, lang)).toEqual(app(lang)(m));
  });
  it('German: story, word spec values, notes by position, calibre labels by their English', () => {
    const de = MP.translatedModel(m, 'de');
    expect(de).toMatchObject({ description: 'Eine Taucheruhr.', history: 'Geboren 1953.', specs: { type: 'Taucheruhr', size: '40mm', materials: 'Steel' } });
    expect(de.specs.gone).toBeUndefined();
    expect(de.refs_by_era.map((r) => r.note)).toEqual(['Ohne Datum.', undefined]);
    expect(de.calibers_by_era.map((c) => c.caliber)).toEqual(['Automatik', 'Cal. 3135']);
    expect(m.calibers_by_era[0].caliber).toBe('Automatic');   // the row itself is untouched
  });
  it('falls back to the English, whole, when there is nothing usable', () => {
    for (const lang of ['en', 'pt', 'tr', undefined, null]) expect(MP.translatedModel(m, lang)).toBe(m);
    expect(MP.translatedModel(null, 'de')).toBe(null);
    expect(MP.translatedModel({ id: 2, description: 'D' }, 'de')).toEqual({ id: 2, description: 'D' });   // an older database: no translations key
    expect(MP.translatedModel(m, 'fr').refs_by_era).toBe(m.refs_by_era);
    expect(MP.translatedModel(m, 'it')).toMatchObject({ description: 'Un orologio subacqueo.', specs: m.specs, calibers_by_era: m.calibers_by_era });
  });
  it('a brand\'s story the same way', () => {
    const b = { id: 'b', brand: 'Omega', description: 'A maker.', history: 'Since 1848.', translations: { de: { description: 'Ein Hersteller.', history: '' }, es: 7 } };
    for (const lang of ['en', 'de', 'es', 'fr']) expect(MP.translatedBrand(b, lang)).toEqual(appBrand(lang)(b));
    expect(MP.translatedBrand(b, 'de')).toMatchObject({ description: 'Ein Hersteller.', history: 'Since 1848.' });
    expect(MP.translatedBrand(b, 'en')).toBe(b);
    expect(MP.translatedBrand(null, 'de')).toBe(null);
  });
});

describe('model-page.js: a member\'s name is never handed to the translator', () => {
  const ctx = { m: { id: 1, brand: 'Rolex', name: 'Sub', slug: 's' }, o: { total_owners: 2, visible: [{ user_id: 'u', display_name: 'Steel & Co', username: 'steel' }] }, st: {}, facts: [], publicMode: true };
  const draw = (win) => { const el = { innerHTML: '', addEventListener: () => {}, querySelector: () => null }; loadRenderer(win).render(el, ctx, {}); return el.innerHTML; };
  it('English: plain markup, as it always was', () => {
    expect(draw({})).toContain('<span class="mp-owner-name">Steel &amp; Co</span>');
    expect(draw({})).not.toContain('<!--u-->');
  });
  it('with a dictionary: wrapped in the markers the translator steps over, and remembered', () => {
    const seen = [];
    const out = draw({ WR_I18N: { lang: 'de', dict: {} }, i18nMine: (s) => { seen.push(s); return s; }, tx: (s, v) => s.replace(/\{(\w+)\}/g, (x, k) => (v && k in v ? v[k] : x)) });
    expect(out).toContain('<span class="mp-owner-name"><!--u-->Steel &amp; Co<!--/u--></span>');
    expect(seen).toEqual(['Steel & Co']);
  });
});
