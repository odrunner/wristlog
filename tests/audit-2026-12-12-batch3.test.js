// Guards the third round of 2026-12-12 audit fixes
// (audit-results/2026-12-12-SUMMARY.md rows 10, 11, 14, 18).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => readFileSync(join(root, ...p), 'utf8');
const html = read('index.html');
const fnSrc = (name) => {
  const start = html.indexOf(`function ${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  let depth = 0, i = html.indexOf('{', start);
  for (; i < html.length; i++) {
    if (html[i] === '{') depth++;
    else if (html[i] === '}' && --depth === 0) break;
  }
  return html.slice(start, i + 1);
};

describe('Google bill: payments never stand in for bill days (row 10)', () => {
  const { googleBillRows, googleBillThrough } = new Function(
    `${fnSrc('googleBillThrough')}; ${fnSrc('googleBillRows')}; return { googleBillRows, googleBillThrough };`)();
  const rows = [
    { day: '2026-11-24', total: 0.5 },
    { day: '2026-11-25', total: 0.44 },
    { day: '2026-11-20', total: 25, paid: true },   // a payment the export has since passed
    { day: '2026-12-03', total: 25, paid: true },   // a payment the export has not reached
  ];
  it('names the newest day the export delivered', () => {
    expect(googleBillThrough(rows)).toBe('2026-11-25');
    expect(googleBillThrough([{ day: '2026-12-03', paid: true }])).toBe('');
    expect(googleBillThrough(null)).toBe('');
  });
  it('drops a payment row once real bill days reach it, keeps later ones', () => {
    expect(googleBillRows(rows).map(r => r.day)).toEqual(['2026-11-24', '2026-11-25', '2026-12-03']);
    expect(googleBillRows(null)).toEqual([]);
  });
  it('the Cost tab says how far behind the bill is', () => {
    expect(html).toContain('googleR.data = googleBillRows(googleR.data)');
    expect(fnSrc('renderGoogleCost')).toContain("row('Real bill through'");
  });
});

describe('watch screen asks before throwing edits away (row 11)', () => {
  it('a close with unsaved edits goes through the discard prompt', () => {
    const close = fnSrc('closeWatchModal');
    expect(close).toMatch(/force !== true && _wmDirty/);
    expect(close).toContain('confirmDiscardWatchEdits');
    expect(fnSrc('confirmDiscardWatchEdits')).toContain("tx('Discard changes?')");
  });
  it('typing in a watch field or tapping a type marks the screen edited', () => {
    const mark = fnSrc('_wmMarkDirty');
    expect(mark).toContain('#watch-modal');
    expect(mark).toContain('#watch-tag-picker .tag-pill');
    for (const ev of ['input', 'change', 'click']) {
      expect(html).toContain(`document.addEventListener('${ev}', _wmMarkDirty`);
    }
  });
  it('closes the page itself makes (after save, delete, past) never ask', () => {
    const forced = html.match(/closeWatchModal\(true\)/g) || [];
    expect(forced.length).toBeGreaterThanOrEqual(4);
  });
  it('the prompt is translated in every language', () => {
    for (const l of ['de', 'es', 'fr', 'it', 'pt', 'tr']) {
      const d = JSON.parse(read('i18n', `${l}.json`));
      for (const k of ['Discard changes?', 'Discard', 'Your changes to this watch are not saved.']) {
        expect(d[k], `${l}: ${k}`).toBeTruthy();
      }
    }
  });
});

describe('identify-watch daily cap (row 14)', () => {
  const src = read('supabase', 'functions', 'identify-watch', 'index.ts');
  it('counts a day as well as an hour, and fails closed', () => {
    expect(src).toContain('p_fn: "identify-watch:day"');
    expect(src).toMatch(/DAILY_LIMIT = isDemo \? 20 : 150/);
    expect(src).toMatch(/hour\.data > RATE_LIMIT \|\| day\.data > DAILY_LIMIT/);
    expect(src).toContain('Daily limit reached. Try again tomorrow.');
  });
});

describe('service banner (row 18)', () => {
  const check = fnSrc('checkServiceAlerts');
  it('stays once the date has passed and hides when nothing is due', () => {
    expect(check).toMatch(/s\.days <= 30/);
    expect(check).not.toMatch(/days >= 0/);
    expect(check).toContain("tx('Service Overdue')");
    expect(check).toContain('_serviceDueIds');
  });
  it('a tap opens the watch at its service date', () => {
    expect(html).toMatch(/class="reminder-banner-body u-cur-pointer" onclick="openServiceWatch\(\)"/);
    const open = fnSrc('openServiceWatch');
    expect(open).toContain("openSection('sec-condition')");
    expect(open).toContain('w-service');
  });
  it('its lines are translated in every language', () => {
    for (const l of ['de', 'es', 'fr', 'it', 'pt', 'tr']) {
      const d = JSON.parse(read('i18n', `${l}.json`));
      for (const k of ['Service Overdue', '{name}: the service date has passed', '{n} watches need a service: {names}']) {
        expect(d[k], `${l}: ${k}`).toBeTruthy();
      }
    }
  });
});
