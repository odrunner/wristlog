// Weekly report 2026-12-13 (bug 7): the wishlist Ranking Game's result screen
// and the saved "My Ranking" disagreed about a wish with no score (every one of
// its match-ups timed out, or the game was left early). The result screen put
// it mid-list (1000 points); My Ranking put it last. And the "sorted by your
// preference" message could sit over a list sorted by Newest or Price.
import { test, expect } from '@playwright/test';
import { mockSupabase, injectSession, waitForAppBoot, SAMPLE_WATCHES, SAMPLE_LOGS } from './helpers.js';

const wish = (id, name, elo, order) => ({ id, user_id: 'x', brand: 'Brand', name, ref: '', price: null, sort_order: order, elo_rating: elo, added_date: '2026-01-0' + (order + 1) });
const WL = [wish('w-top', 'Top', 1200, 0), wish('w-low', 'Low', 900, 1), wish('w-none', 'Unscored', null, 2)];

async function playedGame(page, sort) {
  await mockSupabase(page, { watches: SAMPLE_WATCHES, logs: SAMPLE_LOGS, wishlist: WL });
  await injectSession(page);
  await page.goto('/');
  await waitForAppBoot(page);
  await page.waitForFunction(() => wishlist.length === 3);
  return page.evaluate((s) => {
    _wlSort = s;
    gameMode = 'wishlist';
    showGameResults();
    const shown = [...document.querySelectorAll('#game-result-list .game-result-watch')].map((e) => e.textContent.trim());
    saveRanking();
    return { shown, saved: wlRankedOrder().map((w) => w.name), sort: _wlSort, elo: wishlist.find((w) => w.id === 'w-none').elo };
  }, sort);
}

test('"Replace My Ranking" saves the order the result screen showed, unscored wish included', async ({ page }) => {
  const out = await playedGame(page, 'ranking');
  expect(out.shown).toEqual(['Top', 'Unscored', 'Low']);
  expect(out.saved).toEqual(out.shown);
  expect(out.elo).toBe(1000);
});

test('after saving, the Wishlist is on My Ranking, whatever sort it was on', async ({ page }) => {
  const out = await playedGame(page, 'newest');
  expect(out.sort).toBe('ranking');
  expect(out.saved).toEqual(['Top', 'Unscored', 'Low']);
});
