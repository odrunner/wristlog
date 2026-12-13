// Announcements: one short message sent as a push and a bell row. The bell row
// holds only the announcement's id; the text, translations and tap destination
// come from the `announcements` table. A push tap arrives as route 'go' with a
// PROMO_ACTIONS key.
import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, FAKE_USER, SAMPLE_WATCHES, SAMPLE_LOGS } from './helpers.js';

const ANN = { id: '7b0e1c8e-0000-4000-8000-000000000001', body: 'Badges have a new home. <b>Look</b>', translations: { es: 'Las insignias tienen casa nueva.' }, action: 'open_stats' };
const NOTIF = { id: 'an-1', type: 'announcement', actor_id: FAKE_USER.id, ref_id: ANN.id, is_read: false, created_at: '2026-12-13T10:00:00Z', actor: null, club: null, share_comment: null };

async function boot(page, ann = ANN) {
  await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
  await injectSession(page);
  await page.route('**/rest/v1/rpc/notif_poll*', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ notifications: [NOTIF], badge_topup: [], dm_unread: 0 }),
  }));
  await page.route('**/rest/v1/announcements*', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(ann ? [ann] : []),
  }));
  await page.goto('/');
  await waitForAppBoot(page);
}

test.describe('Announcements (mocked)', () => {
  test('the bell shows the announcement text, as text', async ({ page }) => {
    await boot(page);
    await page.locator('#bell-btn').click();
    const row = page.locator('#notif-an-1');
    await expect(row).toContainText('Badges have a new home. <b>Look</b>', { timeout: 5000 });
    expect(await row.locator('b').count()).toBe(0);
  });

  test('a tap on the row opens the screen the announcement names', async ({ page }) => {
    await boot(page);
    await page.locator('#bell-btn').click();
    await expect(page.locator('#notif-an-1')).toBeVisible({ timeout: 5000 });
    await page.locator('#notif-an-1').click();
    await expect(page.locator('#page-stats')).toBeVisible({ timeout: 5000 });
    await expect(page.locator('#notif-panel')).toBeHidden();
  });

  test('an announcement the member can no longer read leaves no empty row', async ({ page }) => {
    await boot(page, null);
    await page.locator('#bell-btn').click();
    await expect(page.locator('#notif-panel')).toBeVisible();
    await page.waitForTimeout(500);
    expect(await page.locator('#notif-an-1').count()).toBe(0);
  });

  test('the member sees their own language when the announcement has it', async ({ page }) => {
    await boot(page);
    expect(await page.evaluate((a) => [announcementBody(a, 'es'), announcementBody(a, 'de'), announcementBody(null, 'es')], ANN))
      .toEqual(['Las insignias tienen casa nueva.', ANN.body, '']);
  });

  test('a push tap with route "go" opens that screen; an unknown key opens the bell', async ({ page }) => {
    await boot(page);
    await page.evaluate(() => openPushRoute('go', 'open_stats'));
    await expect(page.locator('#page-stats')).toBeVisible({ timeout: 5000 });
    await page.evaluate(() => openPushRoute('go', 'not_a_screen'));
    await expect(page.locator('#notif-panel')).toBeVisible({ timeout: 5000 });
  });

  test('a "Send on" box: empty sends now, a past time is refused, a time ahead becomes UTC', async ({ page }) => {
    await boot(page);
    const out = await page.evaluate(() => {
      const el = document.getElementById('broadcast-send-at');
      const r = [scheduleFieldIso('broadcast-send-at')];
      el.value = '2020-01-01T10:00'; r.push(scheduleFieldIso('broadcast-send-at'));
      el.value = '2099-01-01T10:00'; r.push(scheduleFieldIso('broadcast-send-at') === new Date('2099-01-01T10:00').toISOString());
      return r;
    });
    expect(out).toEqual(['', false, true]);
  });
});

