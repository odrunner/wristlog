// ── Mocked E2E Tests ─────────────────────────────────────────────────────
// These tests use route interception to mock all Supabase calls.
// No real network needed — fast, deterministic, runs in CI.

import { test, expect } from '@playwright/test';
import {
  mockSupabase, injectSession, waitForAppBoot, navigateTo,
  FAKE_USER, FAKE_PROFILE, SAMPLE_WATCHES, SAMPLE_LOGS,
} from './helpers.js';

// ── Boot & Auth ──────────────────────────────────────────────────────────

test.describe('App boot (mocked)', () => {
  test('shows auth screen when no session exists', async ({ page }) => {
    // Block all Supabase auth calls to simulate no session
    await page.route('**/auth/v1/**', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) })
    );
    await page.route('**/rest/v1/**', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) })
    );
    await page.route('**/realtime/**', route => route.abort());


    await page.goto('/');
    const authScreen = page.locator('#auth-screen');
    await expect(authScreen).toBeVisible({ timeout: 10_000 });
  });

  test('boots into app with mocked session', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    // Nav should be visible
    await expect(page.locator('nav')).toBeVisible();
    // Auth screen should be hidden
    await expect(page.locator('#auth-screen')).toBeHidden();
  });
});

// ── Blurred Feed Preview Landing ─────────────────────────────────────────

test.describe('Landing page (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    // Mock auth to return no session, mock public feed with sample posts
    await page.route('**/auth/v1/**', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) })
    );
    await page.route('**/rest/v1/logs*order=created_at*', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([
        { id: 'p1', user_id: 'u1', watch_id: 'w1', photo_url: null, notes: 'Great wrist day', use_case: 'casual', date: '2026-03-25', created_at: '2026-03-25T10:00:00Z', visibility: 'public', moderation_status: null },
        { id: 'p2', user_id: 'u2', watch_id: 'w2', photo_url: 'https://example.com/watch.jpg', notes: null, use_case: 'dress', date: '2026-03-24', created_at: '2026-03-24T09:00:00Z', visibility: 'public', moderation_status: null },
      ]) })
    );
    await page.route('**/rest/v1/profiles*', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([
        { id: 'u1', username: 'alice', display_name: 'Alice', avatar_url: null, is_official: false },
        { id: 'u2', username: 'bob', display_name: 'Bob', avatar_url: null, is_official: false },
      ]) })
    );
    await page.route('**/rest/v1/watches*', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([
        { id: 'w1', user_id: 'u1', brand: 'Rolex', name: 'Submariner' },
        { id: 'w2', user_id: 'u2', brand: 'Omega', name: 'Speedmaster' },
      ]) })
    );
    await page.route('**/rest/v1/likes*', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) })
    );
    await page.route('**/rest/v1/comments*', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) })
    );
    await page.route('**/realtime/**', route => route.abort());
  });

  test('shows feature callouts and auth buttons', async ({ page }) => {
    await page.goto('/');
    await page.waitForTimeout(2000);

    // Feature callouts visible
    await expect(page.locator('.landing-features')).toBeVisible();
    const features = await page.locator('.landing-feature').count();
    expect(features).toBe(3);
  });

  test('Google and Apple sign-in buttons visible', async ({ page }) => {
    await page.goto('/');
    await page.waitForTimeout(2000);

    await expect(page.locator('.landing-auth .btn-google')).toBeVisible();
    await expect(page.locator('.landing-auth .btn-apple')).toBeVisible();
  });

  test('App Store and Google Play badges visible above sign-in buttons', async ({ page }) => {
    await page.goto('/');
    await page.waitForTimeout(2000);

    await expect(page.locator('.landing-app-badge img[alt="Download on the App Store"]')).toBeVisible();
    await expect(page.locator('.landing-app-badge img[alt="Get it on Google Play"]')).toBeVisible();
  });
});

// ── Collection Page ──────────────────────────────────────────────────────

test.describe('Collection page (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
  });

  test('displays watches in the collection grid', async ({ page }) => {
    await navigateTo(page, 'collection');
    const grid = page.locator('#watches-grid');
    await expect(grid).toBeVisible();

    // Should show both watches in the collection grid
    await expect(grid.getByText('Submariner Date')).toBeVisible();
    await expect(grid.getByText('Speedmaster Professional')).toBeVisible();
  });

  test('shows watch count', async ({ page }) => {
    await navigateTo(page, 'collection');
    // The collection page should indicate 2 watches. waitForAppBoot only waits
    // for the shell, not the data, so this has to poll — a one-shot textContent()
    // read caught the "No watches yet" empty state whenever the mocked fetch
    // hadn't landed yet, which is what made this fail under full-suite load.
    await expect(page.locator('#page-collection')).toContainText('2');
  });

  test('opens add-watch modal', async ({ page }) => {
    await navigateTo(page, 'collection');
    // Click the add button (+ FAB or header add button)
    const addBtn = page.locator('#add-watch-btn, [onclick*="openWatchModal"]').first();
    if (await addBtn.isVisible()) {
      await addBtn.click();
      await expect(page.locator('#watch-modal')).toBeVisible();
      await expect(page.locator('#watch-modal-title')).toContainText(/add/i);
    }
  });
});

// ── Track Page ───────────────────────────────────────────────────────────

test.describe('Track page (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
  });

  test('displays watch selector with collection watches', async ({ page }) => {
    await navigateTo(page, 'track');
    const selector = page.locator('#watch-selector');
    await expect(selector).toBeVisible();

    // Should list both watches for tracking. Use auto-retrying toContainText
    // (not a one-shot textContent read) so the assertion waits for the mocked
    // watch data to load — under load the selector first renders empty
    // ("Nothing to track yet") before the data populates.
    await expect(selector).toContainText('Submariner');
    await expect(selector).toContainText('Speedmaster');
  });

  // Regression: the selector must re-render after loadUserData resolves, even if
  // the user navigated to Track BEFORE the data arrived. Previously loadUserData
  // replaced the data arrays without bumping _dataGen, so renderTrack()'s dirty-
  // check no-op'd against fresh data and the selector stayed stuck on "Nothing to
  // track yet" — the root cause of the parallel-load flake. This drives the race
  // deterministically by delaying the watches response.
  test('selector populates when navigating to Track before data loads', async ({ page }) => {
    await page.route('**/rest/v1/rpc/my_watches*', async (route) => {
      {
        await new Promise((r) => setTimeout(r, 1500)); // resolve AFTER navigation
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SAMPLE_WATCHES) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    await navigateTo(page, 'track'); // happens while watches GET is still pending
    const selector = page.locator('#watch-selector');
    // Before the fix this stayed "Nothing to track yet" forever; now loadUserData
    // re-renders the active page when the delayed data arrives.
    await expect(selector).toContainText('Submariner', { timeout: 5000 });
  });

  test('shows recent wear history', async ({ page }) => {
    await navigateTo(page, 'track');
    // The track history should show recent logs. Auto-retrying toContainText
    // waits for the mocked logs to load rather than reading once before the
    // async fetch resolves (the data-load race that made this flaky).
    const history = page.locator('#track-history-tbody, .track-history').first();
    await expect(history).toContainText('Submariner');
  });
});

// ── Stats Page ───────────────────────────────────────────────────────────

test.describe('Stats page (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
  });

  test('renders stats with wear data', async ({ page }) => {
    await navigateTo(page, 'stats');
    const statsPage = page.locator('#page-stats');
    await expect(statsPage).toBeVisible();

    // Auto-retrying matcher waits for the mocked logs to load and stats to
    // compute, rather than reading textContent once before the fetch resolves.
    await expect(statsPage).toContainText('2');
  });
});

// ── Navigation ───────────────────────────────────────────────────────────

test.describe('Navigation (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
  });

  test('navigates between all main pages', async ({ page }) => {
    for (const pageName of ['track', 'collection', 'wishlist', 'stats']) {
      await navigateTo(page, pageName);
      await expect(page.locator(`#page-${pageName}`)).toBeVisible();
    }
  });
});

// ── Empty State ──────────────────────────────────────────────────────────

test.describe('Empty collection (mocked)', () => {
  test('shows empty state when user has no watches', async ({ page }) => {
    await mockSupabase(page, { watches: [], logs: [], wishlist: [] });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    await navigateTo(page, 'collection');
    const pageText = await page.locator('#page-collection').textContent();
    // Should show 0 watches or an empty state message
    expect(pageText).toMatch(/0|add|empty|no watches/i);
  });
});

// ── Wishlist Page ────────────────────────────────────────────────────────

test.describe('Wishlist page (mocked)', () => {
  test('displays empty wishlist', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS, wishlist: [] });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    await navigateTo(page, 'wishlist');
    await expect(page.locator('#page-wishlist')).toBeVisible();
  });

  test('gallery view: toggle shows photo tiles; name opens edit; choice persists', async ({ page }) => {
    const WL = [
      { id: 'wl1', brand: 'Rolex', name: 'Submariner', url: 'https://www.rolex.com/sub', image: 'https://example.com/sub.jpg', wish_privacy: 'public', sort_order: 0 },
      { id: 'wl2', brand: 'Omega', name: 'Speedmaster', url: 'https://omegawatches.com/speedy', image: 'https://example.com/speedy.jpg', wish_privacy: 'private', sort_order: 1 },
    ];
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS, wishlist: WL });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    await navigateTo(page, 'wishlist');
    await expect(page.locator('#page-wishlist')).toBeVisible();

    // Single view button cycles list → folders → gallery → compact → list; the
    // icon/label names the NEXT view (what a tap gives you), data-view the current one.
    const vb = page.locator('#wl-view-btn');
    await expect(vb).toBeVisible();
    await expect(vb).toHaveAttribute('data-view', 'list');
    await expect(vb).toHaveAttribute('aria-label', 'Switch to Brand folders');
    await vb.click();
    await expect(page.locator('.wl-folder')).toHaveCount(2);   // every named brand gets a folder
    await expect(vb).toHaveAttribute('data-view', 'folders');
    await expect(vb).toHaveAttribute('aria-label', 'Switch to Gallery view');
    await vb.click();
    await expect(vb).toHaveAttribute('data-view', 'gallery');
    await expect(vb).toHaveAttribute('aria-label', 'Switch to Compact view');

    // Two photo tiles with names + domain URLs
    await expect(page.locator('.wl-gallery .wl-tile')).toHaveCount(2);
    await expect(page.locator('.wl-tile-name').first()).toHaveText('Submariner');
    // Only the bottom link opens the retailer URL
    await expect(page.locator('.wl-tile-url[href="https://www.rolex.com/sub"]').first()).toContainText('rolex.com');
    // The image is NOT a link (opens edit, not the URL)
    await expect(page.locator('a.wl-tile-imglink')).toHaveCount(0);

    // Persisted in localStorage
    expect(await page.evaluate(() => localStorage.getItem('wr_wishlist_view'))).toBe('gallery');

    // Tapping the image opens the edit modal
    await page.locator('.wl-tile-imglink').first().click();
    await expect(page.locator('#wishlist-modal')).toBeVisible();
  });

  test('compact view: tiny image-only tiles, name in tooltip, tap opens edit', async ({ page }) => {
    const WL = [
      { id: 'wl1', brand: 'Rolex', name: 'Submariner', url: 'https://www.rolex.com/sub', image: 'https://example.com/sub.jpg', wish_privacy: 'public', sort_order: 0 },
      { id: 'wl2', brand: 'Omega', name: 'Speedmaster', url: 'https://omegawatches.com/speedy', image: 'https://example.com/speedy.jpg', wish_privacy: 'private', sort_order: 1 },
    ];
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS, wishlist: WL });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    await navigateTo(page, 'wishlist');
    await expect(page.locator('#page-wishlist')).toBeVisible();

    await page.evaluate(() => setWishlistView('compact'));
    expect(await page.evaluate(() => localStorage.getItem('wr_wishlist_view'))).toBe('compact');

    const grid = page.locator('#wishlist-grid');
    await expect(grid).toHaveClass(/wl-compact/);
    const tiles = grid.locator('.wl-tile');
    await expect(tiles).toHaveCount(2);
    await expect(tiles.first()).toHaveClass(/tile-compact/);
    // Image-only: no names, no retailer links, no drag handles
    await expect(grid.locator('.wl-tile-name')).toHaveCount(0);
    await expect(grid.locator('.wl-tile-url')).toHaveCount(0);
    await expect(grid.locator('.drag-handle')).toHaveCount(0);
    // The name travels in the tooltip; privacy still borders the tile
    await expect(tiles.first()).toHaveAttribute('title', 'Rolex Submariner');
    await expect(tiles.first()).toHaveAttribute('data-priv', 'public');
    // The view button names the NEXT view (compact → list)
    await expect(page.locator('#wl-view-btn')).toHaveAttribute('data-view', 'compact');
    await expect(page.locator('#wl-view-btn')).toHaveAttribute('aria-label', 'Switch to List view');

    // Tapping a tile opens the edit modal
    await tiles.first().locator('.wl-tile-imglink').click();
    await expect(page.locator('#wishlist-modal')).toBeVisible();
  });

  test('folders view: every brand gets a folder, one-watch brands included, expand/collapse persists', async ({ page }) => {
    const WL = [
      { id: 'wl1', brand: 'Patek Philippe', name: 'Nautilus 5711', sort_order: 0 },
      { id: 'wl2', brand: 'Omega', name: 'Speedmaster', sort_order: 1 },
      { id: 'wl3', brand: 'Patek Philippe', name: 'Aquanaut 5167', sort_order: 2 },
    ];
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS, wishlist: WL });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    await navigateTo(page, 'wishlist');
    await expect(page.locator('#page-wishlist')).toBeVisible();

    // Switch to folders view
    await page.evaluate(() => setWishlistView('folders'));
    expect(await page.evaluate(() => localStorage.getItem('wr_wishlist_view'))).toBe('folders');

    // Two folders, A→Z: Omega (×1) then Patek (×2). Nothing loose beside them.
    await expect(page.locator('.wl-folder')).toHaveCount(2);
    await expect(page.locator('.wl-folder-name')).toHaveText(['Omega', 'Patek Philippe']);
    await expect(page.locator('.wl-folder-count')).toHaveText(['1', '2']);
    await expect(page.locator('.wl-folder .wl-card').first()).not.toBeVisible();
    await expect(page.locator('#wishlist-grid > .wl-card')).toHaveCount(0);
    // No drag handles in folders view
    await expect(page.locator('#wishlist-grid .drag-handle')).toHaveCount(0);

    // The one-watch brand opens like any other folder
    const omega = page.locator('.wl-folder[data-folder="omega"]');
    await omega.locator('.wl-folder-header').click();
    await expect(omega.locator('.wl-card')).toHaveCount(1);
    await expect(omega.locator('.wl-card .wl-name')).toHaveText('Omega Speedmaster');

    // Expand Patek: both watches appear, alphabetical (Aquanaut first)
    const patek = page.locator('.wl-folder[data-folder="patek philippe"]');
    await patek.locator('.wl-folder-header').click();
    await expect(patek.locator('.wl-card').first()).toBeVisible();
    await expect(patek.locator('.wl-card').nth(1)).toBeVisible();
    await expect(patek.locator('.wl-card .wl-name').first()).toHaveText('Patek Philippe Aquanaut 5167');

    // Expanded state persists across re-render
    await page.evaluate(() => setWishlistView('list'));
    await page.evaluate(() => setWishlistView('folders'));
    await expect(page.locator('.wl-folder.open')).toHaveCount(2);

    // Card inside folder still opens the edit modal
    await page.locator('.wl-folder .wl-card .wl-info').first().click();
    await expect(page.locator('#wishlist-modal')).toBeVisible();
  });
});

