import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, SAMPLE_WATCHES, FAKE_USER } from './helpers.js';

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
const SEEN_KEY = 'wr_year_recap_seen_2026_' + FAKE_USER.id;   // per member
const seenLocal = (page) => page.evaluate((k) => localStorage.getItem(k), SEEN_KEY);

// Every stored slide kind at once, with a hostile brand and fan name.
const HOSTILE = '<img src=x onerror="window.__yrXss=1">';
const FULL = {
  ...RECAP,
  recap: {
    ...RECAP.recap,
    slides: [
      { kind: 'numbers', wears: 214, days: 198, watches: 7 },
      { kind: 'top', top: [{ watch: W('a', 'Omega', 'Speedmaster'), days: 80 }, { watch: W('b', 'Seiko', 'SKX007'), days: 61 }] },
      { kind: 'day', dow: 3, wears: 44, watch: W('a', 'Omega', 'Speedmaster') },
      { kind: 'month', month: 9, wears: 28, streak: { days: 23, start: '2026-09-02', end: '2026-09-24' } },
      { kind: 'comeback', watch: W('c', HOSTILE, 'Explorer'), gapDays: 143 },
      { kind: 'arrivals', count: 3, watches: [W('d', 'Tudor', 'Black Bay 58'), W('e', 'Casio', 'G-Shock')] },
      { kind: 'brands', brand: HOSTILE, share: 46, basis: 'collection' },
      { kind: 'bench', readings: 31, watches: 5, ticks: 412345 },
      { kind: 'accurate', watch: W('b', 'Seiko', 'SKX007'), rate: -1.4 },
      { kind: 'kudos', received: 88, given: 120, post: { logId: 'x', watch: W('a', 'Omega', 'Speedmaster'), likes: 14, photoUrl: null, public: true } },
      { kind: 'fan', name: HOSTILE, avatar: null, kudos: 19 },
    ],
  },
};
const FULL_KINDS = ['cover', ...FULL.recap.slides.map(s => s.kind), 'community', 'type', 'summary'];

// expDelay: [ms for the first get_experiments, ms for the next ...]; seenFails: how many mark_seen calls fail first.
async function boot(page, { query = '', recap = RECAP, arm = 'treatment', expDelay = [], seenFails = 0 } = {}) {
  const calls = { get: 0, seen: 0, seenOk: 0, exp: 0, events: [] };
  await page.clock.setFixedTime(new Date(2026, 11, 14, 12));
  await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: [] });
  await page.route('**/rest/v1/rpc/get_experiments*', async r => {
    const wait = expDelay[calls.exp++] || 0;
    if (wait) await new Promise(res => setTimeout(res, wait));
    return r.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify(arm ? [{ key: 'year_recap', variant: arm }] : []),
    }).catch(() => {});
  });
  // Like the server: seen once mark_seen has gone through.
  await page.route('**/rest/v1/rpc/year_recap_get*', r => {
    calls.get++;
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...recap, seen: recap.seen || calls.seenOk > 0 }) });
  });
  await page.route('**/rest/v1/rpc/year_recap_mark_seen*', r => {
    calls.seen++;
    if (calls.seen <= seenFails) return r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"boom"}' });
    calls.seenOk++;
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
  expect(await seenLocal(page)).toBe('1');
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
  expect(await seenLocal(page)).toBeNull();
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

test('every stored slide kind renders something, with member text as text', async ({ page }) => {
  const warnings = [];
  page.on('console', m => { if (/\[year recap\]/.test(m.text())) warnings.push(m.text()); });
  await boot(page, { recap: FULL });
  await expect(story(page)).toBeVisible();
  await expect(page.locator('#year-recap-bars .yr-bar')).toHaveCount(FULL_KINDS.length);
  for (const [i, kind] of FULL_KINDS.entries()) {
    if (i) await page.keyboard.press('ArrowRight');
    await expect(slide(page)).toHaveAttribute('data-kind', kind);
    expect((await slide(page).innerText()).trim().length, kind).toBeGreaterThan(8);
    if (['comeback', 'brands', 'fan'].includes(kind)) await expect(slide(page)).toContainText(HOSTILE);
  }
  // Only the pictures the page itself draws; nothing a name could smuggle in.
  expect(await page.evaluate(() => window.__yrXss)).toBeUndefined();
  expect(warnings).toEqual([]);
});

test('a slide with nothing to show is left out of the deck, bars and all', async ({ page }) => {
  const recap = { ...RECAP, recap: { ...RECAP.recap, slides: [
    { kind: 'numbers', wears: 214, days: 198, watches: 7 },
    { kind: 'top', top: [] },                       // nothing to show
    { kind: 'from_the_future', n: 1 },              // a kind this build does not know
    { kind: 'day', dow: 3, wears: 44, watch: null },
  ] } };
  await boot(page, { recap });
  await expect(story(page)).toBeVisible();
  const kinds = ['cover', 'numbers', 'day', 'community', 'type', 'summary'];
  await expect(page.locator('#year-recap-bars .yr-bar')).toHaveCount(kinds.length);
  for (const kind of kinds.slice(1)) {
    await page.keyboard.press('ArrowRight');
    await expect(slide(page)).toHaveAttribute('data-kind', kind);
  }
});

test('arms that land after the deadline: no takeover on this load, takeover on the next', async ({ page }) => {
  const calls = await boot(page, { expDelay: [5000, 0] });
  await expect.poll(() => calls.get, { timeout: 9000 }).toBe(1);   // fetched once the arms landed
  await page.waitForTimeout(500);
  await expect(story(page)).toBeHidden();
  expect(calls.seen).toBe(0);
  expect(await seenLocal(page)).toBeNull();
  await page.reload();
  await waitForAppBoot(page);
  await expect(story(page)).toBeVisible();
});

test('a go key from the native shell (no URL parameter) keeps it closed, late arms or not', async ({ page }) => {
  const calls = await boot(page, { expDelay: [1500] });
  // What the shells do when a notification or email link opens the app.
  expect(await page.evaluate(() => runGoLink('open_collection'))).toBe(true);
  await expect.poll(() => calls.get, { timeout: 6000 }).toBe(1);
  await page.waitForTimeout(600);
  await expect(story(page)).toBeHidden();
  expect(calls.seen).toBe(0);
});

test('a failed mark-seen is retried on the next boot without reopening the story', async ({ page }) => {
  const calls = await boot(page, { seenFails: 1 });
  await expect(story(page)).toBeVisible();
  await expect.poll(() => calls.seen).toBe(1);
  await page.locator('#year-recap-close').click();
  await page.reload();
  await waitForAppBoot(page);
  await expect.poll(() => calls.seen).toBe(2);
  await page.waitForTimeout(600);
  await expect(story(page)).toBeHidden();
  expect(calls.seenOk).toBe(1);
});

test('arrow keys on a control inside a slide are left to that control', async ({ page }) => {
  await boot(page);
  await expect(story(page)).toBeVisible();
  // The next task puts buttons in the summary slide; stand one in.
  await page.evaluate(() => {
    const b = document.createElement('button');
    b.id = 'yr-test-btn'; b.textContent = 'x';
    document.getElementById('year-recap-slide').appendChild(b);
    b.focus();
  });
  await page.keyboard.press('ArrowRight');
  await expect(slide(page)).toHaveAttribute('data-kind', 'cover');
  await page.locator('#year-recap-close').focus();
  await page.keyboard.press('ArrowRight');
  await expect(slide(page)).toHaveAttribute('data-kind', 'numbers');
});
