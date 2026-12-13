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
