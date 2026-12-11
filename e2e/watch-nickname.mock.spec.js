import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, navigateTo, SAMPLE_WATCHES, SAMPLE_LOGS } from './helpers.js';

// A watch nickname is private to its owner and tells two of the same model apart. When two
// watches share a brand and model and nothing distinguishes them, the collection asks once for
// a nickname for each; "Not now" is remembered for that group on this device.

const W = (id, extra = {}) => ({ ...SAMPLE_WATCHES[0], id, brand: 'Patek Philippe', name: 'Aquanaut Travel Time', ...extra });

async function boot(page, watches) {
  await mockSupabase(page, { watches, logs: SAMPLE_LOGS });
  const saved = [];
  await page.route('**/rest/v1/rpc/save_watches*', route => {
    try { saved.push(...(JSON.parse(route.request().postData() || '{}').p_rows || [])); } catch { /* none */ }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '1' });
  });
  await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
  return saved;
}

test('two look-alike watches: the collection asks for nicknames and saves them', async ({ page }) => {
  const saved = await boot(page, [SAMPLE_WATCHES[0], W('pp-blue'), W('pp-black')]);
  await navigateTo(page, 'collection');
  const modal = page.locator('#nick-dup-modal');
  await expect(modal).toBeVisible({ timeout: 6000 });
  await expect(modal.locator('input[data-watch-id]')).toHaveCount(2);
  await modal.locator('input[data-watch-id="pp-blue"]').fill('Blue dial');
  await modal.locator('input[data-watch-id="pp-black"]').fill('Black');
  await modal.getByRole('button', { name: 'Save' }).click();
  await expect(modal).toBeHidden();
  await expect(page.locator('#page-collection')).toContainText('Aquanaut Travel Time · Blue dial');
  await expect(page.locator('#page-collection')).toContainText('Aquanaut Travel Time · Black');
  await expect.poll(() => saved.filter(r => r.nickname).map(r => `${r.id}=${r.nickname}`).sort())
    .toEqual(['pp-black=Black', 'pp-blue=Blue dial']);
});

test('"Not now" is remembered for that group', async ({ page }) => {
  await boot(page, [SAMPLE_WATCHES[0], W('pp-blue'), W('pp-black')]);
  await navigateTo(page, 'collection');
  const modal = page.locator('#nick-dup-modal');
  await expect(modal).toBeVisible({ timeout: 6000 });
  await modal.getByRole('button', { name: 'Not now' }).click();
  await expect(modal).toBeHidden();
  const stored = await page.evaluate(() => localStorage.getItem('wr_dupNickDismissed_test-user-id-000'));
  expect(JSON.parse(stored)).toEqual(['pp-black,pp-blue']);
  await page.reload();
  await waitForAppBoot(page);
  await navigateTo(page, 'collection');
  await expect(page.locator('#page-collection')).toContainText('Aquanaut Travel Time');
  await page.waitForTimeout(2500);
  await expect(modal).toBeHidden();
});

test('a saved nickname shows on the card and in the edit form; distinct names are not asked about', async ({ page }) => {
  await boot(page, [W('pp-blue', { nickname: 'Blue dial' }), W('pp-black')]);
  await navigateTo(page, 'collection');
  await expect(page.locator('#page-collection')).toContainText('Aquanaut Travel Time · Blue dial');
  await page.waitForTimeout(2500);
  await expect(page.locator('#nick-dup-modal')).toBeHidden();
  await page.evaluate(() => openEditWatch('pp-blue'));
  await expect(page.locator('#w-nickname')).toHaveValue('Blue dial');
});
