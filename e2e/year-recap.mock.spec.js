import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, SAMPLE_WATCHES, FAKE_USER, FAKE_PROFILE } from './helpers.js';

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
const TOKEN = 'tok2026abc';
const LINK = 'https://api.wrotate.com/functions/v1/share-recap?t=' + TOKEN;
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
// slots: promo_slots rows the feed is handed (with an always-on promo_config).
// internal: the member is in internal_accounts (the test accounts, before launch).
// uploadFails: the link preview picture's upload (year-cards/<token>.jpg) answers 500.
async function boot(page, { path = '/', query = '', recap = RECAP, arm = 'treatment', expDelay = [], seenFails = 0, slots = null, internal = false, tester = false, uploadFails = false, noLink = false, collection = 'public' } = {}) {
  // getDelay / getFails: set by a test between loads, to slow or fail the year's read on the next one.
  const calls = { get: 0, seen: 0, seenOk: 0, exp: 0, events: [], tokenReads: [], getDelay: 0, getFails: false, uploads: [], shareDeletes: [], shareInserts: [], cardDeletes: [], stopFails: false, linkGone: false };
  await page.clock.setFixedTime(new Date(2026, 11, 14, 12));
  // A public collection: a watch with no privacy of its own follows it, and the
  // link preview picture is only sent while everything on it is public.
  await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: [], profile: { ...FAKE_PROFILE, collection_visibility: collection } });
  // The year's share link already exists for this member (one token per member and period).
  await page.route('**/rest/v1/recap_shares*', r => {
    // Stop sharing: the row is deleted (calls.stopFails makes that fail), after which no link exists.
    if (r.request().method() === 'DELETE') {
      if (calls.stopFails) return r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"boom"}' });
      calls.shareDeletes.push(r.request().url());
      calls.linkGone = true;
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ token: TOKEN }]) });
    }
    if (r.request().method() !== 'GET') { calls.shareInserts.push(r.request().postDataJSON()); return r.fulfill({ status: 201, contentType: 'application/json', body: '[]' }); }
    if (calls.linkGone || noLink) {
      calls.tokenReads.push(new URL(r.request().url()).searchParams.get('period'));
      return r.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    }
    calls.tokenReads.push(new URL(r.request().url()).searchParams.get('period'));
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ token: TOKEN }]) });
  });
  // The link preview picture the story sends in the background (storage upload).
  // Stop sharing removes the picture first (a DELETE on the bucket with the names in the body).
  await page.route('**/storage/v1/object/year-cards', r => {
    calls.cardDeletes.push(r.request().postDataJSON());
    return r.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await page.route('**/storage/v1/object/year-cards/**', r => {
    const req = r.request();
    calls.uploads.push({ method: req.method(), url: req.url(), headers: req.headers(), body: req.postDataBuffer() });
    return uploadFails
      ? r.fulfill({ status: 500, contentType: 'application/json', body: '{"statusCode":"500","error":"boom","message":"boom"}' })
      : r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ Key: 'year-cards/' + TOKEN + '.jpg' }) });
  });
  await page.route('**/rest/v1/rpc/get_experiments*', async r => {
    const wait = expDelay[calls.exp++] || 0;
    if (wait) await new Promise(res => setTimeout(res, wait));
    return r.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify(arm ? [{ key: 'year_recap', variant: arm }] : []),
    }).catch(() => {});
  });
  // Like the server: seen once mark_seen has gone through.
  await page.route('**/rest/v1/rpc/year_recap_get*', async r => {
    calls.get++;
    if (calls.getDelay) await new Promise(res => setTimeout(res, calls.getDelay));
    if (calls.getFails) return r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"boom"}' }).catch(() => {});
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...recap, seen: recap.seen || calls.seenOk > 0 }) }).catch(() => {});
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
  if (internal) {
    await page.route('**/rest/v1/internal_accounts*', r =>
      r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ user_id: FAKE_USER.id }]) }));
  }
  if (tester) {
    await page.route('**/rest/v1/year_recap_testers*', r =>
      r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ user_id: FAKE_USER.id }]) }));
  }
  if (slots) {
    await page.route('**/rest/v1/promo_config*', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([PROMO_CFG]) }));
    await page.route('**/rest/v1/promo_slots*', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(slots) }));
  }
  await injectSession(page);
  await page.goto(path + query);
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

test('opens by itself on a plain load, on the cover; it counts as seen once the member goes past the cover', async ({ page }) => {
  const calls = await boot(page);
  await expect(story(page)).toBeVisible();
  await expect(slide(page)).toHaveAttribute('data-kind', 'cover');
  await expect(slide(page)).toContainText('Your 2026 on the wrist');
  await expect(page.locator('#year-recap-bars .yr-bar')).toHaveCount(KINDS.length);
  await expect(page.locator('#year-recap-bars .yr-bar.is-on')).toHaveCount(1);
  await expect(page.locator('#year-recap-close')).toBeVisible();
  await expect.poll(() => calls.events.map(e => [e.event, e.meta.source])).toEqual([['year_recap_open', 'auto']]);
  // On the cover nothing is recorded yet: a reflex close must not use up the showing.
  expect(calls.seen).toBe(0);
  expect(await seenLocal(page)).toBeNull();
  // The member's own name is text, never markup.
  expect(await slide(page).locator('user').count()).toBe(0);
  await expect(slide(page)).toContainText('Test <User>');
  // The cover's own button goes on, and going on is what counts as seen (told once).
  await slide(page).getByRole('button', { name: 'See my year' }).click();
  await expect(slide(page)).toHaveAttribute('data-kind', 'numbers');
  await expect.poll(() => calls.seen).toBe(1);
  expect(await seenLocal(page)).toBe('1');
  await tap(page, 'right');
  await tap(page, 'left');
  expect(calls.seen).toBe(1);
});

test('closed on the cover, it opens by itself once more, and never a third time', async ({ page }) => {
  const calls = await boot(page);
  await expect(story(page)).toBeVisible();
  await page.locator('#year-recap-close').click();
  await expect(story(page)).toBeHidden();
  expect(calls.seen).toBe(0);
  expect(await seenLocal(page)).toBeNull();
  // The next plain open: the second showing, which counts at once.
  await page.reload();
  await waitForAppBoot(page);
  await expect(story(page)).toBeVisible();
  await expect(slide(page)).toHaveAttribute('data-kind', 'cover');
  await expect.poll(() => calls.seen).toBe(1);
  expect(await seenLocal(page)).toBe('1');
  await page.keyboard.press('Escape');
  await expect(story(page)).toBeHidden();
  await page.reload();
  await waitForAppBoot(page);
  await expect.poll(() => calls.get).toBe(3);
  await page.waitForTimeout(800);
  await expect(story(page)).toBeHidden();
  expect(calls.seen).toBe(1);
});

