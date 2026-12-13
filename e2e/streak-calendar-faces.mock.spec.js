import { test, expect } from '@playwright/test';
import {
  mockSupabase, injectSession, waitForAppBoot, SAMPLE_WATCHES,
} from './helpers.js';

// Streak calendar, faces layout (experiment streak_cal_faces, 2026-12-13): each
// day shows the watch worn as a round photo (initials without one), a day with
// several shows two overlapping, and tapping a day lists its watches underneath.

const day = (back) => {
  const d = new Date(); d.setDate(d.getDate() - back);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const PX = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const [w1, w2] = SAMPLE_WATCHES;
const WATCHES = [{ ...w1, image: PX }, { ...w2, image: null }];
const log = (id, back, watch) => ({ id, user_id: w1.user_id, watch_id: watch.id, date: day(back), use_case: 'work', notes: '', strap_id: null, photo_url: null, visibility: 'private', created_at: new Date().toISOString() });
// today: one watch with a photo · yesterday: two watches
const LOGS = [log('l1', 0, w1), log('l2', 1, w1), log('l3', 1, w2)];

async function open(page, arm) {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockSupabase(page, { watches: WATCHES, logs: LOGS });
  await page.route('**/rest/v1/rpc/get_experiments*', r => r.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify(arm ? [{ key: 'streak_cal_faces', variant: arm }] : []),
  }));
  await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
  await page.evaluate(() => openStreakCalendar());
  await expect(page.locator('#streak-calendar-modal')).toBeVisible();
}

test.describe('streak calendar: watch faces', () => {
  test('control: the calendar is unchanged', async ({ page }) => {
    await open(page, 'control');
    await expect(page.locator('.streak-cal-cell.logged').first()).toBeVisible();
    await expect(page.locator('.scf-cell')).toHaveCount(0);
  });

  test('treatment: a face per day, two for a two-watch day, tap lists the watches', async ({ page }) => {
    await open(page, 'treatment');
    await expect(page.locator('.streak-cal-cell')).toHaveCount(0);
    await expect(page.locator('.scf-hint')).toBeVisible();

    // In the first days of a month yesterday is on the previous page; today always shows.
    const todayCell = page.locator('button.scf-cell.today');
    await expect(todayCell.locator('.scf-face img')).toHaveCount(1);
    await todayCell.click();
    const detail = page.locator('#streak-cal-detail');
    await expect(detail).toContainText('Submariner Date');
    await expect(page.locator('.scf-hint')).toHaveCount(0);
    await todayCell.click();
    await expect(detail).toHaveCount(0);

    if (new Date().getDate() === 1) await page.locator('[aria-label="Previous month"]').click();
    const pair = page.locator('button.scf-cell:has(.scf-pair)');
    await expect(pair).toHaveCount(1);
    await expect(pair.locator('.scf-face')).toHaveCount(2);
    await pair.click();
    await expect(page.locator('#streak-cal-detail .row-lg')).toHaveCount(2);
    await expect(page.locator('#streak-cal-detail')).toContainText('2 watches');
  });
});
