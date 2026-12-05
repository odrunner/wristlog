// ── A short card's menu is reachable (mocked) ────────────────────────────────
// A feed card clips what hangs outside it. A wear with no photo (what the
// one-tap Collection log makes) is shorter than its own pencil menu, so
// "Edit post" sat below the card's edge where it could be neither seen nor
// tapped (reported 2026-12-05). The menu is now laid over the page.
import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, navigateTo, FAKE_USER, SAMPLE_WATCHES } from './helpers.js';

test.use({ viewport: { width: 393, height: 852 } });

test('every item of a photo-less wear\'s menu can be tapped', async ({ page }) => {
  const today = new Date().toLocaleDateString('en-CA');
  const logs = [{
    id: 'quick-1', user_id: FAKE_USER.id, watch_id: 'watch-001', date: today,
    use_case: 'unspecified', notes: null, photo_url: null, visibility: 'followers',
    club_id: null, created_at: new Date().toISOString(),
  }];
  await mockSupabase(page, { logs, watches: SAMPLE_WATCHES });
  await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
  await navigateTo(page, 'feed');

  const card = page.locator('#feedcard-quick-1');
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.locator('.feed-edit-btn').click();

  const items = page.locator('#feed-menu-quick-1 .feed-menu-item');
  await expect(items.filter({ hasText: 'Edit post' })).toBeVisible();
  // Visible to Playwright is not enough: a clipped item still counts as
  // visible. Each item must be the element actually under its own centre.
  const hit = await items.evaluateAll(els => els.map(el => {
    const r = el.getBoundingClientRect();
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return el.textContent.trim() + ':' + (at === el || el.contains(at));
  }));
  expect(hit.length).toBeGreaterThan(1);
  for (const h of hit) expect(h).toMatch(/:true$/);

  await items.filter({ hasText: 'Edit post' }).click();
  await expect(page.locator('#edit-post-modal')).toBeVisible();
});
