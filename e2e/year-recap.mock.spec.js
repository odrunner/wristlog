import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, SAMPLE_WATCHES } from './helpers.js';

// "Year on the Wrist": the full-screen story.
// Spec: docs/superpowers/specs/2026-12-05-year-recap-design.md
//
// The deck, the open-by-itself rule and the type copy are unit-tested in
// tests/year-recap.test.js. This file drives the real page: the story opens by
// itself once on a plain load, moves by tap and key, closes, and stays closed.
// year_recap_get is mocked; the experiment arm comes from get_experiments, the
// way a launched experiment reaches a member. The clock is pinned inside the
// takeover window (it ends 2027-01-10) so the suite does not expire with it.

const W = (id, brand, name, image = null) => ({ id, brand, name, image, private: false });
const RECAP = {
  recap: {
    year: 2026, cutoff: '2026-12-11', displayName: 'Test <User>', eligible: true, type: 'rotator',
    slides: [
      { kind: 'numbers', wears: 214, days: 198, watches: 7 },
      { kind: 'top', top: [
        { watch: W('a', 'Omega', 'Speedmaster <b>Pro</b>', 'https://x.test/missing.jpg'), days: 80 },
        { watch: W('b', 'Seiko', 'SKX007'), days: 61 },
        { watch: W('c', 'Rolex', 'Explorer'), days: 40 },
      ] },
      { kind: 'bench', readings: 31, watches: 5, ticks: 412345 },
    ],
    pub: { hero: null, numbers: [], slides: [] },
  },
  type_share: 12,
  community: { top_brand: 'Seiko', wears: 41000, readings: 9000, members: 640 },
  seen: false,
};
const KINDS = ['cover', 'numbers', 'top', 'bench', 'community', 'type', 'summary'];

async function boot(page, { query = '', recap = RECAP, arm = 'treatment' } = {}) {
  const calls = { get: 0, seen: 0, events: [] };
  await page.clock.setFixedTime(new Date(2026, 11, 14, 12));
  await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: [] });
  await page.route('**/rest/v1/rpc/get_experiments*', r => r.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify(arm ? [{ key: 'year_recap', variant: arm }] : []),
  }));
  await page.route('**/rest/v1/rpc/year_recap_get*', r => {
    calls.get++;
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(recap) });
  });
  await page.route('**/rest/v1/rpc/year_recap_mark_seen*', r => {
    calls.seen++;
    return r.fulfill({ status: 204, body: '' });
  });
  await page.route('**/rest/v1/feature_events*', r => {
    try { const b = r.request().postDataJSON(); if (b && /^year_recap/.test(b.event)) calls.events.push(b); } catch (_) {}
    return r.fulfill({ status: 201, contentType: 'application/json', body: '[]' });
  });
  await injectSession(page);
  await page.goto('/' + query);
  await waitForAppBoot(page);
  return calls;
}

const story = (page) => page.locator('#year-recap');
const slide = (page) => page.locator('#year-recap-slide');
// The whole screen is the tap surface: right half next, left half back.
async function tap(page, side) {
  const { width, height } = page.viewportSize();
  await page.mouse.click(side === 'right' ? width * 0.75 : width * 0.25, height * 0.6);
}

test('opens by itself on a plain load, on the cover, and tells the server once', async ({ page }) => {
  const calls = await boot(page);
  await expect(story(page)).toBeVisible();
  await expect(slide(page)).toHaveAttribute('data-kind', 'cover');
  await expect(slide(page)).toContainText('Your 2026 on the wrist');
  await expect(page.locator('#year-recap-bars .yr-bar')).toHaveCount(KINDS.length);
  await expect(page.locator('#year-recap-bars .yr-bar.is-on')).toHaveCount(1);
  await expect(page.locator('#year-recap-close')).toBeVisible();
  await expect.poll(() => calls.seen).toBe(1);
  await expect.poll(() => calls.events.map(e => [e.event, e.meta.source])).toEqual([['year_recap_open', 'auto']]);
  expect(await page.evaluate(() => localStorage.getItem('wr_year_recap_seen_2026'))).toBe('1');
  // The member's own name is text, never markup.
  expect(await slide(page).locator('user').count()).toBe(0);
  await expect(slide(page)).toContainText('Test <User>');
});

