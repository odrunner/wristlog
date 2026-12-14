// ── Wear test: the live rules (writes only to the test account's own rows) ──
//
// A member reads and writes only their own tests and photos; one running test per
// watch; logged out sees nothing. Everything created here is removed again.
//
// Run: npx playwright test e2e/wrist-test.int.spec.js --project=integration

import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  const response = await page.goto('/dev-config.js');
  if (!response || response.status() !== 200) test.skip(true, 'dev-config.js not found — skipping integration tests');
});

async function devLogin(page, second = false) {
  await page.goto('/');
  await page.waitForSelector('#auth-screen', { state: 'visible', timeout: 10_000 });
  await page.click(second ? '#dev-login-wrap button:nth-child(2)' : '#dev-login-wrap button:first-child');
  await page.waitForSelector('#auth-screen', { state: 'hidden', timeout: 15_000 });
  await page.waitForSelector('nav', { state: 'visible', timeout: 5_000 });
}

test('logged out: no tests, no photos', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('#auth-screen', { state: 'visible', timeout: 10_000 });
  const out = await page.evaluate(async () => {
    const t = await db.from('wrist_tests').select('id').limit(5);
    const p = await db.storage.from('wrist-photos').list('', { limit: 5 });
    return { rows: (t.data || []).length, photos: (p.data || []).length };
  });
  expect(out).toEqual({ rows: 0, photos: 0 });
});

test('own test and photo: write, read, one running test per watch; another member sees neither', async ({ browser }) => {
  const ctx1 = await browser.newContext(), ctx2 = await browser.newContext();
  const a = await ctx1.newPage(), b = await ctx2.newPage();
  await devLogin(a);
  const made = await a.evaluate(async () => {
    const uid = currentUser.id, id = crypto.randomUUID(), watch = 'int-wear-' + id.slice(0, 8), path = `${uid}/${id}-start.jpg`;
    const jpeg = new Blob([new Uint8Array([0xFF, 0xD8, 0xFF, 0xD9])], { type: 'image/jpeg' });
    const up = await db.storage.from('wrist-photos').upload(path, jpeg, { upsert: true, contentType: 'image/jpeg' });
    const row = { id, user_id: uid, watch_id: watch, start_true_at: new Date().toISOString(), start_error_ms: 5000, start_tz_min: 480, start_route: 'live', start_photo: path };
    const ins = await db.from('wrist_tests').insert(row);
    const again = await db.from('wrist_tests').insert({ ...row, id: crypto.randomUUID() });
    const other = await db.from('wrist_tests').insert({ ...row, id: crypto.randomUUID(), watch_id: watch + '-x', user_id: '00000000-0000-4000-8000-000000000000' });
    const read = await db.from('wrist_tests').select('id, state').eq('id', id);
    const signed = await db.storage.from('wrist-photos').createSignedUrl(path, 60);
    return { uid, id, path, upErr: up.error && up.error.message, insErr: ins.error && ins.error.message, againCode: again.error && again.error.code,
      otherErr: !!other.error, read: read.data, signed: !!(signed.data && signed.data.signedUrl) };
  });
  try {
    expect(made.upErr).toBeNull();
    expect(made.insErr).toBeNull();
    expect(made.againCode).toBe('23505');                 // a second running test for the same watch
    expect(made.otherErr).toBe(true);                     // a row in someone else's name
    expect(made.read).toEqual([{ id: made.id, state: 'running' }]);
    expect(made.signed).toBe(true);

    await devLogin(b, true);
    const seen = await b.evaluate(async ({ id, path, uid }) => {
      const t = await db.from('wrist_tests').select('id').eq('id', id);
      const upd = await db.from('wrist_tests').update({ state: 'discarded' }).eq('id', id).select('id');
      const s = await db.storage.from('wrist-photos').createSignedUrl(path, 60);
      const l = await db.storage.from('wrist-photos').list(uid, { limit: 5 });
      const d = await db.storage.from('wrist-photos').download(path);
      return { rows: (t.data || []).length, updated: (upd.data || []).length, signed: !!(s.data && s.data.signedUrl), listed: (l.data || []).length, downloaded: !!d.data };
    }, made);
    expect(seen).toEqual({ rows: 0, updated: 0, signed: false, listed: 0, downloaded: false });
  } finally {
    const left = await a.evaluate(async ({ id, path }) => {
      await db.storage.from('wrist-photos').remove([path]);
      await db.from('wrist_tests').delete().eq('id', id);
      const t = await db.from('wrist_tests').select('id').eq('id', id);
      const l = await db.storage.from('wrist-photos').list(currentUser.id, { limit: 100 });
      return { rows: (t.data || []).length, photo: (l.data || []).some(o => path.endsWith(o.name)) };
    }, made);
    expect(left).toEqual({ rows: 0, photo: false });
    await ctx1.close(); await ctx2.close();
  }
});
