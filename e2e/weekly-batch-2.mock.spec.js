import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, SAMPLE_WATCHES } from './helpers.js';

// 2026-11-29, second weekly batch. The first three blocks are the behavioural tests the
// bugs report found missing; the rest cover what this batch added.

const ADMIN_ID = 'd70b1a85-4f31-4431-b3b7-db76543daaf5';

async function boot(page, { arms = [], user, opts = {} } = {}) {
  await mockSupabase(page, opts);
  await page.route('**/rest/v1/rpc/get_experiments*', r => r.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(arms),
  }));
  if (user) await injectSession(page, user); else await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
}
const provisionalShell = () => {
  window.__posted = [];
  window.webkit = { messageHandlers: { appAction: { postMessage: (m) => window.__posted.push(m) } } };
  window._pushAuthStatus = 'provisional';
  window._iosAppVersion = '2.11';
  window._openedFromPush = false;
};

test.describe('repeat notification card (push_ask_repeat)', () => {
  test('treatment: the card shows, counts itself and stamps the time; a second ask the same day does nothing', async ({ page }) => {
    await boot(page, { arms: [{ key: 'push_ask_repeat', variant: 'treatment' }] });
    await expect.poll(() => page.evaluate(() => 'push_ask_repeat' in EXPERIMENTS)).toBe(true);
    await page.evaluate(provisionalShell);
    expect(await page.evaluate(() => maybeDeferredPushAsk('reading'))).toBe(true);
    await expect(page.locator('#push-ask-modal')).toBeVisible({ timeout: 4000 });
    await expect(page.locator('#push-ask-title')).toHaveText('See whether this reading holds');
    const st = await page.evaluate(() => ({ n: localStorage.getItem('wr_push_card_n'), at: Number(localStorage.getItem('wr_push_card_at')) }));
    expect(st.n).toBe('1');
    expect(Date.now() - st.at).toBeLessThan(60000);
    await page.locator('#push-ask-modal button', { hasText: 'Not now' }).click();
    expect(await page.evaluate(() => maybeDeferredPushAsk('wear'))).toBe(false);
  });

  test('treatment: 14 days later the card returns with the wear wording; after three it stops', async ({ page }) => {
    await boot(page, { arms: [{ key: 'push_ask_repeat', variant: 'treatment' }] });
    await expect.poll(() => page.evaluate(() => 'push_ask_repeat' in EXPERIMENTS)).toBe(true);
    await page.evaluate(provisionalShell);
    await page.evaluate(() => { localStorage.setItem('wr_push_card_n', '2'); localStorage.setItem('wr_push_card_at', String(Date.now() - 15 * 86400000)); localStorage.setItem('wr_push_card_seen', '1'); });
    expect(await page.evaluate(() => maybeDeferredPushAsk('wear'))).toBe(true);
    await expect(page.locator('#push-ask-modal')).toBeVisible({ timeout: 4000 });
    await expect(page.locator('#push-ask-title')).toHaveText('Get the 5pm nudge on your lock screen');
    expect(await page.evaluate(() => localStorage.getItem('wr_push_card_n'))).toBe('3');
    await page.locator('#push-ask-modal button', { hasText: 'Not now' }).click();
    await page.evaluate(() => localStorage.setItem('wr_push_card_at', String(Date.now() - 30 * 86400000)));
    expect(await page.evaluate(() => maybeDeferredPushAsk('wear'))).toBe(false);
  });

  test('another modal on screen: the showing is handed back, not spent', async ({ page }) => {
    await boot(page, { arms: [{ key: 'push_ask_repeat', variant: 'treatment' }] });
    await expect.poll(() => page.evaluate(() => 'push_ask_repeat' in EXPERIMENTS)).toBe(true);
    await page.evaluate(provisionalShell);
    await page.evaluate(() => { maybeDeferredPushAsk('wear'); openFeedback(); });
    await page.waitForTimeout(1500);
    await expect(page.locator('#push-ask-modal')).toBeHidden();
    const st = await page.evaluate(() => ({ n: localStorage.getItem('wr_push_card_n'), seen: localStorage.getItem('wr_push_card_seen') }));
    expect(st).toEqual({ n: '0', seen: null });
  });

  test('Turn on spends the one system dialog', async ({ page }) => {
    await boot(page, { arms: [{ key: 'push_ask_repeat', variant: 'control' }] });
    await page.evaluate(provisionalShell);
    await page.evaluate(() => maybeDeferredPushAsk('wear'));
    await expect(page.locator('#push-ask-modal')).toBeVisible({ timeout: 4000 });
    await page.locator('#push-ask-modal button', { hasText: 'Turn on' }).click();
    const st = await page.evaluate(() => ({ posted: window.__posted, asked: localStorage.getItem('wr_push_hard_asked') }));
    expect(st.posted).toEqual([{ action: 'requestPushPermission' }]);
    expect(st.asked).toBe('1');
  });
});