test('an open the member asked for counts as seen at once, cover or not', async ({ page }) => {
  const calls = await boot(page, { query: '?go=open_measure' });
  await expect.poll(() => calls.get).toBe(1);
  // calls.get counts the request; the story is there only once its answer is in.
  await expect.poll(() => page.evaluate(() => _yearRecapLoaded)).toBe(true);
  expect(await page.evaluate(() => openYearRecap('card'))).toBe(true);
  await expect(slide(page)).toHaveAttribute('data-kind', 'cover');
  await expect.poll(() => calls.seen).toBe(1);
  expect(await seenLocal(page)).toBe('1');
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
  // Share, Copy link, and Stop sharing (this member's link was there already).
  await expect(page.locator('#year-recap-share button')).toHaveCount(3);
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

// The test accounts check the real story before launch: year_recap_get
// already answers internal accounts while the year is not live, and the page
// lets them through without the arm (internal accounts get control while an
// experiment runs, so the arm alone would shut them out).
for (const arm of [null, 'control']) {
  test(`an internal account gets the year with ${arm ? 'the control arm' : 'no arm'}`, async ({ page }) => {
    const calls = await boot(page, { arm, internal: true });
    await expect(story(page)).toBeVisible();
    expect(calls.get).toBe(1);
    // Before launch (no experiment at all) What's New says nothing about it.
    const note = page.locator('#wn-year-recap');
    if (arm) await expect(note).not.toHaveClass(/\bhidden\b/); else await expect(note).toHaveClass(/\bhidden\b/);
  });
}

// A member the owner let in early (their own year_recap_testers row) gets the
// story without the arm and without being internal.
test('an early tester gets the year with no arm and no internal row', async ({ page }) => {
  const calls = await boot(page, { arm: null, tester: true });
  await expect(story(page)).toBeVisible();
  expect(calls.get).toBe(1);
  await expect(page.locator('#wn-year-recap')).toHaveClass(/\bhidden\b/);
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
  // Lateness was the only reason: that is counted, so the deadline can be judged.
  await expect.poll(() => calls.events.map(e => e.event)).toEqual(['year_recap_late']);
  await page.reload();
  await waitForAppBoot(page);
  await expect(story(page)).toBeVisible();
});

test('late, and through a link as well: no takeover and no "late" count (lateness was not the only reason)', async ({ page }) => {
  const calls = await boot(page, { query: '?go=open_measure', expDelay: [5000] });
  await expect.poll(() => calls.get, { timeout: 9000 }).toBe(1);
  await page.waitForTimeout(600);
  await expect(story(page)).toBeHidden();
  expect(calls.events.map(e => e.event)).toEqual([]);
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
  await tap(page, 'right');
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

// A badge unlocked while the story is open would sit over it and, tapped,
// open the badge wall underneath: it waits for the story to close. An ordinary
// toast ("Link copied!") still shows over the story.
test('a badge unlocked while the story is open waits for it to close; an ordinary toast still shows', async ({ page }) => {
  await boot(page);
  await expect(story(page)).toBeVisible();
  const badgeToast = page.locator('#badge-toast');
  await expect(badgeToast).not.toHaveClass(/\bshow\b/, { timeout: 6000 });   // anything from boot has gone
  await page.evaluate(() => showBadgeToast(BADGE_REGISTRY[0]));
  await page.waitForTimeout(400);
  expect(await badgeToast.getAttribute('class') || '').not.toMatch(/\bshow\b/);   // read once: no waiting for it to go
  await page.evaluate(() => toast('Link copied!'));
  await expect(page.locator('#toast')).toHaveClass(/\bshow\b/);
  await expect(page.locator('#toast')).toHaveText('Link copied!');
  await page.locator('#year-recap-close').click();
  await expect(story(page)).toBeHidden();
  await expect(badgeToast).toHaveClass(/\bshow\b/);
  // Alone it is named; with any unlocked at boot behind it, they come as one ("2 badges unlocked").
  const name = await page.evaluate(() => BADGE_REGISTRY[0].name);
  await expect(badgeToast).toContainText(new RegExp(`${name}|\\d+ badges unlocked`));
});

// ── The picture and the share (the last slide) ──────────────────────────────
// The picture is a canvas, so what is written on it is read by recording every
// fillText; what is drawn on it by reading a pixel back.
const HERO_URL = 'https://x.test/storage/v1/object/public/media/watches/u1/hero.jpg';
const RED_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');
const SHARED = {
  ...RECAP,
  recap: {
    ...RECAP.recap,
    displayName: 'Test User',
    // The member's own view names a private watch; the public part does not.
    slides: [
      { kind: 'numbers', wears: 214, days: 198, watches: 7 },
      { kind: 'top', top: [{ watch: { ...W('p', 'Patek', 'Secret Nautilus'), private: true }, days: 80 }] },
    ],
    pub: {
      hero: W('watch-002', 'Omega', 'Speedmaster', HERO_URL),   // a public watch of the mocked collection
      numbers: [{ key: 'wears', value: 1214 }, { key: 'days', value: 198 }, { key: 'watches', value: 7 }, { key: 'best_rate', value: -1.44 }],
      slides: [],
    },
  },
};
// share: 'files' (a share sheet that takes a picture), 'link' (one that does not), 'none' (no share sheet).
// hero: 'ok' (the photo loads, readable by the canvas) or 'missing' (404).
// uploadFails: see boot(). The link preview picture's words (1200 x 630) land in __yrPreviewText.
// bridge: the Android shell's shim. 'ok' / 'fail' (a shareImage handler answering true / false;
// what it is handed lands in __yrBridge), 'old' (a shim from before shareImage), null (none).
async function bootShare(page, { share = 'files', hero = 'ok', recap = SHARED, uploadFails = false, bridge = null, collection = 'public' } = {}) {
  await page.addInitScript(([mode, bridge]) => {
    window.__yrText = []; window.__yrShared = []; window.__yrCopied = []; window.__yrPreviewText = [];
    window.__yrBridge = [];
    if (bridge) {
      const handlers = { haptic: { postMessage() {} } };   // one that changes nothing on this screen
      if (bridge !== 'old') handlers.shareImage = { postMessage(o) {
        // What reaches native is the JSON the shim forwards (AndroidBridge.post).
        window.__yrBridge.push(JSON.parse(JSON.stringify(o)));
        setTimeout(() => window._nativeShareImageResult(bridge === 'ok'), 0);
      } };
      window.webkit = { messageHandlers: handlers };
    }
    const fill = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (t, ...rest) {
      if (this.canvas.height === 1920) window.__yrText.push(String(t));
      if (this.canvas.height === 630) window.__yrPreviewText.push(String(t));
      return fill.call(this, t, ...rest);
    };
    const rec = (d) => window.__yrShared.push({
      keys: Object.keys(d).sort(), url: d.url, title: d.title, text: d.text,
      files: (d.files || []).map(f => ({ name: f.name, type: f.type, size: f.size })),
    });
    if (mode === 'none') {
      Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
      Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true });
    } else {
      Object.defineProperty(navigator, 'share', { value: async (d) => { rec(d); }, configurable: true });
      Object.defineProperty(navigator, 'canShare', { value: (d) => mode === 'files' || !(d && d.files), configurable: true });
    }
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__yrCopied.push(t); } }, configurable: true });
  }, [share, bridge]);
  await page.route('https://x.test/**', r => hero === 'ok'
    ? r.fulfill({ status: 200, contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: RED_PNG })
    : r.fulfill({ status: 404, body: '' }));
  const calls = await boot(page, { recap, uploadFails, collection });
  await expect(story(page)).toBeVisible();
  const kinds = ['cover', ...recap.recap.slides.map(s => s.kind), 'community', 'type', 'summary'];
  for (const kind of kinds.slice(1)) {
    await page.keyboard.press('ArrowRight');
    await expect(slide(page)).toHaveAttribute('data-kind', kind);
  }
  return calls;
}
const picture = (page) => page.locator('#year-recap-share canvas');
// How many pixels of one colour the picture's centre column holds (the hero sits on the centre line).
const columnCount = (page, rgb) => page.evaluate(([r, g, b]) => {
  const c = document.querySelector('#year-recap-share canvas');
  const d = c.getContext('2d').getImageData(c.width / 2, 0, 1, c.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] === r && d[i + 1] === g && d[i + 2] === b) n++;
  return n;
}, rgb);
const RED = [255, 0, 0], TILE = [201, 168, 76];   // the mocked photo; --watch-default
const shareEvents = (calls) => calls.events.filter(e => e.event === 'year_recap_share').map(e => e.meta.how);

