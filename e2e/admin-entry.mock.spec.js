import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot } from './helpers.js';

// How the owner reaches Admin since the gear left the top bar (2026-12-13): hold the
// WRotate logo, or the gear beside the Help title. Nobody else has either, and the
// top bar no longer carries the gear or the measurement timer for anyone.

const ADMIN_ID = 'd70b1a85-4f31-4431-b3b7-db76543daaf5';
async function boot(page, admin) {
  await page.setViewportSize({ width: 402, height: 786 });
  await mockSupabase(page);
  if (admin) await injectSession(page, { id: ADMIN_ID, email: 'admin@wrotate.com', aud: 'authenticated' });
  else await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
}
const holdLogo = async (page, ms) => {
  const box = await page.locator('header .logo').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
};

test.describe('Admin entry (mocked)', () => {
  test('the top bar has no admin gear and no measurement timer', async ({ page }) => {
    await boot(page, true);
    await expect(page.locator('#admin-nav-btn')).toHaveCount(0);
    await expect(page.locator('#msr-badge')).toHaveCount(0);
    await expect(page.locator('header #help-admin-btn')).toHaveCount(0);
    const right = await page.evaluate(() => document.getElementById('profile-btn').getBoundingClientRect().right);
    expect(right).toBeLessThanOrEqual(402);
  });

  test('admin: holding the logo opens Admin, a tap still goes to the Feed', async ({ page }) => {
    await boot(page, true);
    await holdLogo(page, 800);
    await expect(page.locator('#page-admin')).toHaveClass(/active/);
    await page.click('header .logo');
    await expect(page.locator('#page-feed')).toHaveClass(/active/);
    await holdLogo(page, 150);
    await expect(page.locator('#page-feed')).toHaveClass(/active/);
  });

  test('admin: the gear beside the Help title opens Admin', async ({ page }) => {
    await boot(page, true);
    await page.click('#help-btn');
    await expect(page.locator('#page-help #help-admin-btn')).toBeVisible();
    await page.click('#help-admin-btn');
    await expect(page.locator('#page-admin')).toHaveClass(/active/);
  });

  test('a member: no gear on Help, and holding the logo only goes to the Feed', async ({ page }) => {
    await boot(page, false);
    await page.click('#help-btn');
    await expect(page.locator('#help-admin-btn')).toBeHidden();
    await holdLogo(page, 800);
    await expect(page.locator('#page-admin')).not.toHaveClass(/active/);
    await expect(page.locator('#page-feed')).toHaveClass(/active/);
  });
});
