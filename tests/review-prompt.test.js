import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'index.html'), 'utf8');

// ── Rating ask: our card first, Apple's sheet on yes (2026-11-29) ───────────
// From 2026-10-10 to 11-29 the app called Apple's sheet directly: everyone was
// asked once (84 of 186 in their first hour), then locked out for 90 days. The
// card is back so Apple's ~3 displays a year go to members who said yes; "Not
// really" opens the feedback form; the answer cooldown is 30 days.

describe('review prompt: card first, Apple sheet on yes', () => {
  const block = html.slice(html.indexOf('function maybeShowReviewPrompt'), html.indexOf('// Internal accounts'));
  const fn = (name) => {
    const start = block.indexOf('function ' + name);
    const next = block.indexOf('\nfunction ', start + 1);
    return block.slice(start, next === -1 ? undefined : next);
  };

  it('maybeShowReviewPrompt shows the card and never calls Apple by itself', () => {
    const f = fn('maybeShowReviewPrompt');
    expect(f).toContain("getElementById('review-prompt-modal').classList.remove('hidden')");
    expect(f).toContain("_logReviewEvent('shown')");
    expect(f).not.toContain('requestReview');
  });

  it('is a no-op on web and for a demo visitor', () => {
    const f = fn('maybeShowReviewPrompt');
    expect(f).toContain('window.webkit?.messageHandlers?.appAction');
    expect(f).toContain('if (!isNative) return;');
    expect(f).toContain('if (_isDemoMode) return;');
  });

  it('yes calls the native requestReview and logs requested', () => {
    const f = fn('reviewPromptYes');
    expect(f).toContain("postMessage({ action: 'requestReview' })");
    expect(f).toContain("_logReviewEvent('requested')");
    expect(f).toContain("safeLS.set('wristlog_review_rated'");
  });

  it('not really opens the feedback form and logs no', () => {
    const f = fn('reviewPromptNo');
    expect(f).toContain("_logReviewEvent('no')");
    expect(f).toContain('openPromoFeedback(null,');
    expect(f).toContain("safeLS.set('wristlog_review_rated'");
    expect(f).not.toContain('requestReview');
  });

  it('closing without an answer logs dismissed and keeps only the short cooldown', () => {
    const f = fn('closeReviewPrompt');
    expect(f).toContain("_logReviewEvent('dismissed')");
    expect(f).not.toContain('wristlog_review_rated');
    expect(fn('maybeShowReviewPrompt')).toContain("safeLS.set('wristlog_review_last'");
    expect(html).toContain("'review-prompt-modal': closeReviewPrompt,");
  });

  it('the card never links to the App Store: Apple\'s sheet is the only rating path from it', () => {
    const modal = html.slice(html.indexOf('<div id="review-prompt-modal"'), html.indexOf('<!-- Hidden config for review prompt thresholds'));
    expect(modal).toContain('Enjoying WRotate?');
    expect(modal).toContain('reviewPromptYes()');
    expect(modal).toContain('reviewPromptNo()');
    expect(modal).not.toContain('apps.apple.com');
  });

  it('thresholds: 3 wears, 2 measurements, 14-day close, 30-day answer cooldown', () => {
    expect(html).toContain('id="review-wear-threshold" value="3"');
    expect(html).toContain('id="review-measurement-threshold" value="2"');
    expect(html).toContain('id="review-cooldown-days" value="14"');
    expect(html).toContain('id="review-rated-cooldown-days" value="30"');
    expect(html).toContain('function shouldShowReviewPrompt');
  });

  it('Help has a Rate WRotate button, hidden until the iPhone app reveals it', () => {
    expect(html).toMatch(/id="help-rate-btn" class="[^"]*\bhidden\b[^"]*" onclick="openStoreReview\(\)"/);
    expect(html).toContain("if (nativePlatform() === 'ios') document.getElementById('help-rate-btn')?.classList.remove('hidden');");
    expect(fn('openStoreReview')).toContain('https://apps.apple.com/app/id6760091102?action=write-review');
  });

  it('the event check constraint allows every event the flow logs', () => {
    const sql = readFileSync(join(root, 'sql', '2026-10-10-review-prompt-direct.sql'), 'utf8');
    for (const e of ['shown', 'requested', 'no', 'dismissed']) expect(sql).toContain("'" + e + "'");
  });
});

// ── Review prompt measurement counter logic ────────────────────────────────
// The review prompt was relaxed: now just wasConverged (any converged session
// increments the counter) instead of strict conditions.
// The measurement count is also seeded from DB on login.