test('the last slide shows the picture, Share and Copy link', async ({ page }) => {
  const calls = await bootShare(page);
  await expect(picture(page)).toBeVisible();
  expect(await picture(page).evaluate(c => [c.width, c.height])).toEqual([1080, 1920]);
  const share = page.locator('#year-recap-share button', { hasText: 'Share' });
  const copy = page.locator('#year-recap-share button', { hasText: 'Copy link' });
  await expect(share).toHaveClass(/\bbtn\b.*\bbtn-primary\b.*\bbtn-lg\b/);
  await expect(copy).toHaveClass(/\bbtn\b.*\bbtn-ghost\b.*\bbtn-lg\b/);
  // The link is minted when the story opens, for the year, not on the tap.
  expect(calls.tokenReads).toEqual(['eq.2026']);

  // What is written on it: the public part of the year, and nothing else.
  const texts = await page.evaluate(() => window.__yrText);
  for (const t of ['2026 ON THE WRIST', 'Test User', 'Speedmaster', 'Omega', 'The Rotator', '12% of members',
    '1,214', 'WEARS', '198', 'DAYS', '7', 'WATCHES', '-1.4 s/day', 'MOST ACCURATE']) expect(texts, t).toContain(t);
  expect(texts.some(t => /wrotate\.com/.test(t))).toBe(true);
  const all = texts.join(' | ');
  expect(all).not.toMatch(/Secret|Nautilus|Patek|@|testuser/i);

  // A tap on the picture or between the buttons does not turn the slide.
  await picture(page).click();
  await expect(slide(page)).toHaveAttribute('data-kind', 'summary');
  // Coming back to the slide shows the same picture again.
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowRight');
  await expect(picture(page)).toHaveCount(1);
  await expect(picture(page)).toBeVisible();
});

test('the hero photo is drawn when it loads; a missing one leaves the initials, and Share still shares the picture', async ({ page }) => {
  await bootShare(page, { hero: 'ok' });
  await expect(picture(page)).toBeVisible();
  expect(await columnCount(page, RED)).toBeGreaterThan(300);   // the (all red) photo fills the circle
  expect(await columnCount(page, TILE)).toBe(0);
  expect(await page.evaluate(() => window.__yrText)).not.toContain('OS');
});

test('hero photo 404: the picture still appears with initials, and Share hands the picture and the link to the share sheet', async ({ page }) => {
  const calls = await bootShare(page, { hero: 'missing' });
  await expect(picture(page)).toBeVisible();
  expect(await columnCount(page, RED)).toBe(0);
  expect(await columnCount(page, TILE)).toBeGreaterThan(200);  // the initials tile
  expect(await page.evaluate(() => window.__yrText)).toContain('OS');
  await page.locator('#year-recap-share button', { hasText: 'Share' }).click();
  await expect.poll(() => page.evaluate(() => window.__yrShared.length)).toBe(1);
  const d = await page.evaluate(() => window.__yrShared[0]);
  expect(d.keys).toEqual(['files', 'text', 'url']);
  expect(d.url).toBe(LINK);
  expect(d.files).toHaveLength(1);
  expect(d.files[0].name).toBe('wrotate-2026.jpg');
  expect(d.files[0].type).toBe('image/jpeg');
  expect(d.files[0].size).toBeGreaterThan(5000);
  await expect.poll(() => shareEvents(calls)).toEqual(['image']);
  await expect(story(page)).toBeVisible();
  await expect(slide(page)).toHaveAttribute('data-kind', 'summary');
});

test('a share sheet that takes no files gets the link alone', async ({ page }) => {
  const calls = await bootShare(page, { share: 'link' });
  await expect(picture(page)).toBeVisible();
  await page.locator('#year-recap-share button', { hasText: 'Share' }).click();
  await expect.poll(() => page.evaluate(() => window.__yrShared.length)).toBe(1);
  const d = await page.evaluate(() => window.__yrShared[0]);
  expect(d.keys).toEqual(['title', 'url']);
  expect(d.url).toBe(LINK);
  expect(d.title).toBe('My 2026 on the wrist');
  await expect.poll(() => shareEvents(calls)).toEqual(['link']);
});

test('no share sheet at all: Share copies the link', async ({ page }) => {
  const calls = await bootShare(page, { share: 'none' });
  await expect(picture(page)).toBeVisible();
  await page.locator('#year-recap-share button', { hasText: 'Share' }).click();
  await expect.poll(() => page.evaluate(() => window.__yrCopied)).toEqual([LINK]);
  await expect(page.locator('#toast')).toHaveText('Link copied!');
  await expect.poll(() => shareEvents(calls)).toEqual(['copy']);
});

// The Android app: its WebView has no share sheet, so the picture goes to the shell's.
const bridgeShares = (page) => page.evaluate(() => window.__yrBridge.map((m) => {
  const bin = atob(m.image);
  return { keys: Object.keys(m).sort(), text: m.text, size: bin.length,
    head: [0, 1, 2].map((i) => bin.charCodeAt(i)) };
}));

test('Android app: Share hands the picture (a JPEG, as base64) and the link to the app\'s share sheet', async ({ page }) => {
  const calls = await bootShare(page, { share: 'none', bridge: 'ok' });
  await expect(picture(page)).toBeVisible();
  await page.locator('#year-recap-share button', { hasText: 'Share' }).click();
  await expect.poll(() => shareEvents(calls)).toEqual(['app_image']);
  const sent = await bridgeShares(page);
  expect(sent).toHaveLength(1);
  expect(sent[0].keys).toEqual(['image', 'text']);
  expect(sent[0].head).toEqual([0xff, 0xd8, 0xff]);
  expect(sent[0].size).toBeGreaterThan(5000);
  expect(sent[0].text).toBe('My 2026 on the wrist ' + LINK);
  expect(await page.evaluate(() => window.__yrCopied)).toEqual([]);
  await expect(story(page)).toBeVisible();
});

test('Android app: when the app refuses the picture, Share copies the link as before', async ({ page }) => {
  const calls = await bootShare(page, { share: 'none', bridge: 'fail' });
  await expect(picture(page)).toBeVisible();
  await page.locator('#year-recap-share button', { hasText: 'Share' }).click();
  await expect.poll(() => page.evaluate(() => window.__yrCopied)).toEqual([LINK]);
  await expect(page.locator('#toast')).toHaveText('Link copied!');
  expect(await bridgeShares(page)).toHaveLength(1);
  await expect.poll(() => shareEvents(calls)).toEqual(['copy']);
});

test('Android app: a second tap while the link is still being fetched does not start a second share', async ({ page }) => {
  const calls = await bootShare(page, { share: 'none', bridge: 'ok' });
  await expect(picture(page)).toBeVisible();
  // A cold link: the cached token is gone and the read of it is slow.
  await page.route('**/rest/v1/recap_shares*', async r => {
    await new Promise(res => setTimeout(res, 500));
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ token: TOKEN }]) });
  });
  await page.evaluate(() => { _yearRecapShareLink = null; shareYearRecap(); shareYearRecap(); });
  await expect.poll(() => shareEvents(calls)).toEqual(['app_image']);
  await page.waitForTimeout(300);
  expect(await bridgeShares(page)).toHaveLength(1);
  expect(await page.evaluate(() => window.__yrCopied)).toEqual([]);
});

test('Android app without the share method (an older build): Share copies the link as before', async ({ page }) => {
  const calls = await bootShare(page, { share: 'none', bridge: 'old' });
  await expect(picture(page)).toBeVisible();
  await page.locator('#year-recap-share button', { hasText: 'Share' }).click();
  await expect.poll(() => page.evaluate(() => window.__yrCopied)).toEqual([LINK]);
  await expect(page.locator('#toast')).toHaveText('Link copied!');
  expect(await page.evaluate(() => window.__yrBridge)).toEqual([]);
  await expect.poll(() => shareEvents(calls)).toEqual(['copy']);
});

