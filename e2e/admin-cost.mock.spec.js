import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot } from './helpers.js';

// Admin → Cost tab. loadAdminCost() reads two daily bill tables, the typed
// monthly bills and the active-member count, and renders one table by month;
// Save upserts a typed bill and Remove deletes one.

const ADMIN_ID = 'd70b1a85-4f31-4431-b3b7-db76543daaf5';
const json = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

test('cost tab shows total and cost per active member, and saves a bill', async ({ page }) => {
  await mockSupabase(page);
  const writes = [];
  await page.route('**/rest/v1/google_cost_daily*', r => r.fulfill(json([{ day: '2026-11-10', total: 60, search_cost: 50, searches: 3500 }])));
  await page.route('**/rest/v1/anthropic_cost_daily*', r => r.fulfill(json([{ day: '2026-11-12', total: 15 }])));
  await page.route('**/rest/v1/cost_monthly*', r => {
    if (r.request().method() === 'GET') return r.fulfill(json([{ label: 'Supabase', month: '2026-11-01', amount: 25 }]));
    writes.push({ method: r.request().method(), url: r.request().url(), body: r.request().postDataJSON() });
    return r.fulfill({ status: 201, contentType: 'application/json', body: '[]' });
  });
  await page.route('**/rest/v1/rpc/admin_monthly_active*', r => r.fulfill(json([{ month: '2026-11-01', active: 200 }])));
  await injectSession(page, { id: ADMIN_ID, email: 'admin@wrotate.com', aud: 'authenticated' });
  await page.goto('/');
  await waitForAppBoot(page);
  await page.evaluate(() => showAdminPage());
  await page.waitForSelector('#page-admin.active', { timeout: 5000 });
  await page.locator('#admin-tabs button.chip[data-tab="cost"]').click();
  await expect(page.locator('#admin-tab-cost')).toBeVisible();

  const el = page.locator('#admin-cost');
  await expect(el).toContainText('Cost by month');
  // 60 Google + 15 Claude API + 25 Supabase = 100, over 200 active = $0.50 each
  const nov = el.locator('tr', { hasText: '2026-11' });
  await expect(nov).toContainText('$60.00');
  await expect(nov).toContainText('$15.00');
  await expect(nov).toContainText('$25.00');
  await expect(nov).toContainText('$100.00');
  await expect(nov).toContainText('200');
  await expect(nov).toContainText('$0.50');

  await page.fill('#cost-bill-label', 'Claude subscription');
  await page.fill('#cost-bill-month', '2026-12');
  await page.fill('#cost-bill-amount', '$100');
  await el.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].method).toBe('POST');
  const sent = Array.isArray(writes[0].body) ? writes[0].body[0] : writes[0].body;
  expect(sent).toMatchObject({ label: 'Claude subscription', month: '2026-12-01', amount: 100 });

  await el.getByRole('button', { name: 'Remove' }).first().click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1].method).toBe('DELETE');
  expect(writes[1].url).toContain('label=eq.Supabase');
});
