import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { describe, it, expect } from 'vitest';
import { CHART_DOT_R, accuracyTrendSvg, accuracyStripSvg } from '../wrotate_test.js';

// The two accuracy charts build SVG as plain strings: pure functions, mirrored in wrotate_test.js, with no page
// to read a design token from. Their dot sizes live in CHART_DOT_R (both copies, byte-identical per
// mirror-drift.test.js). This file is what ties that object to design-system.css: change a size in one place
// only and it fails.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(join(root, 'design-system.css'), 'utf8');
const idx = readFileSync(join(root, 'index.html'), 'utf8');
const px = (name) => { const m = css.match(new RegExp(`${name}:\\s*([\\d.]+)px;`)); return m ? Number(m[1]) : null; };
const TOKEN_OF = { day: '--chart-dot', focus: '--chart-dot-focus', row: '--chart-dot-row' };

describe('chart dot sizes: CHART_DOT_R and the --chart-dot tokens', () => {
  it('every size in CHART_DOT_R equals its token, and none is unlisted', () => {
    expect(Object.keys(CHART_DOT_R).sort()).toEqual(Object.keys(TOKEN_OF).sort());
    for (const [key, token] of Object.entries(TOKEN_OF)) expect(px(token), `${token} vs CHART_DOT_R.${key}`).toBe(CHART_DOT_R[key]);
  });
  it('the page declares the same object', () => {
    const m = idx.match(/^const CHART_DOT_R = (\{[^}]*\});$/m);
    expect(m, 'CHART_DOT_R in index.html').not.toBeNull();
    expect(new Function(`return ${m[1]}`)()).toEqual(CHART_DOT_R);
  });
  it('the charts draw their dots at those sizes', () => {
    const trend = accuracyTrendSvg([{ date: '2026-12-01', median: 2, min: 1, max: 3, n: 2 }, { date: '2026-12-03', median: -4, min: -4, max: -4, n: 1 }]);
    expect([...trend.matchAll(/<circle[^>]* r="([^"]+)"/g)].map(m => Number(m[1]))).toEqual([CHART_DOT_R.day, CHART_DOT_R.focus]);
    const strip = accuracyStripSvg({ latest: { rate: 3, created_at: '2026-12-03T10:00:00Z' }, inRange: null });
    expect([...strip.matchAll(/<circle[^>]* r="([^"]+)"/g)].map(m => Number(m[1]))).toEqual([CHART_DOT_R.row]);
  });
  it('neither builder types a radius of its own', () => {
    for (const fn of ['accuracyTrendSvg', 'accuracyStripSvg']) {
      const at = idx.indexOf(`function ${fn}(`); const body = idx.slice(at, idx.indexOf('\n}\n', at));
      expect(body.length).toBeGreaterThan(200);
      expect(body.match(/\sr="(?:[\d.]|\$\{[^}]*\d)[^"]*"/g) || [], fn).toEqual([]);
    }
  });
});
