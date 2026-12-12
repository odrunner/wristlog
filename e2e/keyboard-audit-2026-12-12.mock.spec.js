import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, navigateTo, FAKE_USER, SAMPLE_WATCHES } from './helpers.js';

// Audit 2026-12-12 N9, N10, N11: three places a keyboard could not get out of.

async function boot(page) {
  await mockSupabase(page);
  await injectSession(page); await page.goto('/'); await waitForAppBoot(page);
}

test('the badge wall and a badge detail close on Escape, one at a time', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => { openBadgeWall(); openBadgeDetail(BADGE_REGISTRY[0].ref); });
  const wall = page.locator('#badge-wall-modal'), detail = page.locator('#badge-detail-modal');
  await expect(wall).toHaveAttribute('role', 'dialog');
  await expect(detail).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();
  await expect(wall).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(wall).toBeHidden();
});

test('the photo viewer is a dialog, takes focus, and gives it back', async ({ page }) => {
  await boot(page);
  const px = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  await page.evaluate((u) => {
    const b = document.createElement('button'); b.id = 'opener-x'; b.textContent = 'open';
    b.onclick = () => openImageViewer([u, u], 0);
    document.body.appendChild(b); b.focus(); b.click();
  }, px);
  const viewer = page.locator('.img-viewer-overlay');
  await expect(viewer).toHaveAttribute('role', 'dialog');
  await expect(viewer.locator('.img-viewer-close')).toBeFocused();
  await expect(viewer.locator('.img-viewer-dot').first()).toHaveAttribute('aria-hidden', 'true');
  await page.keyboard.press('Escape');
  await expect(viewer).toBeHidden();
  await expect(page.locator('#opener-x')).toBeFocused();
});

test('a feed card menu closes on Escape and focus returns to its button', async ({ page }) => {
  const logs = [{
    id: 'kb-1', user_id: FAKE_USER.id, watch_id: 'watch-001', date: new Date().toLocaleDateString('en-CA'),
    use_case: 'unspecified', notes: null, photo_url: null, visibility: 'followers',
    club_id: null, created_at: new Date().toISOString(),
  }];
  await mockSupabase(page, { logs, watches: SAMPLE_WATCHES });
  await injectSession(page); await page.goto('/'); await waitForAppBoot(page);
  await navigateTo(page, 'feed');
  const btn = page.locator('#feedcard-kb-1 .feed-edit-btn');
  await expect(btn).toBeVisible({ timeout: 15_000 });
  await expect(btn).toHaveAttribute('aria-label', 'Post options');
  await expect(btn).toHaveAttribute('aria-haspopup', 'menu');
  await btn.focus();
  await page.keyboard.press('Enter');
  const menu = page.locator('#feed-menu-kb-1');
  await expect(menu).toBeVisible();
  await expect(btn).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(btn).toHaveAttribute('aria-expanded', 'false');
  await expect(btn).toBeFocused();
});

test('closing a dialog that sits on top of another leaves the one underneath open; Back still closes the top one', async ({ page }) => {
  await mockSupabase(page, { watches: SAMPLE_WATCHES });
  await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
  const r = await page.evaluate(async () => {
    const w = ms => new Promise(r => setTimeout(r, ms));
    const sheet = document.getElementById('af2-sheet'), fm = document.getElementById('fact-modal');
    sheet.classList.remove('hidden'); await w(200);
    fm.classList.remove('hidden'); await w(200);
    closeFactModal(); await w(500);                     // closed by its own button
    const afterOwnClose = !sheet.classList.contains('hidden');
    fm.classList.remove('hidden'); await w(200);
    history.back(); await w(500);                       // the phone's Back button
    const backClosedTop = fm.classList.contains('hidden') && !sheet.classList.contains('hidden');
    history.back(); await w(500);
    return { afterOwnClose, backClosedTop, backClosedSheet: sheet.classList.contains('hidden') };
  });
  expect(r).toEqual({ afterOwnClose: true, backClosedTop: true, backClosedSheet: true });
});