test('Copy link copies the public page link', async ({ page }) => {
  const calls = await bootShare(page);
  await page.locator('#year-recap-share button', { hasText: 'Copy link' }).click();
  await expect.poll(() => page.evaluate(() => window.__yrCopied)).toEqual([LINK]);
  await expect(page.locator('#toast')).toHaveText('Link copied!');
  expect(await page.evaluate(() => window.__yrShared.length)).toBe(0);
  await expect.poll(() => shareEvents(calls)).toEqual(['copy']);
});

test('no public hero and no type share yet: no tile, no "% of members" line, still a picture', async ({ page }) => {
  const recap = { ...SHARED, type_share: null, recap: { ...SHARED.recap, pub: {
    hero: { id: '', brand: '', name: '', image: null, private: true },
    numbers: [{ key: 'readings', value: 31 }, { key: 'kudos', value: 88 }], slides: [],
  } } };
  await bootShare(page, { recap });
  await expect(picture(page)).toBeVisible();
  const texts = await page.evaluate(() => window.__yrText);
  expect(texts).toContain('The Rotator');
  expect(texts).toContain('READINGS');
  expect(texts.join(' | ')).not.toMatch(/of members|Omega|Speedmaster/);
  expect(await columnCount(page, TILE)).toBe(0);
});

// ── The link preview picture (the public year page's og:image) ─────────────
const CARD_KEY = 'wr_year_card_' + TOKEN;
const JPEG_SOI = Buffer.from([0xff, 0xd8, 0xff]);

test('opening the story sends the link preview picture once: a JPEG named for the token, from pub only', async ({ page }) => {
  const calls = await bootShare(page);
  await expect.poll(() => calls.uploads.length).toBe(1);
  const up = calls.uploads[0];
  expect(up.method).toBe('POST');
  expect(new URL(up.url).pathname).toBe(`/storage/v1/object/year-cards/${TOKEN}.jpg`);
  expect(up.headers['x-upsert']).toBe('true');
  expect(up.body.toString('latin1')).toMatch(/name="cacheControl"\r\n\r\n300\r\n/);   // a form field beside the file
  // supabase-js sends a Blob as multipart form data: the one part is the JPEG.
  expect(up.body.includes(Buffer.from('Content-Type: image/jpeg'))).toBe(true);
  expect(up.body.includes(JPEG_SOI)).toBe(true);
  expect(up.body.length).toBeGreaterThan(5000);
  expect(up.body.length).toBeLessThan(400 * 1024);
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), CARD_KEY)).toBe('1');
  // What is written on it: the public year, never the private watch the member's own slides name.
  const texts = await page.evaluate(() => window.__yrPreviewText);
  for (const t of ['2026 ON THE WRIST', 'Test User', 'Omega Speedmaster', 'The Rotator', '12% of members',
    '1,214', 'WEARS', '-1.4 s/day', 'MOST ACCURATE', 'WRotate · wrotate.com']) expect(texts, t).toContain(t);
  expect(texts.join(' | ')).not.toMatch(/Secret|Nautilus|Patek/);
  // Closing and opening again on this device does not send it again.
  await page.locator('#year-recap-close').click();
  expect(await page.evaluate(() => openYearRecap('stats'))).toBe(true);
  await expect(story(page)).toBeVisible();
  await page.waitForTimeout(1000);
  expect(calls.uploads).toHaveLength(1);
});

// A watch with no privacy of its own follows the collection. In a close-friends
// collection the watches on the picture are not public, so nothing is sent.
test('a member whose collection is not public sends no link preview picture', async ({ page }) => {
  const calls = await bootShare(page, { collection: 'friends' });
  await expect(story(page)).toBeVisible();
  await page.waitForTimeout(1200);
  expect(calls.uploads).toHaveLength(0);
  expect(await page.evaluate((k) => localStorage.getItem(k), CARD_KEY)).toBeNull();
});

test('a failing upload is silent: the story and Share still work, and the next open tries again', async ({ page }) => {
  const warnings = [];
  page.on('console', m => { if (/link preview upload failed/.test(m.text())) warnings.push(m.text()); });
  const calls = await bootShare(page, { uploadFails: true });
  await expect.poll(() => calls.uploads.length).toBe(1);
  await expect.poll(() => warnings.length).toBe(1);
  expect(await page.evaluate((k) => localStorage.getItem(k), CARD_KEY)).toBeNull();
  await expect(page.locator('#toast')).not.toHaveClass(/\bshow\b/);
  await expect(story(page)).toBeVisible();
  await expect(slide(page)).toHaveAttribute('data-kind', 'summary');
  await expect(picture(page)).toBeVisible();
  await page.locator('#year-recap-share button', { hasText: 'Share' }).click();
  await expect.poll(() => page.evaluate(() => window.__yrShared.length)).toBe(1);
  expect((await page.evaluate(() => window.__yrShared[0])).url).toBe(LINK);
  await expect.poll(() => shareEvents(calls)).toEqual(['image']);
  // Tried again the next time the story opens.
  await page.locator('#year-recap-close').click();
  expect(await page.evaluate(() => openYearRecap('stats'))).toBe(true);
  await expect.poll(() => calls.uploads.length).toBe(2);
});

test('a hero no longer public in the collection: no picture is sent, and the story and Share still work', async ({ page }) => {
  const recap = { ...SHARED, recap: { ...SHARED.recap, pub: { ...SHARED.recap.pub, hero: W('gone-1', 'Omega', 'Speedmaster', HERO_URL) } } };
  const calls = await bootShare(page, { recap });
  await expect(picture(page)).toBeVisible();
  await page.locator('#year-recap-share button', { hasText: 'Share' }).click();
  await expect.poll(() => page.evaluate(() => window.__yrShared.length)).toBe(1);
  await page.waitForTimeout(800);
  expect(calls.uploads).toHaveLength(0);
  expect(await page.evaluate((k) => localStorage.getItem(k), CARD_KEY)).toBeNull();
});

test('a go link that arrives while the story is open closes it first', async ({ page }) => {
  const calls = await boot(page);
  await expect(story(page)).toBeVisible();
  await page.keyboard.press('ArrowRight');
  // What the native shells do on a running app when an email or push button names a screen.
  expect(await page.evaluate(() => runGoLink('open_collection'))).toBe(true);
  await expect(story(page)).toBeHidden();
  await expect.poll(() => calls.events.find(e => e.event === 'year_recap_close')?.meta)
    .toEqual({ index: 1, kind: 'numbers', of: KINDS.length });
  // The destination is in front, not underneath.
  await expect(page.locator('#page-collection')).toBeVisible();
  // A key that is not a destination changes nothing.
  expect(await page.evaluate(() => openYearRecap('stats'))).toBe(true);
  expect(await page.evaluate(() => runGoLink('not_a_key'))).toBe(false);
  await expect(story(page)).toBeVisible();
});

// An email's Button action (or any ?go= link) can name the story itself. The
// link lands before the year has loaded (here the arms are slow too): the open
// waits for the year, and counts as a link, not as the open-by-itself.
test('a go link to the story that lands before the year opens it once the year is in', async ({ page }) => {
  const calls = await boot(page, { query: '?go=open_year_recap', expDelay: [2500] });
  await page.waitForTimeout(900);              // past the go link's own delay; the year is not in yet
  expect(calls.get).toBe(0);
  await expect(story(page)).toBeHidden();
  await expect.poll(() => calls.get, { timeout: 8000 }).toBe(1);
  await expect(story(page)).toBeVisible();
  await expect(slide(page)).toHaveAttribute('data-kind', 'cover');
  // The dialog's name comes from the year constant when it opens.
  await expect(story(page)).toHaveAttribute('aria-label', 'Your 2026 on the wrist');
  await expect.poll(() => calls.events.map(e => [e.event, e.meta.source])).toEqual([['year_recap_open', 'link']]);
  await expect.poll(() => calls.seen).toBe(1);
  expect(new URL(page.url()).searchParams.get('go')).toBeNull();
});

