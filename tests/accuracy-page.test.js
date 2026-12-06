import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { median, fmtRate, summarize, byAccuracy, rank, readModels, pageHtml, MIN_MODEL_OWNERS, MIN_BRAND_OWNERS, MAX_MODELS } from '../scripts/gen-accuracy-page.mjs';
import { SITE_FILES } from '../scripts/build-site.mjs';

// /accuracy/ — "Which watches actually keep time?" (weekly report 2026-12-06,
// item 26). Built from the numbers the model snapshots already publish.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const page = readFileSync(join(root, 'accuracy/index.html'), 'utf8');
const m = (slug, brand, name, rates, sessions = rates.length) => ({ slug, brand, name, brandSlug: brand.toLowerCase(), rates, sessions });

describe('the numbers', () => {
  it('median of an odd and an even list, and of nothing', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBe(null);
  });
  it('a rate carries its sign, and a rounded zero carries none', () => {
    expect(fmtRate(2.54)).toBe('+2.5');
    expect(fmtRate(-7.6)).toBe('−7.6');
    expect(fmtRate(-0.04)).toBe('0.0');
  });
  it('the band is inclusive at five seconds either way', () => {
    expect(summarize([-5, 5, 5.1, -5.1, 0])).toEqual({ n: 5, med: 0, within: 3, pct: 60 });
  });
  it('orders by share in the band, then median nearer zero, then sample, then name', () => {
    const rows = [
      { label: 'd', n: 10, within: 5, med: 1 }, { label: 'a', n: 5, within: 4, med: 3 },
      { label: 'b', n: 5, within: 4, med: -1 }, { label: 'c', n: 20, within: 10, med: -1 }, { label: 'e', n: 20, within: 10, med: 1 },
    ].sort(byAccuracy).map(r => r.label);
    expect(rows).toEqual(['b', 'a', 'c', 'e', 'd']);
  });
});

describe('what gets ranked', () => {
  it('a model needs enough owners, a brand enough across its models', () => {
    const r = rank([
      m('a-one', 'A', 'One', Array(MIN_MODEL_OWNERS).fill(1)),
      m('a-two', 'A', 'Two', Array(MIN_MODEL_OWNERS - 1).fill(9)),
      m('b-one', 'B', 'One', Array(MIN_BRAND_OWNERS - 1).fill(2)),
    ]);
    expect(r.modelRows.map(x => x.label)).toEqual(['A One', 'B One']);
    expect(r.brandRows.map(x => [x.label, x.n, x.models, x.href])).toEqual([['A', MIN_MODEL_OWNERS * 2 - 1, 2, '/b/a/']]);
    expect(r.owners).toBe(MIN_MODEL_OWNERS * 2 - 1 + MIN_BRAND_OWNERS - 1);
    expect(r.models).toBe(3);
  });
  it('only the most measured models are listed', () => {
    const many = Array.from({ length: MAX_MODELS + 3 }, (_, i) => m(`s-${String(i).padStart(2, '0')}`, 'S', `M${i}`, Array(MIN_MODEL_OWNERS + i).fill(0)));
    const r = rank(many);
    expect(r.modelRows).toHaveLength(MAX_MODELS);
    expect(r.modelRows.map(x => x.label)).not.toContain('S M0');
  });
});

describe('the committed page', () => {
  const r = rank(readModels());
  it('is what the generator makes from the model pages on disk (re-run gen-accuracy-page.mjs if not)', () => {
    const hash = page.match(/design-system\.css\?v=([0-9a-f]+)/)[1];
    expect(pageHtml(r, hash)).toBe(page);
  });
  it('has rows, links only to pages that exist, and is published and in the sitemap', () => {
    expect(r.modelRows.length).toBeGreaterThanOrEqual(10);
    expect(r.brandRows.length).toBeGreaterThanOrEqual(3);
    for (const [, href] of page.matchAll(/<a href="(\/[wb]\/[^"]+)"/g)) {
      expect(() => readFileSync(join(root, href, 'index.html')), href).not.toThrow();
    }
    expect(SITE_FILES).toContain('accuracy/');
    expect(readFileSync(join(root, 'sitemap.xml'), 'utf8')).toContain('<loc>https://wrotate.com/accuracy/</loc>');
  });
  it('shows totals only: no single owner\'s reading, no script beyond the theme switch, no emoji', () => {
    expect(page).not.toMatch(/"members"|mp-data|supabase/);
    expect(page.match(/<script/g)).toHaveLength(1);
    expect(page).not.toMatch(/\p{Extended_Pictographic}/u);
  });
  it('model and brand pages link to it', () => {
    expect(readFileSync(join(root, 'w/rolex-submariner/index.html'), 'utf8')).toContain('href="/accuracy/"');
    expect(readFileSync(join(root, 'b/rolex/index.html'), 'utf8')).toContain('href="/accuracy/"');
    expect(readFileSync(join(root, 'w/all/index.html'), 'utf8')).toContain('href="/accuracy/"');
  });
});