test.describe('campaign editor: Button action', () => {
  test('saving writes the chosen key, and "none" writes null', async ({ page }) => {
    await boot(page, { user: { id: ADMIN_ID, email: 'admin@example.com' } });
    const out = await page.evaluate(async () => {
      const patches = [];
      const realFrom = db.from.bind(db);
      db.from = (t) => t === 'email_campaigns'
        ? { update: (patch) => ({ eq: async () => { patches.push(patch); return { data: null, error: null }; } }), select: () => ({ order: async () => ({ data: [], error: null }) }) }
        : realFrom(t);
      window.loadCampaigns = () => {};
      _campaignsData = [{ id: 'c1', name: 'Onboarding — test', subject: 'S', body_html: 'B', delay_days: 3, cta_action: 'open_measure' }];
      const host = document.createElement('div');
      host.innerHTML = '<input id="camp-name-c1" value="Onboarding — test"><input id="camp-subject-c1" value="S"><textarea id="camp-body-c1">B</textarea><input id="camp-delay-c1" value="3">'
        + '<select id="camp-cta-c1"><option value="">none</option>' + Object.keys(PROMO_ACTIONS).map(k => '<option value="' + k + '">' + k + '</option>').join('') + '</select>';
      document.body.appendChild(host);
      document.getElementById('camp-cta-c1').value = 'open_my_model';
      await saveCampaign('c1');
      document.getElementById('camp-cta-c1').value = '';
      await saveCampaign('c1');
      return patches.map(p => p.cta_action);
    });
    expect(out).toEqual(['open_my_model', null]);
  });

  test('the editor offers every registry action, labelled', async ({ page }) => {
    await boot(page, { user: { id: ADMIN_ID, email: 'admin@example.com' } });
    const missing = await page.evaluate(() => Object.keys(PROMO_ACTIONS).filter(k => !PROMO_ACTION_LABELS[k]));
    expect(missing).toEqual([]);
  });
});

test.describe('official account: a pasted outside image cannot be published', () => {
  test('approve refuses, says why, and writes no post', async ({ page }) => {
    await boot(page, { user: { id: ADMIN_ID, email: 'admin@example.com' } });
    const out = await page.evaluate(async () => {
      let wrote = false;
      const realFrom = db.from.bind(db);
      db.from = (t) => t === 'logs' ? { insert: async () => { wrote = true; return { error: null }; } } : realFrom(t);
      OFFICIAL_USER_ID = 'official-id';
      _officialDrafts = [{ id: 'd1', image_url: 'https://evil.example/pic.jpg', caption: 'x', source_url: null }];
      window.renderOfficialDrafts = () => {};
      const card = document.createElement('div'); card.id = 'draft-d1'; card.innerHTML = '<div class="draft-actions"></div>';
      document.body.appendChild(card);
      await approveOfficialDraft('d1');
      return { wrote, toast: document.getElementById('toast').textContent };
    });
    expect(out.wrote).toBe(false);
    expect(out.toast).toContain('a post can only show photos stored on WRotate');
  });
});

