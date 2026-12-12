// Collection brand folders (2026-12-11): the Wishlist's folders view, on the
// Collection. One folder per brand, A to Z; its watches as dense rows.
import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, navigateTo, SAMPLE_WATCHES, SAMPLE_LOGS } from './helpers.js';

const mk = (id, brand, name, price, extra = {}) => ({ ...SAMPLE_WATCHES[0], id, brand, name, price, ref: 'R' + id, tags: [], elo_rating: null, ...extra });
const W = [
  mk('w1', 'Rolex', 'Submariner', 9000),
  mk('w2', 'Patek Philippe', 'Nautilus', 60000),
  mk('w3', 'Patek Philippe', 'Aquanaut', 41000, { nickname: 'Blue dial' }),
  mk('w4', "Dad's Rolex", 'Datejust', null),
];

async function open(page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockSupabase(page, { watches: W, logs: SAMPLE_LOGS });
  await injectSession(page); await page.goto('/'); await waitForAppBoot(page);
  await navigateTo(page, 'collection');
  await page.evaluate(() => setCollView('folders'));
  await expect(page.locator('#watches-grid .wl-folder').first()).toBeVisible();
}
const folder = (page, key) => page.locator(`#watches-grid .wl-folder[data-folder="${key}"]`);

test('one folder per brand, A to Z, with count and price; closed to start', async ({ page }) => {
  await open(page);
  await expect(page.locator('#watches-grid .wl-folder-name')).toHaveText(["Dad's Rolex", 'Patek Philippe', 'Rolex']);
  await expect(folder(page, 'patek philippe').locator('.wl-folder-count')).toHaveText('2');
  await expect(folder(page, 'patek philippe').locator('.wl-folder-header')).toHaveText(/\$101,000/);
  await expect(folder(page, 'patek philippe').locator('.wl-folder-header')).not.toContainText('–');
  await expect(page.locator('#watches-grid .wl-card:visible')).toHaveCount(0);
  await expect(page.locator('#coll-view-btn')).toHaveAttribute('data-view', 'folders');
});

test('a folder opens to its watches by model, a row opens the watch, and the open state persists', async ({ page }) => {
  await open(page);
  const patek = folder(page, 'patek philippe');
  await patek.locator('.wl-folder-header').click();
  await expect(patek.locator('.wl-card .wl-name')).toHaveText(['Patek Philippe Aquanaut · Blue dial', 'Patek Philippe Nautilus']);
  // An apostrophe in the brand must not break the header's handler
  await folder(page, "dad's rolex").locator('.wl-folder-header').click();
  await expect(folder(page, "dad's rolex").locator('.wl-card')).toHaveCount(1);
  await patek.locator('.wl-card[data-id="w2"] .wl-info').click();
  await expect(page.locator('#watch-modal')).toBeVisible();
  await page.locator('#watch-modal [aria-label="Close"]').click();
  // Its own open set, apart from the Wishlist's
  const stored = await page.evaluate(() => [localStorage.getItem('wr_coll_folders_open'), localStorage.getItem('wr_wishlist_folders_open')]);
  expect(JSON.parse(stored[0]).sort()).toEqual(["dad's rolex", 'patek philippe']);
  expect(stored[1]).toBeNull();
  await page.reload(); await waitForAppBoot(page); await navigateTo(page, 'collection');
  await expect(folder(page, 'patek philippe')).toHaveClass(/open/);
});

test('share selection: a folder tick takes all of its watches', async ({ page }) => {
  await open(page);
  await page.locator('#coll-share-btn').click();
  const patek = folder(page, 'patek philippe');
  await patek.locator('.wl-folder-select').click();
  expect(await page.evaluate(() => [..._collSelect].sort())).toEqual(['w2', 'w3']);
  await expect(patek.locator('.wl-folder-select')).toBeChecked();
  // One watch dropped: the folder shows as partly selected
  await patek.locator('.wl-folder-header').click();
  await patek.locator('.wl-card[data-id="w3"] .wl-select-box').click();
  await expect(patek.locator('.wl-folder-select')).toHaveClass(/partial/);
  expect(await page.evaluate(() => [..._collSelect])).toEqual(['w2']);
});

test('no drag handles and no wear marks in folders', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { eloRatings.w1 = 1500; setCollGridSort('ranking'); });
  await folder(page, 'rolex').locator('.wl-folder-header').click();
  await expect(page.locator('#watches-grid .drag-handle')).toHaveCount(0);
  await expect(page.locator('#watches-grid .wear-mark')).toHaveCount(0);
});