test('a go link to the story for a member with no year does nothing', async ({ page }) => {
  const calls = await boot(page, { query: '?go=open_year_recap', arm: null });
  await page.waitForTimeout(1200);
  await expect(story(page)).toBeHidden();
  expect(calls.get).toBe(0);
  expect(calls.events).toEqual([]);
  await expect(page.locator('#feed-list')).toBeVisible();
});

// ── The two other ways in: the feed card and the Stats row ──────────────────
// The card is an ordinary promo slot whose button opens the story; it waits
// for the member's year. The Stats row has no end date.
const PROMO_CFG = {
  enabled: true, first_position: 0, repeat_every: 0, max_per_session: 2,
  default_max_impressions: 3, suppress_after_modal: false,
};
const PROMO = (o) => ({
  kind: 'authored', audience: 'all', priority: 0, status: 'active', variant: 'band', size: 'prompt',
  starts_at: null, ends_at: null, max_impressions: null, images: [], image_url: null, translations: {},
  created_at: '2026-12-01T00:00:00Z', updated_at: null, ...o,
});
const YEAR_SLOT = PROMO({
  id: 'yr-card', eyebrow: '2026', heading: 'Your 2026 on the wrist',
  body: 'Your year in watches is ready. You can also find it any time in Stats.',
  cta_label: 'See your year', cta_action: 'open_year_recap',
});
const OTHER_SLOT = PROMO({ id: 'other-card', heading: 'Rank your collection', cta_label: 'Start ranking', cta_action: 'open_ranking_game' });
const entry = (page) => page.locator('#year-recap-entry');
async function openStats(page) {
  await page.click('nav button[data-page="stats"]');
  await expect(page.locator('#page-stats')).toBeVisible();
}

test('Stats: the row is there with the year, and Open opens the story though it was already seen', async ({ page }) => {
  const calls = await boot(page, { recap: { ...RECAP, seen: true } });
  await expect.poll(() => calls.get).toBe(1);
  await page.waitForTimeout(800);
  await expect(story(page)).toBeHidden();
  await openStats(page);
  await expect(entry(page)).toBeVisible();
  await expect(entry(page)).toContainText('Your 2026 on the wrist');
  // The first thing on the Stats page, above the period filters.
  expect(await page.evaluate(() => { const e = document.getElementById('year-recap-entry'); return [e.parentElement.id, e.previousElementSibling, e.nextElementSibling.className]; }))
    .toEqual(['page-stats', null, 'stats-top']);
  await entry(page).getByRole('button', { name: 'Open' }).click();
  await expect(story(page)).toBeVisible();
  await expect(slide(page)).toHaveAttribute('data-kind', 'cover');
  await expect.poll(() => calls.events.map(e => [e.event, e.meta.source])).toEqual([['year_recap_open', 'stats']]);
  expect(calls.seen).toBe(0);              // already seen: nothing to tell the server
});

test('Stats: a year that arrives while Stats is showing brings the row in', async ({ page }) => {
  const calls = await boot(page, { recap: { ...RECAP, seen: true }, expDelay: [2500] });
  await openStats(page);
  expect(calls.get).toBe(0);
  await expect(entry(page)).toBeHidden();
  await expect.poll(() => calls.get, { timeout: 8000 }).toBe(1);
  await expect(entry(page)).toBeVisible();
});

test('Stats: no year, no row (and no Help entry or What\'s New note about it)', async ({ page }) => {
  await boot(page, { arm: null });
  await openStats(page);
  await page.waitForTimeout(800);
  await expect(entry(page)).toBeHidden();
  await expect(page.locator('#help-year-recap')).toHaveClass(/\bhidden\b/);
  await expect(page.locator('#wn-year-recap')).toHaveClass(/\bhidden\b/);
});

test('Help and What\'s New: the story\'s entries arrive with the year, and the note lights the dot', async ({ page }) => {
  const calls = await boot(page, { recap: { ...RECAP, seen: true }, expDelay: [2500] });
  expect(calls.get).toBe(0);
  await expect(page.locator('#wn-year-recap')).toHaveClass(/\bhidden\b/);
  // The member has read every note they can see so far.
  await page.evaluate(() => { localStorage.setItem('wristlog_wn_seen', wnVersion()); updateWnBadge(); });
  await expect(page.locator('#wn-dot')).toBeHidden();
  await expect.poll(() => calls.get, { timeout: 8000 }).toBe(1);
  await expect(page.locator('#wn-year-recap')).not.toHaveClass(/\bhidden\b/);
  await expect(page.locator('#help-year-recap')).not.toHaveClass(/\bhidden\b/);
  await expect(page.locator('#wn-dot')).toBeVisible();
  await page.evaluate(() => showHelpPage());
  await expect(page.locator('#help-year-recap')).toBeVisible();
  await expect(page.locator('#help-year-recap')).toContainText('Year on the Wrist');
});

// The dot for a member who already read the year's note: on the next loads the
// note is hidden until the year arrives (or for good, if the read fails), and
// that is not news. Watched by sampling while the year's read is out.
async function dotNeverShows(page, until) {
  const shown = [];
  while (!(await until())) {
    shown.push(await page.evaluate(() => !document.getElementById('wn-dot').classList.contains('hidden')));
    await page.waitForTimeout(100);
  }
  return shown.filter(Boolean).length;
}
async function readEveryNote(page) {
  await expect(page.locator('#wn-year-recap')).not.toHaveClass(/\bhidden\b/);
  await page.evaluate(() => openWhatsNew());
  await page.evaluate(() => closeWhatsNew());
  await expect(page.locator('#wn-dot')).toBeHidden();
}

test('What\'s New: a member who read the year\'s note sees no dot while the year loads', async ({ page }) => {
  const calls = await boot(page, { recap: { ...RECAP, seen: true } });
  await expect.poll(() => calls.get).toBe(1);
  await readEveryNote(page);
  calls.getDelay = 3000;
  await page.reload();
  await waitForAppBoot(page);
  expect(await dotNeverShows(page, async () => calls.get >= 2 && await page.evaluate(() => _yearRecapLoaded))).toBe(0);
  await expect(page.locator('#wn-year-recap')).not.toHaveClass(/\bhidden\b/);
  await page.waitForTimeout(300);
  await expect(page.locator('#wn-dot')).toBeHidden();
});

test('What\'s New: a failed year read leaves no dot, and opening What\'s New then does not un-read the note', async ({ page }) => {
  const calls = await boot(page, { recap: { ...RECAP, seen: true } });
  await expect.poll(() => calls.get).toBe(1);
  await readEveryNote(page);
  // Next load: the year's read fails.
  calls.getFails = true;
  await page.reload();
  await waitForAppBoot(page);
  await expect.poll(() => calls.get).toBeGreaterThanOrEqual(2);
  await page.waitForTimeout(800);
  await expect(page.locator('#wn-year-recap')).toHaveClass(/\bhidden\b/);
  await expect(page.locator('#wn-dot')).toBeHidden();
  await page.evaluate(() => { openWhatsNew(); closeWhatsNew(); });
  // The load after: the year is back, and so is the note they had read.
  calls.getFails = false;
  const before = calls.get;
  await page.reload();
  await waitForAppBoot(page);
  expect(await dotNeverShows(page, async () => calls.get > before && await page.evaluate(() => _yearRecapLoaded))).toBe(0);
  await expect(page.locator('#wn-year-recap')).not.toHaveClass(/\bhidden\b/);
  await page.waitForTimeout(300);
  await expect(page.locator('#wn-dot')).toBeHidden();
});

