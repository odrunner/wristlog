import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, navigateTo, SAMPLE_WATCHES, SAMPLE_LOGS } from './helpers.js';

// A member owned two Patek Aquanaut Travel Times (blue and black dial) stored with the same
// brand, model and reference. A private nickname tells them apart on the owner's own screens,
// and when photo recognition lands on that model the app asks which one instead of guessing.

const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/AP+AAAAAElFTkSuQmCC',
  'base64'
);
const tinyFile = { name: 'wrist.png', mimeType: 'image/png', buffer: PNG_1x1 };
const W = (id, extra = {}) => ({ ...SAMPLE_WATCHES[0], id, brand: 'Patek Philippe', name: 'Aquanaut Travel Time', ref: '5164A-001', ...extra });
const PATEKS = [SAMPLE_WATCHES[0], W('pp-blue', { nickname: 'Blue dial', created_at: '2026-12-09T23:14:00Z' }), W('pp-black', { created_at: '2026-12-10T04:41:00Z' })];
const IDENTIFIED = { watches: [{ brand: 'Patek Philippe', model: 'Aquanaut Travel Time', reference: '5164A-001', confidence: 'high' }] };

async function boot(page, watches) {
  await mockSupabase(page, { watches, logs: SAMPLE_LOGS });
  await page.route('**/functions/v1/identify-watch', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(IDENTIFIED) }));
  await page.route('**/storage/v1/object/**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ Key: 'media/x.jpg' }) }));
  const inserts = [];
  await page.route('**/rest/v1/logs*', async (route) => {
    if (route.request().method() === 'POST') {
      try { inserts.push(JSON.parse(route.request().postData() || '{}')); } catch { /* ignore */ }
      return route.fulfill({ status: 201, contentType: 'application/json', body: '[]' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
  return inserts;
}

test('a saved nickname shows on the card and in the edit form', async ({ page }) => {
  await boot(page, PATEKS);
  await navigateTo(page, 'collection');
  await expect(page.locator('#page-collection')).toContainText('Aquanaut Travel Time · Blue dial');
  await page.evaluate(() => openEditWatch('pp-blue'));
  await expect(page.locator('#w-nickname')).toHaveValue('Blue dial');
});

test('new post: a photo of one of two look-alikes asks which one, and Post waits for the answer', async ({ page }) => {
  const inserts = await boot(page, PATEKS);
  await page.evaluate(() => openNewPost());
  await page.locator('#np-photo-input').setInputFiles(tinyFile);
  const sug = page.locator('#np-watch-suggestion');
  await expect(sug).toContainText('Which Aquanaut Travel Time is this?');
  const tiles = sug.locator('.which-tile');
  await expect(tiles).toHaveCount(2);
  // The nickname labels one; the day it was added labels the one without.
  await expect(tiles.nth(0)).toContainText(/Blue dial|Added/);
  await expect(sug).toContainText('Blue dial');
  await expect(sug).toContainText('Added Dec 10, 2026');
  expect(await page.evaluate(() => npIdentifiedWatchId), 'nothing tagged on a guess').toBeNull();

  await page.evaluate(() => { document.getElementById('np-body').value = 'which one'; });
  await page.locator('#new-post-modal .btn-primary').click();
  await expect(page.getByText('Tap which watch is in your photo')).toBeVisible();
  expect(inserts).toHaveLength(0);

  await sug.locator('.which-tile[data-watch-id="pp-black"]').click();
  await expect(sug.locator('.which-tile.selected')).toHaveAttribute('data-watch-id', 'pp-black');
  await page.locator('#new-post-modal .btn-primary').click();
  await expect.poll(() => inserts.length, { timeout: 15_000 }).toBeGreaterThan(0);
  expect(inserts[0].watch_id).toBe('pp-black');
});

// 2026-12-13: with the photo gone the question stayed and went on refusing the post.
test('new post: removing the photo drops the which-one question, and a text post goes through', async ({ page }) => {
  const inserts = await boot(page, PATEKS);
  await page.evaluate(() => openNewPost());
  await page.locator('#np-photo-input').setInputFiles(tinyFile);
  const sug = page.locator('#np-watch-suggestion');
  await expect(sug.locator('.which-tile')).toHaveCount(2);
  await page.evaluate(() => removeNpPhoto(0));
  await expect(sug.locator('.which-tile')).toHaveCount(0);
  expect(await page.evaluate(() => _npWhich)).toBeNull();
  await page.evaluate(() => { document.getElementById('np-body').value = 'text only'; });
  await page.locator('#new-post-modal .btn-primary').click();
  await expect(page.getByText('Tap which watch is in your photo')).toHaveCount(0);
  await expect.poll(() => inserts.length, { timeout: 15_000 }).toBeGreaterThan(0);
  expect(inserts[0].watch_id == null).toBe(true);
});

test('new post: one watch of that model is tagged straight away, as before', async ({ page }) => {
  await boot(page, [SAMPLE_WATCHES[0], W('pp-blue')]);
  await page.evaluate(() => openNewPost());
  await page.locator('#np-photo-input').setInputFiles(tinyFile);
  await expect(page.locator('#np-watch-suggestion')).toContainText('recognized');
  await expect(page.locator('#np-watch-suggestion .which-tile')).toHaveCount(0);
  expect(await page.evaluate(() => npIdentifiedWatchId)).toBe('pp-blue');
});

test('snap to track: look-alikes show the snapped photo and their details, and the pick keeps the photo', async ({ page }) => {
  await boot(page, PATEKS);
  await navigateTo(page, 'track');
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#snap-to-track-btn').click();
  (await chooser).setFiles(tinyFile);
  const modal = page.locator('#snap-match-modal');
  await expect(modal).toBeVisible({ timeout: 10_000 });
  await expect(modal.locator('#snap-match-photo img')).toHaveAttribute('src', /^blob:/);
  await expect(modal).toContainText('Your photo matches 2 watches');
  await expect(modal.locator('.snap-match-card')).toHaveCount(2);
  await expect(modal).toContainText('Aquanaut Travel Time · Blue dial');
  await expect(modal).toContainText('Added Dec 10, 2026');
  await modal.locator('.snap-match-card', { hasText: 'Added Dec 10' }).click();
  await expect(modal).toBeHidden();
  // Before this fix the photo was dropped on the way: closing the picker cleared it first.
  await expect.poll(() => page.evaluate(() => !!trackPhotoFile)).toBe(true);
});

// Reported 2026-12-11: a nicknamed watch showed its nickname in Measure but not after Snap to
// Track. One match skips the list and opens the wear log, whose header was missed.
test('snap to track: a single match opens the wear log with the nickname in its header', async ({ page }) => {
  await boot(page, [SAMPLE_WATCHES[0], W('pp-blue', { nickname: 'Blue dial' })]);
  await navigateTo(page, 'track');
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#snap-to-track-btn').click();
  (await chooser).setFiles(tinyFile);
  await expect(page.locator('#track-log-modal')).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('#tl-watch-name')).toHaveText('Aquanaut Travel Time · Blue dial');
});

test('the nickname follows the watch through the owner\'s screens, and stays off the feed and profile', async ({ page }) => {
  await boot(page, [W('pp-blue', { nickname: 'Blue dial' }), W('pp-black')]);
  const NICK = 'Aquanaut Travel Time · Blue dial';
  await navigateTo(page, 'track');
  await expect(page.locator('#watch-selector')).toContainText(NICK);
  const own = await page.evaluate(async () => {
    const w = watches.find(x => x.id === 'pp-blue'), out = {};
    const box = document.createElement('div');
    renderWearLeaderboard([{ id: 'l1', watchId: w.id, date: todayStr(), useCase: 'unspecified' }]); out.stats = document.getElementById('page-stats').textContent;
    _msrHistWatchId = w.id; await renderMsrHistory(); out.history = document.getElementById('page-msr-history').textContent;
    box.innerHTML = simTileHTML(w, 'own'); out.whatIf = box.firstElementChild.getAttribute('aria-label');
    return out;
  });
  for (const [where, text] of Object.entries(own)) expect(text, where).toContain(NICK);
  await navigateTo(page, 'feed');
  await expect(page.locator('#page-feed')).not.toContainText('Blue dial');
  await page.locator('#profile-btn, .profile-btn').first().click();
  await expect(page.locator('#page-profile')).toBeVisible();
  await page.waitForTimeout(600);
  await expect(page.locator('#page-profile')).not.toContainText('Blue dial');
});

// Reported 2026-12-11 with a screenshot of Track: the text was in the row, but the ellipsis cut it
// off ("Audemars Piguet COD…"). Text checks cannot see that, so this one measures the pixels.
test('a long name gives way to the nickname in every list that cuts names off', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const ap = W('ap', { brand: 'Audemars Piguet', name: 'CODE 11.59 Selfwinding', nickname: 'Onyx', ref: '77410OR.OO.A001CR.01' });
  await boot(page, [ap, SAMPLE_WATCHES[0]]);
  // Every place under `root` that says Onyx, and whether all of it is inside the boxes that clip it.
  const seen = (root) => page.evaluate((root) => [...document.querySelectorAll(`${root} *`)].flatMap(el => {
    const t = el.offsetParent && [...el.childNodes].find(n => n.nodeType === 3 && n.data.includes('Onyx'));
    if (!t) return [];
    const r = document.createRange(), i = t.data.indexOf('Onyx');
    r.setStart(t, i); r.setEnd(t, i + 4);
    const b = r.getBoundingClientRect();
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      if (getComputedStyle(p).overflowX !== 'visible' && b.right > p.getBoundingClientRect().right + 1) return [false];
    }
    return [true];
  }), root);
  const expectSeen = async (root) => {
    await expect.poll(() => seen(root), { message: root }).not.toHaveLength(0);
    expect(await seen(root), root).not.toContain(false);
  };
  await navigateTo(page, 'track');
  await page.evaluate(() => { logs = [{ id: 'l1', watchId: 'ap', date: todayStr(), useCase: 'unspecified' }]; renderTrack(true); });
  await expect(page.locator('#watch-selector .watch-worn-badge')).toBeVisible();   // the badge narrows the row
  await expectSeen('#watch-selector');
  await navigateTo(page, 'collection');
  for (const view of ['grid', 'gallery']) {
    await page.evaluate(v => setCollView(v), view);
    await expectSeen('#page-collection');
  }
  await page.evaluate(() => openNewPost());
  await page.locator('#np-photo-input').setInputFiles(tinyFile);   // matches neither watch
  await page.locator('#np-watch-suggestion .watch-suggestion').click();
  await expectSeen('#new-post-modal');
  await page.evaluate(() => { closeNewPost(); openMsrHistory(); });
  await expectSeen('#page-msr-history');
});
