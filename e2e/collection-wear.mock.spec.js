import { test, expect } from '@playwright/test';
import {
  mockSupabase, injectSession, waitForAppBoot, navigateTo,
  SAMPLE_WATCHES, SAMPLE_LOGS,
} from './helpers.js';

// One-tap wear log on Collection (2026-12-03): a mark on each card and gallery
// tile logs today's wear in place; a strip offers Undo / Add details.

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function openCollection(page, logs = SAMPLE_LOGS) {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockSupabase(page, { watches: SAMPLE_WATCHES, logs });
  await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
  await navigateTo(page, 'collection');
  await expect(page.locator('#watches-grid .watch-card').first()).toBeVisible();
}
const wears = (card) => card.locator('.meta-box', { hasText: 'Total Wears' }).locator('.meta-val');

test.describe('one-tap wear log on Collection', () => {
  test('card: one tap logs today, Undo takes it back', async ({ page }) => {
    await openCollection(page);
    const card = page.locator('#watches-grid .watch-card[data-id="watch-001"]');
    const row = card.locator('.coll-wear-row');
    await expect(row).toHaveText('Wear today');
    await expect(row).toHaveAttribute('aria-pressed', 'false');
    const before = Number(await wears(card).innerText());

    await row.click();
    await expect(row).toHaveText(/Worn today/);
    await expect(row).toHaveAttribute('aria-pressed', 'true');
    await expect(wears(card)).toHaveText(String(before + 1));
    const strip = page.locator('#wear-strip');
    await expect(strip).toHaveClass(/show/);
    await expect(strip.locator('#wear-strip-msg')).toHaveText('✓ Submariner Date');
    await expect(page.locator('#watch-modal')).not.toBeVisible();

    await strip.locator('#wear-strip-undo').click();
    await expect(row).toHaveText('Wear today');
    await expect(wears(card)).toHaveText(String(before));
    await expect(strip).not.toHaveClass(/show/);
  });

  test('a second tap never logs twice or deletes: it brings the strip back', async ({ page }) => {
    await openCollection(page);
    const card = page.locator('#watches-grid .watch-card[data-id="watch-001"]');
    const before = Number(await wears(card).innerText());
    await card.locator('.coll-wear-row').dblclick();
    await expect(wears(card)).toHaveText(String(before + 1));
    await expect(card.locator('.coll-wear-row')).toHaveText(/Worn today/);
    await expect(page.locator('#wear-strip-msg')).toHaveText('✓ Already logged: Submariner Date');
  });

  test('gallery: the corner mark logs without opening the watch, and cards agree', async ({ page }) => {
    await openCollection(page);
    await page.locator('#coll-view-btn').click();
    const tile = page.locator('#watches-grid .wl-tile[data-id="watch-001"]');
    const mark = tile.locator('.wear-mark');
    await expect(mark).toHaveAttribute('aria-pressed', 'false');
    await mark.click();
    await expect(mark).toHaveClass(/on/);
    await expect(mark).toHaveAttribute('aria-pressed', 'true');
    await expect(tile).toHaveClass(/worn-today/);
    await expect(page.locator('#watch-modal')).not.toBeVisible();

    // compact: no marks at all
    await page.locator('#coll-view-btn').click();
    await expect(page.locator('#watches-grid .wear-mark')).toHaveCount(0);
    // back to cards: the same wear shows there
    await page.locator('#coll-view-btn').click();
    await expect(page.locator('#watches-grid .watch-card[data-id="watch-001"] .coll-wear-row')).toHaveText(/Worn today/);
  });

  test('Add details opens the log editor for that wear', async ({ page }) => {
    await openCollection(page);
    await page.locator('#watches-grid .watch-card[data-id="watch-001"] .coll-wear-row').click();
    await page.locator('#wear-strip button', { hasText: 'Add details' }).click();
    await expect(page.locator('#edit-log-modal')).toBeVisible();
    await expect(page.locator('#edit-log-date')).toHaveValue(today());
    await expect(page.locator('#edit-log-modal .modal-title')).toHaveText('Wear details');
    await expect(page.locator('#wear-strip')).not.toHaveClass(/show/);
  });

  test('a wear that carries notes offers Add details only, never Undo', async ({ page }) => {
    const logs = [...SAMPLE_LOGS, { ...SAMPLE_LOGS[0], id: 'log-today', date: today(), notes: 'dinner', visibility: 'private' }];
    await openCollection(page, logs);
    const row = page.locator('#watches-grid .watch-card[data-id="watch-001"] .coll-wear-row');
    await expect(row).toHaveText(/Worn today/);
    await row.click();
    await expect(page.locator('#wear-strip')).toHaveClass(/show/);
    await expect(page.locator('#wear-strip-undo')).toBeHidden();
    await expect(page.locator('#wear-strip button', { hasText: 'Add details' })).toBeVisible();
  });

  test('Share select mode hides the marks and an open strip', async ({ page }) => {
    await openCollection(page);
    await page.locator('#watches-grid .watch-card[data-id="watch-001"] .coll-wear-row').click();
    await expect(page.locator('#wear-strip')).toHaveClass(/show/);
    await page.evaluate(() => enterCollectionSelect());
    await expect(page.locator('#watches-grid .coll-wear-row')).toHaveCount(0);
    await expect(page.locator('#wear-strip')).not.toHaveClass(/show/);
  });

  test("the watch's own screen logs and reflects the wear", async ({ page }) => {
    await openCollection(page);
    await page.locator('#watches-grid .watch-card[data-id="watch-001"] .watch-card-name').click();
    const btn = page.locator('#watch-modal-wear');
    await expect(btn).toBeVisible();
    await expect(btn).toHaveText('Wear today');
    await btn.click();
    await expect(btn).toHaveText(/Worn today/);
    await page.locator('#watch-modal [aria-label="Close"]').click();
    await expect(page.locator('#watches-grid .watch-card[data-id="watch-001"] .coll-wear-row')).toHaveText(/Worn today/);
  });

  // Weekly report 2026-12-06: with the watch's screen open, everything outside
  // it is made inert, and the strip was too: Undo and Add details did nothing.
  test("Undo works on the strip while the watch's own screen is open, and each step is counted", async ({ page }) => {
    const events = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().includes('/rest/v1/feature_events')) { try { events.push(r.postDataJSON()); } catch (_) {} }
    });
    await openCollection(page);
    await page.locator('#watches-grid .watch-card[data-id="watch-001"] .watch-card-name').click();
    const btn = page.locator('#watch-modal-wear');
    await btn.click();
    await expect(btn).toHaveText(/Worn today/);
    const strip = page.locator('#wear-strip');
    await expect(strip).toHaveClass(/show/);
    expect(await strip.evaluate(el => el.inert)).toBe(false);
    await strip.locator('#wear-strip-undo').click();
    await expect(btn).toHaveText('Wear today');
    await expect(strip).not.toHaveClass(/show/);
    await expect.poll(() => events.map(e => e.event + ':' + e.meta.surface).join(','))
      .toBe('wear_quick_logged:watch,wear_quick_undone:watch');
  });

  test('a wear logged from a card or the gallery is counted with its surface', async ({ page }) => {
    const events = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().includes('/rest/v1/feature_events')) { try { events.push(r.postDataJSON()); } catch (_) {} }
    });
    await openCollection(page);
    await page.locator('#watches-grid .watch-card[data-id="watch-001"] .coll-wear-row').click();
    await page.locator('#wear-strip button', { hasText: 'Add details' }).click();
    await expect.poll(() => events.map(e => e.event + ':' + e.meta.surface).join(','))
      .toBe('wear_quick_logged:card,wear_quick_details:card');
  });

  test('a bare wear from an earlier session offers no Undo either', async ({ page }) => {
    const logs = [...SAMPLE_LOGS, { ...SAMPLE_LOGS[0], id: 'log-earlier', date: today(), notes: null, use_case: 'unspecified', strap_id: null, location: null, visibility: 'private' }];
    await openCollection(page, logs);
    const row = page.locator('#watches-grid .watch-card[data-id="watch-001"] .coll-wear-row');
    await expect(row).toHaveText(/Worn today/);
    await row.click();
    await expect(page.locator('#wear-strip')).toHaveClass(/show/);
    await expect(page.locator('#wear-strip-undo')).toBeHidden();
  });

  test('moving the wear to another day in Add details clears the mark', async ({ page }) => {
    await openCollection(page);
    const row = page.locator('#watches-grid .watch-card[data-id="watch-001"] .coll-wear-row');
    await row.click();
    await page.locator('#wear-strip button', { hasText: 'Add details' }).click();
    await page.locator('#edit-log-date').fill('2025-06-01');
    await page.locator('#edit-log-modal button', { hasText: 'Save' }).click();
    await expect(page.locator('#edit-log-modal')).not.toBeVisible();
    await expect(row).toHaveText('Wear today');
  });
});

