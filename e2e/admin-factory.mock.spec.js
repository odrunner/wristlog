import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot } from './helpers.js';

// Admin → Factory tab (AI factory, Phase 1). The owner writes an idea down, agents on
// the Mac Mini turn it into a plan, and the owner approves it here. The tab only talks
// to four RPCs (sql/2026-12-19-factory.sql): factory_list, factory_submit,
// factory_decide and factory_set_paused, and since Phase 3 a fifth,
// factory_set_auto_ship (sql/2026-12-20-factory-phase3.sql). All of them are mocked here.

const ADMIN_ID = 'd70b1a85-4f31-4431-b3b7-db76543daaf5';
const json = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
const minsAgo = m => new Date(Date.now() - m * 60000).toISOString();

const PLANNED = {
  id: '11111111-1111-4111-8111-111111111111', created_at: minsAgo(30), source: 'owner',
  text: 'Show the <b>wear count</b> on each watch card', status: 'planned', lane: 'auto',
  plan: { summary: 'Add a small <i>count</i> under the watch name.', steps: ['one'], lane: 'auto', questions: ['Count this year or all time?'] },
  pr_url: null, last_error: null,
};
const READY = {
  id: '22222222-2222-4222-8222-222222222222', created_at: minsAgo(60), source: 'owner',
  text: 'Sort the wishlist by price', status: 'ready', lane: 'approval', plan: { summary: 'Sort it.' },
  pr_url: 'https://github.com/odrunner/wristlog/pull/7', last_error: null,
};
const BUILDING = { id: '33333333-3333-4333-8333-333333333333', created_at: minsAgo(90), text: 'Bigger buttons', status: 'building', lane: 'auto' };
const LIVE = { id: '44444444-4444-4444-8444-444444444444', created_at: minsAgo(200), text: 'A quieter toast', status: 'live', lane: 'auto' };
const STUCK = { id: '55555555-5555-4555-8555-555555555555', created_at: minsAgo(300), text: 'Rewrite the feed', status: 'stuck', last_error: 'tests failed three times' };

const minsAhead = m => new Date(Date.now() + m * 60000).toISOString();
// The viewer's local 24-hour clock (Node and the browser share the machine's time zone).
const hhmm = iso => { const d = new Date(iso); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };

// auto_ship left out = a database from before Phase 3 (no switch in the state).
function listBody({ heartbeat = minsAgo(3), paused = false, auth_ok = true, items = [PLANNED, READY, BUILDING, LIVE, STUCK], builds = 2, max = null, backoff_until = null, note = null, auto_ship, auto_week, auto_week_max } = {}) {
  return {
    state: { paused, max_builds: max, heartbeat_at: heartbeat, auth_ok, backoff_until, note, auto_ship },
    items,
    today: { builds, max_builds: max, auto_week, auto_week_max },
  };
}

// Signs in as the admin, mocks the four RPCs, opens the Factory tab. Returns the
// recorded calls by RPC name.
async function openFactory(page, { list = listBody(), listError = false, clock = false } = {}) {
  await page.setViewportSize({ width: 402, height: 860 });
  if (clock) await page.clock.install();
  await mockSupabase(page);
  const calls = { factory_list: 0, factory_submit: [], factory_decide: [], factory_set_paused: [], factory_set_auto_ship: [] };
  // state.listError fails factory_list from then on; state.hold keeps decide/pause calls
  // open until state.release() is called; state.decideError fails factory_decide.
  const state = { list, listError, hold: false, release: () => {}, decideError: false };
  await page.route('**/rest/v1/rpc/factory_list*', r => {
    calls.factory_list++;
    if (state.listError) return r.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ code: 'PGRST202', message: 'Could not find the function public.factory_list' }) });
    return r.fulfill(json(state.list));
  });
  for (const name of ['factory_submit', 'factory_decide', 'factory_set_paused', 'factory_set_auto_ship']) {
    await page.route(`**/rest/v1/rpc/${name}*`, async r => {
      calls[name].push(r.request().postDataJSON());
      if (state.hold && name !== 'factory_submit') await new Promise(res => { state.release = res; });
      if (state.decideError && name === 'factory_decide') return r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ code: 'P0001', message: 'not allowed now' }) });
      return r.fulfill(json(name === 'factory_submit' ? '99999999-9999-4999-8999-999999999999' : null));
    });
  }
  await injectSession(page, { id: ADMIN_ID, email: 'admin@wrotate.com', aud: 'authenticated' });
  await page.goto('/');
  await waitForAppBoot(page);
  await page.evaluate(() => showAdminPage());
  await page.waitForSelector('#page-admin.active', { timeout: 5000 });
  await page.locator('#admin-tabs button.chip[data-tab="factory"]').click();
  await expect(page.locator('#admin-tab-factory')).toBeVisible();
  return { calls, state };
}

// Counts the "could not reach" toasts from here on (wraps the page's toast()).
async function countToasts(page) {
  await page.evaluate(() => {
    window.__reach = 0;
    const real = window.toast;
    window.toast = (msg, ...rest) => { if (msg === 'Could not reach the factory just now.') window.__reach++; return real(msg, ...rest); };
  });
}
const reachToasts = page => page.evaluate(() => window.__reach);

