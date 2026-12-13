import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot } from './helpers.js';

// Measure: the troubleshoot tips show after the second failed run in a row, never the first,
// and a weak signal is not counted as a failed run.
async function boot(page) {
  await mockSupabase(page, {});
  await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
}

test('nothing after one failed run, the tips after two', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => { _msrConsecutiveFailures = 0; stopMsrListen('no_ticks_after_recal'); });
  await page.waitForTimeout(900);
  expect(await page.locator('#msr-troubleshoot').evaluate(el => el.style.display)).toBe('none');
  await page.evaluate(() => stopMsrListen('no_ticks_after_recal'));
  await expect(page.locator('#msr-troubleshoot')).toContainText('directly on the microphone');
});

test('a weak signal is not counted as a failed run', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => { _msrConsecutiveFailures = 0; stopMsrListen('weak_signal'); stopMsrListen('weak_signal'); });
  await page.waitForTimeout(900);
  expect(await page.evaluate(() => _msrConsecutiveFailures)).toBe(0);
  expect(await page.locator('#msr-troubleshoot').evaluate(el => el.style.display)).toBe('none');
});
