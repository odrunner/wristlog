// Google's bill by day (admin Traffic tab). Google has no API for the bill, so
// cost-report.py copies the billing export into google_cost_daily once a day
// and this helper turns those rows into the card's totals.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { googleCostSummary } from '../wrotate_test.js';

const rows = [
  { day: '2026-12-10', total: '9.5', search_cost: '8', searches: 900 },
  { day: '2026-12-12', total: 2, search_cost: 1.25, searches: 300 },
  { day: '2026-11-30', total: 1, search_cost: 0, searches: 40 },
  { day: '2026-12-11', total: 6, search_cost: 5, searches: 600 },
];

describe('googleCostSummary', () => {
  it('handles no rows', () => {
    const s = googleCostSummary(null, '2026-12-12');
    expect(s.latest).toBeNull();
    expect(s.days).toEqual([]);
    expect(s.months).toEqual([]);
    expect(s.mtd.total).toBe(0);
  });

  it('orders days newest first and reads numbers stored as text', () => {
    const s = googleCostSummary(rows, '2026-12-12');
    expect(s.days.map(d => d.day)).toEqual(['2026-12-12', '2026-12-11', '2026-12-10', '2026-11-30']);
    expect(s.latest).toEqual({ day: '2026-12-12', total: 2, search: 1.25, searches: 300 });
    expect(s.days[2].total).toBe(9.5);
  });

  it('totals the month so far and each month the rows hold', () => {
    const s = googleCostSummary(rows, '2026-12-12');
    expect(s.mtd).toEqual({ total: 17.5, search: 14.25, searches: 1800, days: 3 });
    expect(s.months).toEqual([
      { month: '2026-12', total: 17.5, search: 14.25, searches: 1800, days: 3 },
      { month: '2026-11', total: 1, search: 0, searches: 40, days: 1 },
    ]);
  });

  it('last 7 days means the 7 newest days on file', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ day: '2026-12-0' + (i + 1), total: 1, search_cost: 0, searches: 1 }));
    expect(googleCostSummary(many, '2026-12-09').last7).toEqual({ total: 7, search: 0, searches: 7, days: 7 });
  });

  it('skips broken rows and treats missing numbers as zero', () => {
    const s = googleCostSummary([null, { total: 5 }, { day: '2026-12-01' }], '2027-01-01');
    expect(s.days).toEqual([{ day: '2026-12-01', total: 0, search: 0, searches: 0 }]);
    expect(s.mtd.days).toBe(0);
  });
});

describe('google_cost_daily SQL: grants', () => {
  const sql = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'sql', '2026-12-11-google-cost-daily.sql'), 'utf8');
  it('is readable by admins only and written by the service role only', () => {
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/USING \(\(SELECT public\.is_admin\(\)\)\)/);
    const revoke = sql.indexOf('REVOKE ALL ON public.google_cost_daily FROM PUBLIC, anon, authenticated;');
    expect(revoke).toBeGreaterThan(-1);
    expect(revoke).toBeLessThan(sql.indexOf('GRANT SELECT ON public.google_cost_daily TO authenticated'));
    expect(sql).toMatch(/GRANT SELECT, INSERT, UPDATE ON public\.google_cost_daily TO service_role;/);
    expect(sql).not.toMatch(/GRANT (INSERT|UPDATE|ALL)[^,]* ON public\.google_cost_daily TO (anon|authenticated)/);
  });
});
