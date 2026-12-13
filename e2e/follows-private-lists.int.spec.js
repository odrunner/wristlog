// ── Who may read who follows whom (live rules, reads only) ───────────────────
//
// Logged out: nothing. Signed in: your own rows, and the follower list of a
// profile you may see (public, or you follow it). A private or followers-only
// profile's follower list is for its approved followers only; the server used
// to answer any signed-in member and the app merely did not ask.
//
// Run: npx playwright test e2e/follows-private-lists.int.spec.js --project=integration

import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  const response = await page.goto('/dev-config.js');
  if (!response || response.status() !== 200) test.skip(true, 'dev-config.js not found — skipping integration tests');
});

async function devLogin(page) {
  await page.goto('/');
  await page.waitForSelector('#auth-screen', { state: 'visible', timeout: 10_000 });
  await page.click('#dev-login-wrap button:first-child');
  await page.waitForSelector('#auth-screen', { state: 'hidden', timeout: 15_000 });
  await page.waitForSelector('nav', { state: 'visible', timeout: 5_000 });
}

test('logged out: the follow table answers with no rows', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('#auth-screen', { state: 'visible', timeout: 10_000 });
  const out = await page.evaluate(async () => {
    const { data, error } = await db.from('follows').select('follower_id').limit(50);
    return { n: (data || []).length, error: error ? error.message : null };
  });
  expect(out.n).toBe(0);
});

test('signed in: own rows and public profiles\' followers are readable; a private profile\'s followers are not', async ({ page }) => {
  await devLogin(page);
  const out = await page.evaluate(async () => {
    const me = currentUser.id;
    const mine = await db.from('follows').select('following_id').eq('follower_id', me);
    const iFollow = new Set((mine.data || []).map((r) => r.following_id));
    const theirs = await db.from('follows').select('follower_id').eq('following_id', me);

    // Every row the server gives this member, checked against the rule.
    const all = await db.from('follows').select('follower_id, following_id').limit(2000);
    const rows = all.data || [];
    const ids = [...new Set(rows.map((r) => r.following_id))];
    const priv = {};
    for (let i = 0; i < ids.length; i += 100) {
      const { data } = await db.from('profiles').select('id, profile_privacy').in('id', ids.slice(i, i + 100));
      (data || []).forEach((p) => { priv[p.id] = p.profile_privacy; });
    }
    const allowed = (r) => r.follower_id === me || r.following_id === me || iFollow.has(r.following_id)
      || !['private', 'followers', 'friends_only'].includes(priv[r.following_id] || 'public');
    const leaked = rows.filter((r) => !allowed(r)).length;

    // A non-public profile this member does not follow: its follower list and its counts.
    const { data: locked } = await db.from('profiles').select('id').in('profile_privacy', ['private', 'followers']).neq('id', me).limit(200);
    const targets = (locked || []).map((p) => p.id).filter((id) => !iFollow.has(id));
    let lockedRows = 0, lockedCounts = 0;
    for (const id of targets.slice(0, 25)) {
      const r = await db.from('follows').select('follower_id').eq('following_id', id).neq('follower_id', me);
      lockedRows += (r.data || []).length;
      const c = await db.rpc('follow_counts', { p_user: id });
      if (c.data) lockedCounts++;
    }
    // A public profile: counts answer, and are at least what the rows show.
    const pub = rows.find((r) => (priv[r.following_id] || 'public') === 'public' && r.following_id !== me);
    let pubOk = null;
    if (pub) {
      const c = await db.rpc('follow_counts', { p_user: pub.following_id });
      const listed = rows.filter((r) => r.following_id === pub.following_id).length;
      pubOk = !!c.data && Number(c.data.followers) === listed && Number(c.data.following) >= 0;
    }
    const own = await db.rpc('follow_counts', { p_user: me });
    return {
      mineErr: mine.error?.message || null, mine: iFollow.size, theirs: (theirs.data || []).length,
      total: rows.length, leaked, targets: targets.length, lockedRows, lockedCounts, pubOk,
      own: own.data, ownErr: own.error?.message || null,
    };
  });
  expect(out.mineErr).toBeNull();
  expect(out.mine).toBeGreaterThan(0);          // the two test accounts follow each other
  expect(out.theirs).toBeGreaterThan(0);
  expect(out.total).toBeGreaterThan(out.mine);  // public profiles' followers still readable
  expect(out.leaked).toBe(0);
  expect(out.targets).toBeGreaterThan(0);
  expect(out.lockedRows).toBe(0);
  expect(out.lockedCounts).toBe(0);
  expect(out.pubOk).toBe(true);
  expect(out.ownErr).toBeNull();
  expect(Number(out.own.following)).toBe(out.mine);
  expect(Number(out.own.followers)).toBe(out.theirs);
});
