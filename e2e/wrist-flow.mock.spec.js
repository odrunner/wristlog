import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, navigateTo, SAMPLE_WATCHES } from './helpers.js';

// The wear test on the Measure page: a start photo, a finish photo at least twelve
// hours later, and a rate from the two times the member entered. The camera itself is
// covered by wrist-capture.mock.spec.js; here wristCapture() is replaced by a fixed shot.

const WATCH = { ...SAMPLE_WATCHES[0], id: 'w-omega', brand: 'Omega', name: 'Speedmaster' };
const UID = SAMPLE_WATCHES[0].user_id;
const HOUR = 3600000, DAY = 86400000;
// A start time about a day ago whose local clock reads hh:10:10.000 in any time zone.
const START = Math.floor(Date.now() / HOUR) * HOUR - DAY + 10 * 60000 + 10000;
const running = (over = {}) => ({ id: 't-1', user_id: UID, watch_id: 'w-omega', state: 'running', start_true_at: new Date(START).toISOString(),
  start_error_ms: 5000, start_tz_min: 0, start_route: 'live', start_photo: UID + '/t-1-start.jpg', reminded_at: null, created_at: new Date(START).toISOString(), ...over });

async function boot(page, { tests = [], on = true, readings = [], watches = [WATCH] } = {}) {
  const calls = { testPosts: [], testPatches: [], testDeletes: [], readingPosts: [], readingDeletes: 0, uploads: [], removed: [] };
  await mockSupabase(page, { watches });
  await page.route('**/rest/v1/rpc/get_experiments*', r => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await page.route('**/functions/v1/server-time', route => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ t: Date.now() }) }));
  await page.route('**/rest/v1/timegrapher_results*', route => {
    const m = route.request().method();
    if (m === 'POST') { calls.readingPosts.push(route.request().postDataJSON()); return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ id: 'r-new' }) }); }
    if (m === 'DELETE') { calls.readingDeletes++; return route.fulfill({ status: 204, body: '' }); }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(readings) });
  });
  await page.route('**/rest/v1/wrist_tests*', route => {
    const m = route.request().method();
    if (m === 'POST') { const row = route.request().postDataJSON(); calls.testPosts.push(row); tests = tests.concat([{ ...row, state: 'running' }]); return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(row) }); }
    if (m === 'PATCH') {
      const body = route.request().postDataJSON(); calls.testPatches.push(body);
      const wasRunning = tests.filter(t => t.state === 'running');
      tests = tests.map(t => t.state === 'running' ? { ...t, ...body } : t);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(wasRunning.map(t => ({ id: t.id }))) });
    }
    if (m === 'DELETE') { calls.testDeletes.push(route.request().url()); tests = []; return route.fulfill({ status: 204, body: '' }); }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(tests.filter(t => t.state === 'running')) });
  });
  await page.route('**/storage/v1/object/**', route => {
    const m = route.request().method(), url = route.request().url();
    if (url.includes('/object/sign/')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ signedURL: '/object/sign/wrist-photos/x?token=t' }) });
    if (m === 'DELETE') { calls.removed.push(route.request().postDataJSON()); return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }); }
    calls.uploads.push(url);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ Key: 'k' }) });
  });
  await injectSession(page);
  await page.addInitScript(() => { window.webkit = { messageHandlers: { timegrapher: { postMessage: () => {} }, appAction: { postMessage: () => {} } } }; });
  await page.goto('/');
  await waitForAppBoot(page);
  if (on) await page.evaluate(() => { EXPERIMENTS.wrist_test = 'treatment'; });
  await navigateTo(page, 'measure');
  await page.evaluate(() => document.getElementById('msr-help-modal')?.classList.add('hidden'));
  await page.evaluate(() => { const s = document.getElementById('msr-watch-select'); s.value = 'w-omega'; return onMsrWatchChange(); });
  return calls;
}
// Replace the camera with a fixed shot at `shotMs`.
const fixShot = (page, shotMs) => page.evaluate((shotMs) => {
  window.wristCapture = async () => ({ blob: new Blob([new Uint8Array([0xFF, 0xD8, 0xFF, 0xD9])], { type: 'image/jpeg' }), shotMs, tzMin: new Date(shotMs).getTimezoneOffset(), route: 'live' });
}, shotMs);
// The app moves focus to the first field when a dialog opens; typing through Playwright can
// race that and land in the hour, so the fields are set directly.
const setField = async (page, id, value) => { await page.locator('#wrist-ask').waitFor(); await page.evaluate(({ id, value }) => { document.querySelector(id).value = value; }, { id, value }); };
const num = async (page, id) => Number(await page.locator(id).inputValue());