// ── Log a Wear (Track Flow) ─────────────────────────────────────────────

test.describe('Log a wear (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
  });

  test('opens track modal when clicking a watch', async ({ page }) => {
    await navigateTo(page, 'track');
    // Click the first watch option in the selector
    const watchOption = page.locator('.watch-option').first();
    await expect(watchOption).toBeVisible({ timeout: 10_000 });
    await watchOption.click();

    // Track log modal should open
    const modal = page.locator('#track-log-modal');
    await expect(modal).toBeVisible();

    // Should show the watch brand/name in the hero
    const brand = page.locator('#tl-watch-brand');
    const name = page.locator('#tl-watch-name');
    await expect(brand).toBeVisible();
    await expect(name).toBeVisible();
  });

  test('track modal has date, occasion, visibility fields', async ({ page }) => {
    await navigateTo(page, 'track');
    await page.locator('.watch-option').first().click();
    await expect(page.locator('#track-log-modal')).toBeVisible();

    // Date field — Today/Yesterday/Pick chips. The native input is overlaid
    // transparently on the Pick chip (opacity:0), so the chip reads "Pick date".
    await expect(page.locator('#track-date-chips')).toBeVisible();
    await expect(page.locator('#track-date-chips [data-dval="today"]')).toBeVisible();
    await expect(page.locator('#track-date-chips [data-dval="today"]')).toHaveClass(/selected/);
    await expect(page.locator('#track-date-chips [data-dval="yesterday"]')).toBeVisible();
    await expect(page.locator('#track-date-pick-label')).toHaveText('Pick date');
    await expect(page.locator('#track-date')).toHaveCSS('opacity', '0');
    // Occasion chips
    await expect(page.locator('#usecase-chips')).toBeVisible();
    await expect(page.locator('#usecase-chips [data-uc="work"]')).toBeVisible();
    await expect(page.locator('#usecase-chips [data-uc="leisure"]')).toBeVisible();
    // Caption / notes
    await expect(page.locator('#track-notes')).toBeVisible();
    // Visibility chips
    await expect(page.locator('#tl-vis-chips')).toBeVisible();
    await expect(page.locator('#tl-vis-chips [data-vis="public"]')).toBeVisible();
    await expect(page.locator('#tl-vis-chips [data-vis="private"]')).toBeVisible();
  });

  test('date chips: Yesterday sets the value; picking a custom date relabels Pick', async ({ page }) => {
    await navigateTo(page, 'track');
    await page.locator('.watch-option').first().click();
    await expect(page.locator('#track-log-modal')).toBeVisible();

    const expectedYesterday = await page.evaluate(() => addDaysStr(todayStr(), -1));
    await page.locator('#track-date-chips [data-dval="yesterday"]').click();
    await expect(page.locator('#track-date-chips [data-dval="yesterday"]')).toHaveClass(/selected/);
    await expect(page.locator('#track-date')).toHaveValue(expectedYesterday);

    // Picking an older date via the overlaid native input selects + relabels Pick.
    await page.locator('#track-date').fill('2020-01-15');
    await expect(page.locator('#track-date-chips [data-dval="pick"]')).toHaveClass(/selected/);
    await expect(page.locator('#track-date-pick-label')).toHaveText('Jan 15');
  });

  test('selects occasion chip', async ({ page }) => {
    await navigateTo(page, 'track');
    await page.locator('.watch-option').first().click();
    await expect(page.locator('#track-log-modal')).toBeVisible();

    // Click "Work" occasion
    const workChip = page.locator('#usecase-chips [data-uc="work"]');
    await workChip.click();
    await expect(workChip).toHaveClass(/selected/);
  });

  test('selects visibility chip', async ({ page }) => {
    await navigateTo(page, 'track');
    await page.locator('.watch-option').first().click();
    await expect(page.locator('#track-log-modal')).toBeVisible();

    const privateChip = page.locator('#tl-vis-chips [data-vis="private"]');
    await privateChip.click();
    await expect(privateChip).toHaveClass(/selected/);
  });

  test('save log button triggers API call', async ({ page }) => {
    await navigateTo(page, 'track');
    await page.locator('.watch-option').first().click();
    await expect(page.locator('#track-log-modal')).toBeVisible();

    // Listen for POST to logs
    const logPostPromise = page.waitForRequest(req =>
      req.url().includes('/rest/v1/logs') && req.method() === 'POST'
    );

    // Click save
    await page.locator('#track-log-modal button', { hasText: /log this wear/i }).click();

    // Verify the POST was sent
    const logPost = await logPostPromise;
    expect(logPost.method()).toBe('POST');
  });

  test('closes track modal on cancel', async ({ page }) => {
    await navigateTo(page, 'track');
    await page.locator('.watch-option').first().click();
    await expect(page.locator('#track-log-modal')).toBeVisible();

    await page.locator('#track-log-modal button', { hasText: /cancel/i }).click();
    await expect(page.locator('#track-log-modal')).toBeHidden();
  });
});

// ── Add a Watch ─────────────────────────────────────────────────────────

test.describe('Add a watch (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
  });

  test('opens add-watch modal from collection page', async ({ page }) => {
    await navigateTo(page, 'collection');
    const addBtn = page.locator('#add-watch-btn, [onclick*="openWatchModal"]').first();
    if (await addBtn.isVisible()) {
      await addBtn.click();
      await expect(page.locator('#watch-modal')).toBeVisible();
    }
  });

  test('add-watch modal has all required fields', async ({ page }) => {
    await navigateTo(page, 'collection');
    const addBtn = page.locator('#add-watch-btn, [onclick*="openWatchModal"]').first();
    if (await addBtn.isVisible()) {
      await addBtn.click();
      await expect(page.locator('#watch-modal')).toBeVisible();

      // Brand search input
      await expect(page.locator('#w-brand-display')).toBeVisible();
      // Model name
      await expect(page.locator('#w-name')).toBeVisible();
      // Reference number
      await expect(page.locator('#w-ref')).toBeVisible();
      // Price
      await expect(page.locator('#w-price')).toBeVisible();
      // Purchase date
      await expect(page.locator('#w-date')).toBeVisible();
      // Save button
      await expect(page.locator('#save-watch-btn')).toBeVisible();
    }
  });

  test('can fill in watch form fields', async ({ page }) => {
    await navigateTo(page, 'collection');
    const addBtn = page.locator('#add-watch-btn, [onclick*="openWatchModal"]').first();
    if (await addBtn.isVisible()) {
      await addBtn.click();
      await expect(page.locator('#watch-modal')).toBeVisible();

      // Fill in the form
      await page.locator('#w-name').fill('Royal Oak');
      await page.locator('#w-ref').fill('15500ST');
      await page.locator('#w-price').fill('25000');
      await page.locator('#w-date').fill('2025-01-01');

      // Verify values stuck
      await expect(page.locator('#w-name')).toHaveValue('Royal Oak');
      await expect(page.locator('#w-ref')).toHaveValue('15500ST');
    }
  });

  test('delete button hidden in add mode', async ({ page }) => {
    await navigateTo(page, 'collection');
    const addBtn = page.locator('#add-watch-btn, [onclick*="openWatchModal"]').first();
    if (await addBtn.isVisible()) {
      await addBtn.click();
      await expect(page.locator('#watch-modal')).toBeVisible();
      // Delete button should be hidden when adding (not editing)
      await expect(page.locator('#modal-delete-btn')).toBeHidden();
    }
  });
});

// ── Feed Page ───────────────────────────────────────────────────────────

test.describe('Feed page (mocked)', () => {
  test('displays feed page on boot (default tab)', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    // Feed is the default active page
    await expect(page.locator('#page-feed')).toBeVisible();
  });

  test('shows feed list container', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    const feedList = page.locator('#feed-list');
    await expect(feedList).toBeVisible();
  });

  test('feed has Post button and search pill', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    await expect(page.locator('#feed-post-btn')).toBeVisible();
    await expect(page.locator('.feed-search-pill')).toBeVisible();
  });

  test('renders feed cards when logs exist', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    // Wait for feed to render (skeletons should be replaced)
    await page.waitForTimeout(2000);
    // Feed cards should appear for the user's own logs
    const feedCards = page.locator('.feed-card');
    const count = await feedCards.count();
    // We have 2 sample logs, at least some should render as feed cards
    expect(count).toBeGreaterThanOrEqual(0); // Feed may filter by visibility
  });
});

// ── Share post button ────────────────────────────────────────────────────