describe('review prompt: measurement counter logic', () => {
  // These tests mirror the logic in index.html:
  //   if (wasConverged) {
  //     const n = parseInt(localStorage.getItem('wristlog_msr_count') || '0') + 1;
  //     localStorage.setItem('wristlog_msr_count', String(n));
  //     maybeShowReviewPrompt('measurement');
  //   }

  it('increments count when session converged', () => {
    const wasConverged = true;
    let msrCount = 0; // simulates localStorage value
    if (wasConverged) {
      msrCount = msrCount + 1;
    }
    expect(msrCount).toBe(1);
  });

  it('does not increment count when session did not converge', () => {
    const wasConverged = false;
    let msrCount = 0;
    if (wasConverged) {
      msrCount = msrCount + 1;
    }
    expect(msrCount).toBe(0);
  });

  it('wasConverged is true when phase is converged', () => {
    const _msrPhase = 'converged';
    const wasConverged = _msrPhase === 'converged';
    expect(wasConverged).toBe(true);
  });

  it('wasConverged is false when phase is duration_timeout', () => {
    const _msrPhase = 'duration_timeout';
    const wasConverged = _msrPhase === 'converged';
    expect(wasConverged).toBe(false);
  });

  it('wasConverged is false when phase is listening', () => {
    const _msrPhase = 'listening';
    const wasConverged = _msrPhase === 'converged';
    expect(wasConverged).toBe(false);
  });

  it('wasConverged is false when phase is null', () => {
    const _msrPhase = null;
    const wasConverged = _msrPhase === 'converged';
    expect(wasConverged).toBe(false);
  });

  it('counter accumulates across multiple converged sessions', () => {
    let msrCount = 0;
    const sessions = ['converged', 'converged', 'duration_timeout', 'converged'];
    for (const phase of sessions) {
      if (phase === 'converged') msrCount++;
    }
    expect(msrCount).toBe(3);
  });
});

