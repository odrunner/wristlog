import { test, expect } from '@playwright/test';

// Broadcast to exactly one member (2026-12-03): the server has taken a
// "uid:<uuid>" segment for a while; this is the composer's way to pick it, by
// username. Used for replying to someone's feedback with what shipped.

const ADMIN_ID = 'd70b1a85-4f31-4431-b3b7-db76543daaf5';
const MEMBER = { id: '11111111-2222-3333-4444-555555555555', username: 'some_member' };

async function asAdmin(page) {
  await page.goto('/');
  await page.evaluate(({ id, member }) => {
    currentUser = { id };
    const real = db.from.bind(db);
    db.from = (table) => {
      if (table !== 'profiles') return real(table);
      const q = { _name: null };
      q.select = () => q;
      q.eq = (col, val) => { if (col === 'username') q._name = val; return q; };
      q.limit = async () => ({ data: q._name === member.username ? [member] : [], error: null });
      return q;
    };
  }, { id: ADMIN_ID, member: MEMBER });
}
const segValue = (page) => page.evaluate(() => document.getElementById('broadcast-segment').value);

test.describe('broadcast to one member', () => {
  test('the username row only shows for the One member choice', async ({ page }) => {
    await asAdmin(page);
    const hidden = () => page.evaluate(() => document.getElementById('broadcast-member-row').classList.contains('hidden'));
    expect(await hidden()).toBe(true);
    await page.evaluate(() => { document.getElementById('broadcast-segment').value = 'uid'; syncBroadcastMemberRow(); });
    expect(await hidden()).toBe(false);
    await page.evaluate(() => { document.getElementById('broadcast-segment').value = 'all'; syncBroadcastMemberRow(); });
    expect(await hidden()).toBe(true);
  });

  test('a known username becomes a uid segment, with or without the @', async ({ page }) => {
    await asAdmin(page);
    for (const typed of ['some_member', ' @some_member ']) {
      const ok = await page.evaluate(async (typed) => {
        document.getElementById('broadcast-segment').value = 'uid';
        document.getElementById('broadcast-member').value = typed;
        return resolveBroadcastMember();
      }, typed);
      expect(ok).toBe(true);
      expect(await segValue(page)).toBe('uid:' + MEMBER.id);
      const label = await page.evaluate(() => document.getElementById('broadcast-segment').selectedOptions[0].textContent);
      expect(label).toBe('One member: @some_member');
    }
  });

  test('an unknown username resets the choice and Send refuses to go on', async ({ page }) => {
    await asAdmin(page);
    const ok = await page.evaluate(async () => {
      document.getElementById('broadcast-segment').value = 'uid';
      document.getElementById('broadcast-member').value = 'nobody_here';
      return resolveBroadcastMember();
    });
    expect(ok).toBe(false);
    expect(await segValue(page)).toBe('uid');
    expect(await page.evaluate(() => document.getElementById('broadcast-member-status').textContent)).toBe('No member with that username');
    const status = await page.evaluate(async () => {
      document.getElementById('broadcast-subject').value = 'Hello';
      document.getElementById('broadcast-body').value = 'Body';
      document.getElementById('broadcast-status').innerHTML = '';
      await sendBroadcastAll();
      return document.getElementById('broadcast-status').innerHTML;
    });
    expect(status).not.toContain('Send to');
  });

  test('a saved draft keeps its member and resolves again on load', async ({ page }) => {
    await asAdmin(page);
    const out = await page.evaluate(async () => {
      safeLS.set(BROADCAST_DRAFTS_KEY, JSON.stringify([{ id: 7, subject: 'S', heading: 'H', body: 'B', imageUrls: [], segment: 'uid:stale', member: 'some_member' }]));
      loadBroadcastDraft(7);
      await new Promise(r => setTimeout(r, 50));
      return {
        seg: document.getElementById('broadcast-segment').value,
        name: document.getElementById('broadcast-member').value,
        rowHidden: document.getElementById('broadcast-member-row').classList.contains('hidden'),
      };
    });
    expect(out).toEqual({ seg: 'uid:' + MEMBER.id, name: 'some_member', rowHidden: false });
  });

  test('the feedback-reply draft is seeded once, aimed at one member with no name filled in', async ({ page }) => {
    await asAdmin(page);
    const d = await page.evaluate(() => {
      safeLS.remove ? safeLS.remove('wr_seed_collection_wear_reply_draft_v1') : localStorage.removeItem('wr_seed_collection_wear_reply_draft_v1');
      seedCollectionWearReplyDraft();
      seedCollectionWearReplyDraft();
      return getBroadcastDrafts().filter(x => x.subject === 'You can now log wears from Collection');
    });
    expect(d).toHaveLength(1);
    expect(d[0].segment).toBe('uid');
    expect(d[0].member).toBe('');
    expect(d[0].body).toContain('Wear today');
  });

  test('the photo-zoom reply draft is seeded once, aimed at one member with no name filled in', async ({ page }) => {
    await asAdmin(page);
    const d = await page.evaluate(() => {
      safeLS.remove ? safeLS.remove('wr_seed_viewer_zoom_reply_draft_v1') : localStorage.removeItem('wr_seed_viewer_zoom_reply_draft_v1');
      seedViewerZoomReplyDraft();
      seedViewerZoomReplyDraft();
      return getBroadcastDrafts().filter(x => x.subject === 'Zooming into photos is fixed');
    });
    expect(d).toHaveLength(1);
    expect(d[0].segment).toBe('uid');
    expect(d[0].member).toBe('');
    expect(d[0].body).toContain('wishlist');
  });

  test('the wishlist-story reply draft is seeded once, aimed at one member with no name filled in', async ({ page }) => {
    await asAdmin(page);
    const d = await page.evaluate(() => {
      safeLS.remove ? safeLS.remove('wr_seed_wishlist_story_reply_draft_v1') : localStorage.removeItem('wr_seed_wishlist_story_reply_draft_v1');
      seedWishlistStoryReplyDraft();
      seedWishlistStoryReplyDraft();
      return getBroadcastDrafts().filter(x => x.subject === 'Your wishlist watches now have their story');
    });
    expect(d).toHaveLength(1);
    expect(d[0].segment).toBe('uid');
    expect(d[0].member).toBe('');
    expect(d[0].body).toContain('Enhance with AI');
  });

  test('a private draft from the server lands in Saved Drafts once, with its member filled in', async ({ page }) => {
    await asAdmin(page);
    const out = await page.evaluate(async (member) => {
      const row = { id: 'srv-1', subject: 'What we changed', heading: 'Thank you', body: 'Hi', segment: 'uid', member, translate: true, created_at: '2026-12-11T20:00:00Z' };
      const prev = db.from;
      db.from = (t) => t === 'broadcast_drafts' ? { select: () => ({ order: async () => ({ data: [row], error: null }) }) } : prev(t);
      await importServerBroadcastDrafts();
      const first = getBroadcastDrafts().filter(d => d.subject === row.subject);
      loadBroadcastDraft(first[0].id);
      await importServerBroadcastDrafts();                      // not twice
      const twice = getBroadcastDrafts().filter(d => d.subject === row.subject).length;
      deleteBroadcastDraft(first[0].id);
      await importServerBroadcastDrafts();                      // a deleted one stays deleted
      return { n: first.length, member: first[0].member, twice, after: getBroadcastDrafts().filter(d => d.subject === row.subject).length };
    }, MEMBER.username);
    expect(out).toEqual({ n: 1, member: MEMBER.username, twice: 1, after: 0 });
    await expect.poll(() => segValue(page)).toBe('uid:' + MEMBER.id);
  });
});
