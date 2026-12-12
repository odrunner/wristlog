import { test, expect } from '@playwright/test';
import {
  mockSupabase, injectSession, waitForAppBoot, navigateTo,
  SAMPLE_WATCHES, SAMPLE_LOGS,
} from './helpers.js';

// Wishlist sort (2026-11-06; one Sort menu like Collection since 2026-12-12):
// the Rank chip and a "Sort: <name>" chip sit in the sort bar. "My order" is the
// member's own drag order and the default; drag-reorder is suspended while
// another sort is applied. Price and My Ranking appear once there is something
// to sort by.

const WL = [
  { id: 'wl1', brand: 'Rolex', name: 'Daytona', wish_privacy: 'public',
    sort_order: 0, added_date: '2026-01-10', elo_rating: 1100 },
  { id: 'wl2', brand: 'Omega', name: 'Snoopy', wish_privacy: 'public',
    sort_order: 1, added_date: '2026-05-02', elo_rating: 900 },
  { id: 'wl3', brand: 'Tudor', name: 'BB58', wish_privacy: 'public',
    sort_order: 2, added_date: '2026-03-20', elo_rating: 1300 },
];

async function openWishlist(page, wl = WL) {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS, wishlist: wl });
  await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
  await navigateTo(page, 'wishlist');
  await expect(page.locator('#wishlist-grid .wl-card').first()).toBeVisible();
}

// A row's title is the brand and the model on one line (dense row, 2026-12-11)
const names = page => page.locator('#wishlist-grid .wl-card .wl-name');

test('Rank chip lives in the sort bar (not the header) and opens the Ranking Game', async ({ page }) => {
  await openWishlist(page);
  await expect(page.locator('#page-wishlist .wl-actions #wl-rank-btn')).toHaveCount(0);
  const rank = page.locator('#wl-sort-bar #wl-rank-btn');
  await expect(rank).toBeVisible();
  await rank.click();
  await expect(page.locator('#game-overlay')).toBeVisible();
});

const chip = page => page.locator('#wl-sort-chip');
const item = (page, key) => page.locator(`#wl-sort-menu [data-sort="${key}"]`);
async function pick(page, key) {
  await chip(page).click();
  await expect(page.locator('#wl-sort-menu')).toBeVisible();
  await item(page, key).click();
  await expect(page.locator('#wl-sort-menu')).toBeHidden();
}

test('Sort menu: My order is the default; Newest and My Ranking sort a copy; My order restores the drag order', async ({ page }) => {
  await openWishlist(page);
  await expect(names(page)).toHaveText(['Rolex Daytona', 'Omega Snoopy', 'Tudor BB58']);
  await expect(page.locator('#wishlist-grid .drag-handle').first()).toBeVisible();
  await expect(chip(page)).toContainText('Sort: My order');

  // The open menu marks the sort in use
  await chip(page).click();
  await expect(chip(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(item(page, 'manual')).toHaveAttribute('aria-checked', 'true');
  await expect(item(page, 'newest')).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');
  await expect(page.locator('#wl-sort-menu')).toBeHidden();
  await expect(chip(page)).toHaveAttribute('aria-expanded', 'false');

  await pick(page, 'newest');
  await expect(chip(page)).toContainText('Sort: Newest');
  await expect(names(page)).toHaveText(['Omega Snoopy', 'Tudor BB58', 'Rolex Daytona']);
  // Reordering a sorted list is meaningless, so the handles go away
  await expect(page.locator('#wishlist-grid .drag-handle')).toHaveCount(0);

  await pick(page, 'ranking');
  await expect(names(page)).toHaveText(['Tudor BB58', 'Rolex Daytona', 'Omega Snoopy']);
  // Picking the sort already in use keeps it (the old pills toggled off)
  await pick(page, 'ranking');
  await expect(names(page)).toHaveText(['Tudor BB58', 'Rolex Daytona', 'Omega Snoopy']);

  await pick(page, 'manual');
  await expect(names(page)).toHaveText(['Rolex Daytona', 'Omega Snoopy', 'Tudor BB58']);
  await expect(page.locator('#wishlist-grid .drag-handle').first()).toBeVisible();
});

test('My Ranking waits for the Ranking Game, like Collection', async ({ page }) => {
  await openWishlist(page, WL.map(w => ({ ...w, elo_rating: null })));
  await chip(page).click();
  await expect(item(page, 'newest')).toBeVisible();
  await expect(item(page, 'ranking')).toHaveCount(0);
});

test('Price sorts highest first, unpriced last, and waits for a price', async ({ page }) => {
  await openWishlist(page, [
    { ...WL[0], price: 15000 }, { ...WL[1], price: null }, { ...WL[2], price: 42000 },
  ]);
  await pick(page, 'price');
  await expect(names(page)).toHaveText(['Tudor BB58', 'Rolex Daytona', 'Omega Snoopy']);
  await expect(page.locator('#wishlist-grid .drag-handle')).toHaveCount(0);
  await pick(page, 'manual');
  await expect(names(page)).toHaveText(['Rolex Daytona', 'Omega Snoopy', 'Tudor BB58']);
});

test('No Price choice when no wish has a price', async ({ page }) => {
  await openWishlist(page);
  await chip(page).click();
  await expect(item(page, 'price')).toHaveCount(0);
});

test('View buttons show the view on screen and name the next one', async ({ page }) => {
  await openWishlist(page);
  const wl = page.locator('#wl-view-btn');
  const before = await wl.innerHTML();
  const label = await wl.getAttribute('aria-label');
  expect(label).toMatch(/^Switch to /);
  await wl.click();
  await expect(wl).not.toHaveAttribute('aria-label', label);
  expect(await wl.innerHTML()).not.toBe(before);
  // Collection: the icon equals the icon table's entry for the current view
  await navigateTo(page, 'collection');
  const same = await page.evaluate(() => {
    const b = document.getElementById('coll-view-btn');
    const t = document.createElement('span'); t.innerHTML = COLL_VIEW_ICONS[collView].svg;
    return b.innerHTML === t.innerHTML && b.dataset.view === collView;
  });
  expect(same).toBe(true);
});

test('Past sheet fields use the underlined style', async ({ page }) => {
  await openWishlist(page);
  const r = await page.evaluate(() => {
    document.getElementById('past-modal').classList.remove('hidden');
    return ['past-date', 'past-price'].map(id => {
      const c = getComputedStyle(document.getElementById(id));
      return [c.borderBottomStyle, c.borderTopStyle, c.backgroundColor];
    });
  });
  for (const f of r) expect(f).toEqual(['dotted', 'none', 'rgba(0, 0, 0, 0)']);
});
