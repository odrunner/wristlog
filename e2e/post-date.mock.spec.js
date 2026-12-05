// ── Choosing the day (mocked) ────────────────────────────────────────────────
// New Post always stamped today and Edit Post had no date at all, so a wear for
// an earlier day could only be made from Track. All four screens now share one
// Today / Yesterday / Pick date chip row; in the two post screens it sits behind
// a "Today · Change day" line.
import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, navigateTo, FAKE_USER, SAMPLE_WATCHES } from './helpers.js';

test.use({ viewport: { width: 393, height: 852 } });

const dayStr = offset => { const d = new Date(); d.setDate(d.getDate() + offset); return d.toLocaleDateString('en-CA'); };

async function boot(page, logs) {
  await mockSupabase(page, { logs, watches: SAMPLE_WATCHES });
  await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
}

const wear = (id, date) => ({
  id, user_id: FAKE_USER.id, watch_id: 'watch-001', date, use_case: 'unspecified',
  notes: null, photo_url: null, visibility: 'followers', club_id: null, created_at: new Date().toISOString(),
});

test('a new post can be made for yesterday', async ({ page }) => {
  await boot(page, []);
  await page.evaluate(() => openNewPost());
  await expect(page.locator('#np-date-toggle')).toHaveText('Today · Change day');
  await expect(page.locator('#np-date-chips')).toBeHidden();
  await page.locator('#np-date-toggle').click();
  await page.locator('#np-date-chips [data-dval="yesterday"]').click();
  await expect(page.locator('#np-date-toggle')).toHaveText('Yesterday · Change day');
  await page.fill('#np-body', 'late post');
  const upsert = page.waitForRequest(r => /\/rest\/v1\/logs/.test(r.url()) && r.method() === 'POST');
  await page.locator('#new-post-modal .btn-primary').click();
  expect((await upsert).postDataJSON().date).toBe(dayStr(-1));
  expect(await page.evaluate(() => logs.find(l => l.notes === 'late post').date)).toBe(dayStr(-1));
});

test('a new post refuses a day that has not happened', async ({ page }) => {
  await boot(page, []);
  await page.evaluate(() => openNewPost());
  await page.fill('#np-body', 'from the future');
  await page.evaluate(d => { document.getElementById('np-date').value = d; }, dayStr(2));
  await page.locator('#new-post-modal .btn-primary').click();
  await expect(page.locator('#new-post-modal')).toBeVisible();
  expect(await page.evaluate(() => logs.some(l => l.notes === 'from the future'))).toBe(false);
});

test('Edit Post moves a post to another day', async ({ page }) => {
  await boot(page, [wear('w-today', dayStr(0))]);
  await navigateTo(page, 'feed');
  await expect(page.locator('#feedcard-w-today')).toBeVisible({ timeout: 15_000 });
  await page.evaluate(() => openEditPost('w-today'));
  await expect(page.locator('#ep-date-toggle')).toHaveText('Today · Change day');
  await page.locator('#ep-date-toggle').click();
  await page.locator('#ep-date-chips [data-dval="yesterday"]').click();
  const patch = page.waitForRequest(r => /\/rest\/v1\/logs/.test(r.url()) && r.method() === 'PATCH');
  await page.locator('#edit-post-modal .btn-primary').click();
  expect((await patch).postDataJSON().date).toBe(dayStr(-1));
  expect(await page.evaluate(() => logs.find(l => l.id === 'w-today').date)).toBe(dayStr(-1));
});

test('Edit Log Entry shows chips that fit the modal, and saves the picked day', async ({ page }) => {
  await boot(page, [wear('w-today', dayStr(0))]);
  await page.evaluate(() => openEditLog('w-today'));
  const modal = page.locator('#edit-log-modal .modal');
  await expect(modal).toBeVisible();
  await expect(page.locator('#edit-log-date-chips [data-dval="today"]')).toHaveClass(/selected/);
  // The old full-width date box ran past the modal's right edge on a phone.
  const fits = await page.evaluate(() => {
    const m = document.querySelector('#edit-log-modal .modal').getBoundingClientRect();
    const c = document.getElementById('edit-log-date-chips').getBoundingClientRect();
    return c.right <= m.right && c.left >= m.left;
  });
  expect(fits).toBe(true);
  await page.locator('#edit-log-date-chips [data-dval="yesterday"]').click();
  await page.locator('#edit-log-modal .btn-primary').click();
  expect(await page.evaluate(() => logs.find(l => l.id === 'w-today').date)).toBe(dayStr(-1));

  // A picked day relabels the Pick chip.
  await page.evaluate(() => openEditLog('w-today'));
  await page.evaluate(d => { const i = document.getElementById('edit-log-date'); i.value = d; i.dispatchEvent(new Event('change')); }, dayStr(-5));
  await expect(page.locator('#edit-log-date-chips [data-dval="pick"]')).toHaveClass(/selected/);
  await expect(page.locator('#edit-log-date-pick-label')).not.toHaveText('Pick date');

  // A day ahead is refused.
  await page.evaluate(d => { const i = document.getElementById('edit-log-date'); i.value = d; i.dispatchEvent(new Event('change')); }, dayStr(3));
  await page.locator('#edit-log-modal .btn-primary').click();
  await expect(page.locator('#edit-log-modal .field-error-msg')).toBeVisible();
  expect(await page.evaluate(() => logs.find(l => l.id === 'w-today').date)).toBe(dayStr(-1));
});