test.describe('Wear test flow (mocked)', () => {
  test('hidden while the experiment is off', async ({ page }) => {
    await boot(page, { on: false });
    await expect(page.locator('#wrist-entry')).toBeHidden();
    await expect(page.locator('#wrist-start-btn')).toBeHidden();
  });

  test('the personal switch in Admin → Dev turns it on without the experiment', async ({ page }) => {
    await boot(page, { on: false });
    await page.evaluate(() => { setFeatureFlag('wrist_test', true); return wristEntryRefresh(); });
    await expect(page.locator('#wrist-start-btn')).toBeVisible();
  });

  // Every route in (the button, a launch message) must lead somewhere with no watch chosen.
  const noWatch = (page) => page.evaluate(() => { document.getElementById('msr-watch-select').value = ''; return onMsrWatchChange(); });

  test('with no watch chosen the button still shows: it opens the watch list, and the pick goes on to the camera', async ({ page }) => {
    const calls = await boot(page);
    await noWatch(page);
    await fixShot(page, START);
    await expect(page.locator('#wrist-start-btn')).toBeVisible();
    await page.click('#wrist-start-btn');
    await expect(page.locator('#msr-watch-picker')).toBeVisible();
    await page.locator('#msr-watch-picker-list').getByText('Speedmaster').click();
    await expect(page.locator('#wrist-ask')).toBeVisible();
    await page.click('#wrist-ask-save');
    await expect.poll(() => calls.testPosts.length).toBe(1);
    expect(calls.testPosts[0].watch_id).toBe('w-omega');
    await expect(page.locator('#msr-watch-picker')).toBeHidden();
    await expect(page.locator('#wrist-entry')).toContainText('Wear test running since');   // still on the page
  });

  test('a watch picked that way with a test already running shows that test, no camera', async ({ page }) => {
    await boot(page, { tests: [running()] });
    await noWatch(page);
    await fixShot(page, START);
    await page.click('#wrist-start-btn');
    await page.locator('#msr-watch-picker-list').getByText('Speedmaster').click();
    await expect(page.locator('#wrist-entry')).toContainText('Ready to finish');
    await expect(page.locator('#wrist-ask')).toBeHidden();
  });

  test('a launch link opens the watch list on Measure, or the test that is ready to finish', async ({ page }) => {
    // Two watches: with one, Measure chooses it and the button is right there.
    await boot(page, { watches: [WATCH, { ...WATCH, id: 'w-seiko', brand: 'Seiko', name: 'Alpinist' }] });
    await page.evaluate(() => localStorage.removeItem('wristlog_msr_help_seen'));
    await noWatch(page);
    await page.evaluate(() => PROMO_ACTIONS.open_wear_test());
    await expect(page.locator('#msr-watch-picker')).toBeVisible();
    await expect(page.locator('#wrist-ask')).toBeHidden();      // the camera never opens unasked
  });
  test('... the test that is ready to finish', async ({ page }) => {
    await boot(page, { tests: [running()] });
    await noWatch(page);
    await page.evaluate(() => PROMO_ACTIONS.open_wear_test());
    await expect(page.locator('#wrist-entry')).toContainText('Ready to finish');
    await expect(page.locator('#msr-watch-picker')).toBeHidden();
  });

  test('Help speaks of it only to a member who has it; What\'s New carries the launch note', async ({ page }) => {
    await boot(page, { on: false });
    const hidden = () => page.evaluate(() => document.getElementById('help-wear-test').classList.contains('hidden'));
    expect(await hidden()).toBe(true);
    await page.evaluate(() => { EXPERIMENTS.wrist_test = 'treatment'; document.dispatchEvent(new Event('experiments:loaded')); });
    expect(await hidden()).toBe(false);
    const note = await page.locator('#whats-new-modal').textContent();
    expect(note).toContain('Wear Test: A Second Way to Measure');
    expect(note).toContain('what your watch gains or loses in real use');
  });

  test('a member with quiet notifications is offered them once, after a test starts', async ({ page }) => {
    await boot(page);
    await page.evaluate(() => { window._pushAuthStatus = 'provisional'; window._iosAppVersion = '2.12'; window._pushBridgeAvailable = () => true;
      localStorage.removeItem('wr_push_hard_asked'); maybeWearPushAsk(); });
    await expect(page.locator('#push-ask-modal')).toContainText('Know when your wear test is ready');
    await page.evaluate(() => { document.getElementById('push-ask-modal').classList.add('hidden'); maybeWearPushAsk(); });
    await page.waitForTimeout(1600);
    await expect(page.locator('#push-ask-modal')).toBeHidden();
  });

  // A portrait photo is taller than the phone screen; the photo gives way, never the buttons.
  for (const vp of [{ width: 375, height: 667 }, { width: 402, height: 874 }]) {
    test(`the time question fits a ${vp.width}x${vp.height} screen with a portrait photo: Save needs no scrolling`, async ({ page }) => {
      await page.setViewportSize(vp);
      await boot(page);
      await page.evaluate(async (shotMs) => {
        const c = document.createElement('canvas'); c.width = 1080; c.height = 1920;   // the live camera frame is 9:16
        c.getContext('2d').fillRect(0, 0, 1080, 1920);
        const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.8));
        window.wristCapture = async () => ({ blob, shotMs, tzMin: 0, route: 'live' });
      }, Date.now());
      await page.locator('#wrist-start-btn').click();
      await page.locator('#wrist-ask').waitFor();
      await page.waitForFunction(() => { const i = document.getElementById('wrist-ask-img'); return i.complete && i.naturalHeight > 0; });
      const m = await page.evaluate(() => {
        const box = document.querySelector('#wrist-ask .modal'), img = document.getElementById('wrist-ask-img').getBoundingClientRect();
        return { scroll: box.scrollHeight - box.clientHeight, save: document.getElementById('wrist-ask-save').getBoundingClientRect().bottom,
          top: box.getBoundingClientRect().top, imgH: img.height, vh: innerHeight };
      });
      expect(m.scroll).toBeLessThanOrEqual(0);
      expect(m.save).toBeLessThanOrEqual(m.vh);
      expect(m.top).toBeGreaterThanOrEqual(0);
      expect(m.imgH).toBeGreaterThan(m.vh * 0.3);   // still large enough to read the hands
    });
  }

  test('start: the time is prefilled with the true time of the shot; saving creates the test', async ({ page }) => {
    const calls = await boot(page);
    await expect(page.locator('#wrist-start-btn')).toHaveText('Wear test');
    // The button sits on the beat rate row, right of the beat rate, in the gold outline; no caption.
    await expect(page.locator('#msr-select-row #wrist-start-btn')).toHaveClass(/btn-ghost-gold/);
    await expect(page.locator('#measure-content')).not.toContainText('Two photos, a day apart.');
    const pos = await page.evaluate(() => { const b = document.getElementById('wrist-start-btn').getBoundingClientRect(), s = document.getElementById('msr-bph-select').getBoundingClientRect(); return { right: b.left >= s.right, sameRow: Math.abs((b.top + b.bottom) / 2 - (s.top + s.bottom) / 2) < 4 }; });
    expect(pos).toEqual({ right: true, sameRow: true });
    await fixShot(page, START);
    await page.click('#wrist-start-btn');
    await expect(page.locator('#wrist-ask')).toBeVisible();
    expect(await num(page, '#wrist-ask-m')).toBe(10);
    expect(await num(page, '#wrist-ask-s')).toBe(10);
    await setField(page, '#wrist-ask-s', '15');                       // the watch is five seconds fast
    await page.click('#wrist-ask-save');
    await expect.poll(() => calls.testPosts.length).toBe(1);
    expect(calls.testPosts[0]).toMatchObject({ user_id: UID, watch_id: 'w-omega', start_error_ms: 5000, start_route: 'live', start_true_at: new Date(START).toISOString() });
    expect(calls.testPosts[0].start_photo).toBe(`${UID}/${calls.testPosts[0].id}-start.jpg`);
    expect(calls.uploads).toHaveLength(1);
    await expect(page.locator('#wrist-ask')).toBeHidden();
    await expect(page.locator('#wrist-entry')).toContainText('Wear test running since');
    await expect(page.locator('#wrist-start-btn')).toBeHidden();
  });

  test('a running test under twelve hours old says when a reading is possible and offers no Finish', async ({ page }) => {
    await boot(page, { tests: [running({ start_true_at: new Date(Date.now() - 6 * HOUR).toISOString() })] });
    await expect(page.locator('#wrist-entry')).toContainText('A reading is possible after');
    await expect(page.locator('#wrist-finish-btn')).toHaveCount(0);
    await expect(page.locator('#wrist-cancel-btn')).toBeVisible();
  });

  test('finish: rate, ± and the comparison with the microphone; Save writes one reading even when tapped twice', async ({ page }) => {
    const calls = await boot(page, { tests: [running()], readings: [{ id: 'r-mic', watch_id: 'w-omega', rate: 2.4, bph: 28800, source: 'auto', created_at: new Date(START).toISOString() }] });
    await expect(page.locator('#wrist-entry')).toContainText('Ready to finish');
    await fixShot(page, START + DAY + 500);
    await page.click('#wrist-finish-btn');
    await expect(page.locator('#wrist-ask')).toBeVisible();
    await setField(page, '#wrist-ask-s', '21');                       // 10.5 s fast now: gained 5.5 s in a day
    await page.click('#wrist-ask-save');
    const body = page.locator('#wrist-result-body');
    await expect(page.locator('#wrist-result')).toBeVisible();
    await expect(body).toContainText('+5.5');
    await expect(body).toContainText('±1.4 s/day over 1d 0h');
    await expect(body).toContainText('The watch gained 5.5 s in that time.');
    await expect(body).toContainText('+2.4 s/d');
    await expect(body).toContainText('It is normal for these to differ.');
    await page.evaluate(() => { const b = document.getElementById('wrist-result-save'); b.click(); b.click(); });
    await expect.poll(() => calls.testPatches.length).toBe(1);
    expect(calls.readingPosts).toHaveLength(1);
    expect(calls.readingPosts[0]).toMatchObject({ watch_id: 'w-omega', source: 'wrist', bph: 28800 });
    expect(calls.readingPosts[0].rate).toBeCloseTo(5.5, 3);
    expect(calls.readingPosts[0].rate_std).toBeCloseTo(1.4, 3);
    expect(calls.readingPosts[0].duration_seconds).toBe(86401);
    expect(calls.testPatches[0]).toMatchObject({ state: 'finished', result_id: 'r-new', end_error_ms: 10500, end_route: 'live' });
    await expect(page.locator('#wrist-next-btn')).toBeVisible();
  });

  // Everything about the result is on one screen: the number, both photos side by side, the buttons.
  for (const vp of [{ width: 375, height: 667, minImg: 90 }, { width: 402, height: 874, minImg: 240 }]) {
    test(`the result fits a ${vp.width}x${vp.height} screen: number, two photos side by side and the buttons, no scrolling`, async ({ page }) => {
      await page.setViewportSize(vp);
      await boot(page, { tests: [running()], readings: [{ id: 'r-mic', watch_id: 'w-omega', rate: 2.4, bph: 28800, source: 'auto', created_at: new Date(START).toISOString() }] });
      const jpeg = await page.evaluate(async () => {
        const c = document.createElement('canvas'); c.width = 1080; c.height = 1920;   // the live camera frame is 9:16
        c.getContext('2d').fillRect(0, 0, 1080, 1920);
        window.__wristBlob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.8));
        return c.toDataURL('image/jpeg', 0.8).split(',')[1];
      });
      await page.route('**/storage/v1/object/sign/**', route => route.request().method() === 'GET'
        ? route.fulfill({ status: 200, contentType: 'image/jpeg', body: Buffer.from(jpeg, 'base64') }) : route.fallback());
      await page.evaluate((shotMs) => { window.wristCapture = async () => ({ blob: window.__wristBlob, shotMs, tzMin: new Date(shotMs).getTimezoneOffset(), route: 'live' }); }, START + DAY + 500);
      await page.click('#wrist-finish-btn');
      await setField(page, '#wrist-ask-s', '21');
      await page.click('#wrist-ask-save');
      await page.locator('#wrist-result').waitFor();
      await page.waitForFunction(() => { const i = [...document.querySelectorAll('#wrist-result img')]; return i.length === 2 && i.every(x => x.complete && x.naturalHeight > 0); });
      const measure = (btn) => page.evaluate((btn) => {
        const box = document.querySelector('#wrist-result .modal'), r = el => el.getBoundingClientRect();
        const [a, b] = [...document.querySelectorAll('#wrist-result img')].map(r);
        return { scroll: box.scrollHeight - box.clientHeight, top: r(box).top, btnBottom: r(document.getElementById(btn)).bottom, vh: innerHeight,
          rateTop: r(document.getElementById('wrist-result-rate')).top, a: { top: a.top, left: a.left, right: a.right, h: a.height, w: a.width }, b: { top: b.top, left: b.left, h: b.height } };
      }, btn);
      const check = (m) => {
        expect(m.scroll).toBeLessThanOrEqual(0);
        expect(m.top).toBeGreaterThanOrEqual(0);
        expect(m.rateTop).toBeGreaterThanOrEqual(0);
        expect(m.btnBottom).toBeLessThanOrEqual(m.vh);
        expect(Math.abs(m.a.top - m.b.top)).toBeLessThan(1);          // side by side
        expect(m.b.left).toBeGreaterThanOrEqual(m.a.right);
        expect(m.a.h).toBeGreaterThanOrEqual(vp.minImg);              // still large enough to read the hands
        expect(m.b.h).toBeGreaterThanOrEqual(vp.minImg);
      };
      check(await measure('wrist-result-save'));
      await page.click('#wrist-result-save');
      await page.locator('#wrist-next-btn').waitFor();
      check(await measure('wrist-next-btn'));
    });
  }

  // The photo of a wear test can go to the feed in one tap, as an ordinary post of that watch.
  const realShot = (page, shotMs) => page.evaluate(async (shotMs) => {
    const c = document.createElement('canvas'); c.width = 90; c.height = 160; c.getContext('2d').fillRect(0, 0, 90, 160);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.8));
    window.wristCapture = async () => ({ blob, shotMs, tzMin: new Date(shotMs).getTimezoneOffset(), route: 'live' });
  }, shotMs);
  const watchLogs = async (page) => {
    const posts = [];
    await page.route('**/rest/v1/logs*', route => {
      if (route.request().method() !== 'POST') return route.fallback();
      posts.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, contentType: 'application/json', body: '[]' });
    });
    return posts;
  };

  test('start: the photo is offered for the feed; Post makes one post of that watch for the member\'s usual audience', async ({ page }) => {
    await boot(page);
    const posts = await watchLogs(page);
    await realShot(page, Date.now());
    await page.locator('#wrist-start-btn').click();
    await page.locator('#wrist-ask').waitFor();
    await page.click('#wrist-ask-save');
    await expect(page.locator('#wrist-post-offer')).toContainText('Post this photo to the feed?');
    const usual = await page.evaluate(() => getDefaultVis());
    await page.evaluate(() => { const b = document.getElementById('wrist-post-yes'); b.click(); b.click(); });
    await expect.poll(() => posts.length).toBe(1);
    const row = [].concat(posts[0])[0];
    expect(row).toMatchObject({ watch_id: 'w-omega', visibility: usual, notes: null });
    expect(row.use_case).not.toBe('measurement');                    // it counts as wearing the watch
    expect(row.photo_url).toBeTruthy();
    await expect(page.locator('#wrist-post-offer')).toHaveCount(0);
    await expect(page.locator('#wrist-entry')).toContainText('Wear test running since');
    await expect(page.locator('#new-post-modal')).toBeHidden();
  });

  test('a watch with a narrower privacy of its own keeps the post that narrow', async ({ page }) => {
    await boot(page, { watches: [{ ...WATCH, watch_privacy: 'private' }] });
    const posts = await watchLogs(page);
    await realShot(page, Date.now());
    await page.locator('#wrist-start-btn').click();
    await page.locator('#wrist-ask').waitFor();
    await page.click('#wrist-ask-save');
    expect(await page.evaluate(() => getDefaultVis())).not.toBe('private');
    await page.click('#wrist-post-yes');
    await expect.poll(() => posts.length).toBe(1);
    expect([].concat(posts[0])[0]).toMatchObject({ watch_id: 'w-omega', visibility: 'private' });
  });

  test('start: Not now posts nothing and the question goes away', async ({ page }) => {
    await boot(page);
    const posts = await watchLogs(page);
    await realShot(page, Date.now());
    await page.locator('#wrist-start-btn').click();
    await page.locator('#wrist-ask').waitFor();
    await page.click('#wrist-ask-save');
    await page.click('#wrist-post-no');
    await expect(page.locator('#wrist-post-offer')).toHaveCount(0);
    await page.evaluate(() => wristEntryRefresh(true));
    await expect(page.locator('#wrist-entry')).toContainText('Wear test running since');
    await expect(page.locator('#wrist-post-offer')).toHaveCount(0);
    expect(posts).toHaveLength(0);
  });

  test('finish: after Save the finish photo can be posted with the result as its text, once', async ({ page }) => {
    await boot(page, { tests: [running()] });
    const posts = await watchLogs(page);
    await realShot(page, START + DAY + 500);
    await page.click('#wrist-finish-btn');
    await setField(page, '#wrist-ask-s', '21');
    await page.click('#wrist-ask-save');
    await expect(page.locator('#wrist-post-btn')).toBeHidden();       // nothing to post before the reading is saved
    await page.click('#wrist-result-save');
    await page.locator('#wrist-post-btn').click();
    await expect.poll(() => posts.length).toBe(1);
    const row = [].concat(posts[0])[0];
    expect(row).toMatchObject({ watch_id: 'w-omega', notes: 'Wear test on my Omega Speedmaster: +5.5 s/day over 1d 0h.' });
    expect(row.photo_url).toBeTruthy();
    await expect(page.locator('#wrist-post-btn')).toBeHidden();
    await expect(page.locator('#wrist-next-btn')).toBeVisible();     // the result stays open
  });

  test('finish: starting the next test still offers the photo, with the result as its text', async ({ page }) => {
    await boot(page, { tests: [running()] });
    const posts = await watchLogs(page);
    await realShot(page, START + DAY + 500);
    await page.click('#wrist-finish-btn');
    await setField(page, '#wrist-ask-s', '21');
    await page.click('#wrist-ask-save');
    await page.click('#wrist-result-save');
    await page.setViewportSize({ width: 402, height: 874 });
    await expect(page.locator('#wrist-post-btn')).toBeInViewport();
    await page.locator('#wrist-next-btn').click();
    await expect(page.locator('#wrist-result')).toBeHidden();
    await expect(page.locator('#wrist-post-offer')).toContainText('Post this photo to the feed?');
    await page.click('#wrist-post-yes');
    await expect.poll(() => posts.length).toBe(1);
    expect([].concat(posts[0])[0]).toMatchObject({ watch_id: 'w-omega', notes: 'Wear test on my Omega Speedmaster: +5.5 s/day over 1d 0h.' });
    await expect(page.locator('#wrist-post-offer')).toHaveCount(0);
  });

  test('a matching microphone reading says so', async ({ page }) => {
    await boot(page, { tests: [running()], readings: [{ id: 'r-mic', watch_id: 'w-omega', rate: 5, bph: 28800, source: 'auto', created_at: new Date(START).toISOString() }] });
    await fixShot(page, START + DAY + 500);
    await page.click('#wrist-finish-btn');
    await setField(page, '#wrist-ask-s', '21');
    await page.click('#wrist-ask-save');
    await expect(page.locator('#wrist-result-body')).toContainText('This matches your microphone reading.');
  });

  test('a result beyond 60 s/day asks whether the watch stopped; Yes discards and writes no reading', async ({ page }) => {
    const calls = await boot(page, { tests: [running()] });
    await fixShot(page, START + DAY + 500);
    await page.click('#wrist-finish-btn');
    await setField(page, '#wrist-ask-m', '15');                       // five minutes fast
    await page.click('#wrist-ask-save');
    await expect(page.locator('#wrist-result-body')).toContainText('Did the watch stop or get set since the first photo?');
    await expect(page.locator('#wrist-result-save')).toBeHidden();
    await page.click('#wrist-stopped-yes');
    await expect.poll(() => calls.testPatches.length).toBe(1);
    expect(calls.testPatches[0]).toMatchObject({ state: 'discarded' });
    expect(calls.readingPosts).toHaveLength(0);
    await expect(page.locator('#wrist-result')).toBeHidden();
    await expect(page.locator('#wrist-start-btn')).toBeVisible();
  });

  test('…and No shows the result as usual', async ({ page }) => {
    await boot(page, { tests: [running()] });
    await fixShot(page, START + DAY + 500);
    await page.click('#wrist-finish-btn');
    await setField(page, '#wrist-ask-m', '15');
    await page.click('#wrist-ask-save');
    await page.click('#wrist-stopped-no');
    await expect(page.locator('#wrist-result-body')).toContainText('seconds per day');
    await expect(page.locator('#wrist-result-save')).toBeVisible();
  });

  test('a slow drift that adds up to more than five minutes also asks, in minutes', async ({ page }) => {
    await boot(page, { tests: [running({ start_true_at: new Date(START - 12 * DAY).toISOString() })] });
    await fixShot(page, START + DAY + 500);                           // thirteen days after the start
    await page.click('#wrist-finish-btn');
    await setField(page, '#wrist-ask-m', '17');
    await setField(page, '#wrist-ask-s', '0');                        // 6 min 50 s fast: 31 s/day, under the daily limit
    await page.click('#wrist-ask-save');
    const body = page.locator('#wrist-result-body');
    await expect(body).toContainText('Did the watch stop or get set since the first photo?');
    await expect(body).toContainText('The watch moved 7 minutes against the true time');
  });

  test('edit: the running test moves to another watch and its start time is corrected', async ({ page }) => {
    const second = { ...WATCH, id: 'w-tudor', brand: 'Tudor', name: 'Black Bay' };
    const calls = await boot(page, { tests: [running()], watches: [WATCH, second] });
    await page.click('#wrist-edit-btn');
    await expect(page.locator('#wrist-edit')).toBeVisible();
    expect(await num(page, '#wrist-edit-m')).toBe(10);
    expect(await num(page, '#wrist-edit-s')).toBe(15);                // the time entered at the start: 5 s fast
    await expect(page.locator('#wrist-edit-watch option')).toHaveCount(2);
    await page.evaluate(() => { document.getElementById('wrist-edit-s').value = '20'; document.getElementById('wrist-edit-watch').value = 'w-tudor'; });
    await page.click('#wrist-edit-save');
    await expect.poll(() => calls.testPatches.length).toBe(1);
    expect(calls.testPatches[0]).toEqual({ watch_id: 'w-tudor', start_error_ms: 10000 });
    await expect(page.locator('#wrist-edit')).toBeHidden();
    await expect(page.locator('#toast')).toContainText('Test moved to Tudor Black Bay');
  });

  test('edit: a watch that already has a running test is not offered; a time that is not a time is refused', async ({ page }) => {
    const second = { ...WATCH, id: 'w-tudor', brand: 'Tudor', name: 'Black Bay' };
    const calls = await boot(page, { tests: [running(), running({ id: 't-2', watch_id: 'w-tudor' })], watches: [WATCH, second] });
    await page.click('#wrist-edit-btn');
    await expect(page.locator('#wrist-edit-watch option')).toHaveCount(1);
    await page.evaluate(() => { document.getElementById('wrist-edit-m').value = '75'; });
    await page.click('#wrist-edit-save');
    await expect(page.locator('#wrist-edit-msg')).toContainText('Enter the hour, minute and second');
    expect(calls.testPatches).toHaveLength(0);
    await page.click('#wrist-edit-cancel');
    await expect(page.locator('#wrist-edit')).toBeHidden();
  });

  test('a reminder tapped after its test is gone says the test has ended', async ({ page }) => {
    await boot(page);
    await page.evaluate(() => openWristTest('w-omega'));
    await expect(page.locator('#toast')).toContainText('That wear test has ended. You can start a new one.');
  });

  test('a reminder tapped while the test is running opens it without a message', async ({ page }) => {
    await boot(page, { tests: [running()] });
    await page.evaluate(() => openWristTest('w-omega'));
    await expect(page.locator('#wrist-finish-btn')).toBeVisible();
    await expect(page.locator('#toast.show')).toHaveCount(0);
  });

  test('bell rows: ready to finish, and about to end', async ({ page }) => {
    await boot(page);
    expect(await page.evaluate(() => [wristNotifText('w-omega'), wristNotifText('w-omega', true), wristNotifText('gone', true)])).toEqual([
      'Your wear test on Omega Speedmaster is ready to finish.',
      'Your wear test on Omega Speedmaster ends in two days. Finish it to keep the reading.',
      'Your wear test ends in two days. Finish it to keep the reading.']);
  });

  test('a test left for fifteen days is removed when the page opens', async ({ page }) => {
    const calls = await boot(page, { tests: [running({ start_true_at: new Date(Date.now() - 15 * DAY).toISOString() })] });
    await expect.poll(() => calls.testDeletes.length).toBe(1);
    await expect(page.locator('#wrist-start-btn')).toBeVisible();
  });

  test('accuracy history: a wear reading says so with its ± and length, and discarding it removes its test and photos', async ({ page }) => {
    const wear = { id: 'r-wear', watch_id: 'w-omega', rate: 5.5, rate_std: 1.2, duration_seconds: 100800, beat_error: null, amplitude: null, bph: 28800, source: 'wrist', notes: null, created_at: new Date(Date.now() - HOUR).toISOString() };
    const calls = await boot(page, { readings: [wear] });
    const lookups = [];
    await page.route('**/rest/v1/wrist_tests*', route => {
      const m = route.request().method(), url = route.request().url();
      if (m === 'GET' && url.includes('result_id')) { lookups.push(url); return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ id: 't-9', start_photo: UID + '/t-9-start.jpg', end_photo: UID + '/t-9-end.jpg' }]) }); }
      if (m === 'DELETE') { calls.testDeletes.push(url); return route.fulfill({ status: 204, body: '' }); }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    });
    await page.click('#msr-history-btn');
    await page.click('.acc-ov-row[data-watch-id="w-omega"]');
    await page.locator('#msr-hist-days .card').first().click();
    const row = page.locator('#msr-hist-days .card').first();
    await expect(row).toContainText('Wear test');
    await expect(row).toContainText('±1.2 s/day over 1d 4h');
    await expect(row).not.toContainText('BE');
    await row.locator('button[aria-label="Discard reading"]').click();
    await page.evaluate(() => commitPendingDiscard());
    await expect.poll(() => lookups.length).toBe(1);
    await expect.poll(() => calls.testDeletes.length).toBe(1);
    expect(calls.removed[0]).toMatchObject({ prefixes: [UID + '/t-9-start.jpg', UID + '/t-9-end.jpg'] });
    expect(calls.readingDeletes).toBe(1);
  });

  test('cancel asks once, then removes the test and its photo', async ({ page }) => {
    const calls = await boot(page, { tests: [running()] });
    await page.click('#wrist-cancel-btn');
    expect(calls.testDeletes).toHaveLength(0);
    await page.click('#wrist-cancel-yes');
    await expect.poll(() => calls.testDeletes.length).toBe(1);
    await expect(page.locator('#wrist-start-btn')).toBeVisible();
  });
});