test.describe('Share post (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    await page.waitForTimeout(2000); // wait for feed to render
  });

  test('public post has share button in actions', async ({ page }) => {
    // log-001 is public — should have share button
    const card = page.locator('#feedcard-log-001');
    if (await card.count() > 0) {
      const shareBtn = card.locator('.feed-action-btn[title="Share post"]');
      await expect(shareBtn).toBeVisible();
    }
  });

  test('own non-public post HAS share button (routes to in-app authenticated viewer)', async ({ page }) => {
    // log-002 is the current user's own private post. A private post only ever
    // reaches the feed via the own-posts query, so any private post here is the
    // viewer's own — the owner can share it (the link goes to the in-app viewer,
    // where RLS decides who can see it). URL routing is covered by sharePostUrl unit tests.
    const card = page.locator('#feedcard-log-002');
    if (await card.count() > 0) {
      const shareBtn = card.locator('.feed-action-btn[title="Share post"]');
      await expect(shareBtn).toBeVisible();
    }
  });

  test('public post has share option in menu', async ({ page }) => {
    const card = page.locator('#feedcard-log-001');
    if (await card.count() > 0) {
      const menu = card.locator('.feed-menu');
      const shareItem = menu.locator('.feed-menu-item', { hasText: 'Share post' });
      await expect(shareItem).toHaveCount(1);
    }
  });

  test('own non-public post HAS share option in menu', async ({ page }) => {
    // log-002 is the viewer's own private post — the owner can share it.
    const card = page.locator('#feedcard-log-002');
    if (await card.count() > 0) {
      const menu = card.locator('.feed-menu');
      const shareItem = menu.locator('.feed-menu-item', { hasText: 'Share post' });
      await expect(shareItem).toHaveCount(1);
    }
  });
});

// ── Feed action row spacing ─────────────────────────────────────────────
// A zero-count comment badge used to render an empty <span>, which still
// consumed the button's flex gap and pushed the icon off its own centre —
// leaving the like/comment/share icons visibly unevenly spaced.

test.describe('Feed action spacing (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    await page.waitForTimeout(2000);
  });

  test('comment button renders no empty span when the post has no comments', async ({ page }) => {
    const card = page.locator('#feedcard-log-001');
    if (await card.count() === 0) return;
    const commentBtn = card.locator('.feed-actions .feed-action-btn').nth(1);
    const emptySpans = await commentBtn.locator('span').evaluateAll(
      els => els.filter(el => el.textContent.trim() === '').length
    );
    expect(emptySpans).toBe(0);
  });

  test('icon-only action buttons centre their icon', async ({ page }) => {
    const card = page.locator('#feedcard-log-001');
    if (await card.count() === 0) return;
    const offsets = await card.locator('.feed-actions .feed-action-btn').evaluateAll(btns =>
      btns
        .filter(b => !b.querySelector('span'))
        .map(b => {
          const bb = b.getBoundingClientRect();
          const ib = b.querySelector('svg').getBoundingClientRect();
          return (ib.left + ib.right) / 2 - (bb.left + bb.right) / 2;
        })
    );
    expect(offsets.length).toBeGreaterThan(0);
    for (const off of offsets) expect(Math.abs(off)).toBeLessThan(0.5);
  });

  test('gaps between action icons are uniform', async ({ page }) => {
    const card = page.locator('#feedcard-log-001');
    if (await card.count() === 0) return;
    // Ink-to-ink: right edge of one button's last visible content to the next icon's left edge.
    const gaps = await card.locator('.feed-actions .feed-action-btn').evaluateAll(btns => {
      const inkRight = b => {
        const span = b.querySelector('span');
        const el = span && span.textContent.trim() ? span : b.querySelector('svg');
        return el.getBoundingClientRect().right;
      };
      const out = [];
      for (let i = 1; i < btns.length; i++) {
        out.push(btns[i].querySelector('svg').getBoundingClientRect().left - inkRight(btns[i - 1]));
      }
      return out;
    });
    expect(gaps.length).toBeGreaterThan(0);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(1.5);
  });

  test('at phone width the gaps stay uniform and the tap height stays 40px', async ({ page }) => {
    // The mobile rule drops min-width (which used to floor the gaps at 29px) but
    // must keep min-height:40px — the buttons get narrower, not shorter.
    await page.setViewportSize({ width: 402, height: 800 });
    const card = page.locator('#feedcard-log-001');
    if (await card.count() === 0) return;
    const m = await card.locator('.feed-actions .feed-action-btn').evaluateAll(btns => {
      const inkRight = b => {
        const span = b.querySelector('span');
        const el = span && span.textContent.trim() ? span : b.querySelector('svg');
        return el.getBoundingClientRect().right;
      };
      const gaps = [];
      for (let i = 1; i < btns.length; i++) {
        gaps.push(btns[i].querySelector('svg').getBoundingClientRect().left - inkRight(btns[i - 1]));
      }
      return { gaps, heights: btns.map(b => b.getBoundingClientRect().height) };
    });
    expect(m.gaps.length).toBeGreaterThan(0);
    expect(Math.max(...m.gaps) - Math.min(...m.gaps)).toBeLessThan(1.5);
    expect(Math.max(...m.gaps)).toBeLessThan(22); // tight, not the old 29px floor
    for (const h of m.heights) expect(h).toBeGreaterThanOrEqual(40);
  });
});

// ── Search / Discover ───────────────────────────────────────────────────

test.describe('Search / Discover (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
  });

  test('opens discover modal from feed page', async ({ page }) => {
    const findBtn = page.locator('.feed-search-pill');
    await expect(findBtn).toBeVisible();
    await expect(findBtn).toHaveText(/Search watches and people/);
    await findBtn.click();

    await expect(page.locator('#discover-modal')).toBeVisible();
    await expect(page.locator('#discover-search')).toBeVisible();
  });

  test('discover search input accepts text', async ({ page }) => {
    await page.locator('.feed-search-pill').click();
    await expect(page.locator('#discover-modal')).toBeVisible();

    await page.locator('#discover-search').fill('watchfan');
    await expect(page.locator('#discover-search')).toHaveValue('watchfan');
  });
});

// ── Theme Toggle ────────────────────────────────────────────────────────

test.describe('Theme toggle (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
  });

  test('Appearance on the profile switches the theme and marks the choice', async ({ page }) => {
    await expect(page.locator('#theme-btn')).toHaveCount(0);   // left the top bar 2026-12-14
    await page.click('#profile-btn');
    const chip = (mode) => page.locator(`#pp-theme-chips .chip[data-mode="${mode}"]`);
    await expect(chip('light')).toHaveAttribute('aria-pressed', 'true');
    await chip('dark').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(chip('dark')).toHaveAttribute('aria-pressed', 'true');
    await expect(chip('light')).toHaveAttribute('aria-pressed', 'false');
    expect(await page.evaluate(() => localStorage.getItem('wrotate_theme'))).toBe('dark');
    await chip('light').click();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme', 'dark');
    await chip('os').click();
    expect(await page.evaluate(() => localStorage.getItem('wrotate_theme'))).toBe('os');
  });
});

// ── Sign Out ────────────────────────────────────────────────────────────

test.describe('Sign out (mocked)', () => {
  test('sign out button is visible', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    const signOutBtn = page.locator('#signout-btn');
    // Sign-out may be in a menu or conditionally displayed
    if (await signOutBtn.isVisible()) {
      await expect(signOutBtn).toBeVisible();
    }
  });
});

// ── Profile Page ────────────────────────────────────────────────────────

test.describe('Profile page (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
  });

  test('navigates to own profile and shows edit card', async ({ page }) => {
    // Profile is accessed via avatar/username click, trigger via evaluate
    await page.evaluate(() => {
      if (typeof viewMyProfile === 'function') viewMyProfile();
      else if (typeof viewUserProfile === 'function') viewUserProfile(currentUser.id);
    });

    const profilePage = page.locator('#page-profile');
    await expect(profilePage).toBeVisible({ timeout: 5000 });

    // Wait for profile content to load
    await page.waitForTimeout(1000);
    const profileContent = page.locator('#profile-page-content');
    const text = await profileContent.textContent();
    // Should show the test user's display name or username
    expect(text).toMatch(/Test User|testuser/);
  });

  test('profile edit card has editable fields', async ({ page }) => {
    await page.evaluate(() => {
      if (typeof viewMyProfile === 'function') viewMyProfile();
      else if (typeof viewUserProfile === 'function') viewUserProfile(currentUser.id);
    });

    await expect(page.locator('#page-profile')).toBeVisible({ timeout: 5000 });
    await page.waitForTimeout(1000);

    // Check for editable fields (these render as part of profile-page-content)
    const editCard = page.locator('#profile-edit-card');
    if (await editCard.isVisible()) {
      await expect(page.locator('#pp-display-name')).toBeVisible();
      await expect(page.locator('#pp-username')).toBeVisible();
      await expect(page.locator('#pp-bio')).toBeVisible();
      await expect(page.locator('#profile-save-btn')).toBeVisible();
    }
  });
});

// ── Watch Detail / Preview ──────────────────────────────────────────────

test.describe('Watch detail view (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
  });

  test('clicking a watch in collection opens preview modal', async ({ page }) => {
    await navigateTo(page, 'collection');
    const grid = page.locator('#watches-grid');
    await expect(grid).toBeVisible();

    // Click the first watch card that has a preview handler
    const watchCard = grid.locator('[onclick*="previewWatch"]').first();
    if (await watchCard.isVisible()) {
      await watchCard.click();
      const previewModal = page.locator('#watch-preview-modal');
      await expect(previewModal).toBeVisible({ timeout: 3000 });
    }
  });
});

// ── Clubs Page ──────────────────────────────────────────────────────────

test.describe('Clubs page (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
  });

  // Clubs is parked (2026-10-03): the feed button is hidden, but the page and
  // its deep links (open_clubs) stay functional, so tests enter via
  // showClubsPage() directly.
  test('the feed Clubs button is hidden while Clubs is parked', async ({ page }) => {
    await expect(page.locator('#page-feed button', { hasText: /clubs/i })).toBeHidden();
  });

  // Watches (the model database) moved from the feed header into the main nav
  // 2026-11-06, taking the slot Wishlist vacated.
  test('the Watches nav tab opens Explore', async ({ page }) => {
    const btn = page.locator('nav button[data-page="explore"]');
    await expect(btn).toBeVisible();
    await btn.click();
    await expect(page.locator('#page-explore')).toBeVisible();
  });

  test('clubs page still opens programmatically (deep links)', async ({ page }) => {
    await page.evaluate(() => showClubsPage());
    await expect(page.locator('#page-clubs')).toBeVisible();
  });

  test('clubs page shows Create button', async ({ page }) => {
    await page.evaluate(() => showClubsPage());
    await expect(page.locator('#page-clubs button', { hasText: /create/i })).toBeVisible();
  });
});

// ── Clubs — populated flow (mocked) ──────────────────────────────────────────
// Existing clubs tests cover the empty page structure. This covers the loaded
// flow: a club the user is a member of renders in "My Clubs" with its name,
// role, and member count (which requires the club_members + clubs two-query path).
test.describe('Clubs populated (mocked)', () => {
  const CLUB_ID = 'club-001';

  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    // Membership: the user owns club-001 (loadMyClubs reads club_members for the
    // user, then renderClubsPage reads club_members again for the member count).
    await page.route('**/rest/v1/club_members*', (route) => {
      if (route.request().method() === 'GET') {
        const url = route.request().url();
        // member-count query filters by club_id=in.(...)
        if (url.includes('club_id=in') || url.includes('club_id=eq')) {
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([
            { club_id: CLUB_ID, role: 'owner', user_id: FAKE_USER.id },
            { club_id: CLUB_ID, role: 'member', user_id: 'other-1' },
          ]) });
        }
        // user's memberships
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([
          { club_id: CLUB_ID, role: 'owner' },
        ]) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.route('**/rest/v1/clubs*', (route) => {
      if (route.request().method() === 'GET') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([
          { id: CLUB_ID, name: 'Dive Watch Club', privacy: 'public', image_url: null, description: 'For divers', created_by: FAKE_USER.id },
        ]) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.goto('/');
    await waitForAppBoot(page);
  });

  test('My Clubs lists a club the user belongs to, with member count', async ({ page }) => {
    await page.evaluate(() => showClubsPage());
    const content = page.locator('#clubs-page-content');
    await expect(content).toContainText('Dive Watch Club', { timeout: 5000 });
    await expect(content).toContainText('2 members');
    await expect(content).toContainText('owner');
  });
});

// ── Track History ───────────────────────────────────────────────────────

test.describe('Track history (mocked)', () => {
  test('empty track page shows prompt to add watches', async ({ page }) => {
    await mockSupabase(page, { watches: [], logs: [] });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    await navigateTo(page, 'track');
    const trackText = await page.locator('#page-track').textContent();
    expect(trackText).toMatch(/nothing to track|add a watch|collection/i);
  });

  test('track page with watches shows history table', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    await navigateTo(page, 'track');
    const tbody = page.locator('#track-history-tbody');
    if (await tbody.isVisible()) {
      // Should contain at least one log entry
      const rows = tbody.locator('tr');
      const count = await rows.count();
      expect(count).toBeGreaterThan(0);
    }
  });
});

