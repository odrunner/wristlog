import { test, expect } from '@playwright/test';

// 2026-12-09: the first open after a day away served a day-old cache snapshot.
// Active (24h) read 0 (cached last_active times counted against now) while its
// delta came from the server, and nothing said the numbers were old. Runs the
// real loadAdminStats() against a stubbed data layer.
const ADMIN_ID = 'd70b1a85-4f31-4431-b3b7-db76543daaf5';

async function run(page, snapAgeMs) {
  await page.goto('/');
  return page.evaluate(async ({ adminId, snapAgeMs }) => {
    currentUser = { id: adminId };
    window.ADMIN_USER_ID = adminId;
    INTERNAL_IDS = new Set();
    loadInternalIds = async () => {};
    const snap = Date.now() - snapAgeMs;
    const chain = (payload) => {
      const o = { then: (res) => res(payload) };
      for (const m of ['select', 'order', 'limit', 'range', 'in', 'gte', 'lt', 'eq', 'neq', 'like', 'is', 'not']) o[m] = () => o;
      return o;
    };
    db.from = () => ({ select: (_c, opts) => chain({ data: [], count: opts && opts.count ? 10 : null, error: null }) });
    db.rpc = async (name) => {
      if (name === 'admin_active_dau') return { data: { active_24h: 50, active_prev_24h: 46, active_7d: 138, active_prev_7d: 147, active_30d: 356, active_prev_30d: 337 }, error: null };
      // Every cached last_active is at least as old as the snapshot.
      if (name === 'admin_last_active') return { data: [{ user_id: 'u1', last_active: new Date(snap - 60000).toISOString() }], error: null };
      if (name === 'admin_stats_snapshot_at') return { data: new Date(snap).toISOString(), error: null };
      return { data: [], error: null };
    };
    await loadAdminStats();
    clearInterval(_adminSnapTimers.usage);
    const row = (label) => {
      const r = [...document.querySelectorAll('#admin-stats div')]
        .find((d) => d.children.length === 2 && d.children[0].textContent.trim() === label);
      return r ? r.children[1].textContent.replace(/\s+/g, ' ').trim() : null;
    };
    const note = document.querySelector('#admin-stats [data-admin-stale]');
    return { dau: row('Active (24h)'), wau: row('Active (7d)'), mau: row('Active (30d)'), note: note ? note.textContent : null };
  }, { adminId: ADMIN_ID, snapAgeMs });
}

test('a day-old snapshot: Active rows show the server counts and a note says how old they are', async ({ page }) => {
  const r = await run(page, 24 * 3600e3);
  expect(r.dau).toBe('50+4');
  expect(r.wau).toBe('138-9');
  expect(r.mau).toBe('356+19');
  expect(r.note).toContain('Numbers from');
  expect(r.note).toContain('reloads by itself');
});

test('a fresh snapshot shows no note', async ({ page }) => {
  const r = await run(page, 5 * 60e3);
  expect(r.dau).toBe('50+4');
  expect(r.note).toBe(null);
});
