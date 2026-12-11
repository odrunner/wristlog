import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, navigateTo, SAMPLE_WATCHES, SAMPLE_LOGS } from './helpers.js';

// A member owned two Patek Aquanaut Travel Times (blue and black dial) stored with the same
// brand, model and reference. A private nickname tells them apart on the owner's own screens,
// and when photo recognition lands on that model the app asks which one instead of guessing.

const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/AP+AAAAAElFTkSuQmCC',
  'base64'
);
const tinyFile = { name: 'wrist.png', mimeType: 'image/png', buffer: PNG_1x1 };
const W = (id, extra = {}) => ({ ...SAMPLE_WATCHES[0], id, brand: 'Patek Philippe', name: 'Aquanaut Travel Time', ref: '5164A-001', ...extra });
const PATEKS = [SAMPLE_WATCHES[0], W('pp-blue', { nickname: 'Blue dial', created_at: '2026-12-09T23:14:00Z' }), W('pp-black', { created_at: '2026-12-10T04:41:00Z' })];
const IDENTIFIED = { watches: [{ brand: 'Patek Philippe', model: 'Aquanaut Travel Time', reference: '5164A-001', confidence: 'high' }] };

async function boot(page, watches) {
  await mockSupabase(page, { watches, logs: SAMPLE_LOGS });
  await page.route('**/functions/v1/identify-watch', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(IDENTIFIED) }));
  await page.route('**/storage/v1/object/**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ Key: 'media/x.jpg' }) }));
  const inserts = [];
  await page.route('**/rest/v1/logs*', async (route) => {
    if (route.request().method() === 'POST') {
      try { inserts.push(JSON.parse(route.request().postData() || '{}')); } catch { /* ignore */ }
      return route.fulfill({ status: 201, contentType: 'application/json', body: '[]' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
  return inserts;
}

test('a saved nickname shows on the card and in the edit form', async ({ page }) => {
  await boot(page, PATEKS);
  await navigateTo(page, 'collection');
  await expect(page.locator('#page-collection')).toContainText('Aquanaut Travel Time · Blue dial');
  await page.evaluate(() => openEditWatch('pp-blue'));
  await expect(page.locator('#w-nickname')).toHaveValue('Blue dial');
});

test('new post: a photo of one of two look-alikes asks which one, and Post waits for the answer', async ({ page }) => {
  const inserts = await boot(page, PATEKS);
  await page.evaluate(() => openNewPost());
  await page.locator('#np-photo-input').setInputFiles(tinyFile);
  const sug = page.locator('#np-watch-suggestion');
  await expect(sug).toContainText('Which Aquanaut Travel Time is this?');
  const tiles = sug.locator('.which-tile');
  await expect(tiles).toHaveCount(2);
  // The nickname labels one; the day it was added labels the one without.
  await expect(tiles.nth(0)).toContainText(/Blue dial|Added/);
  await expect(sug).toContainText('Blue dial');
  await expect(sug).toContainText('Added Dec 10, 2026');
  expect(await page.evaluate(() => npIdentifiedWatchId), 'nothing tagged on a guess').toBeNull();

  await page.evaluate(() => { document.getElementById('np-body').value = 'which one'; });
  await page.locator('#new-post-modal .btn-primary').click();
  await expect(page.getByText('Tap which watch is in your photo')).toBeVisible();
  expect(inserts).toHaveLength(0);

  await sug.locator('.which-tile[data-watch-id="pp-black"]').click();
  await expect(sug.locator('.which-tile.selected')).toHaveAttribute('data-watch-id', 'pp-black');
  await page.locator('#new-post-modal .btn-primary').click();
  await expect.poll(() => inserts.length, { timeout: 15_000 }).toBeGreaterThan(0);
  expect(inserts[0].watch_id).toBe('pp-black');
});

test('new post: one watch of that model is tagged straight away, as before', async ({ page }) => {
  await boot(page, [SAMPLE_WATCHES[0], W('pp-blue')]);
  await page.evaluate(() => openNewPost());
  await page.locator('#np-photo-input').setInputFiles(tinyFile);
  await expect(page.locator('#np-watch-suggestion')).toContainText('recognized');
  await expect(page.locator('#np-watch-suggestion .which-tile')).toHaveCount(0);
  expect(await page.evaluate(() => npIdentifiedWatchId)).toBe('pp-blue');
});

test('snap to track: look-alikes show the snapped photo and their details, and the pick keeps the photo', async ({ page }) => {
  await boot(page, PATEKS);
  await navigateTo(page, 'track');
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#snap-to-track-btn').click();
  (await chooser).setFiles(tinyFile);
  const modal = page.locator('#snap-match-modal');
  await expect(modal).toBeVisible({ timeout: 10_000 });
  await expect(modal.locator('#snap-match-photo img')).toHaveAttribute('src', /^blob:/);
  await expect(modal).toContainText('Your photo matches 2 watches');
  await expect(modal.locator('.snap-match-card')).toHaveCount(2);
  await expect(modal).toContainText('Aquanaut Travel Time · Blue dial');
  await expect(modal).toContainText('Added Dec 10, 2026');
  await modal.locator('.snap-match-card', { hasText: 'Added Dec 10' }).click();
  await expect(modal).toBeHidden();
  // Before this fix the photo was dropped on the way: closing the picker cleared it first.
  await expect.poll(() => page.evaluate(() => !!trackPhotoFile)).toBe(true);
});