test('feed: the year card waits for the year, then its button opens the story', async ({ page }) => {
  const calls = await boot(page, { recap: { ...RECAP, seen: true }, expDelay: [2500], slots: [YEAR_SLOT, OTHER_SLOT] });
  // The feed and its other card are in before the year is.
  await expect(page.locator('#promocard-other-card')).toBeVisible();
  expect(calls.get).toBe(0);
  await expect(page.locator('#promocard-yr-card')).toHaveCount(0);
  await expect.poll(() => calls.get, { timeout: 8000 }).toBe(1);
  const card = page.locator('#promocard-yr-card');
  await expect(card).toBeVisible();
  await expect(card).toContainText('Your 2026 on the wrist');
  await card.locator('[data-promo-cta]').click();
  await expect(story(page)).toBeVisible();
  await expect(slide(page)).toHaveAttribute('data-kind', 'cover');
  await expect.poll(() => calls.events.map(e => [e.event, e.meta.source])).toEqual([['year_recap_open', 'card']]);
});

test('feed: without a year the card never shows; the other card does', async ({ page }) => {
  await boot(page, { arm: null, slots: [YEAR_SLOT, OTHER_SLOT] });
  await expect(page.locator('#promocard-other-card')).toBeVisible();
  await page.waitForTimeout(800);
  await expect(page.locator('#promocard-yr-card')).toHaveCount(0);
});

// ── The look pass (2026-12-05) ──────────────────────────────────────────────
// Screenshots of the finished story showed "1 watches measured", "0 ticks
// listened to", "31%" in Turkish word order and watch names cut to one line.
async function goTo(page, kind) {
  for (let i = 0; i < 20 && (await slide(page).getAttribute('data-kind')) !== kind; i++) await page.keyboard.press('ArrowRight');
  await expect(slide(page)).toHaveAttribute('data-kind', kind);
}
const captions = (page) => slide(page).locator('.yr-stat .promo-recap-cover-line').allInnerTexts();

test('a count of one reads singular, and a count of 0 is not shown', async ({ page }) => {
  const recap = { ...RECAP, recap: { ...RECAP.recap, slides: [
    { kind: 'numbers', wears: 12, days: 1, watches: 1 },
    { kind: 'arrivals', count: 1, watches: [W('d', 'Tudor', 'Black Bay 58')] },
    { kind: 'bench', readings: 2, watches: 1, ticks: 0 },
    { kind: 'kudos', received: 3, given: 1, post: null },
  ] } };
  await boot(page, { recap });
  await expect(story(page)).toBeVisible();
  await goTo(page, 'numbers');
  expect(await captions(page)).toEqual(['wears', 'day logged', 'watch worn']);
  await goTo(page, 'arrivals');
  await expect(slide(page)).toContainText('Watch you added this year');
  await goTo(page, 'bench');
  expect(await captions(page)).toEqual(['readings saved', 'watch measured']);
  await expect(slide(page).locator('[data-yr-count="0"]')).toHaveCount(0);
  await goTo(page, 'kudos');
  await expect(slide(page)).toContainText('1 like given');
  // The summary rows follow their numbers too.
  await goTo(page, 'summary');
  expect(await slide(page).locator('.promo-recap-row > span').allInnerTexts())
    .toEqual(['Wears', 'Day logged', 'Watch worn', 'Watch added', 'Readings saved', 'Likes received']);
});

test('more than one stays plural; one tick is one tick', async ({ page }) => {
  const recap = { ...RECAP, recap: { ...RECAP.recap, slides: [
    { kind: 'numbers', wears: 214, days: 198, watches: 7 },
    { kind: 'bench', readings: 31, watches: 5, ticks: 1 },
  ] } };
  await boot(page, { recap });
  await goTo(page, 'numbers');
  expect(await captions(page)).toEqual(['wears', 'days logged', 'watches worn']);
  await goTo(page, 'bench');
  expect(await captions(page)).toEqual(['readings saved', 'watches measured', 'tick listened to']);
});

for (const [lang, share, caption, type] of [
  ['tr', '%31', 'kullanımlarındaki payı', 'Üyelerin %12 kadarı bu tipte'],
  ['fr', '31 %', 'de vos ports', '12 % des membres ont ce type'],
  ['de', '31 %', 'deiner Trageeinträge', '12 % der Mitglieder haben diesen Typ'],
  ['es', '31%', 'de tus usos', '12% de los miembros obtuvo este tipo'],
]) {
  test(`${lang}: the top brand's share is written the language's way, like its type line`, async ({ page }) => {
    await page.addInitScript((l) => localStorage.setItem('wr_lang', l), lang);
    const recap = { ...RECAP, recap: { ...RECAP.recap, slides: [
      { kind: 'numbers', wears: 214, days: 198, watches: 7 },
      { kind: 'brands', brand: 'Rolex', share: 31, basis: 'wears' },
    ] } };
    await boot(page, { recap });
    await goTo(page, 'brands');
    await expect(slide(page).locator('.yr-stat .promo-recap-streak')).toHaveText(share);
    await expect(slide(page).locator('.yr-stat .promo-recap-cover-line')).toHaveText(caption);
    await goTo(page, 'type');
    await expect(slide(page).locator('.promo-recap-hero-sub')).toHaveText(type);
  });
}

test('tr: the numbers slide and the summary rows name the watches the same way', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('wr_lang', 'tr'));
  await boot(page);
  await goTo(page, 'numbers');
  expect((await captions(page))[2]).toBe('takılan saat');
  await goTo(page, 'summary');
  await expect(slide(page).locator('.promo-recap-row > span').nth(2)).toHaveText('Takılan saat');
});

test('tr: a number is followed by a singular noun on the arrivals slide', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('wr_lang', 'tr'));
  const recap = { ...RECAP, recap: { ...RECAP.recap, slides: [
    { kind: 'numbers', wears: 214, days: 198, watches: 7 },
    { kind: 'arrivals', count: 3, watches: [W('d', 'Tudor', 'Black Bay 58')] },
  ] } };
  await boot(page, { recap });
  await goTo(page, 'arrivals');
  await expect(slide(page).locator('.promo-recap-slide-lbl')).toHaveText('Bu yıl eklenenler');
  await expect(slide(page).locator(':scope > .promo-recap-cover-line')).toHaveText('Bu yıl eklediğin saat');
});

test('a long watch name wraps to two lines, and the lines under the names stay level', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const long = (id, brand, name) => W(id, brand, name);
  const recap = { ...RECAP, recap: { ...RECAP.recap, slides: [
    { kind: 'numbers', wears: 214, days: 198, watches: 7 },
    { kind: 'top', top: [
      { watch: long('a', 'Rolex', 'Submariner Date'), days: 9 },
      { watch: long('b', 'Rolex', 'GMT-Master II'), days: 8 },
      { watch: long('c', 'Tudor', 'Black Bay Fifty-Eight Navy Blue Edition Extra Long Name'), days: 7 },
    ] },
    { kind: 'arrivals', count: 6, watches: [
      long('d', 'Tudor', 'Black Bay Fifty-Eight'), long('e', 'Omega', 'Speedmaster Professional'), long('f', 'Casio', 'G-Shock'),
      long('g', 'Cartier', 'Santos de Cartier'), long('h', 'Zenith', 'Chronomaster Sport'), long('i', 'Rolex', 'Submariner Date'),
    ] },
  ] } };
  await boot(page, { recap });
  for (const kind of ['top', 'arrivals']) {
    await goTo(page, kind);
    const m = await slide(page).evaluate((el) => [...el.querySelectorAll('.promo-recap-podium-item')].map((it) => {
      const name = it.querySelector('.promo-recap-podium-name'), foot = it.querySelector('.promo-recap-podium-count');
      const lh = parseFloat(getComputedStyle(name).lineHeight);
      return { lines: Math.round(name.getBoundingClientRect().height / lh), cut: name.scrollHeight > name.clientHeight + 1, footTop: Math.round(foot.getBoundingClientRect().top), text: name.textContent };
    }));
    // "Black Bay Fifty-Eight" wraps whole; the name too long for two lines is cut after the second.
    const bb = m.find((x) => x.text === 'Black Bay Fifty-Eight');
    if (bb) { expect(bb.lines, kind).toBe(2); expect(bb.cut, kind).toBe(false); }
    expect(Math.max(...m.map((x) => x.lines)), kind).toBe(2);
    const rows = kind === 'top' ? [m] : [m.slice(0, 3), m.slice(3)];
    for (const row of rows) expect(new Set(row.map((x) => x.footTop)).size, `${kind} foot lines level`).toBe(1);
  }
});

