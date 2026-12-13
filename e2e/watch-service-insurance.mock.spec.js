import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, navigateTo, SAMPLE_WATCHES, SAMPLE_LOGS } from './helpers.js';

// Next service date and yearly insurance cost on a watch (member request 2026-12-11).
// Both sit in Docs & Warranty and are private to the owner. A service date within 60 days
// shows on the watch's card, within 30 days on a home banner, like the warranty.

const iso = (days) => { const d = new Date(); d.setDate(d.getDate() + days); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const W = (id, name, extra = {}) => ({ ...SAMPLE_WATCHES[0], id, name, warranty_expiry: null, ...extra });

async function boot(page, watches) {
  await mockSupabase(page, { watches, logs: SAMPLE_LOGS });
  const saves = [];
  await page.route('**/rest/v1/rpc/save_watches*', route => {
    const rows = JSON.parse(route.request().postData() || '{}').p_rows || [];
    saves.push(...rows);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows.length) });
  });
  await injectSession(page); await page.goto('/'); await waitForAppBoot(page);
  return saves;
}

test('saved values load; the cost field shows only for an insured watch', async ({ page }) => {
  await boot(page, [
    W('w-ins', 'Insured One', { insurance: 'insured', insured_value: 14000, insurance_cost: 210, next_service: '2030-03-15' }),
    W('w-plain', 'Plain One'),
  ]);
  await navigateTo(page, 'collection');
  await page.evaluate(() => { openEditWatch('w-ins'); openSection('sec-condition'); });
  await expect(page.locator('#w-service')).toHaveValue('2030-03-15');
  await expect(page.locator('#w-ins-cost')).toBeVisible();
  await expect(page.locator('#w-ins-cost')).toHaveValue('210');
  await expect(page.locator('#sum-sec-condition')).toContainText('service Mar 2030');

  await page.evaluate(() => { closeWatchModal(); openEditWatch('w-plain'); openSection('sec-condition'); });
  await expect(page.locator('#w-service')).toHaveValue('');
  await expect(page.locator('#w-ins-cost')).toBeHidden();
  await page.locator('#w-insurance').selectOption('insured');
  await expect(page.locator('#w-ins-cost')).toBeVisible();
  await expect(page.locator('#w-ins-cost')).toHaveValue('');
});

test('both are saved with the watch; taking insurance off clears the cost', async ({ page }) => {
  const saves = await boot(page, [W('w-plain', 'Plain One'), W('w-ins', 'Insured One', { insurance: 'insured', insurance_cost: 210 })]);
  await navigateTo(page, 'collection');
  await page.evaluate(() => { openEditWatch('w-plain'); openSection('sec-condition'); });
  await page.locator('#w-service').fill('2031-05-01');
  await page.locator('#w-insurance').selectOption('insured');
  await page.locator('#w-ins-cost').fill('1250');
  await page.evaluate(() => saveWatch());
  await expect.poll(() => saves.find(r => r.id === 'w-plain')?.next_service).toBe('2031-05-01');
  expect(saves.find(r => r.id === 'w-plain').insurance_cost).toBe(1250);

  await page.evaluate(() => { openEditWatch('w-ins'); openSection('sec-condition'); });
  await page.locator('#w-insurance').selectOption('not_insured');
  await page.evaluate(() => saveWatch());
  await expect.poll(() => saves.filter(r => r.id === 'w-ins').pop()?.insurance).toBe('not_insured');
  expect(saves.filter(r => r.id === 'w-ins').pop().insurance_cost).toBeNull();
});

test('the card says when a service is due or overdue, and stays quiet when it is far off', async ({ page }) => {
  await boot(page, [
    W('w-soon', 'Soon One', { next_service: iso(20) }),
    W('w-late', 'Late One', { next_service: iso(-5) }),
    W('w-far', 'Far One', { next_service: iso(200) }),
  ]);
  await navigateTo(page, 'collection');
  await page.evaluate(() => setCollView('grid'));
  const card = (id) => page.locator(`#watches-grid [data-id="${id}"]`);
  await expect(card('w-soon')).toContainText('Service due: 20d');
  await expect(card('w-late')).toContainText('Service overdue');
  await expect(card('w-far')).not.toContainText('Service');
});

test('home banner names the watch due within 30 days, and Dismiss hides it', async ({ page }) => {
  await boot(page, [W('w-soon', 'Soon One', { next_service: iso(20) }), W('w-far', 'Far One', { next_service: iso(45) })]);
  const banner = page.locator('#service-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('Service Due Soon');
  await expect(page.locator('#service-banner-sub')).toHaveText('Rolex Soon One: service due within 30 days');
  await banner.locator('button').click();
  await expect(banner).toBeHidden();
});

test('no banner when nothing is due within 30 days', async ({ page }) => {
  await boot(page, [W('w-far', 'Far One', { next_service: iso(45) })]);
  await page.waitForTimeout(500);
  await expect(page.locator('#service-banner')).toBeHidden();
});

// Audit 2026-12-12 row 18: the banner used to vanish the day the service came due.
test('the banner stays once the date has passed, and a tap opens that watch at its service date', async ({ page }) => {
  await boot(page, [W('w-far', 'Far One', { next_service: iso(45) }), W('w-late', 'Late One', { next_service: iso(-5) })]);
  const banner = page.locator('#service-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('Service Overdue');
  await expect(page.locator('#service-banner-sub')).toHaveText('Rolex Late One: the service date has passed');
  await banner.locator('.reminder-banner-body').click();
  await expect(page.locator('#watch-modal')).toBeVisible();
  await expect(page.locator('#w-service')).toBeVisible();
  await expect(page.locator('#w-service')).toHaveValue(iso(-5));
});

// Two warranty fixes that rode along (2026-12-12).
test('the warranty line on a card says Warranty once', async ({ page }) => {
  await boot(page, [W('w-war', 'Covered One', { warranty_expiry: iso(800) })]);
  await navigateTo(page, 'collection');
  await page.evaluate(() => setCollView('grid'));
  const text = await page.locator('#watches-grid [data-id="w-war"]').innerText();
  expect(text).toMatch(/Warranty: \d+mo left/);
  expect(text.match(/Warranty/g)).toHaveLength(1);
});

test('the warranty banner also shows on a device with no cached collection', async ({ page }) => {
  await boot(page, [W('w-war', 'Warranty One', { warranty_expiry: iso(10) })]);
  await expect(page.locator('#warranty-banner')).toBeVisible();
  await expect(page.locator('#warranty-banner-sub')).toHaveText('Rolex Warranty One — warranty expires within 30 days');
});

// Weekly report 2026-12-13 (bug 8): the banner kept naming a watch that had just
// been deleted, and a tap on it did nothing, until the next reload.
test('deleting the watch the banner names takes the banner down', async ({ page }) => {
  await boot(page, [W('w-soon', 'Soon One', { next_service: iso(20) }), W('w-far', 'Far One', { next_service: iso(45) })]);
  const banner = page.locator('#service-banner');
  await expect(banner).toBeVisible();
  await page.evaluate(() => { openDelModal('w-soon'); confirmDelete(); });
  await expect(banner).toBeHidden();
});

test('deleting one of two due watches leaves the banner naming the other', async ({ page }) => {
  await boot(page, [W('w-soon', 'Soon One', { next_service: iso(20) }), W('w-next', 'Next One', { next_service: iso(25) })]);
  await expect(page.locator('#service-banner-sub')).toContainText('2 watches need a service');
  await page.evaluate(() => { openDelModal('w-soon'); confirmDelete(); });
  await expect(page.locator('#service-banner-sub')).toHaveText('Rolex Next One: service due within 30 days');
});