// Admin → Broadcast: what is waiting, with its time changeable.
test.describe('Scheduled sends list (mocked)', () => {
  const EMAIL = { id: 'e1', label: 'Your 2026 on the wrist is waiting', payload: { segment: 'year_recap_unseen' }, send_at: '2099-01-03T17:00:00Z', status: 'scheduled', result: null };
  const TEST_EMAIL = { id: 'e2', label: 'TEST mail', payload: { segment: 'uid:e0af1615-b151-4260-b6bd-c23e497efa6d' }, send_at: '2026-12-13T16:59:00Z', status: 'queued', result: { queued: 1 } };
  const PUSH = { id: 'p1', body: 'Your 2026 on the wrist is ready. See which watch you wore most.', action: 'open_year_recap', segment: 'year_recap_unseen', send_at: '2099-01-01T17:00:00Z', status: 'scheduled', recipients: 0 };
  let patches;
  async function open(page) {
    patches = [];
    await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
    await injectSession(page);
    await page.route('**/rest/v1/scheduled_broadcasts*', (route) => {
      if (route.request().method() === 'PATCH') { patches.push({ url: route.request().url(), body: route.request().postDataJSON() }); return route.fulfill({ status: 200, contentType: 'application/json', body: '[{"id":"e1"}]' }); }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([EMAIL, TEST_EMAIL]) });
    });
    await page.route('**/rest/v1/announcements*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([PUSH]) }));
    await page.goto('/');
    await waitForAppBoot(page);
    await page.evaluate(() => renderBroadcastScheduled());
  }

  test('rows name their audience in words; a one-member test send is not listed', async ({ page }) => {
    await open(page);
    const list = page.locator('#broadcast-scheduled-list');
    await expect(list.locator('[data-sched-id]')).toHaveCount(2);
    await expect(list).toContainText('To: Has a year story, not been past its cover');
    await expect(list).toContainText('To: Year story, not past its cover');
    await expect(list).not.toContainText('year_recap_unseen');
    await expect(list).not.toContainText('TEST mail');
  });

  test('Change time saves the new time, only for a send still waiting', async ({ page }) => {
    await open(page);
    const row = page.locator('[data-sched-id="e1"]');
    await page.evaluate(() => editScheduledTime('email:e1'));
    await expect(row.locator('#sched-edit-at')).toBeAttached();
    await page.evaluate(() => { document.getElementById('sched-edit-at').value = '2099-02-01T09:30'; });
    await page.evaluate(() => saveScheduledTime(document.querySelector('[data-sched-id="e1"]')));
    await expect.poll(() => patches.length).toBe(1);
    expect(patches[0].body).toEqual({ send_at: await page.evaluate(() => new Date('2099-02-01T09:30').toISOString()) });
    expect(patches[0].url).toContain('status=eq.scheduled');
    expect(patches[0].url).toContain('id=eq.e1');
  });

  test('a time in the past is refused and nothing is saved', async ({ page }) => {
    await open(page);
    await page.evaluate(() => editScheduledTime('email:e1'));
    await expect(page.locator('#sched-edit-at')).toBeAttached();
    await page.evaluate(() => { document.getElementById('sched-edit-at').value = '2020-02-01T09:30'; return saveScheduledTime(document.querySelector('[data-sched-id="e1"]')); });
    expect(patches.length).toBe(0);
  });
});

test('Scheduled list: the buttons work by click, and Cancel asks once before it cancels', async ({ page }) => {
  let patched = null;
  await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
  await injectSession(page);
  await page.route('**/rest/v1/scheduled_broadcasts*', (route) => {
    if (route.request().method() === 'PATCH') { patched = route.request().postDataJSON(); return route.fulfill({ status: 200, contentType: 'application/json', body: '[{"id":"e1"}]' }); }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ id: 'e1', label: 'Later', payload: { segment: 'all' }, send_at: '2099-01-03T17:00:00Z', status: 'scheduled', result: null }]) });
  });
  await page.route('**/rest/v1/announcements*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await page.goto('/');
  await waitForAppBoot(page);
  await page.evaluate(async () => {
    let n = document.getElementById('broadcast-scheduled-list');
    while (n && n !== document.body) { n.classList.remove('hidden'); if (getComputedStyle(n).display === 'none') n.style.display = 'block'; n = n.parentElement; }
    await renderBroadcastScheduled();
  });
  const row = page.locator('[data-sched-id="e1"]');
  await row.getByRole('button', { name: 'Change time' }).click();
  await expect(row.locator('#sched-edit-at')).toBeVisible();
  await row.getByRole('button', { name: 'Back' }).click();
  await row.getByRole('button', { name: 'Cancel send' }).click();
  expect(patched).toBeNull();
  await row.getByRole('button', { name: 'Keep it' }).click();
  await row.getByRole('button', { name: 'Cancel send' }).click();
  await row.getByRole('button', { name: 'Yes, cancel it' }).click();
  await expect.poll(() => patched).toEqual({ status: 'cancelled' });
});