test('the close button\'s keyboard focus ring stays clear of the progress bars', async ({ page }) => {
  await boot(page);
  await expect(story(page)).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#year-recap-close')).toBeFocused();
  const gap = await page.evaluate(() => {
    const btn = document.getElementById('year-recap-close'), bars = document.getElementById('year-recap-bars');
    const cs = getComputedStyle(btn);
    const ring = parseFloat(cs.outlineWidth) + parseFloat(cs.outlineOffset);   // how far the ring reaches past the button
    return btn.getBoundingClientRect().top - ring - bars.getBoundingClientRect().bottom;
  });
  expect(gap).toBeGreaterThan(0);
});

// The last slide with everything on it (six rows, the picture, both buttons)
// fits a phone without scrolling; on a very short screen it scrolls inside its
// own box, below the bars and the close button, with nothing cut off at either end.
const SIX = {
  ...SHARED,
  recap: {
    ...SHARED.recap,
    slides: [
      { kind: 'numbers', wears: 214, days: 198, watches: 7 },
      { kind: 'arrivals', count: 3, watches: [W('d', 'Tudor', 'Black Bay 58')] },
      { kind: 'bench', readings: 31, watches: 5, ticks: 412345 },
      { kind: 'kudos', received: 88, given: 120, post: null },
    ],
  },
};
const summaryBoxes = (page) => page.evaluate(() => {
  const r = (el) => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right }; };
  const s = document.getElementById('year-recap-slide');
  const btns = [...document.querySelectorAll('#year-recap-share button')].filter((b) => b.offsetParent !== null);   // not a hidden Stop sharing
  return {
    slide: r(s), scroll: s.scrollHeight, client: s.clientHeight, vh: innerHeight, vw: innerWidth,
    close: r(document.getElementById('year-recap-close')), bars: r(document.getElementById('year-recap-bars')),
    kids: [...s.children].flatMap((c) => (getComputedStyle(c).display === 'contents' ? [...c.children] : [c])).map(r), rows: [...s.querySelectorAll('.promo-recap-row')].map(r), buttons: btns.map(r),
  };
});
// German and Turkish carry the longest row labels and button words. The
// arrivals row's label proves the language loaded before anything is measured.
for (const [w, h, lang, added] of [
  [390, 844, 'en', 'Watches added'], [375, 667, 'en', 'Watches added'],
  [375, 667, 'de', 'Hinzugefügte Uhren'], [375, 667, 'tr', 'Eklenen saat'],
]) {
  test(`the six-row summary fits a ${w}x${h} screen in ${lang}: nothing scrolls, overlaps or hides under the bars`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    if (lang !== 'en') await page.addInitScript((l) => localStorage.setItem('wr_lang', l), lang);
    await bootShare(page, { recap: SIX });
    await expect(picture(page)).toBeVisible();
    // The tallest case: the note under the buttons with Stop sharing in it.
    await expect(page.locator('#year-recap-stop')).toBeVisible();
    await expect(slide(page).locator('.promo-recap-row')).toHaveCount(6);
    await expect(slide(page).locator('.promo-recap-row > span', { hasText: added })).toHaveText(added);
    const m = await summaryBoxes(page);
    expect(m.scroll, `content ${m.scroll}px in a ${m.client}px box`).toBeLessThanOrEqual(m.client + 1);
    expect(m.slide.top).toBeGreaterThanOrEqual(m.close.bottom - 1);
    for (const [i, k] of m.kids.entries()) {
      expect(k.top, `child ${i} top`).toBeGreaterThanOrEqual(m.slide.top - 1);
      expect(k.bottom, `child ${i} bottom`).toBeLessThanOrEqual(m.slide.bottom + 1);
      if (i) expect(m.kids[i - 1].bottom, `child ${i - 1} runs into ${i}`).toBeLessThanOrEqual(k.top + 1);
    }
    for (const b of [...m.rows, ...m.buttons]) {
      expect(b.top).toBeGreaterThanOrEqual(m.slide.top - 1);
      expect(b.bottom).toBeLessThanOrEqual(Math.min(m.slide.bottom, m.vh) + 1);
      expect(b.left).toBeGreaterThanOrEqual(0);
      expect(b.right).toBeLessThanOrEqual(m.vw);
    }
  });
}

test('a summary too tall for the screen scrolls inside its box, from its first line to its last', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 480 });
  await bootShare(page, { recap: SIX });
  await expect(picture(page)).toBeVisible();
  let m = await summaryBoxes(page);
  expect(m.scroll).toBeGreaterThan(m.client);                         // it really does not fit
  expect(m.slide.top).toBeGreaterThanOrEqual(m.close.bottom - 1);      // the box starts below the close button
  expect(m.kids[0].top).toBeGreaterThanOrEqual(m.slide.top - 1);       // the heading is not cut at the top
  await slide(page).evaluate((s) => { s.scrollTop = s.scrollHeight; });
  m = await summaryBoxes(page);
  const last = m.kids[m.kids.length - 1];
  expect(last.bottom).toBeLessThanOrEqual(m.slide.bottom + 1);         // nor the last row at the bottom
  expect(m.slide.bottom).toBeLessThanOrEqual(m.vh + 1);
});

// A year with no summary rows (no numbers, arrivals, readings or kudos slide):
// the heading, the picture and the buttons sit in the middle, not at the foot.
test('a summary with no rows is centred in its box', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const recap = { ...SHARED, recap: { ...SHARED.recap, slides: [
    { kind: 'comeback', watch: W('c', 'Rolex', 'Explorer'), gapDays: 143 },
    { kind: 'brands', brand: 'Rolex', share: 46, basis: 'collection' },
  ] } };
  await bootShare(page, { recap });
  await expect(picture(page)).toBeVisible();
  await expect(slide(page).locator('.promo-recap-row')).toHaveCount(0);
  const m = await summaryBoxes(page);
  expect(m.scroll).toBeLessThanOrEqual(m.client + 1);
  const above = m.kids[0].top - m.slide.top, below = m.slide.bottom - m.kids[m.kids.length - 1].bottom;
  expect(Math.abs(above - below), `space above ${above}px, below ${below}px`).toBeLessThanOrEqual(2);
});

// ── Weekly fixes 2026-12-06 ──────────────────────────────────────────────────

test('on the cover any tap goes on: a left-side tap is not a dead tap', async ({ page }) => {
  await boot(page);
  await expect(slide(page)).toHaveAttribute('data-kind', 'cover');
  await expect(slide(page)).toContainText('Tap to continue · tap the left side to go back');
  await tap(page, 'left');
  await expect(slide(page)).toHaveAttribute('data-kind', 'numbers');
  // From the second slide on, left is back.
  await tap(page, 'left');
  await expect(slide(page)).toHaveAttribute('data-kind', 'cover');
});