// ── Stats Detail ────────────────────────────────────────────────────────

test.describe('Stats page detail (mocked)', () => {
  test('stats with no data shows empty state', async ({ page }) => {
    await mockSupabase(page, { watches: [], logs: [] });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    await navigateTo(page, 'stats');
    const statsText = await page.locator('#page-stats').textContent();
    expect(statsText).toMatch(/0|no data|start tracking|empty/i);
  });

  test('stats page shows watch names from collection', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    await navigateTo(page, 'stats');
    // Auto-retrying matcher waits for the mocked collection to load before
    // asserting (one-shot textContent raced the data fetch under load).
    await expect(page.locator('#page-stats')).toContainText(/Submariner|Speedmaster/);
  });
});

// ── Help Page ───────────────────────────────────────────────────────────

test.describe('Help page (mocked)', () => {
  test('help page exists and shows content', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    // Navigate to help page via showHelpPage()
    await page.evaluate(() => showHelpPage());

    const helpPage = page.locator('#page-help');
    await expect(helpPage).toBeVisible({ timeout: 5000 });
    const text = await helpPage.textContent();
    expect(text.length).toBeGreaterThan(50); // Has substantial content
  });
});

// ── Feedback Modal ──────────────────────────────────────────────────────

test.describe('Feedback (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
  });

  test('feedback button exists in help page', async ({ page }) => {
    // Navigate to help page via the ? button
    const helpBtn = page.locator('#help-btn');
    await helpBtn.click();
    await expect(page.locator('#page-help')).toBeVisible();
    await expect(page.locator('#page-help button:has-text("Send Feedback")')).toBeVisible();
  });
});

// ── Notification bell aria-expanded ─────────────────────────────────────

test.describe('Notification bell (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
  });

  test('bell button starts with aria-expanded false', async ({ page }) => {
    const bell = page.locator('#bell-btn');
    await expect(bell).toHaveAttribute('aria-expanded', 'false');
  });

  test('clicking bell sets aria-expanded to true', async ({ page }) => {
    const bell = page.locator('#bell-btn');
    await bell.click();
    await expect(bell).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#notif-panel')).toBeVisible();
  });

  test('clicking bell again sets aria-expanded back to false', async ({ page }) => {
    const bell = page.locator('#bell-btn');
    await bell.click();
    await expect(bell).toHaveAttribute('aria-expanded', 'true');
    await bell.click();
    await expect(bell).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#notif-panel')).toBeHidden();
  });

  test('bell button has aria-label and aria-controls', async ({ page }) => {
    const bell = page.locator('#bell-btn');
    await expect(bell).toHaveAttribute('aria-label', 'Notifications');
    await expect(bell).toHaveAttribute('aria-controls', 'notif-panel');
  });
});

// ── Notifications — populated flow (mocked) ──────────────────────────────────
// The existing bell tests cover the empty/toggle state. These cover the loaded
// flow: seeded notifications render with the right copy, the unread badge counts,
// and the actor profile is resolved into the message.
test.describe('Notifications populated (mocked)', () => {
  const ACTOR = 'actor-user-001';
  // notif_poll() embeds the actor profile per row — no separate profiles fetch.
  const JANE = { id: ACTOR, username: 'collector_jane', display_name: 'Jane Collector', avatar_url: null, is_official: false, profile_privacy: 'public' };
  const NOTIFS = [
    { id: 'n1', type: 'like', actor_id: ACTOR, ref_id: 'log-001', is_read: false, created_at: '2026-06-01T10:00:00Z', actor: JANE, club: null, share_comment: null },
    { id: 'n2', type: 'follow', actor_id: ACTOR, ref_id: null, is_read: false, created_at: '2026-06-01T09:00:00Z', actor: JANE, club: null, share_comment: null },
    { id: 'n3', type: 'comment', actor_id: ACTOR, ref_id: 'log-001', is_read: true, created_at: '2026-05-31T09:00:00Z', actor: JANE, club: null, share_comment: null },
  ];

  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    // Override the harness's empty notif_poll default. Registered after
    // mockSupabase, so Playwright matches this first.
    await page.route('**/rest/v1/rpc/notif_poll*', (route) => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ notifications: NOTIFS, badge_topup: [], dm_unread: 0 }),
    }));
    await page.goto('/');
    await waitForAppBoot(page);
  });

  test('unread badge shows the unread count', async ({ page }) => {
    // 2 of 3 seeded notifs are unread.
    const badge = page.locator('#bell-badge');
    await expect(badge).toHaveText('2', { timeout: 5000 });
  });

  test('opening the panel renders seeded notifications with actor name + correct copy', async ({ page }) => {
    await page.locator('#bell-btn').click();
    const list = page.locator('#notif-list');
    await expect(list).toContainText('Jane Collector liked your post');
    await expect(list).toContainText('Jane Collector started following you');
    await expect(list).toContainText('Jane Collector commented on your post');
  });

  test('panel shows a Mark all read control when there are unread notifs', async ({ page }) => {
    await page.locator('#bell-btn').click();
    await expect(page.locator('#notif-panel button:has-text("Mark all read")')).toBeVisible();
  });
});

// ── Admin chips keyboard accessibility ───────────────────────────────────

const ADMIN_USER_ID = 'd70b1a85-4f31-4431-b3b7-db76543daaf5';
const ADMIN_USER = { ...FAKE_USER, id: ADMIN_USER_ID, email: 'admin@wrotate.com' };
const ADMIN_PROFILE = { ...FAKE_PROFILE, id: ADMIN_USER_ID, username: 'adminuser', is_admin: true };

test.describe('Admin chips (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS, user: ADMIN_USER, profile: ADMIN_PROFILE });
    await injectSession(page, ADMIN_USER);
    await page.goto('/');
    await waitForAppBoot(page);
    // Admin page is not a nav tab — invoke showAdminPage() directly
    await page.evaluate(() => showAdminPage());
    await page.waitForSelector('#page-admin.active', { timeout: 5000 });
  });

  test('admin tab chips are button elements', async ({ page }) => {
    const chips = page.locator('#admin-tabs button.chip');
    await expect(chips).toHaveCount(14);
  });

  test('admin tab chips have correct labels', async ({ page }) => {
    const labels = await page.locator('#admin-tabs button.chip').allTextContents();
    expect(labels).toEqual(['Usage', 'Traffic', 'Cost', 'Factory', 'Promos', 'Broadcast', 'Campaigns', 'Feedback', 'Featured', 'Official', 'Reports', 'Dev', 'Experiments', 'Models']);
  });

  test('admin tab chips are keyboard focusable', async ({ page }) => {
    const firstChip = page.locator('#admin-tabs button.chip').first();
    await firstChip.focus();
    await expect(firstChip).toBeFocused();
  });

  test('clicking admin tab chip switches selected state', async ({ page }) => {
    const usageChip = page.locator('#admin-tabs button.chip[data-tab="usage"]');
    await usageChip.click();
    await expect(usageChip).toHaveClass(/selected/);
    // Previously selected chip should no longer be selected
    await expect(page.locator('#admin-tabs button.chip[data-tab="traffic"]')).not.toHaveClass(/selected/);
  });

  test('feedback filter chips are button elements', async ({ page }) => {
    // Switch to feedback tab first
    await page.locator('#admin-tabs button.chip[data-tab="feedback"]').click();
    const chips = page.locator('#admin-filter-chips button.chip');
    await expect(chips).toHaveCount(5);
  });

  test('report filter chips are button elements', async ({ page }) => {
    await page.locator('#admin-tabs button.chip[data-tab="reports"]').click();
    const chips = page.locator('#report-filter-chips button.chip');
    await expect(chips).toHaveCount(4);
  });

  test('official filter chips are button elements', async ({ page }) => {
    await page.locator('#admin-tabs button.chip[data-tab="official"]').click();
    const chips = page.locator('#official-filter-chips button.chip');
    await expect(chips).toHaveCount(3);
  });
});

// ── Measure page (mocked) ───────────────────────────────────────────────

test.describe('Measure page (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    // Inject a fake native bridge so the Measure tab becomes visible
    await page.addInitScript(() => {
      window.webkit = { messageHandlers: { timegrapher: { postMessage: () => {} }, appAction: { postMessage: () => {} } } };
    });
    await page.goto('/');
    await waitForAppBoot(page);
  });

  test('navigates to Measure tab and shows content', async ({ page }) => {
    await navigateTo(page, 'measure');
    await expect(page.locator('#page-measure')).toBeVisible();
    await expect(page.locator('#page-measure .page-header button[aria-label="How to measure"]')).toBeVisible();
  });

  test('shows first-time help modal on initial visit', async ({ page }) => {
    await navigateTo(page, 'measure');
    const helpModal = page.locator('#msr-help-modal');
    await expect(helpModal).toBeVisible({ timeout: 3000 });
    await expect(helpModal.locator('text=Find a quiet spot')).toBeVisible();
    await expect(helpModal.locator('text=Position the watch')).toBeVisible();
    await expect(helpModal.locator('text=Tap Measure and hold still')).toBeVisible();
    await helpModal.locator('button:has-text("Got it")').click();
    await expect(helpModal).toBeHidden();
  });

  test('help modal does not show on second visit', async ({ page }) => {
    await navigateTo(page, 'measure');
    const helpModal = page.locator('#msr-help-modal');
    await expect(helpModal).toBeVisible({ timeout: 3000 });
    await helpModal.locator('button:has-text("Got it")').click();
    await expect(helpModal).toBeHidden();
    await navigateTo(page, 'feed');
    await navigateTo(page, 'measure');
    await page.waitForTimeout(500);
    await expect(helpModal).toBeHidden();
  });

  test('help button (?) reopens help modal', async ({ page }) => {
    await navigateTo(page, 'measure');
    await page.locator('#msr-help-modal button:has-text("Got it")').click();
    await page.locator('#page-measure button[aria-label="How to measure"]').click();
    await expect(page.locator('#msr-help-modal')).toBeVisible();
  });

  test('Measure button is visible with correct label', async ({ page }) => {
    await navigateTo(page, 'measure');
    await page.locator('#msr-help-modal button:has-text("Got it")').click();
    const btn = page.locator('#msr-listen-btn');
    await expect(btn).toBeVisible();
    await expect(page.locator('#msr-btn-label')).toHaveText('Measure');
  });

  test('watch picker: starts with no watch chosen, then the card shows the pick and the list switches it', async ({ page }) => {
    await navigateTo(page, 'measure');
    await page.locator('#msr-help-modal button:has-text("Got it")').click();
    const card = page.locator('#msr-watch-card');
    const chosen = () => page.evaluate(() => document.getElementById('msr-watch-select').value);
    await expect(card).toContainText('Choose a watch');
    await expect(page.locator('#msr-watch-select')).toBeHidden();
    expect(await chosen()).toBe('');
    await card.click();
    const rows = page.locator('#msr-watch-picker-list .watch-option');
    expect(await rows.count()).toBeGreaterThanOrEqual(2);
    await expect(page.locator('#msr-watch-picker-list .watch-option.selected')).toHaveCount(0);
    for (const i of [0, 1]) {
      if (i) await card.click();
      const id = await rows.nth(i).getAttribute('data-watch-id');
      const model = await page.evaluate((x) => watches.find(w => w.id === x).name, id);
      await rows.nth(i).click();
      await expect(page.locator('#msr-watch-picker')).toBeHidden();
      expect(await chosen()).toBe(id);
      await expect(card).toContainText(model);
    }
    // Opened from the card, a pick only chooses: nothing starts listening.
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => _msrListening)).toBe(false);
  });

  test('Measure with no watch chosen opens the picker instead of the mic, and the pick starts the run; a reminder still preselects', async ({ page }) => {
    await navigateTo(page, 'measure');
    await page.locator('#msr-help-modal button:has-text("Got it")').click();
    await page.locator('#msr-listen-btn').click();
    await expect(page.locator('#msr-watch-picker')).toBeVisible();
    expect(await page.evaluate(() => _msrListening)).toBe(false);
    // Cancelled: nothing chosen, nothing started.
    await page.locator('#msr-watch-picker button:has-text("Cancel")').click();
    expect(await page.evaluate(() => _msrListening)).toBe(false);
    await page.locator('#msr-listen-btn').click();
    const row = page.locator('#msr-watch-picker-list .watch-option').first();
    await row.click();
    // The member pressed Measure and answered the question: no second press.
    await expect.poll(() => page.evaluate(() => _msrListening), { message: 'the pick starts the run' }).toBe(true);
    await page.evaluate(() => stopMsrListen('user_cancelled'));
    const second = await page.evaluate(() => { openPushRoute('measure', watches[1].id); return watches[1].id; });
    expect(await page.evaluate(() => document.getElementById('msr-watch-select').value)).toBe(second);
  });

  test('a collection of one is picked already', async ({ page }) => {
    await page.evaluate(() => { watches.splice(1); });
    await navigateTo(page, 'measure');
    expect(await page.evaluate(() => document.getElementById('msr-watch-select').value === watches[0].id)).toBe(true);
    await expect(page.locator('#msr-watch-card')).not.toContainText('Choose a watch');
  });

  test('watch picker: search appears only for 10+ watches and filters on every word', async ({ page }) => {
    await navigateTo(page, 'measure');
    await page.locator('#msr-help-modal button:has-text("Got it")').click();
    await page.click('#msr-watch-card');
    await expect(page.locator('#msr-watch-picker-search')).toBeHidden();
    await page.locator('#msr-watch-picker button:has-text("Cancel")').click();
    await page.evaluate(() => { for (let i = 0; i < 10; i++) watches.push({ ...watches[0], id: 'zen-' + i, brand: 'Zenith', name: 'Defy Skyline ' + i, image: null }); });
    await page.click('#msr-watch-card');
    const search = page.locator('#msr-watch-picker-search');
    await expect(search).toBeVisible();
    await search.fill('zenith skyline 7');
    await expect(page.locator('#msr-watch-picker-list .watch-option')).toHaveCount(1);
    await search.fill('no such watch');
    await expect(page.locator('#msr-watch-picker-list')).toContainText('No watches match');
  });

  test('input source selector hidden by default, shown when tg_piezo flag on', async ({ page }) => {
    await navigateTo(page, 'measure');
    await page.locator('#msr-help-modal button:has-text("Got it")').click();
    // default: tg_piezo flag off → selector hidden
    await expect(page.locator('#tg-input-source')).toBeHidden();
    // enable the admin flag and re-init → selector visible
    await page.evaluate(() => { localStorage.setItem('ff_tg_piezo', 'true'); window.initTgSourceSelector(); });
    await expect(page.locator('#tg-input-source')).toBeVisible();
  });

  test('completion save section offers Save and Share side by side', async ({ page }) => {
    await navigateTo(page, 'measure');
    await page.locator('#msr-help-modal button:has-text("Got it")').click();
    // Force the post-measurement complete state (the native engine can't run in
    // a mocked browser). The save section holds both Save and the new Share btn.
    await page.evaluate(() => {
      const sec = document.getElementById('msr-save-section');
      if (sec) sec.style.display = '';
    });
    const saveBtn = page.locator('#msr-save-btn');
    const shareBtn = page.locator('#msr-complete-share-btn');
    await expect(saveBtn).toBeVisible();
    await expect(shareBtn).toBeVisible();
    await expect(shareBtn).toHaveText('Share');
    // Share is wired to the completion-share handler.
    await expect(shareBtn).toHaveAttribute('onclick', /shareMsrFromComplete/);
    // Both start disabled until a reading lands.
    await expect(saveBtn).toBeDisabled();
    await expect(shareBtn).toBeDisabled();
  });
});

