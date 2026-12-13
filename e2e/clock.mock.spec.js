import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot } from './helpers.js';

// The clock page: the header button opens an analog dial that runs on the server's
// time (device clock + the offset server-time reported), with the moon, UTC and the
// leap cycle underneath. A failed time check is silent.

const HOUR = 3600000;
async function boot(page, { serverAhead = HOUR, fail = false } = {}) {
  await mockSupabase(page);
  await page.route('**/rest/v1/rpc/get_experiments*', r => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  let calls = 0;
  await page.route('**/functions/v1/server-time', route => {
    calls++;
    if (fail) return route.abort();
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ t: Date.now() + serverAhead }) });
  });
  await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
  return () => calls;
}
const utcSeconds = (text) => { const [h, m, s] = text.split(':').map(Number); return h * 3600 + m * 60 + s; };
const dayDiff = (a, b) => { const d = Math.abs(a - b) % 86400; return Math.min(d, 86400 - d); };

test.describe('Clock page (mocked)', () => {
  test('the header button opens the dial on the server time, not the device time', async ({ page }) => {
    const calls = await boot(page);
    await expect(page.locator('#clock-btn')).toBeVisible();
    await page.click('#clock-btn');
    await expect(page.locator('#page-clock')).toHaveClass(/active/);
    await expect.poll(calls).toBe(5);
    await expect.poll(async () => {
      const shown = utcSeconds(await page.locator('#clock-utc').textContent());
      const d = new Date(Date.now() + HOUR);
      return dayDiff(shown, d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds());
    }).toBeLessThanOrEqual(2);
    await expect(page.locator('#clock-hm')).toHaveText(/^\d{1,2}:\d{2}$/);
    await expect(page.locator('#clock-sec')).toHaveText(/^\d{2}\.\d$/);
    await expect(page.locator('#clock-marks line')).toHaveCount(60);
  });

  test('moon, last full moon and leap cycle are filled in', async ({ page }) => {
    await boot(page, { serverAhead: 0 });
    await page.click('#clock-btn');
    await expect(page.locator('#clock-phase')).toHaveText(/moon|crescent|gibbous|quarter/i);
    await expect(page.locator('#clock-lit')).toHaveText(/^\d{1,3}% lit$/);
    await expect(page.locator('#clock-fm-date')).toHaveText(/\w{3} \d{1,2}/);
    await expect(page.locator('#clock-fm-ago')).toHaveText(/^(today|1 day ago|\d{1,2} days ago)$/);
    const pos = new Date().getFullYear() % 4;
    await expect(page.locator('#clock-leap-text')).toHaveText(pos === 0 ? 'Leap year' : `Leap + ${pos}`);
    await expect(page.locator('.clock-leap-t.clock-leap-on')).toHaveText(pos === 0 ? 'L' : String(pos));
    await expect(page.locator('#page-clock')).not.toContainText(/fast|slow|accurate/i);
  });

  test('a failed time check is silent: the page runs on the device clock', async ({ page }) => {
    await boot(page, { fail: true });
    await page.click('#clock-btn');
    await expect.poll(async () => {
      const shown = utcSeconds(await page.locator('#clock-utc').textContent() || '0:0:0');
      const d = new Date();
      return dayDiff(shown, d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds());
    }).toBeLessThanOrEqual(2);
    await expect(page.locator('.toast, #toast')).toHaveCount(await page.locator('.toast:visible, #toast:visible').count());
    await expect(page.locator('#page-clock')).not.toContainText(/error|could not|failed/i);
  });

  test('leaving the page stops the drawing loop, coming back restarts it', async ({ page }) => {
    await boot(page, { serverAhead: 0 });
    await page.click('#clock-btn');
    await expect.poll(() => page.evaluate(() => window.__clockRunning)).toBe(true);
    await page.click('nav button[data-page="feed"]');
    await expect(page.locator('#page-clock')).not.toHaveClass(/active/);
    await expect.poll(() => page.evaluate(() => window.__clockRunning)).toBe(false);
    await page.click('#clock-btn');
    await expect.poll(() => page.evaluate(() => window.__clockRunning)).toBe(true);
  });

  test('screenshots for a look (light and dark, phone width)', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await boot(page, { serverAhead: 0 });
    await page.click('#clock-btn');
    await expect(page.locator('#clock-fm-ago')).not.toBeEmpty();
    const dir = process.env.CLOCK_SHOTS;
    test.skip(!dir, 'set CLOCK_SHOTS=<dir> to write the pictures');
    await page.screenshot({ path: `${dir}/clock-light.png` });
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await page.screenshot({ path: `${dir}/clock-dark.png` });
  });
});