test('a right-side tap on the last slide closes the story; a tap on the share block does not', async ({ page }) => {
  await boot(page);
  await goTo(page, 'summary');
  // The screen's bottom corners: clear of the picture, the buttons and the rows.
  const { width, height } = page.viewportSize();
  const corner = (side) => page.mouse.click(side === 'right' ? width - 5 : 5, height - 5);
  await page.locator('.yr-share-note').click({ position: { x: 5, y: 5 } });
  await expect(story(page)).toBeVisible();
  await expect(slide(page)).toHaveAttribute('data-kind', 'summary');
  await corner('left');
  await expect(slide(page)).toHaveAttribute('data-kind', 'type');
  await page.keyboard.press('ArrowRight');
  await expect(slide(page)).toHaveAttribute('data-kind', 'summary');
  await corner('right');
  await expect(story(page)).toBeHidden();
  // It was seen to the end: no "it is in Stats" toast.
  await expect(page.locator('#toast')).not.toContainText('Your year is in Stats');
});

test('closed early after opening by itself: a toast says where it lives; not when opened from Stats', async ({ page }) => {
  await boot(page);
  await expect(story(page)).toBeVisible();
  await tap(page, 'right');
  await page.locator('#year-recap-close').click();
  await expect(page.locator('#toast')).toHaveText('Your year is in Stats whenever you want it.');
  await page.evaluate(() => { document.getElementById('toast').className = 'toast'; document.getElementById('toast').textContent = ''; });
  await page.evaluate(() => openYearRecap('stats'));
  await expect(story(page)).toBeVisible();
  await page.locator('#year-recap-close').click();
  await expect(story(page)).toBeHidden();
  await expect(page.locator('#toast')).toHaveText('');
});

test('the story says "likes" everywhere, never "kudos"', async ({ page }) => {
  await boot(page, { recap: FULL });
  await goTo(page, 'kudos');
  await expect(slide(page)).toContainText('Likes');
  await expect(slide(page)).toContainText('likes received');
  await expect(slide(page)).toContainText('120 likes given');
  await goTo(page, 'fan');
  await expect(slide(page)).toContainText('19 likes this year');
  await goTo(page, 'type');
  await expect(slide(page)).toContainText('12% of members got this type');
  await goTo(page, 'summary');
  await expect(slide(page)).toContainText('Likes received');
  for (const kind of FULL_KINDS) {
    await page.evaluate((k) => { const st = _yearRecapStory; st.index = st.deck.findIndex((s) => s.kind === k); renderYearRecapSlide(); }, kind);
    expect((await slide(page).innerText()).toLowerCase(), kind).not.toContain('kudos');
  }
});

test('the share slide says the link is public; Stop sharing takes the picture and the link down', async ({ page }) => {
  const calls = await boot(page);
  await goTo(page, 'summary');
  await expect(page.locator('.yr-share-note')).toContainText('The link opens a public page of your year. Private watches are never named.');
  const stop = page.locator('#year-recap-stop');
  await expect(stop).toBeVisible();
  await stop.click();
  await expect(page.locator('#toast')).toHaveText('Sharing stopped. The old link no longer works.');
  // The picture first (the storage rule reads the link's row), then the row, this member's year only.
  expect(calls.cardDeletes).toEqual([{ prefixes: [TOKEN + '.jpg'] }]);
  expect(calls.shareDeletes).toHaveLength(1);
  expect(calls.shareDeletes[0]).toContain('period=eq.2026');
  expect(calls.shareDeletes[0]).toContain('user_id=eq.' + FAKE_USER.id);
  await expect(stop).toBeHidden();
  await expect(story(page)).toBeVisible();
  expect(calls.events.map(e => e.event)).toContain('year_recap_share_stopped');
  // Copy link afterwards makes a NEW link (32 hex characters), and Stop sharing is offered again.
  await page.evaluate(() => { navigator.clipboard.writeText = async (t) => { window.__copied = t; }; });
  await page.getByRole('button', { name: 'Copy link' }).click();
  await expect.poll(() => calls.shareInserts.length).toBe(1);
  expect(calls.shareInserts[0].token).toMatch(/^[0-9a-f]{32}$/);
  expect(calls.shareInserts[0].token).not.toBe(TOKEN);
  expect(await page.evaluate(() => window.__copied)).toContain('?t=' + calls.shareInserts[0].token);
  await expect(stop).toBeVisible();
});

test('Stop sharing that fails says so and leaves the link as it was', async ({ page }) => {
  const calls = await boot(page);
  calls.stopFails = true;
  await goTo(page, 'summary');
  await page.locator('#year-recap-stop').click();
  await expect(page.locator('#toast')).toHaveText('Could not stop sharing. Try again in a moment.');
  await expect(page.locator('#year-recap-stop')).toBeVisible();
  expect(await page.evaluate(() => _yearRecapShareLink && _yearRecapShareLink.token)).toBe(TOKEN);
});

test('a member who has shared nothing is not offered Stop sharing until they share or copy', async ({ page }) => {
  await boot(page, { noLink: true });
  await goTo(page, 'summary');
  await expect(page.locator('.yr-share-note')).toBeVisible();
  await expect(page.locator('#year-recap-stop')).toBeHidden();
  await page.evaluate(() => { navigator.clipboard.writeText = async () => {}; });
  await page.getByRole('button', { name: 'Copy link' }).click();
  await expect(page.locator('#year-recap-stop')).toBeVisible();
});

test('a second Share tap behind an open share sheet does not copy the link', async ({ page }) => {
  await boot(page);
  await goTo(page, 'summary');
  await page.evaluate(() => {
    window.__copies = 0;
    navigator.clipboard.writeText = async () => { window.__copies++; };
    navigator.canShare = () => false;
    navigator.share = async () => { const e = new Error('busy'); e.name = 'InvalidStateError'; throw e; };
  });
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.__copies)).toBe(0);
  await expect(page.locator('#toast')).not.toContainText('Link copied');
});

test('a link read that lands after the last slide is drawn still brings Stop sharing in', async ({ page }) => {
  await boot(page);
  await goTo(page, 'summary');
  // As if the slide had been drawn before the token arrived.
  await page.evaluate(() => { document.getElementById('year-recap-stop').classList.add('hidden'); yearRecapSyncStop(); });
  await expect(page.locator('#year-recap-stop')).toBeVisible();
});

// The launch email's button. A member who has already seen the story gets no
// open-by-itself, so the link has to open it: /p/go/ is the form the shipped
// apps pass through to the page (p/go/index.html).
test('the email link /p/go/?go=open_year_recap opens the story for a member who has already seen it', async ({ page }) => {
  const calls = await boot(page, { path: '/p/go/', query: '?go=open_year_recap', recap: { ...RECAP, seen: true } });
  await expect(story(page)).toBeVisible({ timeout: 8000 });
  await expect.poll(() => calls.events.map(e => [e.event, e.meta.source])).toEqual([['year_recap_open', 'link']]);
  expect(new URL(page.url()).pathname).toBe('/');
});

// A home card normally stands down for the session once a pop-up (the daily fun
// fact, a badge) has taken the screen. The year card does not: it runs for three
// weeks once a year, and the daily fact would hide it in most sessions.
test('feed: the year card stays after a pop-up, and comes back on a re-render', async ({ page }) => {
  await boot(page, { recap: { ...RECAP, seen: true }, slots: [YEAR_SLOT] });
  const card = page.locator('#promocard-yr-card');
  await expect(card).toBeVisible({ timeout: 8000 });
  await page.evaluate(() => {
    _promoConfig.suppress_after_modal = true;
    _promoImpressed.delete('yr-card');     // as if it had not been looked at yet: the case a pop-up retracts
    notePromoModalShown();
  });
  await expect(card).toBeVisible();
  await page.evaluate(() => { document.getElementById('promocard-yr-card').remove(); injectPromoCards(); });
  await expect(card).toBeVisible();
});
