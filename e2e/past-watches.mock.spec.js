import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, navigateTo, SAMPLE_WATCHES, SAMPLE_LOGS } from './helpers.js';

// Past watches (member request 2026-12-11): a watch the member no longer owns is marked
// sold / traded / gifted / lost instead of deleted. It keeps its wears and readings, leaves
// everything that is about what the member owns now, and sits in one closed section under
// the Collection.

const W = (id, brand, name, extra = {}) => ({ ...SAMPLE_WATCHES[0], id, brand, name, image: null, ...extra });
const OWNED = [W('w1', 'Omega', 'Speedmaster', { price: 6400 }), W('w2', 'Tudor', 'Black Bay 58', { price: 3700 })];
const PAST = [
  W('p1', 'Rolex', 'Submariner Date', { price: 9150, past_reason: 'sold', past_date: '2026-12-01', sold_price: 9800 }),
  W('p2', 'Seiko', 'Alpinist', { price: 600, past_reason: 'sold', past_date: '2026-03-10', sold_price: 1100 }),
  W('p3', 'Hamilton', 'Khaki Field', { price: 500, past_reason: 'gifted', past_date: '2025-06-02' }),
];
// Two wears on the sold Rolex, one on the owned Omega.
const LOGS = [
  { ...SAMPLE_LOGS[0], id: 'l1', watch_id: 'p1', date: '2026-11-20', notes: null, photo_url: null },
  { ...SAMPLE_LOGS[0], id: 'l2', watch_id: 'p1', date: '2026-11-21', notes: null, photo_url: null },
  { ...SAMPLE_LOGS[0], id: 'l3', watch_id: 'w1', date: '2026-11-22', notes: null, photo_url: null },
];

async function boot(page, watches = [...OWNED, ...PAST], logs = LOGS) {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockSupabase(page, { watches, logs });
  const saves = [];
  await page.route('**/rest/v1/rpc/save_watches*', route => {
    const rows = JSON.parse(route.request().postData() || '{}').p_rows || [];
    saves.push(...rows);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows.length) });
  });
  await injectSession(page); await page.goto('/'); await waitForAppBoot(page);
  return saves;
}
const past = (page) => page.locator('#coll-past');

test('past watches leave every Collection view and sit in one closed section', async ({ page }) => {
  await boot(page);
  await navigateTo(page, 'collection');
  for (const view of ['grid', 'rows', 'folders', 'gallery', 'compact']) {
    await page.evaluate((v) => setCollView(v), view);
    const grid = page.locator('#watches-grid');
    await expect(grid.locator('[data-id="w1"]'), view).toHaveCount(1);
    await expect(grid.locator('[data-id="w2"]'), view).toHaveCount(1);
    for (const id of ['p1', 'p2', 'p3']) await expect(grid.locator(`[data-id="${id}"]`), view).toHaveCount(0);
  }
  await expect(past(page).locator('.wl-folder-name')).toHaveText('Past watches');
  await expect(past(page).locator('.wl-folder-count')).toHaveText('3');
  await expect(page.locator('#coll-past-sum')).toHaveText('2 sold · +$1,150');
  await expect(past(page).locator('.wl-card:visible')).toHaveCount(0);
});

test('opened, each row says what happened, when, the price and the result; the open state is kept', async ({ page }) => {
  await boot(page);
  await navigateTo(page, 'collection');
  await past(page).locator('.wl-folder-header').click();
  const rows = past(page).locator('.wl-card');
  await expect(rows.locator('.wl-name')).toHaveText(['Rolex Submariner Date', 'Seiko Alpinist', 'Hamilton Khaki Field']);
  await expect(rows.nth(0).locator('.wl-meta')).toHaveText('Sold Dec 2026 · $9,800 · +$650');
  await expect(rows.nth(1).locator('.wl-meta')).toHaveText('Sold Mar 2026 · $1,100 · +$500');
  await expect(rows.nth(2).locator('.wl-meta')).toHaveText('Gifted Jun 2025');
  await page.reload(); await waitForAppBoot(page); await navigateTo(page, 'collection');
  await expect(past(page).locator('.wl-card:visible')).toHaveCount(3);
});