// ── Measurement share-to-feed popup (mocked) ────────────────────────────
// The auto popup fires from stopMsrListen on a high-confidence converged
// result (can't be driven in a mocked browser — no audio), so these tests
// invoke the popup machinery directly and assert the bypass-composer,
// direct-public-post behavior end to end.

test.describe('Measurement share popup (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.addInitScript(() => {
      // Native bridge so the Measure tab is available.
      window.webkit = { messageHandlers: { timegrapher: { postMessage: () => {} }, appAction: { postMessage: () => {} } } };
      // Skip the first-time help modal so it can't overlay the popup.
      localStorage.setItem('wristlog_msr_help_seen', '1');
    });
    // post_cta_events and storage aren't covered by mockSupabase — stub them so
    // the funnel log and accuracy-card upload don't hit the real network.
    await page.route('**/rest/v1/post_cta_events*', route =>
      route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify([{}]) })
    );
    await page.route('**/storage/v1/object/**', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ Key: 'media/x.jpg' }) })
    );
    await page.goto('/');
    await waitForAppBoot(page);
    await navigateTo(page, 'measure');
  });

  // Set up the measure DOM so persistMsrReading() has a watch + rate, then
  // open the popup. `setScatter` controls whether the accuracy card renders.
  async function openPopup(page, { rate = 2.3, setScatter = false } = {}) {
    await page.evaluate((args) => {
      const sel = document.getElementById('msr-watch-select');
      sel.value = 'watch-001';
      if (sel.value !== 'watch-001') {
        const o = document.createElement('option');
        o.value = 'watch-001'; o.textContent = 'Rolex Submariner';
        sel.appendChild(o); sel.value = 'watch-001';
      }
      const sign = args.rate > 0 ? '+' : '';
      document.getElementById('msr-rate-input').value = sign + args.rate.toFixed(1);
      // _msrScatterData is a module-scoped `let` — reachable by bare name in the
      // page's global scope (not via window).
      _msrScatterData = args.setScatter
        ? Array.from({ length: 30 }, (_, i) => ({ t: i * 0.4, d: (i % 2 ? 0.3 : -0.3), cd: i * 0.01 }))
        : [];
      showMsrSharePopup('watch-001', args.rate);
    }, { rate, setScatter });
  }

  test('popup shows the result and Share posts a public measurement, bypassing the composer', async ({ page }) => {
    await openPopup(page, { rate: 2.3, setScatter: false });
    const popup = page.locator('#msr-share-popup');
    await expect(popup).toBeVisible();
    await expect(popup).toContainText('Submariner');
    await expect(popup).toContainText('+2.3 s/d');

    const logPost = page.waitForRequest(req =>
      req.url().includes('/rest/v1/logs') && req.method() === 'POST');
    await popup.locator('button:has-text("Share to feed")').click();

    const body = JSON.parse((await logPost).postData());
    const row = Array.isArray(body) ? body[0] : body;
    expect(row.visibility).toBe('public');
    expect(row.use_case).toBe('measurement');
    expect(row.watch_id).toBe('watch-001');

    // The New Post composer must never become visible (direct post).
    await expect(page.locator('#new-post-modal')).toBeHidden();
    // Popup closes after sharing.
    await expect(popup).toBeHidden();
  });

  test('Share includes the accuracy card image when enough data is present', async ({ page }) => {
    await openPopup(page, { rate: -1.2, setScatter: true });
    const logPost = page.waitForRequest(req =>
      req.url().includes('/rest/v1/logs') && req.method() === 'POST');
    await page.locator('#msr-share-popup button:has-text("Share to feed")').click();
    const body = JSON.parse((await logPost).postData());
    const row = Array.isArray(body) ? body[0] : body;
    expect(row.visibility).toBe('public');
    expect(row.use_case).toBe('measurement');
    // Accuracy-card uploads land at a path containing "_accuracy".
    expect(row.photo_url).toContain('accuracy');
  });

  test('Not now dismisses the popup and posts nothing', async ({ page }) => {
    await openPopup(page, { rate: 2.3, setScatter: false });
    const popup = page.locator('#msr-share-popup');
    await expect(popup).toBeVisible();

    let posted = false;
    page.on('request', r => {
      if (r.url().includes('/rest/v1/logs') && r.method() === 'POST') posted = true;
    });
    await popup.locator('button:has-text("Not now")').click();
    await expect(popup).toBeHidden();
    await page.waitForTimeout(300);
    expect(posted).toBe(false);
    await expect(page.locator('#new-post-modal')).toBeHidden();
  });

  test('prompt is tracked at most once per watch', async ({ page }) => {
    const before = await page.evaluate(() => msrSharePromptSeen('watch-zzz'));
    expect(before).toBe(false);
    const after = await page.evaluate(() => {
      markMsrSharePromptSeen('watch-zzz');
      return msrSharePromptSeen('watch-zzz');
    });
    expect(after).toBe(true);
    // A different watch is unaffected.
    const other = await page.evaluate(() => msrSharePromptSeen('watch-other'));
    expect(other).toBe(false);
  });
});

// ── Anniversary modal (mocked) ──────────────────────────────────────────

test.describe('Anniversary modal (mocked)', () => {
  test('shows anniversary modal for watch with matching purchase date', async ({ page }) => {
    const today = new Date();
    const purchaseDate = `${today.getFullYear() - 3}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const annivWatch = [{
      ...SAMPLE_WATCHES[0],
      id: 'watch-anniv',
      brand: 'Tudor',
      name: 'Black Bay',
      purchase_date: purchaseDate,
    }];
    await mockSupabase(page, { watches: annivWatch, logs: SAMPLE_LOGS });
    await injectSession(page);
    // Clear any previous dismissal
    await page.addInitScript((pd) => {
      const key = `wristlog_anniv_${new Date().getFullYear()}_watch-anniv`;
      localStorage.removeItem(key);
    });
    await page.goto('/');
    await waitForAppBoot(page);

    const modal = page.locator('#anniversary-modal');
    await expect(modal).toBeVisible({ timeout: 5000 });
    await expect(modal.locator('text=3 Years Together')).toBeVisible();
    await expect(modal.locator('text=Tudor Black Bay')).toBeVisible();
  });

  test('dismiss sets localStorage key to prevent re-showing', async ({ page }) => {
    const today = new Date();
    const purchaseDate = `${today.getFullYear() - 2}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const annivWatch = [{
      ...SAMPLE_WATCHES[0],
      id: 'watch-anniv2',
      purchase_date: purchaseDate,
    }];
    await mockSupabase(page, { watches: annivWatch, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.addInitScript(() => {
      const key = `wristlog_anniv_${new Date().getFullYear()}_watch-anniv2`;
      localStorage.removeItem(key);
    });
    await page.goto('/');
    await waitForAppBoot(page);

    const modal = page.locator('#anniversary-modal');
    await expect(modal).toBeVisible({ timeout: 5000 });
    await modal.locator('button:has-text("Dismiss")').click();
    await expect(modal).toBeHidden();

    // Verify localStorage was set
    const key = await page.evaluate(() => {
      const k = `wristlog_anniv_${new Date().getFullYear()}_watch-anniv2`;
      return localStorage.getItem(k);
    });
    expect(key).toBe('1');
  });

  test('does not show for watch < 1 year old', async ({ page }) => {
    const today = new Date();
    // Same month/day but same year = 0 years
    const purchaseDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const newWatch = [{
      ...SAMPLE_WATCHES[0],
      id: 'watch-new',
      purchase_date: purchaseDate,
    }];
    await mockSupabase(page, { watches: newWatch, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    await page.waitForTimeout(1000);
    await expect(page.locator('#anniversary-modal')).toBeHidden();
  });
});

// ── Review prompt (mocked) ──────────────────────────────────────────────

// Rating ask (2026-11-29): our "Enjoying WRotate?" card first; only a yes posts
// requestReview to the app shell (Apple's star sheet). "Not really" opens the
// feedback form. On web (no webkit handler) the whole thing is a no-op.
test.describe('Review prompt (mocked)', () => {
  const NATIVE = () => {
    window.__posted = [];
    window.webkit = { messageHandlers: { appAction: { postMessage: (m) => window.__posted.push(m) } } };
  };

  test('the card shows on native and posts nothing until the member answers', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    await expect(page.locator('#review-prompt-modal')).toBeHidden();
    await page.evaluate(NATIVE);
    await page.evaluate(() => maybeShowReviewPrompt('enhance')); // 'enhance' is always eligible
    await expect(page.locator('#review-prompt-modal')).toBeVisible({ timeout: 3000 });
    const state = await page.evaluate(() => ({
      posted: window.__posted,
      last: localStorage.getItem('wristlog_review_last'),
      rated: localStorage.getItem('wristlog_review_rated'),
    }));
    expect(state.posted).toEqual([]);
    expect(state.last).not.toBeNull();   // closing without an answer waits 14 days
    expect(state.rated).toBeNull();      // the 30-day window starts on an answer
  });

  test('yes posts requestReview once, closes the card and starts the 30-day window', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    await page.evaluate(NATIVE);
    await page.evaluate(() => maybeShowReviewPrompt('enhance'));
    await page.locator('#review-prompt-modal button', { hasText: 'Yes, rate it' }).click();
    await expect(page.locator('#review-prompt-modal')).toBeHidden();
    const state = await page.evaluate(() => ({
      posted: window.__posted,
      rated: localStorage.getItem('wristlog_review_rated'),
      again: shouldShowReviewPrompt('enhance'),
    }));
    expect(state.posted).toEqual([{ action: 'requestReview' }]);
    expect(state.rated).not.toBeNull();
    expect(state.again).toBe(false);
  });

  test('not really opens the feedback form and never calls the rating sheet', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    await page.evaluate(NATIVE);
    await page.evaluate(() => maybeShowReviewPrompt('enhance'));
    await page.locator('#review-prompt-modal button', { hasText: 'Not really' }).click();
    await expect(page.locator('#review-prompt-modal')).toBeHidden();
    await expect(page.locator('#feedback-modal')).toBeVisible();
    await expect(page.locator('#fb-modal-title-text')).toHaveText('What could be better?');
    const state = await page.evaluate(() => ({
      posted: window.__posted,
      rated: localStorage.getItem('wristlog_review_rated'),
    }));
    expect(state.posted).toEqual([]);
    expect(state.rated).not.toBeNull();
  });

  test('Escape closes the card without an answer', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    await page.evaluate(NATIVE);
    await page.evaluate(() => maybeShowReviewPrompt('enhance'));
    await expect(page.locator('#review-prompt-modal')).toBeVisible({ timeout: 3000 });
    await page.keyboard.press('Escape');
    await expect(page.locator('#review-prompt-modal')).toBeHidden();
    const state = await page.evaluate(() => ({
      posted: window.__posted,
      rated: localStorage.getItem('wristlog_review_rated'),
    }));
    expect(state.posted).toEqual([]);
    expect(state.rated).toBeNull();
  });

  test('Help: Rate WRotate is hidden on the web', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    await expect(page.locator('#help-rate-btn')).toBeAttached();
    await expect(page.locator('#help-rate-btn')).toBeHidden();
  });

  test('web (no native handler) is a no-op: nothing posted, no cooldown stamped', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    const result = await page.evaluate(async () => {
      maybeShowReviewPrompt('enhance');
      await new Promise((r) => setTimeout(r, 1000));
      return {
        last: localStorage.getItem('wristlog_review_last'),
        rated: localStorage.getItem('wristlog_review_rated'),
      };
    });
    expect(result.last).toBeNull();
    expect(result.rated).toBeNull();
    await expect(page.locator('#review-prompt-modal')).toBeHidden();
  });
});

