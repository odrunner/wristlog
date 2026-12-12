import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, navigateTo } from './helpers.js';

// A looked-up market price must keep its label and date when the watch screen
// is saved without touching the price. It used to be re-stamped as typed by the
// member ("User Entry", today), which also made it due for a new lookup after
// 7 days instead of 30.
const WATCH = {
  id: 'watch-001', user_id: 'test-user-id-000', brand: 'Rolex', name: 'Explorer II', ref: '226570',
  color: '#c9a84c', market_price: 9900, market_price_date: '2026-11-20', market_price_src: 'WRotate', price_history: [],
};

async function openWatch(page) {
  await mockSupabase(page, { watches: [WATCH] });
  await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
  await navigateTo(page, 'collection');
  await page.locator('.card-edit-btn, .card-edit-btn-noimg').first().click();
  await expect(page.locator('#watch-modal')).toBeVisible();
}
const stored = page => page.evaluate(() => {
  const w = watches.find(x => x.id === 'watch-001');
  return { price: Number(w.marketPrice), date: w.marketPriceDate, src: w.marketPriceSrc, history: (w.priceHistory || []).length };
});

test('saving the watch without touching the price keeps the looked-up label and date', async ({ page }) => {
  await openWatch(page);
  await page.locator('#w-nickname').fill('Polar');
  await page.locator('#save-watch-btn').click();
  await expect(page.locator('#watch-modal')).toBeHidden();
  expect(await stored(page)).toEqual({ price: 9900, date: '2026-11-20', src: 'WRotate', history: 0 });
});

test('typing a different price is still saved as the member’s own, with the old one kept in history', async ({ page }) => {
  await openWatch(page);
  await page.evaluate(() => { document.getElementById('w-manual-mp').value = '12,300'; });
  await page.locator('#save-watch-btn').click();
  await expect(page.locator('#watch-modal')).toBeHidden();
  const s = await stored(page);
  expect(s.price).toBe(12300);
  expect(s.src).toBe('User Entry');
  expect(s.date).not.toBe('2026-11-20');
  expect(s.history).toBe(1);
});
