import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, navigateTo, SAMPLE_WATCHES, SAMPLE_LOGS } from './helpers.js';

// Audit 2026-12-12 row 11: closing the watch screen with typed edits threw them away silently.

async function boot(page) {
  await mockSupabase(page, { watches: [{ ...SAMPLE_WATCHES[0], id: 'w-1', name: 'Edit Me' }], logs: SAMPLE_LOGS });
  await injectSession(page); await page.goto('/'); await waitForAppBoot(page);
  await navigateTo(page, 'collection');
}
const modal = (page) => page.locator('#watch-modal');
const confirm = (page) => page.locator('#confirm-modal');
const closeBtn = (page) => page.locator('#watch-modal button[onclick="closeWatchModal()"]').first();

test('an untouched watch screen closes without a question', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => openEditWatch('w-1'));
  await expect(modal(page)).toBeVisible();
  await closeBtn(page).click();
  await expect(modal(page)).toBeHidden();
  await expect(confirm(page)).toBeHidden();
});

test('typed edits: Cancel keeps the screen and the text, Discard closes it', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => { openEditWatch('w-1'); openSection('sec-condition'); });
  await page.locator('#w-service').fill('2031-05-01');
  await closeBtn(page).click();
  await expect(confirm(page)).toBeVisible();
  await expect(page.locator('#confirm-modal-title')).toHaveText('Discard changes?');
  await confirm(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(modal(page)).toBeVisible();
  await expect(page.locator('#w-service')).toHaveValue('2031-05-01');

  await closeBtn(page).click();
  await page.locator('#confirm-ok-btn').click();
  await expect(modal(page)).toBeHidden();

  // The next open starts clean.
  await page.evaluate(() => openEditWatch('w-1'));
  await closeBtn(page).click();
  await expect(modal(page)).toBeHidden();
  await expect(confirm(page)).toBeHidden();
});

test('a save closes the screen without asking', async ({ page }) => {
  await boot(page);
  await page.route('**/rest/v1/rpc/save_watches*', route => route.fulfill({ status: 200, contentType: 'application/json', body: '1' }));
  await page.evaluate(() => { openEditWatch('w-1'); openSection('sec-condition'); });
  await page.locator('#w-service').fill('2031-05-01');
  await page.evaluate(() => saveWatch());
  await expect(modal(page)).toBeHidden();
  await expect(confirm(page)).toBeHidden();
});