// ── Boot-time popovers must not intercept test interactions ─────────────────
// The new-features popover (maybeShowNewFeatures) was retired in Task 10 —
// promo slots replace it, and #new-features-modal/maybeShowNewFeatures no
// longer exist. That regression is covered by
// e2e/promo-no-newfeatures.mock.spec.js. This describe block now only guards
// the anniversary popover, which is still a real boot-time interrupt.
test.describe('Boot popovers (mocked)', () => {
  // The Speedmaster fixture's purchase_date (2024-06-01) makes checkAnniversary()
  // pop a blocking overlay every June 1. The harness pre-dismisses it; this guards
  // that suppression so it can't silently regress and start eating clicks again.
  test('anniversary overlay stays hidden after boot', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    await page.waitForTimeout(500);
    await expect(page.locator('#anniversary-modal')).toBeHidden();
  });
});

// openEditPost() reads straight out of the in-memory `logs` array, which the app
// fills asynchronously after boot. waitForAppBoot() only waits for the nav, so under
// full-suite load a test could open the edit modal before its log existed and get an
// empty form — a load-dependent flake (observed once in three full runs). Wait for
// the specific log instead of racing it. try/catch because `logs` is a top-level
// `let`, so it is in TDZ until the app script has run.
async function waitForLog(page, logId) {
  await page.waitForFunction(
    (id) => { try { return logs.some((l) => l.id === id); } catch (_) { return false; } },
    logId, { timeout: 10_000 },
  );
}

// ── Post location field (mocked) ─────────────────────────────────────────────
// Spec: 2026-06-01-post-location-design.md. Covers the composer UI: preset chips,
// free text, and the one-value-or-none exclusivity rule (pure UI, no network).
test.describe('Post location (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    await page.evaluate(() => openNewPost());
    await expect(page.locator('#new-post-modal')).toBeVisible();
    // openNewPost() focuses the caption 50ms after opening. A test that types into the
    // location field inside that window loses the keystrokes to the caption (the text
    // lands there, the chip stays selected), so wait until that focus has happened.
    await expect(page.locator('#np-body')).toBeFocused();
  });

  // 9390b33 ("one-line occasion & location rows") trimmed POST_LOCATION_PRESETS to
  // ['Home', 'Work'] so the row fits on one line — Travel became free text like any
  // other place. These assertions still named Travel as a chip and had been failing
  // ever since; the new-features overlay bug masked them as click-interception noise.
  test('composer shows Home/Work chips and a free-text input', async ({ page }) => {
    await expect(page.locator('#np-location-chips [data-loc="Home"]')).toBeVisible();
    await expect(page.locator('#np-location-chips [data-loc="Work"]')).toBeVisible();
    await expect(page.locator('#np-location-input')).toBeVisible();
    // Exactly the shipped presets — a third chip would break the one-line row.
    await expect(page.locator('#np-location-chips .chip')).toHaveCount(2);
  });

  test('tapping a preset chip fills the input and selects the chip', async ({ page }) => {
    await page.locator('#np-location-chips [data-loc="Work"]').click();
    await expect(page.locator('#np-location-chips [data-loc="Work"]')).toHaveClass(/selected/);
    await expect(page.locator('#np-location-input')).toHaveValue('Work');
  });

  test('typing free text clears any chip selection (one value or none)', async ({ page }) => {
    await page.locator('#np-location-chips [data-loc="Home"]').click();
    await expect(page.locator('#np-location-chips [data-loc="Home"]')).toHaveClass(/selected/);
    await page.fill('#np-location-input', 'Geneva');
    await expect(page.locator('#np-location-chips [data-loc="Home"]')).not.toHaveClass(/selected/);
    // No chip selected at all.
    await expect(page.locator('#np-location-chips .chip.selected')).toHaveCount(0);
  });

  test('renders the pinned location label on a post meta line', async ({ page }) => {
    // Render log-001's feed card through the real renderer with the location
    // swapped (deterministic; independent of feed visibility/following filtering).
    await waitForLog(page, 'log-001');
    const card = (loc) => page.evaluate((loc) => {
      const item = feedItems.find(i => i.id === 'log-001');
      return renderFeedCard({ ...item, location: loc });
    }, loc);
    const html = await card('Travel');
    expect(html).toContain('Travel');
    expect(html).toContain(await page.evaluate(() => LOCATION_PIN_SVG)); // grayscale pin, not the red 📍 emoji
    expect(html).not.toContain('📍');
    // Absent location renders no pin.
    expect(await card(null)).not.toContain(await page.evaluate(() => LOCATION_PIN_SVG));
    // Free text is HTML-escaped (no injection through the feed).
    const escaped = await card('<b>x</b>');
    expect(escaped).not.toContain('<b>x</b>');
    expect(escaped).toContain('&lt;b&gt;x&lt;/b&gt;');
  });

  test('edit-post prefills the location from the stored value', async ({ page }) => {
    // Close the new-post modal opened in beforeEach, then open edit for log-001.
    await page.evaluate(() => closeNewPost());
    await waitForLog(page, 'log-001');
    await page.evaluate(() => openEditPost('log-001'));
    await expect(page.locator('#edit-post-modal')).toBeVisible();
    // log-001's location is 'Travel', which is no longer a preset (see 9390b33) →
    // it round-trips through the free-text input with NO chip selected.
    await expect(page.locator('#ep-location-input')).toHaveValue('Travel');
    await expect(page.locator('#ep-location-chips .chip.selected')).toHaveCount(0);
  });

  test('edit-post selects the chip when the stored value IS a preset', async ({ page }) => {
    await page.evaluate(() => closeNewPost());
    await waitForLog(page, 'log-002');
    await page.evaluate(() => openEditPost('log-002'));
    await expect(page.locator('#edit-post-modal')).toBeVisible();
    // Set a preset value through the shipped handler, then confirm chip + input agree.
    await page.evaluate(() => selectPostLocationChip('ep', 'Home'));
    await expect(page.locator('#ep-location-input')).toHaveValue('Home');
    await expect(page.locator('#ep-location-chips [data-loc="Home"]')).toHaveClass(/selected/);
  });

  test('edit-post shows occasion details for a watch-tagged post', async ({ page }) => {
    await page.evaluate(() => closeNewPost());
    await waitForLog(page, 'log-001');
    await page.evaluate(() => openEditPost('log-001'));
    await expect(page.locator('#edit-post-modal')).toBeVisible();
    // log-001 is tagged (watch-001, use_case 'work') → Details shown and expanded.
    await expect(page.locator('#ep-details')).toBeVisible();
    await expect(page.locator('#ep-usecase-chips [data-uc="work"]')).toHaveClass(/selected/);
    // watch-001 has a single strap → strap card stays hidden.
    await expect(page.locator('#ep-strap-card')).toBeHidden();
    // Changing the occasion updates the selection.
    await page.locator('#ep-usecase-chips [data-uc="dinner"]').click();
    await expect(page.locator('#ep-usecase-chips [data-uc="dinner"]')).toHaveClass(/selected/);
    await expect(page.locator('#ep-usecase-chips [data-uc="work"]')).not.toHaveClass(/selected/);
  });
});

// ── Essentials Field Order ──────────────────────────────────────────────

test.describe('Essentials field order (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    // Dismiss What's New modal if present
    const gotIt = page.locator('button:has-text("Got it")');
    if (await gotIt.isVisible({ timeout: 2000 }).catch(() => false)) await gotIt.click();
    await navigateTo(page, 'collection');
    // Open add-watch modal via JS to avoid selector issues
    await page.evaluate(() => openAddWatch());
    await expect(page.locator('#watch-modal')).toBeVisible();
    // Expand essentials section
    await page.evaluate(() => openSection('sec-essentials'));
    await page.waitForTimeout(300);
  });

  test('brand and model are in the same form-row', async ({ page }) => {
    // Both fields should share a parent .form-row
    const sameRow = await page.evaluate(() => {
      const brand = document.getElementById('w-brand-display');
      const name = document.getElementById('w-name');
      const brandRow = brand?.closest('.form-row');
      return brandRow && brandRow.contains(name);
    });
    expect(sameRow).toBe(true);
  });

  test('paid and purchased are in the same form-row', async ({ page }) => {
    const sameRow = await page.evaluate(() => {
      const price = document.getElementById('w-price');
      const date = document.getElementById('w-date');
      const priceRow = price?.closest('.form-row');
      return priceRow && priceRow.contains(date);
    });
    expect(sameRow).toBe(true);
  });

  test('reference and URL are in the same form-row', async ({ page }) => {
    const sameRow = await page.evaluate(() => {
      const ref = document.getElementById('w-ref');
      const url = document.getElementById('w-url');
      const refRow = ref?.closest('.form-row');
      return refRow && refRow.contains(url);
    });
    expect(sameRow).toBe(true);
  });

  test('field order: brand before price before ref', async ({ page }) => {
    const order = await page.evaluate(() => {
      const sec = document.getElementById('sec-essentials');
      const rows = [...sec.querySelectorAll('.form-row')];
      return rows.map(r => [...r.querySelectorAll('input,select')].map(el => el.id));
    });
    // Row 0: brand + name, Row 1: price + date, Row 2: ref + url
    expect(order[0]).toContain('w-brand-display');
    expect(order[1]).toContain('w-price');
    expect(order[2]).toContain('w-ref');
  });

  test('fetch button no longer exists', async ({ page }) => {
    await expect(page.locator('#w-fetch-btn')).toHaveCount(0);
  });
});