test.describe('Admin Factory tab (mocked)', () => {
  test('a member never sees the tab and the list is never asked for', async ({ page }) => {
    await mockSupabase(page);
    let asked = 0;
    await page.route('**/rest/v1/rpc/factory_list*', r => { asked++; return r.fulfill(json(listBody())); });
    await injectSession(page);
    await page.goto('/');
    await waitForAppBoot(page);
    await page.evaluate(() => showAdminPage());
    await expect(page.locator('#page-admin')).not.toHaveClass(/active/);
    await expect(page.locator('#admin-tabs button[data-tab="factory"]')).toBeHidden();
    await expect(page.locator('#admin-tab-factory')).toBeHidden();
    expect(asked).toBe(0);
  });

  test('status line, groups, and Send writes the idea down and clears the box', async ({ page }) => {
    const { calls } = await openFactory(page);
    const status = page.locator('#factory-status');
    await expect(status).toHaveText('Factory checked in 3 minutes ago. Signed in. Today: 2 builds.');
    await expect(status).not.toHaveClass(/u-c-danger-text/);

    const waiting = page.locator('#factory-waiting');
    await expect(waiting).toContainText('Waiting for you');
    await expect(waiting.locator('[data-factory-id]')).toHaveCount(2);
    await expect(page.locator('#factory-progress')).toContainText('Being built');
    await expect(page.locator('#factory-done')).toContainText('tests failed three times');
    // A live item with no commit on record has nothing to take back: no button.
    await expect(page.locator('#factory-done [data-factory-id="' + LIVE.id + '"]').getByRole('button')).toHaveCount(0);

    // The ready item: Ship / Drop and the pull-request link.
    const ready = page.locator(`[data-factory-id="${READY.id}"]`);
    await expect(ready.getByRole('button')).toHaveText(['Ship', 'Drop']);
    // The lane belongs to the plan the owner approved; a ready item does not repeat it.
    await expect(ready).not.toContainText('Needs your approval at each step');
    const pr = ready.locator('a[href="https://github.com/odrunner/wristlog/pull/7"]');
    await expect(pr).toHaveAttribute('rel', /noopener/);

    const before = calls.factory_list;
    await page.fill('#factory-idea', '  Let members pin a watch  ');
    await page.locator('#admin-tab-factory').getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => calls.factory_submit.length).toBe(1);
    expect(calls.factory_submit[0]).toEqual({ p_text: 'Let members pin a watch' });
    await expect(page.locator('#factory-idea')).toHaveValue('');
    await expect.poll(() => calls.factory_list).toBeGreaterThan(before);
  });

  test('a planned item shows its plan and Approve / Change / Drop; Approve sends the decision', async ({ page }) => {
    const { calls } = await openFactory(page);
    const item = page.locator(`[data-factory-id="${PLANNED.id}"]`);
    // Text an agent or the owner wrote is shown as text, never as markup.
    await expect(item).toContainText('Show the <b>wear count</b> on each watch card');
    await expect(item).toContainText('Add a small <i>count</i> under the watch name.');
    await expect(item.locator('b, i')).toHaveCount(0);
    await expect(item).toContainText('Ships by itself');
    await expect(item).toContainText('1. one');
    await expect(item).toContainText('Count this year or all time?');
    await expect(item.getByRole('button')).toHaveText(['Approve', 'Change', 'Drop']);

    const before = calls.factory_list;
    await item.getByRole('button', { name: 'Approve' }).click();
    await expect.poll(() => calls.factory_decide.length).toBe(1);
    expect(calls.factory_decide[0]).toEqual({ p_id: PLANNED.id, p_decision: 'approve' });
    await expect.poll(() => calls.factory_list).toBeGreaterThan(before);
  });

  test('Change opens a one-line note and sends it with the decision', async ({ page }) => {
    const { calls } = await openFactory(page);
    const item = page.locator(`[data-factory-id="${PLANNED.id}"]`);
    await item.getByRole('button', { name: 'Change' }).click();
    const note = page.locator(`#factory-note-${PLANNED.id}`);
    await expect(note).toBeVisible();
    await expect(note).toHaveAttribute('type', 'text');
    await note.fill('All time, please');
    await item.getByRole('button', { name: 'Send change' }).click();
    await expect.poll(() => calls.factory_decide.length).toBe(1);
    expect(calls.factory_decide[0]).toEqual({ p_id: PLANNED.id, p_decision: 'change', p_note: 'All time, please' });
  });

  test('Drop asks first in the page, then sends the decision', async ({ page }) => {
    const { calls } = await openFactory(page);
    const item = page.locator(`[data-factory-id="${PLANNED.id}"]`);
    await item.getByRole('button', { name: 'Drop' }).click();
    await page.waitForSelector('#confirm-modal:not(.hidden)');
    expect(calls.factory_decide.length).toBe(0);
    await page.click('#confirm-ok-btn');
    await expect.poll(() => calls.factory_decide.length).toBe(1);
    expect(calls.factory_decide[0]).toEqual({ p_id: PLANNED.id, p_decision: 'drop' });
  });

  test('Pause switches the factory off', async ({ page }) => {
    const { calls, state } = await openFactory(page);
    state.list = listBody({ paused: true });
    await page.locator('#factory-pause-btn').click();
    await expect.poll(() => calls.factory_set_paused.length).toBe(1);
    expect(calls.factory_set_paused[0]).toEqual({ p_paused: true });
    await expect(page.locator('#factory-pause-btn')).toHaveText('Resume');
    await expect(page.locator('#factory-status')).toHaveClass(/u-c-danger-text/);
  });

  test('a stale heartbeat and a failed sign-in show the warning', async ({ page }) => {
    await openFactory(page, { list: listBody({ heartbeat: minsAgo(40), auth_ok: false, builds: 1, max: 3 }) });
    const status = page.locator('#factory-status');
    await expect(status).toHaveText('Factory checked in 40 minutes ago. The factory could not sign in to Claude. Today: 1 of 3 builds.');
    await expect(status).toHaveClass(/u-c-danger-text/);
    // The warning changes the colour only, not the size.
    const size = await status.evaluate(el => getComputedStyle(el).fontSize);
    const meta = await page.evaluate(() => { const d = document.createElement('div'); d.className = 'text-meta'; document.body.appendChild(d); const f = getComputedStyle(d).fontSize; d.remove(); return f; });
    expect(size).toBe(meta);
  });

  test('before the SQL is applied the tab says so in one line', async ({ page }) => {
    await openFactory(page, { listError: true });
    await expect(page.locator('#admin-tab-factory')).toContainText('The factory is not set up yet.');
    await expect(page.locator('#factory-compose')).toBeHidden();
  });

  test('fix round 1: Change then Drop on the same item does not stop the poll', async ({ page }) => {
    const { calls } = await openFactory(page, { clock: true });
    const item = page.locator(`[data-factory-id="${PLANNED.id}"]`);
    await item.getByRole('button', { name: 'Change' }).click();
    await item.getByRole('button', { name: 'Drop' }).click();
    await page.waitForSelector('#confirm-modal:not(.hidden)');
    await page.click('#confirm-ok-btn');
    await expect.poll(() => calls.factory_decide.length).toBe(1);
    const before = calls.factory_list;
    await page.clock.runFor(31000);
    await expect.poll(() => calls.factory_list).toBeGreaterThan(before);
    const next = calls.factory_list;
    await page.clock.runFor(31000);
    await expect.poll(() => calls.factory_list).toBeGreaterThan(next);
  });

  test('fix round 1: a second tap while the call runs sends nothing', async ({ page }) => {
    const { calls, state } = await openFactory(page);
    state.hold = true;
    const item = page.locator(`[data-factory-id="${PLANNED.id}"]`);
    await item.getByRole('button', { name: 'Approve' }).click();
    await expect.poll(() => calls.factory_decide.length).toBe(1);
    await expect(item.getByRole('button', { name: 'Approve' })).toBeDisabled();
    await expect(item.getByRole('button', { name: 'Drop' })).toBeDisabled();
    await item.getByRole('button', { name: 'Approve' }).click({ force: true });
    await page.waitForTimeout(300);
    expect(calls.factory_decide.length).toBe(1);
    state.release();
    // Pause is held too while its call runs.
    await page.locator('#factory-pause-btn').click();
    await expect.poll(() => calls.factory_set_paused.length).toBe(1);
    await expect(page.locator('#factory-pause-btn')).toBeDisabled();
    await page.locator('#factory-pause-btn').click({ force: true });
    await page.waitForTimeout(300);
    expect(calls.factory_set_paused.length).toBe(1);
    state.release();
    await expect(page.locator('#factory-pause-btn')).toBeEnabled();
  });

  test('fix round 1: a typed change note survives a poll re-render', async ({ page }) => {
    const { calls } = await openFactory(page, { clock: true });
    const item = page.locator(`[data-factory-id="${PLANNED.id}"]`);
    await item.getByRole('button', { name: 'Change' }).click();
    const note = page.locator(`#factory-note-${PLANNED.id}`);
    await note.fill('All time, please');
    const before = calls.factory_list;
    await page.clock.runFor(31000);
    await expect.poll(() => calls.factory_list).toBeGreaterThan(before);
    await expect(note).toHaveValue('All time, please');
    await expect(note).toBeFocused();
  });

  test('final wave B5: while the owner types a note, a poll updates the status line and Pause only', async ({ page }) => {
    const { calls, state } = await openFactory(page, { clock: true });
    const item = page.locator(`[data-factory-id="${PLANNED.id}"]`);
    await item.getByRole('button', { name: 'Change' }).click();
    const note = page.locator(`#factory-note-${PLANNED.id}`);
    await note.fill('All time');
    await note.evaluate(el => { el.__mine = true; });             // the same field, not a rebuilt one
    const NEW = { id: '66666666-6666-4666-8666-666666666666', created_at: minsAgo(1), text: 'A brand new idea', status: 'idea' };
    state.list = listBody({ paused: true, builds: 5, items: [NEW, PLANNED, READY, BUILDING, LIVE, STUCK] });
    const before = calls.factory_list;
    await page.clock.runFor(31000);
    await expect.poll(() => calls.factory_list).toBeGreaterThan(before);
    await expect(page.locator('#factory-status')).toContainText('Paused.');
    await expect(page.locator('#factory-status')).toContainText('Today: 5 builds.');
    await expect(page.locator('#factory-pause-btn')).toHaveText('Resume');
    expect(await note.evaluate(el => el.__mine === true)).toBe(true);
    await expect(note).toBeFocused();
    await expect(note).toHaveValue('All time');
    await expect(page.locator(`[data-factory-id="${NEW.id}"]`)).toHaveCount(0);   // the list waits
    // Closing the note brings the list up to date at once.
    await item.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator(`[data-factory-id="${NEW.id}"]`)).toBeVisible();
  });

  test('final wave B5: an open note that has lost focus lets the next poll refresh the list, text kept', async ({ page }) => {
    const { calls, state } = await openFactory(page, { clock: true });
    const item = page.locator(`[data-factory-id="${PLANNED.id}"]`);
    await item.getByRole('button', { name: 'Change' }).click();
    const note = page.locator(`#factory-note-${PLANNED.id}`);
    await note.fill('All time');
    await note.evaluate(el => el.blur());
    const NEW = { id: '66666666-6666-4666-8666-666666666666', created_at: minsAgo(1), text: 'A brand new idea', status: 'idea' };
    state.list = listBody({ items: [NEW, PLANNED, READY] });
    const before = calls.factory_list;
    await page.clock.runFor(31000);
    await expect.poll(() => calls.factory_list).toBeGreaterThan(before);
    await expect(page.locator(`[data-factory-id="${NEW.id}"]`)).toBeVisible();
    await expect(page.locator(`#factory-note-${PLANNED.id}`)).toHaveValue('All time');
  });

  test('final wave B7: acting on another item, or a failed call, leaves an open note alone', async ({ page }) => {
    const { calls, state } = await openFactory(page);
    const item = page.locator(`[data-factory-id="${PLANNED.id}"]`);
    await item.getByRole('button', { name: 'Change' }).click();
    const note = page.locator(`#factory-note-${PLANNED.id}`);
    await note.fill('All time');
    // Drop the ready item: the note on the planned one stays open with its text.
    await page.locator(`[data-factory-id="${READY.id}"]`).getByRole('button', { name: 'Drop' }).click();
    await page.waitForSelector('#confirm-modal:not(.hidden)');
    await page.click('#confirm-ok-btn');
    await expect.poll(() => calls.factory_decide.length).toBe(1);
    expect(calls.factory_decide[0]).toEqual({ p_id: READY.id, p_decision: 'drop' });
    await expect.poll(() => calls.factory_list).toBeGreaterThan(1);
    await expect(note).toBeVisible();
    await expect(note).toHaveValue('All time');
    // Approve on the note's own item fails: the note stays too.
    state.decideError = true;
    await item.getByRole('button', { name: 'Approve' }).click();
    await expect.poll(() => calls.factory_decide.length).toBe(2);
    await expect(page.locator('#toast')).toContainText('Could not approve');
    await expect(note).toBeVisible();
    await expect(note).toHaveValue('All time');
    // It works on the second try: now the note closes.
    state.decideError = false;
    await item.getByRole('button', { name: 'Approve' }).click();
    await expect.poll(() => calls.factory_decide.length).toBe(3);
    await expect(note).toHaveCount(0);
  });

  test('final wave B8: Pause is held while the last refresh failed', async ({ page }) => {
    const { calls, state } = await openFactory(page, { clock: true });
    const pause = page.locator('#factory-pause-btn');
    await expect(pause).toBeEnabled();
    state.listError = true;
    await page.clock.runFor(31000);
    await expect.poll(() => calls.factory_list).toBe(2);
    await expect(pause).toBeDisabled();
    state.listError = false;
    await page.clock.runFor(31000);
    await expect.poll(() => calls.factory_list).toBe(3);
    await expect(pause).toBeEnabled();
  });

  test('final wave B1: the plan-limit wait and the runner note show, as text, as a warning', async ({ page }) => {
    const until = minsAhead(42);
    await openFactory(page, { list: listBody({ backoff_until: until, note: 'Disk <b>full</b> on the Mac Mini.' }) });
    const status = page.locator('#factory-status');
    await expect(status).toHaveText(`Factory checked in 3 minutes ago. Waiting for the plan limit until ${hhmm(until)}. Signed in. Today: 2 builds. Disk <b>full</b> on the Mac Mini.`);
    await expect(status.locator('b')).toHaveCount(0);
    await expect(status).toHaveClass(/u-c-danger-text/);
  });

  test('Phase 2: a failed sign-in with a wait says when it tries again, not the plan limit', async ({ page }) => {
    const until = minsAhead(25);
    await openFactory(page, { list: listBody({ auth_ok: false, backoff_until: until }) });
    const status = page.locator('#factory-status');
    await expect(status).toHaveText(`Factory checked in 3 minutes ago. The factory could not sign in to Claude. Trying again at ${hhmm(until)}. Today: 2 builds.`);
    await expect(status).not.toContainText('plan limit');
    await expect(status).toHaveClass(/u-c-danger-text/);
  });

  test('Phase 2: a reviewing item says which stage it is in, and the pull request shows from review on', async ({ page }) => {
    const PR = n => 'https://github.com/odrunner/wristlog/pull/' + n;
    const REVIEW_WAIT = { id: 'c1111111-1111-4111-8111-111111111111', created_at: minsAgo(5), text: 'Not started', status: 'reviewing', step_started_at: null, pr_url: null };
    const REVIEW_READ = { id: 'c5555555-5555-4555-8555-555555555555', created_at: minsAgo(5), text: 'Being read', status: 'reviewing', step_started_at: minsAgo(2), pr_url: null };
    const REVIEW_TESTS = { id: 'c2222222-2222-4222-8222-222222222222', created_at: minsAgo(6), text: 'Tests running', status: 'reviewing', step_started_at: minsAgo(3), pr_url: PR(11) };
    const SHIPPING = { id: 'c3333333-3333-4333-8333-333333333333', created_at: minsAgo(7), text: 'Going out', status: 'shipping', pr_url: PR(12) };
    const LIVE_PR = { ...LIVE, pr_url: PR(13) };
    const STUCK_PR = { ...STUCK, pr_url: PR(14) };
    const BUILDING_PR = { ...BUILDING, pr_url: PR(15) };
    const NOT_GITHUB = { id: 'c4444444-4444-4444-8444-444444444444', created_at: minsAgo(8), text: 'Odd link', status: 'shipping', pr_url: 'https://example.com/pull/1' };
    await openFactory(page, { list: listBody({ items: [REVIEW_WAIT, REVIEW_READ, REVIEW_TESTS, SHIPPING, LIVE_PR, STUCK_PR, BUILDING_PR, NOT_GITHUB] }) });
    const row = it => page.locator(`[data-factory-id="${it.id}"]`);
    await expect(row(REVIEW_WAIT).locator('.text-meta')).toHaveText('Waiting for review');
    await expect(row(REVIEW_WAIT).locator('a')).toHaveCount(0);
    await expect(row(REVIEW_WAIT)).not.toContainText(/NaN|Invalid/);
    await expect(row(REVIEW_READ).locator('.text-meta')).toHaveText('Being reviewed');
    await expect(row(REVIEW_READ).locator('a')).toHaveCount(0);
    await expect(row(REVIEW_TESTS).locator('.text-meta')).toHaveText('Waiting for the tests on GitHub');
    for (const [it, n] of [[REVIEW_TESTS, 11], [SHIPPING, 12], [LIVE_PR, 13], [STUCK_PR, 14]]) {
      const a = row(it).locator('a');
      await expect(a).toHaveText('Pull request');
      await expect(a).toHaveAttribute('href', PR(n));
      await expect(a).toHaveAttribute('rel', /noopener/);
      await expect(a).toHaveClass('text-gold');
    }
    await expect(row(BUILDING_PR).locator('a')).toHaveCount(0);
    await expect(row(NOT_GITHUB).locator('a')).toHaveCount(0);
  });

  test('an item shows how long ago it last changed, and no such line without a last-updated time', async ({ page }) => {
    const UPDATED = { ...BUILDING, updated_at: minsAgo(5) };
    const NO_TIME = { ...LIVE };
    const BAD_TIME = { ...STUCK, updated_at: 'not a time' };
    await openFactory(page, { list: listBody({ items: [UPDATED, NO_TIME, BAD_TIME] }) });
    const row = it => page.locator(`[data-factory-id="${it.id}"]`);
    const line = row(UPDATED).locator('[data-factory-updated]');
    await expect(line).toHaveText(/^Updated \d+m ago$/);
    await expect(line).toHaveClass('text-meta');
    // The status line keeps its own text.
    await expect(row(UPDATED).locator('.text-meta').first()).toHaveText('Being built');
    await expect(row(NO_TIME)).toBeVisible();
    await expect(row(NO_TIME).locator('[data-factory-updated]')).toHaveCount(0);
    await expect(row(NO_TIME)).not.toContainText('Updated');
    await expect(row(BAD_TIME).locator('[data-factory-updated]')).toHaveCount(0);
    await expect(row(BAD_TIME)).not.toContainText(/NaN|Invalid/);
  });

  test('final wave B1: an unknown sign-in says nothing about it and is no warning', async ({ page }) => {
    await openFactory(page, { list: listBody({ auth_ok: null }) });
    const status = page.locator('#factory-status');
    await expect(status).toHaveText('Factory checked in 3 minutes ago. Today: 2 builds.');
    await expect(status).not.toHaveClass(/u-c-danger-text/);
  });

  test('final wave B3: a plan running for a while reads "Working on a plan." with no warning', async ({ page }) => {
    const PLANNING = { id: '77777777-7777-4777-8777-777777777777', created_at: minsAgo(20), text: 'Plan me', status: 'planning', step_started_at: minsAgo(12) };
    await openFactory(page, { list: listBody({ heartbeat: minsAgo(17), items: [PLANNING, PLANNED] }) });
    const status = page.locator('#factory-status');
    await expect(status).toHaveText('Working on a plan. Signed in. Today: 2 builds.');
    await expect(status).not.toHaveClass(/u-c-danger-text/);
  });

  test('Fix round 1: a long build reads "Building a change." and does not warn about the check-in', async ({ page }) => {
    const LONG_BUILD = { id: 'c6666666-6666-4666-8666-666666666666', created_at: minsAgo(70), text: 'Big change', status: 'building', step_started_at: minsAgo(60) };
    await openFactory(page, { list: listBody({ heartbeat: minsAgo(61), items: [LONG_BUILD, PLANNED] }) });
    const status = page.locator('#factory-status');
    await expect(status).toHaveText('Building a change. Signed in. Today: 2 builds.');
    await expect(status).not.toHaveClass(/u-c-danger-text/);
  });

  test('final wave B2: an idea the planner refused shows why', async ({ page }) => {
    const REFUSED = { id: '88888888-8888-4888-8888-888888888888', created_at: minsAgo(10), text: 'Email every member today',
      status: 'dropped', lane: 'never', plan: { summary: 'Sending a broadcast is never done by the factory.', lane: 'never' } };
    const DROPPED = { id: '99999999-9999-4999-8999-999999999990', created_at: minsAgo(11), text: 'Owner dropped this', status: 'dropped', lane: 'auto', plan: { summary: 'Not shown' } };
    await openFactory(page, { list: listBody({ items: [REFUSED, DROPPED] }) });
    const row = page.locator(`[data-factory-id="${REFUSED.id}"]`);
    await expect(row).toContainText('Sending a broadcast is never done by the factory.');
    await expect(row).toContainText('Dropped · The factory will not do this');
    const other = page.locator(`[data-factory-id="${DROPPED.id}"]`);
    await expect(other).not.toContainText('Not shown');
    await expect(other.locator('.text-meta')).toHaveText('Dropped');
  });

  test('final wave B4: Drop is offered on an idea, a queued item and a stuck one', async ({ page }) => {
    const IDEA = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', created_at: minsAgo(5), text: 'An idea', status: 'idea' };
    const QUEUED = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', created_at: minsAgo(6), text: 'Approved one', status: 'queued', lane: 'auto' };
    const { calls } = await openFactory(page, { list: listBody({ items: [IDEA, QUEUED, BUILDING, STUCK] }) });
    for (const it of [IDEA, QUEUED, STUCK]) {
      await expect(page.locator(`[data-factory-id="${it.id}"]`).getByRole('button')).toHaveText(['Drop']);
    }
    await expect(page.locator(`[data-factory-id="${BUILDING.id}"]`).getByRole('button')).toHaveCount(0);
    await page.locator(`[data-factory-id="${STUCK.id}"]`).getByRole('button', { name: 'Drop' }).click();
    await page.waitForSelector('#confirm-modal:not(.hidden)');
    expect(calls.factory_decide.length).toBe(0);
    await page.click('#confirm-ok-btn');
    await expect.poll(() => calls.factory_decide.length).toBe(1);
    expect(calls.factory_decide[0]).toEqual({ p_id: STUCK.id, p_decision: 'drop' });
  });

  test('fix round 1: a failed refresh keeps what was on screen and says so', async ({ page }) => {
    const { calls, state } = await openFactory(page, { clock: true });
    await expect(page.locator(`[data-factory-id="${PLANNED.id}"]`)).toBeVisible();
    await countToasts(page);
    state.listError = true;
    for (let i = 1; i <= 2; i++) {
      await page.clock.runFor(31000);
      await expect.poll(() => calls.factory_list).toBe(1 + i);
    }
    // Final wave B6: one toast for a run of failures, not one per failed refresh.
    expect(await reachToasts(page)).toBe(1);
    await expect(page.locator(`[data-factory-id="${PLANNED.id}"]`)).toBeVisible();
    await expect(page.locator('#factory-compose')).toBeVisible();
    await expect(page.locator('#admin-tab-factory')).not.toContainText('The factory is not set up yet.');
    // The last list stays; its check-in time keeps ageing with the clock.
    await expect(page.locator('#factory-status')).toHaveText(/^Factory checked in [34] minutes ago\. Signed in\. Today: 2 builds\.$/);
    // The third failure in a row: the status line no longer looks healthy.
    await page.clock.runFor(31000);
    await expect.poll(() => calls.factory_list).toBe(4);
    await expect(page.locator('#factory-status')).toHaveText('Could not reach the factory.');
    await expect(page.locator('#factory-status')).toHaveClass(/u-c-danger-text/);
    // Back again: the real line returns.
    state.listError = false;
    await page.clock.runFor(31000);
    await expect(page.locator('#factory-status')).toHaveText(/^Factory checked in/);
    // A new run of failures gets its own (single) toast.
    state.listError = true;
    await page.clock.runFor(31000);
    await page.clock.runFor(31000);
    await expect.poll(() => calls.factory_list).toBe(7);
    expect(await reachToasts(page)).toBe(2);
  });

  test('fix round 1: an older answer never paints over a newer one', async ({ page }) => {
    await openFactory(page);
    const painted = await page.evaluate(async () => {
      const real = db.rpc.bind(db);
      let n = 0;
      db.rpc = (name, args) => {
        if (name !== 'factory_list') return real(name, args);
        const mine = ++n;
        const body = { state: { heartbeat_at: new Date().toISOString(), auth_ok: true }, today: { builds: mine === 1 ? 7 : 8 }, items: [] };
        return new Promise(res => setTimeout(() => res({ data: body, error: null }), mine === 1 ? 300 : 10));
      };
      await Promise.all([loadAdminFactory(), loadAdminFactory()]);
      db.rpc = real;
      return document.getElementById('factory-status').textContent;
    });
    expect(painted).toContain('Today: 8 builds.');
  });

  // ── Phase 3: changes that ship themselves ──────────────────────────────────

  test('Phase 3: the switch row is hidden on a database from before the switch', async ({ page }) => {
    await openFactory(page);
    await expect(page.locator('#factory-pause-btn')).toBeVisible();
    await expect(page.locator('#factory-auto-row')).toBeHidden();
    await expect(page.getByText('Ship safe changes by itself')).toBeHidden();
  });

  test('Phase 3: the switch off says Off, asks before turning on, then turns it on', async ({ page }) => {
    const { calls, state } = await openFactory(page, { list: listBody({ auto_ship: false, auto_week: 2, auto_week_max: 10 }) });
    const row = page.locator('#factory-auto-row');
    await expect(row).toBeVisible();
    await expect(row).toContainText('Ship safe changes by itself');
    await expect(page.locator('#factory-auto-state')).toHaveText('Off');
    await expect(page.locator('#factory-auto-btn')).toHaveText('Turn on');
    await expect(page.locator('#factory-auto-btn')).toHaveClass('btn btn-ghost btn-sm');
    // Off: no weekly count.
    await expect(page.locator('#factory-auto-week')).toBeHidden();
    await expect(row).not.toContainText('shipped by itself this week');

    // Cancel sends nothing.
    await page.locator('#factory-auto-btn').click();
    await page.waitForSelector('#confirm-modal:not(.hidden)');
    await expect(page.locator('#confirm-msg')).toHaveText('Safe changes will go live with no tap, be checked on the live site, and be undone if the check fails.');
    await expect(page.locator('#confirm-ok-btn')).toHaveText('Turn on');
    await page.locator('#confirm-modal').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('#confirm-modal')).toBeHidden();
    await page.waitForTimeout(200);
    expect(calls.factory_set_auto_ship.length).toBe(0);

    // Turn on, confirmed: the call goes out, the list is fetched again and shows the switch on.
    state.list = listBody({ auto_ship: true, auto_week: 2, auto_week_max: 10 });
    const before = calls.factory_list;
    await page.locator('#factory-auto-btn').click();
    await page.waitForSelector('#confirm-modal:not(.hidden)');
    expect(calls.factory_set_auto_ship.length).toBe(0);
    await page.click('#confirm-ok-btn');
    await expect.poll(() => calls.factory_set_auto_ship.length).toBe(1);
    expect(calls.factory_set_auto_ship[0]).toEqual({ p_on: true });
    await expect.poll(() => calls.factory_list).toBeGreaterThan(before);
    await expect(page.locator('#factory-auto-state')).toHaveText('On');
    await expect(page.locator('#factory-auto-btn')).toHaveText('Turn off');
    await expect(page.locator('#factory-auto-week')).toHaveText('2 of 10 shipped by itself this week');
    await expect(page.locator('#factory-auto-week')).toHaveClass('text-meta');
  });

  test('Phase 3: the switch on turns off with no question, held while its call runs', async ({ page }) => {
    const { calls, state } = await openFactory(page, { list: listBody({ auto_ship: true, auto_week: 4, auto_week_max: 10 }) });
    await expect(page.locator('#factory-auto-state')).toHaveText('On');
    await expect(page.locator('#factory-auto-week')).toHaveText('4 of 10 shipped by itself this week');
    state.hold = true;
    state.list = listBody({ auto_ship: false, auto_week: 4, auto_week_max: 10 });
    await page.locator('#factory-auto-btn').click();
    await expect.poll(() => calls.factory_set_auto_ship.length).toBe(1);
    await expect(page.locator('#confirm-modal')).toBeHidden();
    expect(calls.factory_set_auto_ship[0]).toEqual({ p_on: false });
    await expect(page.locator('#factory-auto-btn')).toBeDisabled();
    await page.locator('#factory-auto-btn').click({ force: true });
    await page.waitForTimeout(300);
    expect(calls.factory_set_auto_ship.length).toBe(1);
    state.release();
    await expect(page.locator('#factory-auto-btn')).toBeEnabled();
    await expect(page.locator('#factory-auto-state')).toHaveText('Off');
    await expect(page.locator('#factory-auto-btn')).toHaveText('Turn on');
    await expect(page.locator('#factory-auto-week')).toBeHidden();
  });

  test('Phase 3: a refused switch call says so and the switch stays as it was', async ({ page }) => {
    const { calls } = await openFactory(page, { list: listBody({ auto_ship: true, auto_week: 1, auto_week_max: 10 }) });
    await page.route('**/rest/v1/rpc/factory_set_auto_ship*', r => {
      calls.factory_set_auto_ship.push(r.request().postDataJSON());
      return r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ code: 'P0001', message: 'admin only' }) });
    });
    await page.locator('#factory-auto-btn').click();
    await expect.poll(() => calls.factory_set_auto_ship.length).toBe(1);
    await expect(page.locator('#toast')).toContainText('Could not turn off shipping by itself');
    await expect(page.locator('#factory-auto-state')).toHaveText('On');
    await expect(page.locator('#factory-auto-btn')).toBeEnabled();
  });

  test('Phase 3: on with no weekly numbers shows no count', async ({ page }) => {
    await openFactory(page, { list: listBody({ auto_ship: true }) });
    await expect(page.locator('#factory-auto-state')).toHaveText('On');
    await expect(page.locator('#factory-auto-week')).toBeHidden();
  });

  test('Phase 3: a shipping item says where it stands', async ({ page }) => {
    const ship = (n, extra) => ({ id: `d${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`, created_at: minsAgo(n), text: 'Ship ' + n, status: 'shipping', ...extra });
    const START = ship(1, { ship: null });
    const CHECKS = ship(2, { ship: { stage: 'checks', auto: true } });
    const DEPLOYING = ship(3, { ship: { stage: 'deploying', at: minsAgo(2) } });
    const PUSHING = ship(4, { ship: { pushing: true } });
    const WATCHING = ship(5, { ship: { stage: 'watching', stamped: 'wristlog-v1700' } });
    const UNDO_TAP = ship(6, { ship: { stage: 'watching' }, plan: { undo: true } });
    const UNDO_RUN = ship(7, { ship: { stage: 'watching', undo: { stage: 'deploying' } } });
    const ODD = ship(8, { ship: { stage: 'somewhere' } });
    await openFactory(page, { list: listBody({ items: [START, CHECKS, DEPLOYING, PUSHING, WATCHING, UNDO_TAP, UNDO_RUN, ODD] }) });
    const meta = it => page.locator(`[data-factory-id="${it.id}"] .text-meta`);
    await expect(meta(START)).toHaveText('Getting ready to go live');
    await expect(meta(CHECKS)).toHaveText('Waiting for the tests');
    await expect(meta(DEPLOYING)).toHaveText('Going live');
    await expect(meta(PUSHING)).toHaveText('Going live');
    await expect(meta(WATCHING)).toHaveText('Checking the live site');
    await expect(meta(UNDO_TAP)).toHaveText('Undoing');
    await expect(meta(UNDO_RUN)).toHaveText('Undoing');
    await expect(meta(ODD)).toHaveText('Getting ready to go live');
    // Drop only before the push (final wave T1); nothing once the change may be on main.
    for (const it of [START, CHECKS]) await expect(page.locator(`[data-factory-id="${it.id}"]`).getByRole('button')).toHaveText(['Drop']);
    for (const it of [DEPLOYING, PUSHING, WATCHING, UNDO_TAP, UNDO_RUN, ODD]) await expect(page.locator(`[data-factory-id="${it.id}"]`).getByRole('button')).toHaveCount(0);
  });

  test('Phase 3: a live item says who shipped it, shows a failed check, and offers Undo with a commit', async ({ page }) => {
    const live = (n, extra) => ({ id: `e${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`, created_at: minsAgo(n), text: 'Live ' + n, status: 'live', ...extra });
    const BY_ITSELF = live(1, { ship: { auto: true, at: minsAgo(30), check: { ok: true, failures: [] } }, commit_sha: 'abc123' });
    const BY_YOU = live(2, { ship: { auto: false, at: minsAgo(40) }, commit_sha: 'def456' });
    const FAILED = live(3, { ship: { auto: true, check: { ok: false, at: minsAgo(5), failures: ['The <b>feed</b> did not load.', 'Stats did not load.'] } } });
    const OLD = live(4, {});
    await openFactory(page, { list: listBody({ items: [BY_ITSELF, BY_YOU, FAILED, OLD] }) });
    const row = it => page.locator(`[data-factory-id="${it.id}"]`);
    await expect(row(BY_ITSELF).locator('.text-meta')).toHaveText('Live · Shipped by itself');
    await expect(row(BY_YOU).locator('.text-meta')).toHaveText('Live · Shipped by you');
    await expect(row(OLD).locator('.text-meta')).toHaveText('Live · Shipped by you');
    // The failed check: its first sentence, as text, in the danger colour.
    await expect(row(FAILED).locator('.text-meta')).toHaveText('Live · Shipped by itself');
    const note = row(FAILED).locator('.text-danger');
    await expect(note).toHaveText('The <b>feed</b> did not load.');
    await expect(note.locator('b')).toHaveCount(0);
    await expect(row(FAILED)).not.toContainText('Stats did not load.');
    await expect(row(BY_ITSELF).locator('.text-danger')).toHaveCount(0);
    // Undo only where there is a commit to take back.
    await expect(row(BY_ITSELF).getByRole('button')).toHaveText(['Undo']);
    await expect(row(BY_ITSELF).getByRole('button')).toHaveClass('btn btn-ghost btn-sm');
    await expect(row(BY_YOU).getByRole('button')).toHaveText(['Undo']);
    await expect(row(FAILED).getByRole('button')).toHaveCount(0);
    await expect(row(OLD).getByRole('button')).toHaveCount(0);
  });

  test('Phase 3: Undo asks first in the page, then sends the decision', async ({ page }) => {
    const LIVE_SHA = { ...LIVE, commit_sha: 'abc123', ship: { auto: false } };
    const { calls } = await openFactory(page, { list: listBody({ items: [LIVE_SHA] }) });
    const row = page.locator(`[data-factory-id="${LIVE.id}"]`);
    // Cancel sends nothing.
    await row.getByRole('button', { name: 'Undo' }).click();
    await page.waitForSelector('#confirm-modal:not(.hidden)');
    await expect(page.locator('#confirm-msg')).toHaveText('Take this change back off the live site?');
    await expect(page.locator('#confirm-ok-btn')).toHaveText('Undo');
    await page.locator('#confirm-modal').getByRole('button', { name: 'Cancel' }).click();
    await page.waitForTimeout(200);
    expect(calls.factory_decide.length).toBe(0);
    // Confirmed: the undo decision goes out.
    await row.getByRole('button', { name: 'Undo' }).click();
    await page.waitForSelector('#confirm-modal:not(.hidden)');
    await page.click('#confirm-ok-btn');
    await expect.poll(() => calls.factory_decide.length).toBe(1);
    expect(calls.factory_decide[0]).toEqual({ p_id: LIVE.id, p_decision: 'undo' });
  });

  test('Phase 3: an undone item shows the runner sentence', async ({ page }) => {
    const UNDONE = { id: 'f1111111-1111-4111-8111-111111111111', created_at: minsAgo(3), text: 'Undone by the owner', status: 'dropped', last_error: 'Undone on Dec 21.' };
    const AUTO_UNDONE = { id: 'f2222222-2222-4222-8222-222222222222', created_at: minsAgo(4), text: 'Undone by itself', status: 'stuck', last_error: 'Put live and undone by itself: the feed did not load.' };
    await openFactory(page, { list: listBody({ items: [UNDONE, AUTO_UNDONE] }) });
    await expect(page.locator(`[data-factory-id="${UNDONE.id}"]`)).toContainText('Undone on Dec 21.');
    await expect(page.locator(`[data-factory-id="${AUTO_UNDONE.id}"] .text-danger`)).toHaveText('Put live and undone by itself: the feed did not load.');
  });

  test('final wave T1: a held ship shows why and may be dropped; one past the push shows why and may not', async ({ page }) => {
    const HELD = { id: 'a7777777-1111-4111-8111-111111111111', created_at: minsAgo(2), text: 'Held ship', status: 'shipping', ship: null,
      last_error: 'The live site is failing its check; nothing ships until it passes.' };
    const PAST = { id: 'a8888888-1111-4111-8111-111111111111', created_at: minsAgo(3), text: 'Past the push', status: 'shipping',
      ship: { stage: 'watching', at: minsAgo(4) }, last_error: 'The live site does not show the new version yet.' };
    const { calls } = await openFactory(page, { list: listBody({ items: [HELD, PAST] }) });
    const held = page.locator(`[data-factory-id="${HELD.id}"]`);
    await expect(held.locator('.text-meta').first()).toHaveText('Getting ready to go live');
    await expect(held).toContainText('The live site is failing its check; nothing ships until it passes.');
    await expect(held.getByRole('button')).toHaveText(['Drop']);
    const past = page.locator(`[data-factory-id="${PAST.id}"]`);
    await expect(past.locator('.text-meta').first()).toHaveText('Checking the live site');
    await expect(past).toContainText('The live site does not show the new version yet.');
    await expect(past.getByRole('button')).toHaveCount(0);
    // Drop on the held one asks first, then sends the decision.
    await held.getByRole('button', { name: 'Drop' }).click();
    await page.waitForSelector('#confirm-modal:not(.hidden)');
    expect(calls.factory_decide.length).toBe(0);
    await page.click('#confirm-ok-btn');
    await expect.poll(() => calls.factory_decide.length).toBe(1);
    expect(calls.factory_decide[0]).toEqual({ p_id: HELD.id, p_decision: 'drop' });
  });

  test('final wave T2: old finished items fold under one line, a tap shows them, and the choice survives the poll', async ({ page }) => {
    const daysAgo = d => minsAgo(d * 24 * 60);
    const OLD_LIVE = { id: 'b1111111-1111-4111-8111-111111111111', created_at: daysAgo(20), updated_at: daysAgo(10), text: 'Old live one', status: 'live' };
    const OLD_DROPPED = { id: 'b2222222-2222-4222-8222-222222222222', created_at: daysAgo(21), updated_at: daysAgo(8), text: 'Old dropped one', status: 'dropped' };
    const OLD_STUCK = { id: 'b3333333-3333-4333-8333-333333333333', created_at: daysAgo(22), updated_at: daysAgo(30), text: 'Old stuck one', status: 'stuck', last_error: 'Gave up.' };
    const NEW_LIVE = { id: 'b4444444-4444-4444-8444-444444444444', created_at: daysAgo(3), updated_at: daysAgo(2), text: 'New live one', status: 'live' };
    const NO_TIME = { id: 'b5555555-5555-4555-8555-555555555555', created_at: daysAgo(40), text: 'Live with no time', status: 'live' };
    const { calls } = await openFactory(page, { clock: true, list: listBody({ items: [OLD_LIVE, OLD_DROPPED, OLD_STUCK, NEW_LIVE, NO_TIME] }) });
    const row = it => page.locator(`[data-factory-id="${it.id}"]`);
    const fold = page.locator('#factory-done [data-factory-fold]');
    await expect(row(OLD_LIVE)).toHaveCount(0);
    await expect(row(OLD_DROPPED)).toHaveCount(0);
    for (const it of [OLD_STUCK, NEW_LIVE, NO_TIME]) await expect(row(it)).toBeVisible();
    await expect(fold).toHaveText('Show older (2)');
    await expect(fold).toHaveClass('btn-plain');
    // The line sits at the end of the list.
    expect(await page.locator('#admin-factory-list').evaluate(el => el.lastElementChild.lastElementChild.hasAttribute('data-factory-fold'))).toBe(true);
    await fold.click();
    await expect(row(OLD_LIVE)).toBeVisible();
    await expect(row(OLD_DROPPED)).toBeVisible();
    await expect(fold).toHaveText('Hide older');
    // A poll keeps the choice.
    const before = calls.factory_list;
    await page.clock.runFor(31000);
    await expect.poll(() => calls.factory_list).toBeGreaterThan(before);
    await expect(row(OLD_LIVE)).toBeVisible();
    await expect(fold).toHaveText('Hide older');
    await fold.click();
    await expect(row(OLD_LIVE)).toHaveCount(0);
    await expect(fold).toHaveText('Show older (2)');
  });

  test('final wave T2: with nothing old there is no line, and only old items does not say "Nothing done yet."', async ({ page }) => {
    const daysAgo = d => minsAgo(d * 24 * 60);
    const OLD = { id: 'b6666666-6666-4666-8666-666666666666', created_at: daysAgo(20), updated_at: daysAgo(9), text: 'Old one', status: 'dropped' };
    await openFactory(page, { list: listBody({ items: [PLANNED, OLD] }) });
    await expect(page.locator('#factory-done')).not.toContainText('Nothing done yet.');
    await expect(page.locator('#factory-done [data-factory-fold]')).toHaveText('Show older (1)');
  });

  test('final wave T2: no fold line when nothing is old', async ({ page }) => {
    await openFactory(page);
    await expect(page.locator('[data-factory-fold]')).toHaveCount(0);
  });
});