test.describe('accuracy history', () => {
  async function openHistory(page, rows) {
    await boot(page, { opts: { watches: SAMPLE_WATCHES } });
    await page.evaluate((rows) => {
      window.fetchAccuracyRows = async () => rows.slice();
      window.fetchAllAccuracyRows = async () => rows.slice();
      window.demoGuard = () => false;
      document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
      document.getElementById('page-msr-history').classList.add('active');
    }, rows);
  }
  const W = SAMPLE_WATCHES[0].id;
  const ROWS = [
    { id: 'r2', watch_id: W, rate: 4.2, created_at: new Date(Date.now() - 3600e3).toISOString() },
    { id: 'r1', watch_id: W, rate: 3.1, created_at: new Date(Date.now() - 7200e3).toISOString() },
  ];

  test('discarding a reading can be undone, and nothing is deleted meanwhile', async ({ page }) => {
    await openHistory(page, ROWS);
    const out = await page.evaluate(async (W) => {
      const deleted = [];
      const realFrom = db.from.bind(db);
      db.from = (t) => t === 'timegrapher_results'
        ? { delete: () => ({ eq: () => ({ eq: () => ({ then: (f) => { deleted.push(1); return Promise.resolve(f({ error: null })); } }) }) }) }
        : realFrom(t);
      _msrHistWatchId = W; await renderMsrHistory();
      discardHistoryReading('r2');
      const during = { rows: _msrHistRows.map(r => r.id), bar: !!document.getElementById('msr-hist-undo'), deleted: deleted.length };
      document.querySelector('#msr-hist-undo button').click();
      return { during, after: { rows: _msrHistRows.map(r => r.id), bar: !!document.getElementById('msr-hist-undo'), deleted: deleted.length } };
    }, W);
    expect(out.during).toEqual({ rows: ['r1'], bar: true, deleted: 0 });
    expect(out.after).toEqual({ rows: ['r2', 'r1'], bar: false, deleted: 0 });
  });

  test('without Undo the reading is deleted once the view changes', async ({ page }) => {
    await openHistory(page, ROWS);
    const deleted = await page.evaluate(async (W) => {
      const ids = [];
      const realFrom = db.from.bind(db);
      db.from = (t) => t === 'timegrapher_results'
        ? { delete: () => ({ eq: (c, id) => ({ eq: () => ({ then: (f) => { ids.push(id); return Promise.resolve(f({ error: null })); } }) }) }) }
        : t === 'measurement_sessions' ? { update: () => ({ eq: () => ({ then: (f) => Promise.resolve(f({})) }) }) } : realFrom(t);
      _msrHistWatchId = W; await renderMsrHistory();
      discardHistoryReading('r2');
      await renderMsrHistory();
      return ids;
    }, W);
    expect(deleted).toEqual(['r2']);
  });

  test('a watch with no readings offers Measure, which opens Measure with that watch picked', async ({ page }) => {
    await openHistory(page, []);
    await page.evaluate(async () => {
      const sel = document.getElementById('msr-watch-select');
      sel.innerHTML = watches.map(w => '<option value="' + w.id + '">' + w.name + '</option>').join('');
      window.onMsrWatchChange = () => { window.__changed = sel.value; };
      window.refreshMsrHistoryHint = () => {};
      _msrHistWatchId = null; await renderMsrHistory();
    });
    const second = await page.evaluate(() => watches[1].id);
    await page.locator(`#msr-hist-ov-list button[data-watch-id="${second}"]`, { hasText: 'Measure' }).click();
    await expect(page.locator('#page-measure')).toHaveClass(/active/);
    expect(await page.evaluate(() => ({ picked: document.getElementById('msr-watch-select').value, changed: window.__changed }))).toEqual({ picked: second, changed: second });
  });

  test('tap areas: the back arrow and the range chips reach 44px', async ({ page }) => {
    await openHistory(page, []);
    const sizes = await page.evaluate(() => {
      const back = document.querySelector('#page-msr-history .page-header > .btn-plain').getBoundingClientRect();
      const chip = document.querySelector('#msr-hist-range .acc-chip');
      const c = chip.getBoundingClientRect(), after = getComputedStyle(chip, '::after');
      return { backW: back.width, backH: back.height, chipVisualH: c.height, chipW: c.width, hitH: c.height - parseFloat(after.top) - parseFloat(after.bottom) };
    });
    expect(sizes.backW).toBeGreaterThanOrEqual(44);
    expect(sizes.backH).toBeGreaterThanOrEqual(44);
    expect(sizes.chipW).toBeGreaterThanOrEqual(44);
    expect(sizes.hitH).toBeGreaterThanOrEqual(44);
    expect(sizes.chipVisualH).toBeLessThan(40);   // looks the same as before
  });
});

test.describe('experiment lang_auto', () => {
  async function bootLang(page, variant) {
    await page.addInitScript(() => { Object.defineProperty(navigator, 'language', { get: () => 'it-IT' }); });
    await mockSupabase(page, {});
    await page.route('**/rest/v1/rpc/get_experiments*', r => r.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify(variant ? [{ key: 'lang_auto', variant }] : []),
    }));
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
  }

  test('treatment: an Italian phone with no stored choice reloads into Italian and offers English', async ({ page }) => {
    await bootLang(page, 'treatment');
    await expect.poll(() => page.evaluate(() => localStorage.getItem('wr_lang')), { timeout: 10000 }).toBe('it');
    await waitForAppBoot(page);
    await expect.poll(() => page.evaluate(() => !!window.WR_I18N && window.WR_I18N.lang)).toBe('it');
    await expect(page.locator('#lang-banner')).toBeVisible();
    await expect(page.locator('#lang-banner-title')).toHaveText('WRotate è disponibile anche in inglese');
    await page.locator('#lang-banner-go').click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('wr_lang')), { timeout: 10000 }).toBe('en');
    expect(await page.evaluate(() => localStorage.getItem('wr_lang_auto'))).toBe('back');
  });

  test('control: the page stays in English and shows the old offer', async ({ page }) => {
    await bootLang(page, 'control');
    await expect.poll(() => page.evaluate(() => localStorage.getItem('wr_lang_auto'))).toBe('control');
    expect(await page.evaluate(() => localStorage.getItem('wr_lang'))).toBeNull();
    await expect(page.locator('#lang-banner-title')).toHaveText('WRotate è disponibile in italiano');
  });

  test('not running: nothing changes and nothing is recorded', async ({ page }) => {
    await bootLang(page, null);
    await page.waitForTimeout(800);
    expect(await page.evaluate(() => [localStorage.getItem('wr_lang'), localStorage.getItem('wr_lang_auto')])).toEqual([null, null]);
  });
});

test.describe('what a text reader sees in the page source', () => {
  test('admin labels and test account names are not in the markup, and the admin page still renders', async ({ page, request }) => {
    const src = await (await request.get('/')).text();
    const noScripts = src.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '');
    expect(noScripts).not.toContain('testuser2');
    expect(noScripts).not.toContain('Feature Flags');
    expect(noScripts).not.toContain('admin-dev-experiments');
    await boot(page, { user: { id: ADMIN_ID, email: 'admin@example.com' } });
    expect(await page.evaluate(() => document.getElementById('page-admin').children.length)).toBeGreaterThan(3);
    expect(await page.evaluate(() => !!document.getElementById('admin-dev-experiments'))).toBe(true);
  });
});