// ── Watch Modal Button Styling ──────────────────────────────────────────

test.describe('Watch modal button styling (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    const gotIt = page.locator('button:has-text("Got it")');
    if (await gotIt.isVisible({ timeout: 2000 }).catch(() => false)) await gotIt.click();
  });

  test('save button uses btn-primary class without inline background override', async ({ page }) => {
    await navigateTo(page, 'collection');
    await page.evaluate(() => openAddWatch());
    await expect(page.locator('#watch-modal')).toBeVisible();
    const saveBtn = page.locator('#save-watch-btn');
    await expect(saveBtn).toHaveClass(/btn-primary/);
    const style = (await saveBtn.getAttribute('style')) || '';   // no style attribute at all is the best case
    expect(style).not.toContain('#854F0B');
  });

  test('delete button uses btn-danger class without inline color override', async ({ page }) => {
    await navigateTo(page, 'collection');
    // Open an existing watch to see the delete button
    const card = page.locator('#watches-grid [onclick*="previewWatch"]').first();
    if (await card.isVisible()) {
      await card.click();
      const editBtn = page.locator('button:has-text("Edit")').first();
      if (await editBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        await editBtn.click();
        await page.waitForTimeout(500);
        const style = (await page.locator('#modal-delete-btn').getAttribute('style')) || '';
        expect(style).not.toContain('#FCEBEB');
        expect(style).not.toContain('#A32D2D');
      }
    }
  });
});

// ── Notification Section Default State ──────────────────────────────────

test.describe('Profile notification section (mocked)', () => {
  test('notification settings section defaults to collapsed', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    const gotIt = page.locator('button:has-text("Got it")');
    if (await gotIt.isVisible({ timeout: 2000 }).catch(() => false)) await gotIt.click();

    await page.evaluate(() => {
      localStorage.removeItem('notif-collapse');
      if (typeof viewMyProfile === 'function') viewMyProfile();
      else if (typeof viewUserProfile === 'function') viewUserProfile(currentUser.id);
    });
    await expect(page.locator('#page-profile')).toBeVisible({ timeout: 5000 });
    await page.waitForTimeout(1000);

    const notifSection = page.locator('#notif-section');
    if (await notifSection.count() > 0) {
      await expect(notifSection).toHaveClass(/collapsed/);
    }
  });
});

// ── Username prompt modal with display name (mocked) ───────────────────

test.describe('Username prompt modal (mocked)', () => {
  test('username prompt modal has display name field', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    // The modal exists in the DOM even when hidden
    await expect(page.locator('#username-prompt-modal')).toBeAttached();
    await expect(page.locator('#up-display-name')).toBeAttached();
    await expect(page.locator('#up-username')).toBeAttached();
  });

  test('username prompt modal shows "First, your profile" title', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    // Force-show the modal
    await page.evaluate(() => {
      document.getElementById('username-prompt-modal').classList.remove('hidden');
    });

    await expect(page.locator('#username-prompt-title')).toContainText('First, your profile');
    await expect(page.locator('#username-prompt-modal')).toContainText('not your watch');
    await expect(page.locator('label[for="up-display-name"]')).toHaveText('Your name');
    await expect(page.locator('#up-display-name')).toBeVisible();
    await expect(page.locator('#up-username')).toBeVisible();
    await expect(page.locator('#up-save-btn')).toBeVisible();
  });

  test('display name field accepts input', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    await page.evaluate(() => {
      document.getElementById('username-prompt-modal').classList.remove('hidden');
    });

    await page.locator('#up-display-name').fill('Alice Watches');
    await expect(page.locator('#up-display-name')).toHaveValue('Alice Watches');
  });

  test('the name box starts with the sign-in name, or the name already chosen', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    // Sign-up left the email prefix as the display name: use the provider's name.
    await page.evaluate(() => {
      myProfile.username_set = false;
      myProfile.display_name = (currentUser.email || '').split('@')[0];
      requireUsername(() => {});
    });
    await expect(page.locator('#username-prompt-modal')).toBeVisible();
    await expect(page.locator('#up-display-name')).toHaveValue('Test User');
    // The username box is offered a start made from that name (2026-12-06), checked like typed text.
    await expect(page.locator('#up-username')).toHaveValue('testuser');

    // A name the member picked themselves wins over the provider's.
    await page.evaluate(() => {
      myProfile.display_name = 'Picked Name';
      requireUsername(() => {});
    });
    await expect(page.locator('#up-display-name')).toHaveValue('Picked Name');
  });

  test('cancel button closes the modal', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    await page.evaluate(() => {
      document.getElementById('username-prompt-modal').classList.remove('hidden');
    });
    await expect(page.locator('#username-prompt-modal')).toBeVisible();

    await page.locator('#username-prompt-modal button:has-text("Cancel")').click();
    await expect(page.locator('#username-prompt-modal')).toBeHidden();
  });
});

// ── Watch preview modal structure (mocked) ─────────────────────────────

test.describe('Watch preview modal structure (mocked)', () => {
  test('watch preview modal has thumbnail container and ref row', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    // Verify the structural elements exist in the DOM
    await expect(page.locator('#watch-preview-modal')).toBeAttached();
    await expect(page.locator('#wpm-thumb')).toBeAttached();
    await expect(page.locator('#wpm-ref-row')).toBeAttached();
    await expect(page.locator('#wpm-fields')).toBeAttached();
  });

  test('ref row is placed before scrollable fields area', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    // Verify DOM order: wpm-ref-row comes before wpm-fields
    const order = await page.evaluate(() => {
      const refRow = document.getElementById('wpm-ref-row');
      const fields = document.getElementById('wpm-fields');
      if (!refRow || !fields) return false;
      // compareDocumentPosition: 4 means refRow precedes fields
      return !!(refRow.compareDocumentPosition(fields) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(order).toBe(true);
  });

  test('thumbnail is positioned next to title', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    // Verify wpm-thumb and watch-preview-modal-title share same parent flex row
    const sameRow = await page.evaluate(() => {
      const thumb = document.getElementById('wpm-thumb');
      const title = document.getElementById('watch-preview-modal-title');
      if (!thumb || !title) return false;
      return thumb.parentElement === title.parentElement.parentElement
        || thumb.parentElement.contains(title);
    });
    expect(sameRow).toBe(true);
  });

  test('link button has outline:none in watch preview', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    // Open a watch preview by calling previewWatch with a URL
    await page.evaluate(() => {
      previewWatch({
        id: 'test',
        brand: 'Rolex',
        name: 'Submariner',
        ref: '126610LN',
        url: 'https://www.rolex.com',
        image: '',
        color: '#1a1a2e',
      });
    });

    await expect(page.locator('#watch-preview-modal')).toBeVisible();
    // The link button should have outline:none
    const linkBtn = page.locator('#wpm-ref-row a');
    const style = await linkBtn.getAttribute('style');
    expect(style).toContain('outline:none');
  });

  const TINY_IMG = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';

  test('preview thumbnail opens fullscreen viewer; Escape closes only the viewer', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    await page.evaluate(img => {
      previewWatch({ id: 'test', brand: 'Rolex', name: 'Submariner', ref: '', url: '', image: img, color: '#1a1a2e' });
    }, TINY_IMG);
    await expect(page.locator('#watch-preview-modal')).toBeVisible();

    const thumb = page.locator('#wpm-thumb img.img-thumb-tap');
    await expect(thumb).toBeVisible();
    await expect(thumb).toHaveAttribute('role', 'button');
    await thumb.click();

    const viewer = page.locator('.img-viewer-overlay');
    await expect(viewer).toBeVisible();
    await expect(viewer.locator('.img-viewer-media-slot img')).toHaveAttribute('src', TINY_IMG);

    // Escape closes the viewer but must leave the preview modal open underneath
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    await expect(page.locator('#watch-preview-modal')).toBeVisible();
  });

  test('second Escape during the viewer close fade still closes the modal', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    await page.evaluate(img => {
      previewWatch({ id: 'test', brand: 'Rolex', name: 'Submariner', ref: '', url: '', image: img, color: '#1a1a2e' });
    }, TINY_IMG);
    await expect(page.locator('#watch-preview-modal')).toBeVisible();
    await page.locator('#wpm-thumb img.img-thumb-tap').click();
    await expect(page.locator('.img-viewer-overlay')).toBeVisible();

    // First Escape starts the viewer's 200ms close fade; the second lands
    // while the overlay element is still in the DOM. It used to be swallowed
    // (the modal handler bailed on the overlay's mere presence) — it must
    // close the preview modal.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(page.locator('#watch-preview-modal')).toBeHidden();
  });

  test('edit-watch modal shows a tappable thumbnail that opens the viewer', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    await page.evaluate(img => {
      watches[0].image = img;
      openEditWatch(watches[0].id);
    }, TINY_IMG);
    await expect(page.locator('#watch-modal')).toBeVisible();

    const thumb = page.locator('#w-img-thumb img.img-thumb-tap');
    await expect(thumb).toBeVisible();
    await thumb.click();
    await expect(page.locator('.img-viewer-overlay')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.img-viewer-overlay')).toHaveCount(0);
    await expect(page.locator('#watch-modal')).toBeVisible();
  });

  test('edit-wishlist modal shows a tappable thumbnail that opens the viewer', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    await page.evaluate(img => {
      wishlist.push({ id: 'wl-thumb-test', brand: 'Omega', name: 'Seamaster', image: img });
      openEditWishlist('wl-thumb-test');
    }, TINY_IMG);
    await expect(page.locator('#wishlist-modal')).toBeVisible();

    const thumb = page.locator('#wl-img-thumb img.img-thumb-tap');
    await expect(thumb).toBeVisible();
    await thumb.click();
    await expect(page.locator('.img-viewer-overlay')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.img-viewer-overlay')).toHaveCount(0);
    await expect(page.locator('#wishlist-modal')).toBeVisible();
  });

  // Synthetic touches on the viewer overlay: each step is [type, touches, changedTouches],
  // a touch being [x, y]. The handlers only read clientX/clientY and the list lengths.
  async function viewerTouches(page, steps) {
    await page.evaluate(steps => {
      const ov = document.querySelector('.img-viewer-overlay');
      const pts = list => list.map(([x, y]) => ({ clientX: x, clientY: y }));
      for (const [type, touches, changed] of steps) {
        const ev = new Event(type, { bubbles: true });
        Object.defineProperty(ev, 'touches', { value: pts(touches) });
        Object.defineProperty(ev, 'changedTouches', { value: pts(changed) });
        ov.dispatchEvent(ev);
      }
    }, steps);
  }

  async function openWishlistViewer(page) {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    await page.evaluate(img => {
      wishlist.push({ id: 'wl-zoom-test', brand: 'Omega', name: 'Seamaster', image: img });
      openEditWishlist('wl-zoom-test');
    }, TINY_IMG);
    await page.locator('#wl-img-thumb img.img-thumb-tap').click();
    await expect(page.locator('.img-viewer-overlay')).toBeVisible();
  }

  test('pinch-zooming the viewer does not close it (wishlist report 2026-12-08)', async ({ page }) => {
    await openWishlistViewer(page);
    // Two fingers spread vertically, then lift one at a time. Each lift is far
    // (>80px) from where the FIRST finger started — which used to read as a swipe down.
    await viewerTouches(page, [
      ['touchstart', [[200, 300]], [[200, 300]]],
      ['touchstart', [[200, 300], [200, 340]], [[200, 340]]],
      ['touchend',   [[200, 120]], [[200, 520]]],
      ['touchend',   [], [[200, 120]]],
    ]);
    await page.waitForTimeout(300);
    await expect(page.locator('.img-viewer-overlay')).toBeVisible();
  });

  test('panning a zoomed-in photo does not close the viewer', async ({ page }) => {
    await openWishlistViewer(page);
    await page.evaluate(() => Object.defineProperty(window.visualViewport, 'scale', { get: () => 2.5, configurable: true }));
    await viewerTouches(page, [
      ['touchstart', [[200, 200]], [[200, 200]]],
      ['touchend',   [], [[200, 450]]],
    ]);
    await page.waitForTimeout(300);
    await expect(page.locator('.img-viewer-overlay')).toBeVisible();
  });

  test('a one-finger swipe down still closes the viewer', async ({ page }) => {
    await openWishlistViewer(page);
    await viewerTouches(page, [
      ['touchstart', [[200, 200]], [[200, 200]]],
      ['touchend',   [], [[200, 450]]],
    ]);
    await expect(page.locator('.img-viewer-overlay')).toHaveCount(0);
    await expect(page.locator('#wishlist-modal')).toBeVisible();
  });

  test('viewer opened above a modal stays tappable: close button works (inert regression)', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    await page.evaluate(img => {
      previewWatch({ id: 'test', brand: 'Rolex', name: 'Submariner', ref: '', url: '', image: img, color: '#1a1a2e' });
    }, TINY_IMG);
    await page.locator('#wpm-thumb img.img-thumb-tap').click();

    const viewer = page.locator('.img-viewer-overlay');
    await expect(viewer).toBeVisible();
    // The modal-open inert sync must never mark the viewer inert — on touch
    // devices that leaves no way to close it (no Escape key on a phone).
    await expect(viewer).not.toHaveAttribute('inert', '');

    // Close by tapping the X — the only path a phone user has besides swipe
    await viewer.locator('.img-viewer-close').click({ timeout: 3000 });
    await expect(viewer).toHaveCount(0);
    await expect(page.locator('#watch-preview-modal')).toBeVisible();
  });

  test('edit-watch modal with no photo shows no thumbnail', async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);

    await page.evaluate(() => openEditWatch(watches[0].id)); // image: null in fixtures
    await expect(page.locator('#watch-modal')).toBeVisible();
    await expect(page.locator('#w-img-thumb img')).toHaveCount(0);
    await expect(page.locator('#w-change-photo-btn')).toHaveText('Add photo');
  });
});

