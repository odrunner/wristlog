import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot } from './helpers.js';

// 2026-11-29 weekly-report fixes that have behaviour worth running in a browser.

async function boot(page, arms = []) {
  await mockSupabase(page, {});
  await page.route('**/rest/v1/rpc/get_experiments*', r => r.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(arms),
  }));
  await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
}

test('an email destination stashed before Google/Apple sign-in is put back, once', async ({ page }) => {
  await boot(page);
  const out = await page.evaluate(() => {
    history.replaceState({}, '', '/?utm_source=email&go=open_stats');
    stashLinkParams();
    history.replaceState({}, '', '/');          // what the sign-in round trip returns to
    restoreLinkParams();
    const first = new URLSearchParams(location.search).get('go');
    history.replaceState({}, '', '/');
    restoreLinkParams();                         // a second boot must not jump again
    return { first, second: new URLSearchParams(location.search).get('go'), left: sessionStorage.getItem('wr_link_stash') };
  });
  expect(out).toEqual({ first: 'open_stats', second: null, left: null });
});

test('a malformed destination and a long question are not carried across', async ({ page }) => {
  await boot(page);
  const out = await page.evaluate(() => {
    history.replaceState({}, '', '/?go=' + encodeURIComponent('url:https://evil.example') + '&feedback=' + 'x'.repeat(300));
    stashLinkParams();
    history.replaceState({}, '', '/');
    restoreLinkParams();
    const p = new URLSearchParams(location.search);
    return { go: p.get('go'), fb: (p.get('feedback') || '').length };
  });
  expect(out).toEqual({ go: null, fb: 120 });
});

test('the restored destination opens its screen after boot', async ({ page }) => {
  await mockSupabase(page, {});
  await injectSession(page);
  await page.addInitScript(() => { try { sessionStorage.setItem('wr_link_stash', JSON.stringify({ go: 'open_stats' })); } catch (_) {} });
  await page.goto('/');
  await waitForAppBoot(page);
  await expect(page.locator('#page-stats')).toHaveClass(/active/, { timeout: 5000 });
  expect(await page.evaluate(() => location.search)).not.toContain('go=');
});

test('msr_stop_hint treatment: stopping with no reading says how long to wait', async ({ page }) => {
  await boot(page, [{ key: 'msr_stop_hint', variant: 'treatment' }]);
  await expect.poll(() => page.evaluate(() => typeof EXPERIMENTS === 'object' && 'msr_stop_hint' in EXPERIMENTS)).toBe(true);
  await page.evaluate(() => stopMsrListen('user_stopped'));
  await expect(page.locator('#msr-status-text')).toHaveText('Stopped before a reading. Keep the watch on the microphone for about 20 seconds.', { useInnerText: false });
});

test('msr_stop_hint control: stopping with no reading stays silent', async ({ page }) => {
  await boot(page, [{ key: 'msr_stop_hint', variant: 'control' }]);
  await expect.poll(() => page.evaluate(() => typeof EXPERIMENTS === 'object' && 'msr_stop_hint' in EXPERIMENTS)).toBe(true);
  await page.evaluate(() => stopMsrListen('user_stopped'));
  expect(await page.locator('#msr-status-text').evaluate(el => el.textContent)).toBe('');
});

test('open_my_model opens the page of the newest watch that has one, else the Watches tab', async ({ page }) => {
  await boot(page);
  const opened = await page.evaluate(async () => {
    const calls = [];
    window.openModelPage = (id) => calls.push('model:' + id);
    window.openDiscover = () => calls.push('discover');
    watches.length = 0;
    watches.push({ id: 'a', modelId: 'm-old', createdAt: '2026-01-01T00:00:00Z' }, { id: 'b', modelId: 'm-new', createdAt: '2026-06-01T00:00:00Z' }, { id: 'c', modelId: null, createdAt: '2026-09-01T00:00:00Z' });
    await PROMO_ACTIONS.open_my_model();
    watches.length = 0;
    watches.push({ id: 'c', modelId: null, createdAt: '2026-09-01T00:00:00Z' });
    await PROMO_ACTIONS.open_my_model();
    return calls;
  });
  expect(opened).toEqual(['model:m-new', 'discover']);
});
