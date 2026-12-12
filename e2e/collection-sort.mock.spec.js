import { test, expect } from '@playwright/test';
import {
  mockSupabase, injectSession, waitForAppBoot, navigateTo,
  SAMPLE_WATCHES, SAMPLE_LOGS,
} from './helpers.js';

// Collection sort bar (2026-09-29, from user feedback): the sort chips show
// even when the Ranking Game was never played (only "My Ranking" needs it),
// and a "Last Worn" sort joins the bar with a recency badge on each card.
// The sortable Stats table carries a Last Worn column too. A chevron between
// Last Worn and Post Pics tucks the watch-type pills away (2026-11-06; the
// header report shortcut to Stats was removed the same day).

// A third watch that has never been worn and was bought most recently.
const UNWORN_WATCH = {
  ...SAMPLE_WATCHES[0],
  id: 'watch-unworn',
  brand: 'Tudor',
  name: 'Black Bay 58',
  ref: '79030N',
  purchase_date: '2026-01-01',
  elo_rating: null,
};

async function openCollection(page) {
  await page.setViewportSize({ width: 390, height: 844 });
  // No elo_rating anywhere: this user never played the Ranking Game
  const watches = [...SAMPLE_WATCHES, UNWORN_WATCH].map(w => ({ ...w, elo_rating: null }));
  await mockSupabase(page, { watches, logs: SAMPLE_LOGS });
  await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
  await page.evaluate(() => setCollView('grid'));
  await navigateTo(page, 'collection');
  await expect(page.locator('#watches-grid .watch-card').first()).toBeVisible();
}

// Since 2026-12-11 the sorts live in one menu behind a "Sort: <name>" chip
// (the bar had no room for another chip on a phone), joined by Brand, Price
// paid and Market value.
const sortChip = page => page.locator('#coll-sort-chip');
const sortItems = page => page.locator('#coll-sort-menu .feed-menu-item > span:first-child');
async function pickSort(page, label) {
  await sortChip(page).click();
  await page.locator('#coll-sort-menu .feed-menu-item', { hasText: label }).click();
}

test('one Sort chip opens the menu; My Ranking appears only once ranked', async ({ page }) => {
  await openCollection(page);
  await expect(sortChip(page)).toContainText('Sort: Newest');
  await expect(page.locator('#coll-sort-menu')).toBeHidden();
  await sortChip(page).click();
  await expect(sortItems(page)).toHaveText(['Newest', 'Most Worn', 'Last Worn', 'Brand', 'Price paid', 'Market value']);
  await expect(page.locator('#coll-sort-menu .feed-menu-item.selected')).toContainText('Newest');
  // Escape closes it
  await page.keyboard.press('Escape');
  await expect(page.locator('#coll-sort-menu')).toBeHidden();
  // Playing the Ranking Game adds My Ranking
  await page.evaluate(() => { eloRatings[watches[0].id] = 1500; renderCollection(true); });
  await sortChip(page).click();
  await expect(sortItems(page)).toHaveText(['Newest', 'My Ranking', 'Most Worn', 'Last Worn', 'Brand', 'Price paid', 'Market value']);
  // A tap outside closes it
  await page.evaluate(() => document.body.click());
  await expect(page.locator('#coll-sort-menu')).toBeHidden();
});

test('Brand sorts A to Z; Price paid and Market value put the highest first, blanks last', async ({ page }) => {
  await openCollection(page);
  await page.evaluate(() => {
    const by = n => watches.find(w => w.name === n);
    Object.assign(by('Black Bay 58'), { price: 3700, marketPrice: null });
    Object.assign(by('Submariner Date'), { price: null, marketPrice: 13400 });
    Object.assign(by('Speedmaster Professional'), { price: 6200, marketPrice: 7100 });
    renderCollection(true);
  });
  const names = page.locator('#watches-grid .watch-card .watch-card-name');
  await pickSort(page, 'Brand');
  await expect(sortChip(page)).toContainText('Sort: Brand');
  await expect(names).toHaveText(['Speedmaster Professional', 'Submariner Date', 'Black Bay 58']); // Omega, Rolex, Tudor
  await pickSort(page, 'Price paid');
  await expect(names).toHaveText(['Speedmaster Professional', 'Black Bay 58', 'Submariner Date']);
  await pickSort(page, 'Market value');
  await expect(names).toHaveText(['Submariner Date', 'Speedmaster Professional', 'Black Bay 58']);
  // The bar stays on one row on a phone
  const tops = await page.evaluate(() => [...document.querySelector('#coll-sort-bar .coll-sort-bar').children].map(c => Math.round(c.getBoundingClientRect().top + c.getBoundingClientRect().height / 2)));
  expect(new Set(tops).size).toBe(1);
});

test('Last Worn sorts most-recent first, never-worn last, with recency badges', async ({ page }) => {
  await openCollection(page);
  // Default Newest: the 2026 purchase leads
  const names = page.locator('#watches-grid .watch-card .watch-card-name');
  await expect(names.first()).toHaveText('Black Bay 58');

  await pickSort(page, 'Last Worn');
  await expect(names).toHaveText(['Submariner Date', 'Speedmaster Professional', 'Black Bay 58']);
  // Recency badge on worn cards, "Never" on the unworn one
  const badges = page.locator('#watches-grid .watch-card .rank-badge-card');
  await expect(badges).toHaveCount(3);
  await expect(badges.first()).toHaveText(/\d+d ago|Today/);
  await expect(badges.last()).toHaveText('Never');
});

test('the sortable Stats table has a Last Worn column', async ({ page }) => {
  await openCollection(page);
  // The header shortcut was removed 2026-11-06; the table lives on Stats
  await expect(page.locator('#coll-report-btn')).toHaveCount(0);
  await navigateTo(page, 'stats');
  await expect(page.locator('#coll-report-card')).toBeVisible();
  const lastTh = page.locator('#coll-report-table th', { hasText: 'Last Worn' });
  await expect(lastTh).toBeVisible();
  await lastTh.click();
  await expect(lastTh).toHaveClass(/active-sort/);
  // Never-worn rows sink to the bottom regardless of direction
  const lastRowName = page.locator('#coll-report-table tbody tr:nth-last-child(2) td').first();
  await expect(lastRowName).toContainText('Black Bay 58');
});

test('type pills start hidden; the chevron shows them and collapsing clears an active filter', async ({ page }) => {
  await openCollection(page);
  // Hidden by default (2026-11-06)
  await expect(page.locator('#coll-tag-filter-bar .coll-tag-chip')).toHaveCount(0);
  const toggle = page.locator('#coll-sort-bar .coll-tags-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  const pills = page.locator('#coll-tag-filter-bar .coll-tag-chip');
  await expect(pills.first()).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  // Filter to Chronograph (1 watch), then tuck the pills away: filter clears too
  const cards = page.locator('#watches-grid .watch-card:not(.watch-card-add)');
  await page.locator('.coll-tag-chip', { hasText: 'Chronograph' }).click();
  await expect(cards).toHaveCount(1);
  await toggle.click();
  await expect(page.locator('#coll-tag-filter-bar .coll-tag-chip')).toHaveCount(0);
  await expect(cards).toHaveCount(3);
});