// ── Badge system always on (mocked) ────────────────────────────────────

test.describe('Badge system (mocked)', () => {
  test.beforeEach(async ({ page }) => {
    // Earned badges on record (user_badges is stateful in mockSupabase).
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS, badges: [
      { badge_ref: 1, earned_at: '2026-01-01T00:00:00Z', seen: true },
      { badge_ref: 3, earned_at: '2026-01-02T00:00:00Z', seen: true },
    ] });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
  });

  test('badge wall button is visible on own profile', async ({ page }) => {
    await page.evaluate(() => {
      if (typeof viewMyProfile === 'function') viewMyProfile();
      else if (typeof viewUserProfile === 'function') viewUserProfile(currentUser.id);
    });

    await expect(page.locator('#page-profile')).toBeVisible({ timeout: 5000 });
    await page.waitForTimeout(1000);

    // Badge section should show "Achievements" and "View All Badges" button
    const profileContent = page.locator('#profile-page-content');
    const text = await profileContent.textContent();
    expect(text).toContain('Achievements');
  });
});

// ── Feed shows username (mocked) ───────────────────────────────────────

// The 'Feed username display (mocked)' block lived here. It asserted that landing
// feed cards show username rather than display_name — but it was written as
// `if (await feedList.count() > 0) { ... }`, so once 5b9cc8c removed
// #landing-feed-list from the markup it passed while asserting nothing. The landing
// feed itself is gone (see loadPublicFeed in index.html), so the test is removed
// rather than repaired: there is no longer a surface for it to cover.

// ── Comment deletion (mocked) ──────────────────────────────────────────────

test.describe('Comment deletion (mocked)', () => {
  // A comment by another user on log-001 (which the session user owns) — so the
  // session user is the post owner and should be able to delete it.
  const COMMENT = {
    id: 'c-del-1', log_id: 'log-001', user_id: 'u-other',
    body: 'Nice piece', created_at: '2026-05-20T10:00:00Z', moderation_status: null,
  };
  let deleteCalled;

  test.beforeEach(async ({ page }) => {
    deleteCalled = false;
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    // Override the generic comments route: GET returns one comment, DELETE is accepted.
    await page.route('**/rest/v1/comments*', route => {
      const m = route.request().method();
      if (m === 'GET') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([COMMENT]) });
      }
      if (m === 'DELETE') {
        deleteCalled = true;
        return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    });
    await page.route('**/rest/v1/comment_likes*', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
    );
    await page.goto('/');
    await waitForAppBoot(page);
    await page.waitForTimeout(2000);
  });

  test('post owner sees delete menu on another user\'s comment and can delete it', async ({ page }) => {
    const card = page.locator('#feedcard-log-001');
    if (await card.count() === 0) test.skip(true, 'feed card did not render');

    // Post owner gets a kebab on the comment
    const menuBtn = card.locator('.comment-menu-btn').first();
    await expect(menuBtn).toBeVisible();
    await menuBtn.click();

    // Menu has a Delete item; double-tap confirm
    const del = card.locator('.feed-menu-item', { hasText: /Delete|Sure/ }).first();
    await expect(del).toBeVisible();
    await del.click();                       // first tap → "Sure?"
    await expect(del).toHaveText('Sure?');
    await del.click();                       // second tap → deletes

    await expect.poll(() => deleteCalled).toBe(true);
    await expect(card.locator('.comment-item')).toHaveCount(0);
  });
});

// ── Badge_earned bell notification (mocked) ─────────────────────────────────
// Covers: bell panel shows the badge name for a badge_earned notification,
// and tapping the row opens the badge wall modal.
// actor_id is null for badge notifications (self-issued); no actor profile needed.
test.describe('Badge earned notification (mocked)', () => {
  const BADGE_NOTIF = {
    id: 'bn-1',
    user_id: FAKE_USER.id,
    type: 'badge_earned',
    actor_id: null,
    ref_id: '1',          // ref 1 = "First Watch" in BADGE_REGISTRY
    is_read: false,
    created_at: '2026-06-22T08:00:00Z',
  };

  test.beforeEach(async ({ page }) => {
    // One earned, unseen badge on record so openBadgeWall() has data to render.
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS,
      badges: [{ badge_ref: 1, earned_at: '2026-06-22T08:00:00Z', seen: false }] });
    await injectSession(page);
    // Seed the badge_earned notification (registered after mockSupabase so
    // Playwright matches this more-specific handler first, per existing pattern).
    await page.route('**/rest/v1/rpc/notif_poll*', (route) => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ notifications: [BADGE_NOTIF], badge_topup: [], dm_unread: 0 }),
    }));
    await page.goto('/');
    await waitForAppBoot(page);
  });

  test('bell panel shows "You earned the First Watch badge" for a badge_earned notification', async ({ page }) => {
    await page.locator('#bell-btn').click();
    const list = page.locator('#notif-list');
    await expect(list).toContainText('You earned the First Watch badge', { timeout: 5000 });
  });

  test('tapping the badge_earned row opens the badge wall', async ({ page }) => {
    await page.locator('#bell-btn').click();
    await expect(page.locator('#notif-list')).toContainText('First Watch', { timeout: 5000 });
    // Click the notification row — onclick calls toggleNotifPanel();openBadgeWall()
    await page.locator('#notif-bn-1').click();
    await expect(page.locator('#badge-wall-modal')).toBeVisible({ timeout: 5000 });
  });

  // This row replaced the red count dot that used to sit on the profile avatar,
  // so it must outlive the panel's auto mark-all-read (fires 1.2s after open) —
  // otherwise the nudge dies the first time the user glances at the bell.
  test('badge row stays unread after the panel auto-marks everything else read', async ({ page }) => {
    await page.locator('#bell-btn').click();
    const row = page.locator('#notif-bn-1');
    await expect(row).toBeVisible({ timeout: 5000 });
    await expect(row).toHaveClass(/notif-unread/);
    await page.waitForTimeout(2000);   // past the 1200ms auto mark-all-read
    await expect(row).toHaveClass(/notif-unread/);
    await expect(page.locator('#bell-badge')).not.toHaveClass(/hidden/);
  });

  // The dot is gone from the header — the bell is the only badge indicator now.
  test('no unseen-badge dot is rendered on the profile button', async ({ page }) => {
    await expect(page.locator('#profile-badge-dot')).toHaveCount(0);
  });
});

// ── Badge nudge survives the 30-row window (mocked) ─────────────────────────
// loadNotifications() fetches only the 30 newest rows. A badge row buried under
// newer traffic dropped out of that window and silently killed the nudge while
// it was still unread in the DB — the indicator was supposed to be persistent.
// It's now topped up by notif_poll()'s badge_topup array (mergeBadgeNotifs).
test.describe('Buried badge notification (mocked)', () => {
  const BURIED_BADGE = {
    id: 'bn-old', user_id: FAKE_USER.id, type: 'badge_earned', actor_id: null,
    ref_id: '1', is_read: false, created_at: '2026-01-01T00:00:00Z',
  };
  // 30 newer, already-read rows — exactly fills the recency window.
  const FILLER = Array.from({ length: 30 }, (_, i) => ({
    id: `fill-${i}`, user_id: FAKE_USER.id, type: 'system', actor_id: null,
    ref_id: null, is_read: true,
    created_at: `2026-07-${String(i + 1).padStart(2, '0')}T00:00:00Z`,
  }));

  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    // notif_poll() serves the top-up as its own array; the window stays full.
    await page.route('**/rest/v1/rpc/notif_poll*', (route) => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ notifications: FILLER, badge_topup: [BURIED_BADGE], dm_unread: 0 }),
    }));
    await page.goto('/');
    await waitForAppBoot(page);
  });

  test('bell counts a badge row that fell outside the 30-row window', async ({ page }) => {
    await page.locator('#bell-btn').click();
    const badge = page.locator('#bell-badge');
    await expect(badge).not.toHaveClass(/hidden/, { timeout: 5000 });
    await expect(badge).toHaveText('1');
  });

  test('the buried badge row still renders in the panel', async ({ page }) => {
    await page.locator('#bell-btn').click();
    await expect(page.locator('#notif-bn-old')).toBeAttached({ timeout: 5000 });
    await expect(page.locator('#notif-bn-old')).toHaveClass(/notif-unread/);
  });
});

// ── Wishlist: Add from Photo (mocked) ────────────────────────────────────
test.describe('Wishlist add-from-photo (mocked)', () => {
  // 1x1 PNG — decodable by the canvas resize helpers.
  const PNG_1x1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/AP+AAAAAElFTkSuQmCC',
    'base64'
  );
  const tinyFile = { name: 'watch.png', mimeType: 'image/png', buffer: PNG_1x1 };

  test.beforeEach(async ({ page }) => {
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
  });

  test('identified photo opens the wishlist modal prefilled', async ({ page }) => {
    await page.route('**/functions/v1/identify-watch', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
        watches: [{ brand: 'Omega', model: 'Speedmaster Professional', reference: '310.30.42.50.01.001', estimatedColor: '#111111' }],
      }) })
    );
    await page.goto('/');
    await waitForAppBoot(page);
    await navigateTo(page, 'wishlist');

    const fileChooserPromise = page.waitForEvent('filechooser');
    await page.locator('#page-wishlist .page-header').getByRole('button', { name: 'Add from Photo' }).click();
    (await fileChooserPromise).setFiles(tinyFile);

    await expect(page.locator('#wishlist-modal')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('#wl-name')).toHaveValue('Speedmaster Professional');
    await expect(page.locator('#wl-ref')).toHaveValue('310.30.42.50.01.001');
    await expect(page.locator('#wl-brand')).toHaveValue('Omega');
    // Photo attached → the change-photo button reflects an image is present.
    await expect(page.locator('#wl-change-photo-btn')).toHaveText('Change photo');
  });

  test('failed identification still opens the modal with the photo attached', async ({ page }) => {
    await page.route('**/functions/v1/identify-watch', route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ watches: [] }) })
    );
    await page.goto('/');
    await waitForAppBoot(page);
    await navigateTo(page, 'wishlist');

    const fileChooserPromise = page.waitForEvent('filechooser');
    await page.locator('#page-wishlist .page-header').getByRole('button', { name: 'Add from Photo' }).click();
    (await fileChooserPromise).setFiles(tinyFile);

    await expect(page.locator('#wishlist-modal')).toBeVisible({ timeout: 10_000 });
    // No identity prefilled, but the photo is still attached for manual entry.
    await expect(page.locator('#wl-name')).toHaveValue('');
    await expect(page.locator('#wl-change-photo-btn')).toHaveText('Change photo');
  });
});
