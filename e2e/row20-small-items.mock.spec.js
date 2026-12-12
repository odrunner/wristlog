import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, navigateTo, SAMPLE_WATCHES, SAMPLE_LOGS } from './helpers.js';

// Audit 2026-12-12, the small row 20 items that show on screen.

test('Stats in German at 375 px does not scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  await page.addInitScript(() => { try { localStorage.setItem('wr_lang', 'de'); } catch (_) {} });
  await mockSupabase(page, { watches: SAMPLE_WATCHES.map((x, i) => ({ ...x, price: 12000 + i, market_price: 15500 + i })), logs: SAMPLE_LOGS });
  await injectSession(page); await page.goto('/'); await waitForAppBoot(page);
  await navigateTo(page, 'stats');
  await expect(page.locator('.yir-year-nav').first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});

test('a past date in the future, or before the purchase, is refused', async ({ page }) => {
  const saves = [];
  await mockSupabase(page, { watches: [{ ...SAMPLE_WATCHES[0], id: 'w-1', purchase_date: '2024-05-10' }], logs: SAMPLE_LOGS });
  await page.route('**/rest/v1/rpc/save_watches*', route => {
    saves.push(...(JSON.parse(route.request().postData() || '{}').p_rows || []));
    return route.fulfill({ status: 200, contentType: 'application/json', body: '1' });
  });
  await injectSession(page); await page.goto('/'); await waitForAppBoot(page);
  await navigateTo(page, 'collection');
  await page.evaluate(() => openPastSheet('w-1'));
  const sheet = page.locator('#past-modal');
  await expect(sheet).toBeVisible();
  const tomorrow = await page.evaluate(() => { const d = new Date(); d.setDate(d.getDate() + 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
  await page.evaluate((v) => { document.getElementById('past-date').value = v; savePastWatch(); }, tomorrow);
  await expect(page.locator('.toast').filter({ hasText: 'That date is in the future' })).toBeVisible();
  await expect(sheet).toBeVisible();
  await page.evaluate(() => { document.getElementById('past-date').value = '2024-01-01'; savePastWatch(); });
  await expect(page.locator('.toast').filter({ hasText: 'before you bought the watch' })).toBeVisible();
  await expect(sheet).toBeVisible();
  expect(saves.length).toBe(0);
  await page.evaluate(() => { document.getElementById('past-date').value = '2025-03-01'; savePastWatch(); });
  await expect(sheet).toBeHidden();
});

test('the Notes section keeps its privacy line, and the year story has Next and Previous buttons', async ({ page }) => {
  await mockSupabase(page, { watches: [{ ...SAMPLE_WATCHES[0], id: 'w-1' }], logs: SAMPLE_LOGS });
  await injectSession(page); await page.goto('/'); await waitForAppBoot(page);
  await navigateTo(page, 'collection');
  await page.evaluate(() => { openEditWatch('w-1'); openSection('sec-notes'); });
  await page.locator('#w-notes').fill('bought in Geneva');
  await expect(page.locator('#sec-notes .caption')).toHaveText('Only you see this');
  await expect(page.locator('#year-recap').getByRole('button', { name: 'Next slide', includeHidden: true })).toHaveCount(1);
  await expect(page.locator('#year-recap').getByRole('button', { name: 'Previous slide', includeHidden: true })).toHaveCount(1);
});