test('three taps move three slides, a left tap goes back, numbers land on their values', async ({ page }) => {
  await boot(page);
  await expect(slide(page)).toHaveAttribute('data-kind', 'cover');
  await tap(page, 'right');
  await expect(slide(page)).toHaveAttribute('data-kind', 'numbers');
  await expect(slide(page).locator('[data-yr-count="214"]')).toHaveText('214');
  await tap(page, 'right');
  await expect(slide(page)).toHaveAttribute('data-kind', 'top');
  // A watch name is text; a picture that fails leaves the initials; no photo shows initials.
  await expect(slide(page)).toContainText('Speedmaster <b>Pro</b>');
  expect(await slide(page).locator('b').count()).toBe(0);
  await expect(slide(page).locator('.yr-thumb--hero')).toContainText('OS');
  await expect(slide(page).locator('.yr-thumb--hero img')).toHaveCount(0);
  await expect(slide(page).locator('.promo-recap-thumb--podium').first()).toContainText('SS');
  await tap(page, 'right');
  await expect(slide(page)).toHaveAttribute('data-kind', 'bench');
  await expect(page.locator('#year-recap-bars .yr-bar.is-on')).toHaveCount(4);
  await tap(page, 'left');
  await expect(slide(page)).toHaveAttribute('data-kind', 'top');
  await expect(page.locator('#year-recap-close')).toBeVisible();
});

test('the arrow keys walk the whole deck; next does nothing on the last slide', async ({ page }) => {
  const calls = await boot(page);
  await expect(story(page)).toBeVisible();
  for (const kind of KINDS.slice(1)) {
    await page.keyboard.press('ArrowRight');
    await expect(slide(page)).toHaveAttribute('data-kind', kind);
  }
  await expect(slide(page)).toContainText('The Rotator');
  await expect(page.locator('#year-recap-share')).toHaveCount(1);
  await expect(page.locator('#year-recap-share button')).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(slide(page)).toHaveAttribute('data-kind', 'summary');
  await expect.poll(() => calls.events.filter(e => e.event === 'year_recap_done').length).toBe(1);
  await page.keyboard.press('ArrowLeft');
  await expect(slide(page)).toHaveAttribute('data-kind', 'type');
  await expect(slide(page)).toContainText('You spread the year across the whole box.');
  await expect(slide(page)).toContainText('12% of members');
  await page.keyboard.press('ArrowLeft');
  await expect(slide(page)).toHaveAttribute('data-kind', 'community');
  await expect(slide(page)).toContainText('Seiko');
  // Coming back to the last slide is not a second "done".
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(slide(page)).toHaveAttribute('data-kind', 'summary');
  expect(calls.events.filter(e => e.event === 'year_recap_done').length).toBe(1);
});

test('the close button closes it, and a reload does not reopen it', async ({ page }) => {
  const calls = await boot(page);
  await expect(story(page)).toBeVisible();
  await tap(page, 'right');
  await page.locator('#year-recap-close').click();
  await expect(story(page)).toBeHidden();
  await expect.poll(() => calls.events.find(e => e.event === 'year_recap_close')?.meta)
    .toEqual({ index: 1, kind: 'numbers', of: KINDS.length });
  await page.reload();
  await waitForAppBoot(page);
  await expect.poll(() => calls.get).toBe(2);
  await page.waitForTimeout(800);
  await expect(story(page)).toBeHidden();
  expect(calls.seen).toBe(1);
  // It still replays on request.
  expect(await page.evaluate(() => openYearRecap('stats'))).toBe(true);
  await expect(story(page)).toBeVisible();
});

test('focus moves into the story, and Escape closes it and lets focus go', async ({ page }) => {
  await boot(page);
  await expect(story(page)).toBeVisible();
  expect(await page.evaluate(() => !!document.activeElement.closest('#year-recap'))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(story(page)).toBeHidden();
  await expect.poll(() => page.evaluate(() => !!document.activeElement.closest('#year-recap'))).toBe(false);
});

test('a load that came through a link does not open it', async ({ page }) => {
  const calls = await boot(page, { query: '?go=open_measure' });
  await expect.poll(() => calls.get).toBe(1);
  await page.waitForTimeout(1200);
  await expect(story(page)).toBeHidden();
  expect(calls.seen).toBe(0);
  expect(await page.evaluate(() => localStorage.getItem('wr_year_recap_seen_2026'))).toBeNull();
});

test('the server remembering it as seen keeps it closed on a new device', async ({ page }) => {
  const calls = await boot(page, { recap: { ...RECAP, seen: true } });
  await expect.poll(() => calls.get).toBe(1);
  await page.waitForTimeout(800);
  await expect(story(page)).toBeHidden();
});

test('without the experiment arm nothing is fetched and nothing opens', async ({ page }) => {
  const calls = await boot(page, { arm: null });
  await page.waitForTimeout(1200);
  await expect(story(page)).toBeHidden();
  expect(calls.get).toBe(0);
});

test('no community numbers yet: that slide is left out', async ({ page }) => {
  await boot(page, { recap: { ...RECAP, community: {} } });
  await expect(story(page)).toBeVisible();
  await expect(page.locator('#year-recap-bars .yr-bar')).toHaveCount(KINDS.length - 1);
});
