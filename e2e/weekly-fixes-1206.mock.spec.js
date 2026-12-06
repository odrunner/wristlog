import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot } from './helpers.js';

// Weekly report 2026-12-06, the second batch: behaviour worth running in a browser.

async function boot(page) {
  await mockSupabase(page, {});
  await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
}

test('a toast shown after a badge leaves is not overwritten by an older held one', async ({ page }) => {
  await boot(page);
  const out = await page.evaluate(() => {
    const badge = document.getElementById('badge-toast');
    badge.classList.add('show');
    toast('older message');                 // held: a badge is on screen
    const held = Array.isArray(toast._held);
    badge.classList.remove('show');
    toast('newer message');                 // shown now
    const cleared = toast._held === null;
    _drainBadgeToast();                     // the badge queue ends: nothing is owed
    return { held, cleared, text: document.getElementById('toast').textContent };
  });
  expect(out).toEqual({ held: true, cleared: true, text: 'newer message' });
});

test('a held toast still shows when nothing replaced it', async ({ page }) => {
  await boot(page);
  const text = await page.evaluate(() => {
    const badge = document.getElementById('badge-toast');
    badge.classList.add('show');
    toast('only message');
    badge.classList.remove('show');
    _drainBadgeToast();
    return document.getElementById('toast').textContent;
  });
  expect(text).toBe('only message');
});

test('requesting a brand: the button says so, and the confirmation names the brand', async ({ page }) => {
  await boot(page);
  await page.route('**/rest/v1/feedback*', r => r.fulfill({ status: 201, contentType: 'application/json', body: '[]' }));
  await page.evaluate(() => requestBrand('Zelos'));
  const btn = page.locator('#fb-submit-btn');
  await expect(btn).toHaveText('Request brand');
  await btn.click();
  await expect(page.locator('#toast')).toHaveText('Requested. We will notify you when Zelos is added.');
  // ordinary feedback afterwards is back to the ordinary button and thanks
  await page.evaluate(() => openFeedback());
  await expect(btn).not.toHaveText('Request brand');
});

test('the username suggestion comes from the display name and is always a valid username or nothing', async ({ page }) => {
  await boot(page);
  const out = await page.evaluate(() => ['José Müller', '42 Watches', 'A', '東京', 'x'.repeat(50)].map(usernameSuggestion));
  expect(out[0]).toBe('josemuller');
  expect(out[1]).toBe('watches');
  expect(out[3]).toBe('');
  for (const s of out) expect(s === '' || /^[a-z][a-z0-9_]{2,29}$/.test(s)).toBe(true);
});