test('Scheduled email: Edit opens it in the composer and saves over the same entry', async ({ page }) => {
  let posted = null;
  const ROW = { id: 'e1', label: 'Old subject', send_at: '2099-01-03T17:00:00Z', status: 'scheduled', result: null,
    payload: { subject: 'Old subject', html: '<p>old</p>', segment: 'year_recap_unseen', translate: true, draft: { heading: 'Old heading', body: 'Old body', imageUrls: [] } } };
  await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
  await injectSession(page);
  await page.route('**/rest/v1/scheduled_broadcasts*', (route) => {
    const single = (route.request().headers()['accept'] || '').includes('vnd.pgrst.object');
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(single ? ROW : [ROW]) });
  });
  await page.route('**/rest/v1/announcements*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await page.route('**/functions/v1/send-broadcast', (route) => {
    posted = route.request().postDataJSON();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ scheduled: true, updated: true, id: 'e1', send_at: posted.send_at }) });
  });
  await page.goto('/');
  await waitForAppBoot(page);
  await page.evaluate(() => editScheduledEmail('e1'));
  await expect(page.locator('#broadcast-send-btn')).toHaveText('Save scheduled email');
  expect(await page.evaluate(() => ['broadcast-subject', 'broadcast-heading', 'broadcast-body', 'broadcast-segment'].map((id) => document.getElementById(id).value)))
    .toEqual(['Old subject', 'Old heading', 'Old body', 'year_recap_unseen']);
  expect(await page.evaluate(() => document.getElementById('broadcast-send-at').value)).not.toBe('');
  await page.evaluate(() => { document.getElementById('broadcast-body').value = 'New body'; sendBroadcastAll(); });
  await expect(page.locator('#broadcast-confirm-yes')).toHaveText('Yes, save it');
  await page.evaluate(() => confirmBroadcastAll());
  await expect.poll(() => posted && posted.scheduled_id).toBe('e1');
  expect(posted.draft).toEqual({ heading: 'Old heading', body: 'New body', imageUrls: [] });
  expect(posted.html).toContain('New body');
  expect(posted.send_at).toBe(ROW.send_at.replace('Z', '.000Z'));
  await expect(page.locator('#broadcast-send-btn')).toHaveText('Send to Segment');

  // Without a time it is refused (it would otherwise queue a second copy now).
  await page.evaluate(() => editScheduledEmail('e1'));
  await expect(page.locator('#broadcast-send-btn')).toHaveText('Save scheduled email');
  posted = null;
  await page.evaluate(() => { document.getElementById('broadcast-send-at').value = ''; sendBroadcastAll(); });
  expect(await page.locator('#broadcast-confirm-yes').count()).toBe(0);
  // Stop editing empties the composer and restores the button.
  await page.evaluate(() => stopEditingScheduled());
  await expect(page.locator('#broadcast-send-btn')).toHaveText('Send to Segment');
  expect(await page.evaluate(() => document.getElementById('broadcast-body').value)).toBe('');
  expect(posted).toBeNull();
});

test('Scheduled push: Edit opens it in the announcement box and saves over the same entry', async ({ page }) => {
  let posted = null;
  const ROW = { id: 'p1', body: 'Old text', action: 'open_year_recap', segment: 'year_recap_unseen', send_at: '2099-01-01T17:00:00Z', status: 'scheduled', recipients: 0 };
  await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
  await injectSession(page);
  await page.route('**/rest/v1/scheduled_broadcasts*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await page.route('**/rest/v1/announcements*', (route) => {
    const single = (route.request().headers()['accept'] || '').includes('vnd.pgrst.object');
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(single ? ROW : [ROW]) });
  });
  await page.route('**/functions/v1/send-broadcast', (route) => {
    posted = route.request().postDataJSON();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ announced: true, updated: true, id: 'p1', send_at: posted.announce.send_at, untranslated: [] }) });
  });
  await page.goto('/');
  await waitForAppBoot(page);
  await page.evaluate(() => editScheduledPush('p1'));
  await expect(page.locator('#announce-send-btn')).toHaveText('Save scheduled announcement');
  expect(await page.evaluate(() => ['announce-body', 'announce-action', 'announce-segment'].map((id) => document.getElementById(id).value)))
    .toEqual(['Old text', 'open_year_recap', 'year_recap_unseen']);

  // Without its time it is refused: it would otherwise go out at once as a second announcement.
  await page.evaluate(() => { const el = document.getElementById('announce-send-at'); el.dataset.keep = el.value; el.value = ''; sendAnnouncement(false); });
  expect(await page.locator('#announce-confirm-yes').count()).toBe(0);

  await page.evaluate(() => { const el = document.getElementById('announce-send-at'); el.value = el.dataset.keep; document.getElementById('announce-body').value = 'New text'; sendAnnouncement(false); });
  await expect(page.locator('#announce-confirm-yes')).toHaveText('Yes, save it');
  await page.evaluate(() => sendAnnouncement(false, true));
  await expect.poll(() => posted && posted.announce.id).toBe('p1');
  expect(posted.announce).toMatchObject({ body: 'New text', action: 'open_year_recap', segment: 'year_recap_unseen', send_at: '2099-01-01T17:00:00.000Z' });
  await expect(page.locator('#announce-send-btn')).toHaveText('Send to Audience');

  // A test send while editing goes to the admin only and never carries the id.
  await page.evaluate(() => editScheduledPush('p1'));
  await expect(page.locator('#announce-send-btn')).toHaveText('Save scheduled announcement');
  posted = null;
  await page.evaluate(() => sendAnnouncement(true));
  await expect.poll(() => posted && posted.announce.segment).toMatch(/^uid:/);
  expect(posted.announce.id).toBeUndefined();
});