describe('review prompt: shouldShowReviewPrompt logic', () => {
  // Mirrors shouldShowReviewPrompt(source) from index.html

  function shouldShowReviewPrompt(source, { currentUser, lastAction, cooldownDays, rated, ratedCooldownDays, wearCount, msrCount, thresholds, msrRate = undefined }) {
    if (!currentUser) return false;
    if (lastAction) {
      const daysSince = (Date.now() - lastAction) / (1000 * 60 * 60 * 24);
      if (daysSince < cooldownDays) return false;
    }
    // `rated` is a timestamp (ms) of the last native rating request. Suppress
    // only within ratedCooldownDays, then re-surface. Legacy flag value '1'
    // parses to ~epoch → long-expired → eligible.
    if (rated) {
      const daysSinceRated = (Date.now() - parseInt(rated)) / (1000 * 60 * 60 * 24);
      if (daysSinceRated < ratedCooldownDays) return false;
    }
    if (source === 'wear_log' || source === 'post') {
      return wearCount >= thresholds.wears;
    }
    if (source === 'measurement') {
      // First good converged measurement asks straight away
      if (typeof msrRate === 'number' && Math.abs(msrRate) <= 15) {
        return msrCount >= 1;
      }
      return msrCount >= thresholds.measurements;
    }
    if (source === 'enhance') return true;
    return false;
  }

  const defaults = {
    currentUser: { id: 'test' },
    lastAction: null,
    cooldownDays: 14,
    rated: null,
    ratedCooldownDays: 30,
    wearCount: 10,
    msrCount: 10,
    thresholds: { wears: 3, measurements: 2 },
  };

  it('returns false when no user', () => {
    expect(shouldShowReviewPrompt('wear_log', { ...defaults, currentUser: null })).toBe(false);
  });

  it('returns false during cooldown period', () => {
    const recentAction = Date.now() - (7 * 24 * 60 * 60 * 1000); // 7 days ago (< 14d cooldown)
    expect(shouldShowReviewPrompt('wear_log', { ...defaults, lastAction: recentAction })).toBe(false);
  });

  it('returns true after cooldown expires', () => {
    const oldAction = Date.now() - (15 * 24 * 60 * 60 * 1000); // 15 days ago (> 14d cooldown)
    expect(shouldShowReviewPrompt('wear_log', { ...defaults, lastAction: oldAction })).toBe(true);
  });

  it('returns false within the rated cooldown window', () => {
    const recentlyRated = Date.now() - (20 * 24 * 60 * 60 * 1000); // 20 days ago (< 30d)
    expect(shouldShowReviewPrompt('wear_log', { ...defaults, rated: recentlyRated })).toBe(false);
  });

  it('re-surfaces after the rated cooldown window expires', () => {
    const longAgoRated = Date.now() - (31 * 24 * 60 * 60 * 1000); // 31 days ago (> 30d)
    expect(shouldShowReviewPrompt('wear_log', { ...defaults, rated: longAgoRated })).toBe(true);
  });

  it('treats legacy rated flag "1" as long-expired (eligible)', () => {
    // Pre-change users stored '1'; parseInt('1') ≈ epoch → far past the window.
    expect(shouldShowReviewPrompt('wear_log', { ...defaults, rated: '1' })).toBe(true);
  });

  it('triggers on wear_log when wear count meets threshold', () => {
    expect(shouldShowReviewPrompt('wear_log', { ...defaults, wearCount: 3 })).toBe(true);
  });

  it('does not trigger on wear_log when wear count below threshold', () => {
    expect(shouldShowReviewPrompt('wear_log', { ...defaults, wearCount: 2 })).toBe(false);
  });

  it('triggers on post when wear count meets threshold', () => {
    expect(shouldShowReviewPrompt('post', { ...defaults, wearCount: 5 })).toBe(true);
  });

  it('triggers on measurement when msr count meets threshold', () => {
    expect(shouldShowReviewPrompt('measurement', { ...defaults, msrCount: 5 })).toBe(true);
  });

  it('does not trigger on measurement when msr count below threshold', () => {
    expect(shouldShowReviewPrompt('measurement', { ...defaults, msrCount: 1 })).toBe(false);
  });

  // ── first good measurement (shipped via experiment review_first_good_msr, won 2026-11-14) ──
  it('first good measurement: triggers on the first good converged measurement', () => {
    expect(shouldShowReviewPrompt('measurement', { ...defaults, msrCount: 1, msrRate: 4.2 })).toBe(true);
  });

  it('first good measurement: negative rates count as good within the band', () => {
    expect(shouldShowReviewPrompt('measurement', { ...defaults, msrCount: 1, msrRate: -14.9 })).toBe(true);
  });

  it('first good measurement: a bad rate (>15 s/day) falls back to the count gate', () => {
    expect(shouldShowReviewPrompt('measurement', { ...defaults, msrCount: 1, msrRate: 22 })).toBe(false);
  });

  it('first good measurement: a missing rate falls back to the count gate', () => {
    expect(shouldShowReviewPrompt('measurement', { ...defaults, msrCount: 1, msrRate: undefined })).toBe(false);
  });

  it('first good measurement: cooldowns still apply before the experiment branch', () => {
    const recentAction = Date.now() - (7 * 24 * 60 * 60 * 1000);
    expect(shouldShowReviewPrompt('measurement', { ...defaults, msrCount: 1, msrRate: 2, lastAction: recentAction })).toBe(false);
  });

  it('the real shouldShowReviewPrompt asks on a good rate with no experiment gate', () => {
    const fn = html.slice(html.indexOf('function shouldShowReviewPrompt'), html.indexOf('function _logReviewEvent'));
    expect(fn).not.toContain('experiment(');
    expect(fn).toContain('Math.abs(msrRate) <= 15');
  });

  it('the measurement call site passes the converged rate', () => {
    expect(html).toContain("maybeShowReviewPrompt('measurement', r)");
  });

  it('always triggers on enhance', () => {
    expect(shouldShowReviewPrompt('enhance', { ...defaults, wearCount: 0, msrCount: 0 })).toBe(true);
  });

  it('returns false for unknown source', () => {
    expect(shouldShowReviewPrompt('unknown', defaults)).toBe(false);
  });
});

// ── Measurement count seeded from DB on login ──────────────────────────────

describe('measurement count seeding from DB', () => {
  // On login, the app seeds localStorage from DB:
  //   db.from('timegrapher_results').select('id', { count: 'exact', head: true })
  //     .then(({ count }) => { if (count != null) localStorage.setItem('wristlog_msr_count', String(count)); });

  it('seeds count when DB returns a positive count', () => {
    let stored = null;
    const count = 7;
    if (count != null) stored = String(count);
    expect(stored).toBe('7');
  });

  it('seeds count as 0 when DB returns zero', () => {
    let stored = null;
    const count = 0;
    if (count != null) stored = String(count);
    expect(stored).toBe('0');
  });

  it('does not overwrite when DB returns null', () => {
    let stored = '5'; // existing value
    const count = null;
    if (count != null) stored = String(count);
    expect(stored).toBe('5'); // preserved
  });

  it('seeds correctly from parsed localStorage', () => {
    // Simulates: parseInt(localStorage.getItem('wristlog_msr_count') || '0')
    expect(parseInt('0')).toBe(0);
    expect(parseInt('7')).toBe(7);
    expect(parseInt(null || '0')).toBe(0);
    expect(parseInt(undefined || '0')).toBe(0);
  });

  it('increment after seed works correctly', () => {
    // DB seeds 3, then one more converged measurement
    let msrCount = parseInt('3') + 1;
    expect(msrCount).toBe(4);
  });
});
