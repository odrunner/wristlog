// Collection list view (2026-12-11): under My Ranking the rows reorder by
// drag-and-drop, with the Wishlist's handle and the card view's ranking logic.
import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, navigateTo, SAMPLE_WATCHES, SAMPLE_LOGS } from './helpers.js';

const W = [
  { ...SAMPLE_WATCHES[0], id: 'w1', brand: 'Rolex', name: 'Submariner', elo_rating: 1300 },
  { ...SAMPLE_WATCHES[0], id: 'w2', brand: 'Omega', name: 'Speedmaster', elo_rating: 1200 },
  { ...SAMPLE_WATCHES[0], id: 'w3', brand: 'Tudor', name: 'Black Bay', elo_rating: 1100 },
];
const order = page => page.locator('#watches-grid .wl-card').evaluateAll(els => els.map(e => e.dataset.id));

async function open(page, sort = 'ranking') {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockSupabase(page, { watches: W, logs: SAMPLE_LOGS });
  await injectSession(page); await page.goto('/'); await waitForAppBoot(page);
  await navigateTo(page, 'collection');
  await page.evaluate(s => { setCollView('rows'); setCollGridSort(s); }, sort);
  await expect(page.locator('#watches-grid .wl-card')).toHaveCount(3);
}

test('rows are draggable with a handle under My Ranking only', async ({ page }) => {
  await open(page);
  expect(await order(page)).toEqual(['w1', 'w2', 'w3']);
  await expect(page.locator('#watches-grid .wl-card[draggable="true"]')).toHaveCount(3);
  await expect(page.locator('#watches-grid .wl-card .drag-handle')).toHaveCount(3);
  // Any other sort: nothing to drag
  await page.evaluate(() => setCollGridSort('brand'));
  await expect(page.locator('#watches-grid .wl-card[draggable="true"]')).toHaveCount(0);
  await expect(page.locator('#watches-grid .drag-handle')).toHaveCount(0);
});

test('mouse drag moves a row; the ranking keeps the new order in every view', async ({ page }) => {
  await open(page);
  await page.locator('#watches-grid .wl-card[data-id="w3"]').dragTo(page.locator('#watches-grid .wl-card[data-id="w1"]'));
  expect(await order(page)).toEqual(['w3', 'w1', 'w2']);
  const elo = await page.evaluate(() => ['w3', 'w1', 'w2'].map(id => eloRatings[id]));
  expect(elo[0]).toBeGreaterThan(elo[1]);
  expect(elo[1]).toBeGreaterThan(elo[2]);
  // The card view, still on My Ranking, shows the same order
  await page.evaluate(() => setCollView('grid'));
  const cards = await page.locator('#watches-grid .watch-card[data-id]').evaluateAll(els => els.map(e => e.dataset.id));
  expect(cards).toEqual(['w3', 'w1', 'w2']);
});

test('touch drag via the handle reorders rows', async ({ page }) => {
  await open(page);
  const from = await page.locator('#watches-grid .wl-card[data-id="w1"] .drag-handle').boundingBox();
  const to = await page.locator('#watches-grid .wl-card[data-id="w3"]').boundingBox();
  await page.evaluate(({ from, to }) => {
    const mk = (type, x, y, target) => {
      const t = new Touch({ identifier: 1, target, clientX: x, clientY: y });
      return new TouchEvent(type, { touches: type === 'touchend' ? [] : [t], changedTouches: [t], bubbles: true, cancelable: true });
    };
    const handle = document.querySelector('#watches-grid .wl-card[data-id="w1"] .drag-handle');
    handle.dispatchEvent(mk('touchstart', from.x + 5, from.y + 5, handle));
    document.dispatchEvent(mk('touchmove', to.x + to.width / 2, to.y + to.height / 2, handle));
    document.dispatchEvent(mk('touchend', to.x + to.width / 2, to.y + to.height / 2, handle));
  }, { from, to });
  expect(await order(page)).toEqual(['w2', 'w3', 'w1']);
});

test('no drag while share-selecting', async ({ page }) => {
  await open(page);
  await page.locator('#coll-share-btn').click();
  await expect(page.locator('#watches-grid .wl-card .wl-select-box')).toHaveCount(3);
  await expect(page.locator('#watches-grid .wl-card[draggable="true"]')).toHaveCount(0);
  await expect(page.locator('#watches-grid .drag-handle')).toHaveCount(0);
});

// A drop under a type filter would rescore only the watches showing, as if they
// were the whole collection, so they jumped against the hidden ones (2026-12-13).
test('a type filter switches dragging off in rows and cards, and back on when cleared', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockSupabase(page, { watches: [{ ...W[0], tags: ['diver'] }, W[1], { ...W[2], tags: ['diver'] }], logs: SAMPLE_LOGS });
  await injectSession(page); await page.goto('/'); await waitForAppBoot(page);
  await navigateTo(page, 'collection');
  await page.evaluate(() => { setCollView('rows'); setCollGridSort('ranking'); setTagFilter('diver'); });
  await expect(page.locator('#watches-grid .wl-card')).toHaveCount(2);
  await expect(page.locator('#watches-grid [draggable="true"]')).toHaveCount(0);
  await expect(page.locator('#watches-grid .drag-handle')).toHaveCount(0);
  const before = await page.evaluate(() => ({ ...eloRatings }));
  // Even a drop that got through changes nothing.
  await page.evaluate(() => collSaveRankOrder());
  expect(await page.evaluate(() => ({ ...eloRatings }))).toEqual(before);
  await page.evaluate(() => setCollView('grid'));
  await expect(page.locator('#watches-grid .watch-card[data-id]')).toHaveCount(2);
  await expect(page.locator('#watches-grid [draggable="true"]')).toHaveCount(0);
  await expect(page.locator('#watches-grid .rank-drag-handle')).toHaveCount(0);
  await page.evaluate(() => setTagFilter('diver'));   // the same tag again clears it
  await expect(page.locator('#watches-grid .watch-card[draggable="true"]')).toHaveCount(3);
});
