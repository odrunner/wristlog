// Google's bill by day (admin Traffic tab). Google has no API for the bill, so
// cost-report.py copies the billing export into google_cost_daily once a day
// and this helper turns those rows into the card's totals.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { googleCostSummary, costOverview } from '../wrotate_test.js';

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

describe('costOverview', () => {
  const input = {
    today: '2026-12-11',
    google: [{ day: '2026-12-02', total: '6' }, { day: '2026-12-01', total: 4 }, null, { total: 9 }],
    anthropic: [{ day: '2026-11-30', total: 1.5 }, { day: '2026-12-03', total: 0.5 }],
    monthly: [
      { label: 'Supabase', month: '2026-10-01', amount: '48.86' },
      { label: 'Supabase', month: '2026-12-01', amount: 50 },
      { label: 'Plan', month: '2026-10-01', amount: 100 },
      { label: 'Plan', month: '2026-12-01', amount: 0 },
      { label: '', month: '2026-12-01', amount: 5 },
    ],
    active: [{ month: '2026-12-01', active: 131 }, { month: '2026-11-01', active: 256 }, { month: '2026-10-01', active: 0 }, null],
  };
  const months = costOverview(input);

  it('lists every month from the first data to the current one, newest first', () => {
    expect(months.map(m => m.month)).toEqual(['2026-12', '2026-11', '2026-10']);
    expect(months.map(m => m.partial)).toEqual([true, false, false]);
  });

  it('adds the daily sources, and leaves a month with none of their rows at null', () => {
    expect(months[0].google).toBe(10);
    expect(months[0].anthropic).toBe(0.5);
    expect(months[1].google).toBeNull();
    expect(months[1].anthropic).toBe(1.5);
    expect(months[2].anthropic).toBeNull();
  });

  it('carries a typed bill forward until a newer amount, and 0 ends it', () => {
    expect(months[2].bills).toEqual([{ label: 'Plan', amount: 100, carried: false }, { label: 'Supabase', amount: 48.86, carried: false }]);
    expect(months[1].bills).toEqual([{ label: 'Plan', amount: 100, carried: true }, { label: 'Supabase', amount: 48.86, carried: true }]);
    expect(months[0].bills).toEqual([{ label: 'Supabase', amount: 50, carried: false }]);
  });

  it('totals the month and divides by its active members', () => {
    expect(months[0].total).toBe(60.5);
    expect(months[0].perActive).toBeCloseTo(60.5 / 131, 6);
    expect(months[1].total).toBeCloseTo(150.36, 6);
    expect(months[1].active).toBe(256);
    expect(months[2].perActive).toBeNull();          // nobody active: no division
  });

  it('with nothing on file there is one empty current month', () => {
    expect(costOverview({ today: '2026-12-11' })).toEqual([{ month: '2026-12', partial: true, google: null, anthropic: null,
      bills: [], billsTotal: 0, ads: null, total: 0, active: null, perActive: null }]);
  });

  it('advertising counts in its own month only and never carries forward', () => {
    const m = costOverview({ today: '2026-12-11', monthly: [
      { label: 'Apple Ads', month: '2026-10-01', amount: 30, ads: true },
      { label: 'Apple Ads', month: '2026-12-01', amount: '12.5', ads: true },
      { label: 'Other ads', month: '2026-12-01', amount: 2.5, ads: true },
      { label: 'Supabase', month: '2026-10-01', amount: 40 },
    ] });
    expect(m.map(x => x.ads)).toEqual([15, null, 30]);
    expect(m.map(x => x.total)).toEqual([55, 40, 70]);
    expect(m[0].bills).toEqual([{ label: 'Supabase', amount: 40, carried: true }]);
  });

  it('a one-time fee sits under bills in its own month only', () => {
    const m = costOverview({ today: '2026-12-11', monthly: [
      { label: 'Developer fee', month: '2026-11-01', amount: 25, once: true },
      { label: 'Free thing', month: '2026-11-01', amount: 0, once: true },
      { label: 'Supabase', month: '2026-11-01', amount: 40 },
    ] });
    expect(m[1].bills).toEqual([{ label: 'Supabase', amount: 40, carried: false }, { label: 'Developer fee', amount: 25, carried: false, once: true }]);
    expect(m.map(x => x.billsTotal)).toEqual([40, 65]);
    expect(m.map(x => x.ads)).toEqual([null, null]);
  });

  it('crosses a year end', () => {
    const m = costOverview({ today: '2027-01-05', monthly: [{ label: 'A', month: '2026-11-01', amount: 1 }] });
    expect(m.map(x => x.month)).toEqual(['2027-01', '2026-12', '2026-11']);
  });
});

describe('cost tab SQL: who can read and write', () => {
  const sql = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'sql', '2026-12-11-cost-tab.sql'), 'utf8');
  it('both tables are admin-only and closed to anon', () => {
    for (const t of ['anthropic_cost_daily', 'cost_monthly']) {
      expect(sql).toContain(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY;`);
      expect(sql).toContain(`REVOKE ALL ON public.${t} FROM PUBLIC, anon, authenticated;`);
    }
    expect(sql.match(/public\.is_admin\(\)/g).length).toBeGreaterThanOrEqual(4);
    expect(sql).not.toMatch(/GRANT [^;]* TO anon/);
  });
  it('the active-member count checks admin and is granted to signed-in members only', () => {
    expect(sql).toMatch(/WHERE public\.is_admin\(\)/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.admin_monthly_active\(int\) TO authenticated;/);
  });
});