test('no past watches, no section', async ({ page }) => {
  await boot(page, OWNED);
  await navigateTo(page, 'collection');
  await expect(page.locator('#watches-grid')).toContainText('Speedmaster');
  await expect(past(page)).toBeHidden();
});

test('marking a watch as sold from its screen saves it and moves it to Past watches', async ({ page }) => {
  const saves = await boot(page, OWNED);
  await navigateTo(page, 'collection');
  await page.evaluate(() => { setCollView('rows'); openEditWatch('w2'); });
  await page.locator('#wm-past-link').click();
  const sheet = page.locator('#past-modal');
  await expect(sheet).toBeVisible();
  await expect(page.locator('#past-modal-sub')).toHaveText('Tudor Black Bay 58 · paid $3,700');
  await expect(sheet.locator('.chip.selected')).toHaveText('Sold');
  await page.locator('#past-date').fill('2026-12-05');
  await page.locator('#past-price').fill('3100');
  await page.locator('#past-save-btn').click();
  await expect(sheet).toBeHidden();
  await expect(page.locator('#watch-modal')).toBeHidden();
  await expect.poll(() => saves.find(r => r.id === 'w2')?.past_reason).toBe('sold');
  const row = saves.find(r => r.id === 'w2');
  expect(row.past_date).toBe('2026-12-05');
  expect(row.sold_price).toBe(3100);
  await expect(page.locator('#watches-grid')).not.toContainText('Black Bay 58');
  await expect(page.locator('#coll-past-sum')).toHaveText('1 sold · -$600');
});

test('a gift has no sale price', async ({ page }) => {
  const saves = await boot(page, OWNED);
  await navigateTo(page, 'collection');
  await page.evaluate(() => openPastSheet('w1'));
  await page.locator('#past-reasons .chip', { hasText: 'Gifted' }).click();
  await expect(page.locator('#past-price')).toBeHidden();
  await page.locator('#past-save-btn').click();
  await expect.poll(() => saves.find(r => r.id === 'w1')?.past_reason).toBe('gifted');
  expect(saves.find(r => r.id === 'w1').sold_price).toBeNull();
  await page.locator('#coll-past .wl-folder-header').click();
  await expect(page.locator('#coll-past .wl-meta')).toContainText('Gifted');
});

test('the Delete dialog offers Past watches instead, and Delete still deletes', async ({ page }) => {
  await boot(page, OWNED);
  await navigateTo(page, 'collection');
  await page.evaluate(() => openDelModal('w1'));
  await expect(page.locator('#del-modal-past')).toBeVisible();
  await page.locator('#del-modal-past button').click();
  await expect(page.locator('#del-modal')).toBeHidden();
  await expect(page.locator('#past-modal')).toBeVisible();
  await page.locator('#past-modal .btn-ghost').click();
  await page.evaluate(() => { setCollView('rows'); openDelModal('w1'); });
  await page.locator('#del-modal .btn-danger').click();
  await expect(page.locator('#watches-grid')).not.toContainText('Speedmaster');
  await expect(past(page)).toBeHidden();
});

test('a past watch opens with what happened, no Wear today, and a way back', async ({ page }) => {
  const saves = await boot(page);
  await navigateTo(page, 'collection');
  // The Delete dialog does not offer Past watches for a watch already there
  await page.evaluate(() => openDelModal('p1'));
  await expect(page.locator('#del-modal-past')).toBeHidden();
  await page.locator('#del-modal .modal-actions .btn-ghost').click();
  await page.evaluate(() => { setCollView('rows'); toggleCollPast(); });
  await past(page).locator('.wl-card', { hasText: 'Submariner Date' }).click();
  await expect(page.locator('#wm-past-text')).toHaveText('Sold Dec 1, 2026 · $9,800 · +$650');
  await expect(page.locator('#watch-modal-wear')).toBeHidden();
  await expect(page.locator('#wm-past-link')).toBeHidden();
  await expect(page.locator('#footer-value-btn')).toBeHidden();

  await page.locator('#wm-past-restore').click();
  await expect.poll(() => saves.filter(r => r.id === 'p1').pop()?.past_reason).toBeNull();
  expect(saves.filter(r => r.id === 'p1').pop().sold_price).toBeNull();
  await expect(page.locator('#watches-grid')).toContainText('Submariner Date');
  await expect(page.locator('#coll-past .wl-folder-count')).toHaveText('2');
  // An owned watch shows the link and the wear button again
  await page.evaluate(() => openEditWatch('p1'));
  await expect(page.locator('#watch-modal-wear')).toBeVisible();
  await expect(page.locator('#wm-past')).toBeHidden();
  await expect(page.locator('#wm-past-link')).toBeVisible();
});

