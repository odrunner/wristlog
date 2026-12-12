import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, navigateTo, SAMPLE_WATCHES, SAMPLE_LOGS } from './helpers.js';

// Free notes on a watch (member request 2026-12-11): a Notes section in the watch screen,
// private to the owner (watches.notes has no column grant), saved with the watch.

const NOTE = 'Bought in Geneva, 2019\nServiced March 2024';
const WATCHES = [{ ...SAMPLE_WATCHES[0], id: 'w-note', notes: NOTE }, { ...SAMPLE_WATCHES[0], id: 'w-plain' }];

async function boot(page) {
  await mockSupabase(page, { watches: WATCHES, logs: SAMPLE_LOGS });
  const saves = [];
  await page.route('**/rest/v1/rpc/save_watches*', route => {
    const rows = JSON.parse(route.request().postData() || '{}').p_rows || [];
    saves.push(...rows);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows.length) });
  });
  await injectSession(page); await page.goto('/'); await waitForAppBoot(page);
  await navigateTo(page, 'collection');
  return saves;
}

test('a saved note loads into the Notes section; its first line shows on the closed header', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => openEditWatch('w-note'));
  await expect(page.locator('#sec-notes')).toBeHidden();
  await expect(page.locator('#sum-sec-notes')).toHaveText('Bought in Geneva, 2019');
  await page.locator('.modal-section-hdr', { hasText: 'Notes' }).click();
  await expect(page.locator('#w-notes')).toBeVisible();
  await expect(page.locator('#w-notes')).toHaveValue(NOTE);
});

test('a watch without a note shows a dash, and a typed note is saved with the watch', async ({ page }) => {
  const saves = await boot(page);
  await page.evaluate(() => openEditWatch('w-plain'));
  await expect(page.locator('#sum-sec-notes')).toHaveText('—');
  await page.locator('.modal-section-hdr', { hasText: 'Notes' }).click();
  await page.locator('#w-notes').fill('  Gift from Dad  ');
  await expect(page.locator('#sum-sec-notes')).toHaveText('Gift from Dad');
  await page.evaluate(() => saveWatch());
  await expect.poll(() => saves.find(r => r.id === 'w-plain')?.notes).toBe('Gift from Dad');
  // The other watch's note is untouched, and reopening shows what was typed
  expect(await page.evaluate(() => watches.find(w => w.id === 'w-note').notes)).toBe(NOTE);
  await page.evaluate(() => openEditWatch('w-plain'));
  await expect(page.locator('#w-notes')).toHaveValue('Gift from Dad');
});

test('the note of one watch does not carry into a new watch', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => openEditWatch('w-note'));
  await page.evaluate(() => { closeWatchModal(); openAddWatch(); });
  await expect(page.locator('#w-notes')).toHaveValue('');
});
