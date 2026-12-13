// Someone else's Following list: the server no longer names a private profile
// the viewer does not follow, so the list says how many it left out and the
// count on the profile stays the true number (follow_counts()).
import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, SAMPLE_WATCHES, SAMPLE_LOGS } from './helpers.js';

const OTHER = 'aaaaaaaa-0000-4000-8000-000000000001';
const SHOWN = { id: 'bbbbbbbb-0000-4000-8000-000000000002', username: 'shown_one', display_name: 'Shown One', avatar_url: null, profile_privacy: 'public' };

async function open(page, { rows, counts }) {
  await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS });
  await injectSession(page);
  await page.route('**/rest/v1/follows*', (route) => {
    const url = route.request().url();
    if (url.includes('follower_id=eq.' + OTHER)) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows) });
    return route.fallback();
  });
  await page.route('**/rest/v1/rpc/follow_counts*', (route) => counts === 'fail'
    ? route.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"not found"}' })
    : route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(counts) }));
  await page.route('**/rest/v1/profiles*', (route) => route.request().url().includes('id=in.')
    ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([SHOWN]) })
    : route.fallback());
  await page.goto('/');
  await waitForAppBoot(page);
  await page.evaluate((id) => openFollowingModalFor(id), OTHER);
}

test.describe('Following list of another member (mocked)', () => {
  test('names it may show are listed; the rest are counted, not named', async ({ page }) => {
    await open(page, { rows: [{ following_id: SHOWN.id }], counts: { followers: 4, following: 3 } });
    const list = page.locator('#following-modal-list');
    await expect(list).toContainText('Shown One');
    await expect(list).toContainText('And 2 private profiles');
  });

  test('one left out reads in the singular', async ({ page }) => {
    await open(page, { rows: [{ following_id: SHOWN.id }], counts: { followers: 4, following: 2 } });
    await expect(page.locator('#following-modal-list')).toContainText('And 1 private profile');
    await expect(page.locator('#following-modal-list')).not.toContainText('profiles');
  });

  test('only private profiles followed: the count line replaces "Not following anyone yet"', async ({ page }) => {
    await open(page, { rows: [], counts: { followers: 0, following: 2 } });
    const list = page.locator('#following-modal-list');
    await expect(list).toContainText('And 2 private profiles');
    await expect(list).not.toContainText('Not following anyone yet');
  });

  test('nothing left out: no extra line', async ({ page }) => {
    await open(page, { rows: [{ following_id: SHOWN.id }], counts: { followers: 1, following: 1 } });
    await expect(page.locator('#following-modal-list')).toContainText('Shown One');
    await expect(page.locator('#following-modal-list')).not.toContainText('private profile');
  });

  test('the counts call failing changes nothing: the list as the server gave it', async ({ page }) => {
    await open(page, { rows: [{ following_id: SHOWN.id }], counts: 'fail' });
    await expect(page.locator('#following-modal-list')).toContainText('Shown One');
    await expect(page.locator('#following-modal-list')).not.toContainText('private profile');
  });

  test('followCountOr: the true number when there is one, never below what was listed', async ({ page }) => {
    await open(page, { rows: [], counts: { followers: 0, following: 0 } });
    expect(await page.evaluate(() => [
      followCountOr({ data: { following: 7 } }, 5), followCountOr({ data: { following: 3 } }, 5), followCountOr({ data: null }, 5),
      followCountOr({ error: { message: 'x' }, data: { following: 9 } }, 5), followCountOr(undefined, 2), followCountOr({ data: [] }, 4),
    ])).toEqual([7, 5, 5, 5, 2, 4]);
  });
});