test('editing a past watch keeps it past, and its details can be corrected', async ({ page }) => {
  const saves = await boot(page);
  await navigateTo(page, 'collection');
  await page.evaluate(() => openEditWatch('p1'));
  await page.evaluate(() => { openSection('sec-notes'); });
  await page.locator('#w-notes').fill('Sold to a friend');
  await page.evaluate(() => saveWatch());
  await expect.poll(() => saves.filter(r => r.id === 'p1').pop()?.notes).toBe('Sold to a friend');
  expect(saves.filter(r => r.id === 'p1').pop().past_reason).toBe('sold');

  await page.evaluate(() => { openEditWatch('p1'); openPastSheet('p1'); });
  await expect(page.locator('#past-save-btn')).toHaveText('Save');
  await expect(page.locator('#past-price')).toHaveValue('9,800');
  await page.locator('#past-price').fill('9000');
  await page.locator('#past-save-btn').click();
  await expect.poll(() => saves.filter(r => r.id === 'p1').pop()?.sold_price).toBe(9000);
  await expect(page.locator('#coll-past-sum')).toHaveText('2 sold · +$350');
});

test('pickers, the daily pick, the ranking game, totals and reminders see owned watches only', async ({ page }) => {
  const soon = new Date(); soon.setDate(soon.getDate() + 10);
  const iso = `${soon.getFullYear()}-${String(soon.getMonth() + 1).padStart(2, '0')}-${String(soon.getDate()).padStart(2, '0')}`;
  await boot(page, [...OWNED, ...PAST.map(w => ({ ...w, next_service: iso, warranty_expiry: iso }))]);
  // Reminders: a past watch never raises the service or warranty banner
  await page.waitForTimeout(400);
  await expect(page.locator('#service-banner')).toBeHidden();
  await expect(page.locator('#warranty-banner')).toBeHidden();
  // Track's watch picker
  await navigateTo(page, 'track');
  const sel = page.locator('#watch-selector');
  await expect(sel).toContainText('Speedmaster');
  await expect(sel).not.toContainText('Submariner Date');
  await expect(sel).not.toContainText('Alpinist');
  // The lists other features read
  const seen = await page.evaluate(() => ({
    game: gamePool().map(w => w.id),
    rec: (computeWatchRec(new Set()) || {}).watch ? computeWatchRec(new Set()).watch.id : null,
    matched: matchIdentifiedToCollection([{ brand: 'Rolex', model: 'Submariner Date', reference: '126610LN' }]).map(m => m.watch && m.watch.id),
    measure: msrPickerList(ownedWatches(), [], '').map(r => r.id || (r.w && r.w.id)),
  }));
  expect(seen.game.sort()).toEqual(['w1', 'w2']);
  expect(['w1', 'w2', null]).toContain(seen.rec);
  expect(seen.matched).not.toContain('p1');
  // Stats: the collection count and what was paid are for owned watches
  await navigateTo(page, 'stats');
  const inColl = page.locator('.stat-card', { hasText: 'In Collection' });
  await expect(inColl.locator('.stat-val')).toHaveText('2');
});

test('the wears of a past watch stay in the history, with its name', async ({ page }) => {
  await boot(page);
  await navigateTo(page, 'track');
  await expect(page.locator('#track-history-tbody')).toContainText('Submariner Date');
  expect(await page.evaluate(() => logs.filter(l => l.watchId === 'p1').length)).toBe(2);
});

test('sharing the collection never offers a past watch', async ({ page }) => {
  await boot(page);
  await navigateTo(page, 'collection');
  await page.evaluate(() => setCollView('rows'));
  await page.locator('#coll-share-btn').click();
  await expect(past(page)).toBeHidden();
  await page.evaluate(() => collSelectAll());
  expect(await page.evaluate(() => [..._collSelect].sort())).toEqual(['w1', 'w2']);
});
