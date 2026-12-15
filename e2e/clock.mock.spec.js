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
  test('each opening is counted with where it came from: the header button, then a feed card', async ({ page }) => {
    const events = [];
    await boot(page);
    await page.route('**/rest/v1/feature_events*', route => {
      if (route.request().method() === 'POST') events.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, contentType: 'application/json', body: '' });
    });
    await page.click('#clock-btn');
    await expect(page.locator('#page-clock')).toHaveClass(/active/);
    await expect.poll(() => events.filter(e => e.event === 'clock_opened').map(e => e.meta.source)).toEqual(['header']);
    await page.click('nav button[data-page="feed"]');
    await page.evaluate(() => {
      window.logPromoEvent = () => {};
      _promoSlots = [{ id: 'clock-promo', kind: 'authored', heading: 'A clock for setting your watch', body: '', images: [],
        cta_label: 'Open the clock', cta_action: 'open_clock' }];
      document.body.insertAdjacentHTML('afterbegin', window.renderPromoCard(_promoSlots[0]));
    });
    await page.click('[data-promo-cta]');
    await expect(page.locator('#page-clock')).toHaveClass(/active/);
    await expect.poll(() => events.filter(e => e.event === 'clock_opened').map(e => e.meta.source)).toEqual(['header', 'promo']);
  });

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
    await expect(page.locator('#clock-week')).toHaveText(/^W([1-9]|[1-4]\d|5[0-3])$/);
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

  test('Back returns to the tab the clock was opened from', async ({ page }) => {
    await boot(page, { serverAhead: 0 });
    await page.click('nav button[data-page="collection"]');
    await page.click('#clock-btn');
    await expect(page.locator('#page-clock')).toHaveClass(/active/);
    await page.click('#page-clock button:has-text("Back")');
    await expect(page.locator('#page-collection')).toHaveClass(/active/);
    await expect(page.locator('nav button[data-page="collection"]')).toHaveClass(/active/);
    // Opened twice in a row (the header button is still there): Back still leaves the clock.
    await page.click('#clock-btn');
    await page.click('#clock-btn');
    await page.click('#page-clock button:has-text("Back")');
    await expect(page.locator('#page-collection')).toHaveClass(/active/);
  });

  // The whole page shows without scrolling, and the top bar keeps the profile button on
  // screen with a three-digit streak and the Messages button showing (2026-12-13: the
  // new clock button had pushed it off).
  for (const [w, h] of [[430, 932], [402, 786], [390, 700], [375, 600], [360, 640], [320, 568]]) {
    test(`fits a ${w}x${h} phone: no scrolling, nothing pushed off the top bar`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await boot(page, { serverAhead: 0 });
      await page.evaluate(() => {
        const chip = document.getElementById('streak-chip');
        chip.classList.remove('hidden'); chip.innerHTML = STREAK_FLAME_SVG + '368';   // the real chip: without the flame it is too narrow to catch a cut-off
        document.getElementById('dm-btn').classList.remove('hidden');
      });
      await page.click('#clock-btn');
      await expect(page.locator('#clock-fm-ago')).not.toBeEmpty();
      const m = await page.evaluate(() => {
        const r = (sel) => document.querySelector(sel).getBoundingClientRect();
        const navTop = Math.min(...[...document.querySelectorAll('nav')].map(n => n.getBoundingClientRect().top).filter(t => t > 100), innerHeight);
        // Each box less the empty room around its drawing (its negative margin): what the eye sees.
        const seen = ['header .logo', '#clock-btn', '#help-btn', '#streak-chip', '#dm-btn', '#bell-btn', '#profile-btn'].map(sel => {
          const b = r(sel), c = getComputedStyle(document.querySelector(sel));
          return [b.left - parseFloat(c.marginLeft), b.right + parseFloat(c.marginRight)];
        });
        const gaps = seen.slice(1).map((s, i) => s[0] - seen[i][1]);
        return { gaps, scrollW: document.documentElement.scrollWidth, w: innerWidth, rowBottom: r('.clock-row').bottom, navTop, profileRight: r('#profile-btn').right, bell: r('#bell-btn').width, dial: r('#clock-btn').width, air: r('#clock-btn').left - r('header .logo').right, header: r('header').height };
      });
      expect(m.scrollW).toBeLessThanOrEqual(m.w);
      expect(m.rowBottom).toBeLessThanOrEqual(m.navTop);
      expect(m.profileRight).toBeLessThanOrEqual(m.w);
      expect(m.bell).toBeGreaterThanOrEqual(24);
      expect(m.dial).toBe(34);
      expect(Math.max(...m.gaps) - Math.min(...m.gaps)).toBeLessThan(1);   // evenly spaced
      expect(Math.min(...m.gaps)).toBeGreaterThan(8);
      expect(m.air).toBeGreaterThanOrEqual(w >= 360 ? 14 : 4);   // the dial stands clear of the name
      expect(m.header).toBe(62);   // the dial never makes the bar taller
    });
  }

  test('the dial in the top bar is live: it moves by itself and takes the checked time', async ({ page }) => {
    await boot(page);
    const angle = (id) => page.evaluate((i) => parseFloat(document.getElementById(i).getAttribute('transform').slice(7)), id);
    const first = await angle('head-clock-s');
    await expect.poll(() => angle('head-clock-s')).not.toBe(first);
    const before = await angle('head-clock-h');
    await page.click('#clock-btn');   // the server says it is an hour later: the hour hand moves 30 degrees
    await expect.poll(async () => Math.round(((await angle('head-clock-h')) - before + 360) % 360)).toBe(30);
  });

  test('UTC sits beside the time zone, and the bottom row is moon and leap cycle only', async ({ page }) => {
    await boot(page, { serverAhead: 0 });
    await page.click('#clock-btn');
    await expect(page.locator('.clock-zone')).toHaveText(/GMT[+-]\d{2}:\d{2} · UTC \d{2}:\d{2}:\d{2}$/);
    await expect(page.locator('.clock-row .clock-cell')).toHaveCount(2);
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
