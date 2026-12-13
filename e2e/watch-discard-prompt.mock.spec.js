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

// 2026-12-13: a new photo and a strap change were lost without the question, and
// Delete closed the screen (typed edits with it) before its own question was answered.
test('a strap change asks before closing', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => { openEditWatch('w-1'); wEditStraps.push({ id: 's1', name: 'Nato', material: '', isOn: true }); renderStrapList(); });
  await closeBtn(page).click();
  await expect(modal(page)).toBeHidden();          // filled in by the test, not by the member: still clean
  await page.evaluate(() => { openEditWatch('w-1'); wEditStraps = [{ id: 's1', name: 'Nato', material: '', isOn: true }, { id: 's2', name: 'Steel', material: '', isOn: false }]; setStrapOn(1); });
  await closeBtn(page).click();
  await expect(page.locator('#confirm-modal-title')).toHaveText('Discard changes?');
  await page.locator('#confirm-ok-btn').click();
  await expect(modal(page)).toBeHidden();
  for (const act of ['removeStrap(0)', "document.getElementById('strap-name-input').value = 'Rubber'; confirmAddStrap()"]) {
    await page.evaluate((a) => { openEditWatch('w-1'); wEditStraps = [{ id: 's1', name: 'Nato', material: '', isOn: true }]; new Function(a)(); }, act);
    await closeBtn(page).click();
    await expect(confirm(page), act).toBeVisible();
    await page.locator('#confirm-ok-btn').click();
    await expect(modal(page)).toBeHidden();
  }
});

test('a new photo asks before closing', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => openEditWatch('w-1'));
  const chooser = page.waitForEvent('filechooser');
  await page.evaluate(() => pickWatchModalImage());
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  await (await chooser).setFiles({ name: 'new.png', mimeType: 'image/png', buffer: png });
  await expect.poll(() => page.evaluate(() => _wmDirty)).toBe(true);
  await closeBtn(page).click();
  await expect(page.locator('#confirm-modal-title')).toHaveText('Discard changes?');
});

test('Delete: Cancel keeps the watch screen and what was typed; Yes closes both', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => { openEditWatch('w-1'); openSection('sec-condition'); });
  await page.locator('#w-service').fill('2031-05-01');
  await page.locator('#modal-delete-btn').click();
  await expect(page.locator('#del-modal')).toBeVisible();
  await expect(modal(page)).toBeVisible();
  await page.locator('#del-modal').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('#del-modal')).toBeHidden();
  await expect(modal(page)).toBeVisible();
  await expect(page.locator('#w-service')).toHaveValue('2031-05-01');
  await page.locator('#modal-delete-btn').click();
  await page.locator('#del-modal').getByRole('button', { name: 'Yes, Delete' }).click();
  await expect(page.locator('#del-modal')).toBeHidden();
  await expect(modal(page)).toBeHidden();
  await expect(confirm(page)).toBeHidden();
  expect(await page.evaluate(() => watches.some(w => w.id === 'w-1'))).toBe(false);
});
