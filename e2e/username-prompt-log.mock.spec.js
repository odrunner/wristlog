import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot } from './helpers.js';

// The username form logs shown / saved / cancelled (2026-11-29), so the drop there can be measured.
async function boot(page) {
  await mockSupabase(page, {});
  await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
  await page.evaluate(() => {
    window.__ev = [];
    const realFrom = db.from.bind(db);
    db.from = (t) => t === 'feature_events'
      ? { insert: (row) => { window.__ev.push([row.event, row.meta && row.meta.source]); return Promise.resolve({ error: null }); } }
      : realFrom(t);
    myProfile.username_set = false;
  });
}

test('shown then cancelled, by button and by Escape', async ({ page }) => {
  await boot(page);
  await page.evaluate(() => requireUsername(() => { window.__ran = true; }, 'add_watch'));
  await expect(page.locator('#username-prompt-modal')).toBeVisible();
  await page.locator('#username-prompt-modal button:has-text("Cancel")').click();
  await expect(page.locator('#username-prompt-modal')).toBeHidden();
  await page.evaluate(() => requireUsername(() => {}, 'add_from_photo'));
  await page.keyboard.press('Escape');
  await expect(page.locator('#username-prompt-modal')).toBeHidden();
  const out = await page.evaluate(() => ({ ev: window.__ev, ran: !!window.__ran }));
  expect(out.ev).toEqual([
    ['username_prompt_shown', 'add_watch'], ['username_prompt_cancelled', 'add_watch'],
    ['username_prompt_shown', 'add_from_photo'], ['username_prompt_cancelled', 'add_from_photo'],
  ]);
  expect(out.ran).toBe(false);
});

test('a member with a username goes straight through, with nothing logged', async ({ page }) => {
  await boot(page);
  const out = await page.evaluate(() => { myProfile.username_set = true; requireUsername(() => { window.__ran = true; }, 'add_watch'); return { ev: window.__ev, ran: window.__ran }; });
  expect(out).toEqual({ ev: [], ran: true });
});
