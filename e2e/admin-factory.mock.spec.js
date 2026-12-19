import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot } from './helpers.js';

// Admin → Factory tab (AI factory, Phase 1). The owner writes an idea down, agents on
// the Mac Mini turn it into a plan, and the owner approves it here. The tab only talks
// to four RPCs (sql/2026-12-19-factory.sql): factory_list, factory_submit,
// factory_decide and factory_set_paused. All of them are mocked here.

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

function listBody({ heartbeat = minsAgo(3), paused = false, auth_ok = true, items = [PLANNED, READY, BUILDING, LIVE, STUCK], builds = 2, max = null } = {}) {
  return {
    state: { paused, max_builds: max, heartbeat_at: heartbeat, auth_ok, backoff_until: null, note: null },
    items,
    today: { builds, max_builds: max },
  };
}

// Signs in as the admin, mocks the four RPCs, opens the Factory tab. Returns the
// recorded calls by RPC name.
async function openFactory(page, { list = listBody(), listError = false } = {}) {
  await page.setViewportSize({ width: 402, height: 860 });
  await mockSupabase(page);
  const calls = { factory_list: 0, factory_submit: [], factory_decide: [], factory_set_paused: [] };
  const state = { list };
  await page.route('**/rest/v1/rpc/factory_list*', r => {
    calls.factory_list++;
    if (listError) return r.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ code: 'PGRST202', message: 'Could not find the function public.factory_list' }) });
    return r.fulfill(json(state.list));
  });
  for (const name of ['factory_submit', 'factory_decide', 'factory_set_paused']) {
    await page.route(`**/rest/v1/rpc/${name}*`, r => {
      calls[name].push(r.request().postDataJSON());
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
    await expect(status).not.toHaveClass(/text-alert/);

    const waiting = page.locator('#factory-waiting');
    await expect(waiting).toContainText('Waiting for you');
    await expect(waiting.locator('[data-factory-id]')).toHaveCount(2);
    await expect(page.locator('#factory-progress')).toContainText('Being built');
    await expect(page.locator('#factory-done')).toContainText('tests failed three times');
    await expect(page.locator('#factory-done [data-factory-id="' + LIVE.id + '"]').getByRole('button', { name: 'Undo' })).toBeVisible();

    // The ready item: Ship / Drop and the pull-request link.
    const ready = page.locator(`[data-factory-id="${READY.id}"]`);
    await expect(ready.getByRole('button')).toHaveText(['Ship', 'Drop']);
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
    await expect(page.locator('#factory-status')).toHaveClass(/text-alert/);
  });

  test('a stale heartbeat and a missing sign-in show the warning', async ({ page }) => {
    await openFactory(page, { list: listBody({ heartbeat: minsAgo(40), auth_ok: false, builds: 1, max: 3 }) });
    const status = page.locator('#factory-status');
    await expect(status).toHaveText('Factory checked in 40 minutes ago. Not signed in to Claude. Today: 1 of 3 builds.');
    await expect(status).toHaveClass(/text-alert/);
  });

  test('before the SQL is applied the tab says so in one line', async ({ page }) => {
    await openFactory(page, { listError: true });
    await expect(page.locator('#admin-tab-factory')).toContainText('The factory is not set up yet.');
    await expect(page.locator('#factory-compose')).toBeHidden();
  });
});
