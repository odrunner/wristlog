import { describe, it, expect } from 'vitest';
import { eligiblePromoSlots } from '../wrotate_test.js';

const NOW = Date.parse('2026-08-02T12:00:00Z');
const CFG = {
  enabled: true, first_position: 2, repeat_every: 0, max_per_session: 1,
  default_max_impressions: 3, suppress_after_modal: true,
};
const CTX = { wearCount: 0, wishlistCount: 0, followingCount: 0, clubCount: 0, measureCount: 0, rankedEver: false, canMeasure: true };
const slot = (o = {}) => ({
  id: 's1', heading: 'H', audience: 'all', priority: 0, status: 'active',
  starts_at: null, ends_at: null, max_impressions: null,
  created_at: '2026-01-01T00:00:00Z', ...o,
});
const run = (o = {}) => eligiblePromoSlots({
  slots: [slot()], config: CFG, ctx: CTX, events: [], now: NOW, modalShown: false, ...o,
});

describe('eligiblePromoSlots', () => {
  it('returns an eligible slot', () => {
    expect(run().map((s) => s.id)).toEqual(['s1']);
  });

  // The admin's own account matches BOTH the user SELECT policy and the
  // is_admin "for all" policy, and RLS policies OR together — so select('*')
  // hands the owner every row, drafts and archives included. status is the one
  // field the client used to trust RLS to have filtered, which meant the admin
  // published every draft to their own feed and archiving never removed a card.
  // The filter is here rather than only in the query so it holds whatever the
  // caller was handed.
  it('excludes a draft slot even when RLS handed it to us', () => {
    expect(run({ slots: [slot({ status: 'draft' })] })).toEqual([]);
  });

  it('excludes an archived slot even when RLS handed it to us', () => {
    expect(run({ slots: [slot({ status: 'archived' })] })).toEqual([]);
  });

  it('excludes a slot with no status at all', () => {
    expect(run({ slots: [slot({ status: undefined })] })).toEqual([]);
  });

  it('includes an active slot alongside a draft and an archived one', () => {
    const out = run({ slots: [
      slot({ id: 'd', status: 'draft' }),
      slot({ id: 'a', status: 'active' }),
      slot({ id: 'z', status: 'archived' }),
    ] });
    expect(out.map((s) => s.id)).toEqual(['a']);
  });

  it('returns nothing when the feature is disabled', () => {
    expect(run({ config: { ...CFG, enabled: false } })).toEqual([]);
  });

  it('returns nothing when a modal already fired and suppression is on', () => {
    expect(run({ modalShown: true })).toEqual([]);
  });

  it('still returns a slot after a modal when suppression is off', () => {
    expect(run({ modalShown: true, config: { ...CFG, suppress_after_modal: false } })).toHaveLength(1);
  });

  it('excludes a slot whose window has not opened', () => {
    expect(run({ slots: [slot({ starts_at: '2026-09-01T00:00:00Z' })] })).toEqual([]);
  });

  it('excludes a slot whose window has closed', () => {
    expect(run({ slots: [slot({ ends_at: '2026-07-01T00:00:00Z' })] })).toEqual([]);
  });

  it('includes a slot inside its window', () => {
    expect(run({ slots: [slot({ starts_at: '2026-08-01T00:00:00Z', ends_at: '2026-08-03T00:00:00Z' })] })).toHaveLength(1);
  });

  it('excludes a slot whose audience does not match', () => {
    expect(run({ slots: [slot({ audience: 'never_logged' })], ctx: { ...CTX, wearCount: 5 } })).toEqual([]);
  });

  it('excludes a slot with an unknown audience key', () => {
    expect(run({ slots: [slot({ audience: 'typo' })] })).toEqual([]);
  });

  // internal_only: the owner's testing lane — a slot targeting it must never
  // reach a real (non-internal) user, even though every other field is eligible.
  it('excludes an internal_only slot for a non-internal user', () => {
    expect(run({ slots: [slot({ audience: 'internal_only' })], ctx: { ...CTX, isInternal: false } })).toEqual([]);
  });

  it('includes an internal_only slot for an internal user', () => {
    expect(run({ slots: [slot({ audience: 'internal_only' })], ctx: { ...CTX, isInternal: true } })).toHaveLength(1);
  });

  it('excludes a slot at the default impression cap', () => {
    const seen = [1, 2, 3].map(() => ({ slot_id: 's1', event: 'impression' }));
    expect(run({ events: seen })).toEqual([]);
  });

  it('still includes a slot one impression below the cap', () => {
    const seen = [1, 2].map(() => ({ slot_id: 's1', event: 'impression' }));
    expect(run({ events: seen })).toHaveLength(1);
  });

  it('honours a per-slot cap over the config default', () => {
    expect(run({ slots: [slot({ max_impressions: 1 })], events: [{ slot_id: 's1', event: 'impression' }] })).toEqual([]);
  });

  // localCounts is the local (localStorage) impression guardrail — mirrored
  // in case a promo_events insert failed and never made it into `events`.
  it('excludes a slot at the cap via localCounts alone, with no server events', () => {
    expect(run({ events: [], localCounts: { s1: 3 } })).toEqual([]);
  });

  it('uses the GREATER of server-derived and local counts', () => {
    const seen = [1, 2].map(() => ({ slot_id: 's1', event: 'impression' })); // 2 server
    expect(run({ events: seen, localCounts: { s1: 1 } })).toHaveLength(1);   // max(2,1)=2 < 3
    expect(run({ events: seen, localCounts: { s1: 3 } })).toEqual([]);       // max(2,3)=3, not < 3
  });

  it('ignores localCounts for a different slot id', () => {
    expect(run({ events: [], localCounts: { other: 99 } })).toHaveLength(1);
  });

  it('tolerates a missing localCounts (defaults to no local contribution)', () => {
    expect(run({ events: [] })).toHaveLength(1);
  });

  it('ignores clicks of OTHER slots when counting impressions', () => {
    expect(run({ events: [{ slot_id: 'other', event: 'impression' }, { slot_id: 's1', event: 'click' }] })).toHaveLength(1);
  });

  // `owned` is injectPromoCards' session budget set: a slot that already paid
  // for its placement is being RECLAIMED after a DOM wipe, not placed anew, so
  // it is re-screened only for existence (status, window, audience), never for
  // the frequency gates. Without this, a mount that logs the cap-hitting
  // impression is wiped by the next feed re-render and refused back — the last
  // allowed showing of every card was a sub-second flash (prod, 2026-11-01).
  describe('owned slots — reclaim bypasses frequency gates only', () => {
    it('an owned slot at the impression cap is still eligible', () => {
      const seen = [1, 2, 3].map(() => ({ slot_id: 's1', event: 'impression' }));
      expect(run({ events: seen, owned: new Set(['s1']) })).toHaveLength(1);
    });

    it('an owned slot at the cap via localCounts alone is still eligible', () => {
      expect(run({ events: [], localCounts: { s1: 3 }, owned: new Set(['s1']) })).toHaveLength(1);
    });

    it('an owned slot survives a modal with suppression on', () => {
      expect(run({ modalShown: true, owned: new Set(['s1']) })).toHaveLength(1);
    });

    it('ownership of a DIFFERENT slot bypasses nothing', () => {
      const seen = [1, 2, 3].map(() => ({ slot_id: 's1', event: 'impression' }));
      expect(run({ events: seen, owned: new Set(['other']) })).toEqual([]);
    });

    it('ownership does not resurrect an archived slot', () => {
      expect(run({ slots: [slot({ status: 'archived' })], owned: new Set(['s1']) })).toEqual([]);
    });

    it('ownership does not extend a closed window', () => {
      expect(run({ slots: [slot({ ends_at: '2026-07-01T00:00:00Z' })], owned: new Set(['s1']) })).toEqual([]);
    });

    it('accepts a plain array as well as a Set', () => {
      const seen = [1, 2, 3].map(() => ({ slot_id: 's1', event: 'impression' }));
      expect(run({ events: seen, owned: ['s1'] })).toHaveLength(1);
    });
  });

  it('sorts by priority descending', () => {
    const out = run({ slots: [slot({ id: 'lo', priority: 1 }), slot({ id: 'hi', priority: 9 })] });
    expect(out.map((s) => s.id)).toEqual(['hi', 'lo']);
  });

  it('breaks a priority tie with the newer slot first', () => {
    const out = run({ slots: [
      slot({ id: 'old', created_at: '2026-01-01T00:00:00Z' }),
      slot({ id: 'new', created_at: '2026-06-01T00:00:00Z' }),
    ] });
    expect(out.map((s) => s.id)).toEqual(['new', 'old']);
  });

  it('tolerates missing slots, events and config without throwing', () => {
    expect(eligiblePromoSlots({ slots: null, config: null, ctx: CTX, events: null, now: NOW, modalShown: false })).toEqual([]);
  });

  // ── Reset impressions (epoch) ──────────────────────────────────────────────
  // A local count carries the epoch (slot.updated_at) it was recorded under.
  // The admin's "Reset impressions" action bumps updated_at specifically to
  // invalidate every device's stored count — without this check that bump is
  // a no-op and truncating promo_events alone leaves the card retired forever
  // on any device that already recorded an impression.
  it('ignores a stored local count whose epoch no longer matches the slot\'s updated_at — the card shows again', () => {
    const out = run({
      slots: [slot({ updated_at: '2026-08-04T00:00:00Z' })],
      events: [],
      // Recorded under a stale epoch (before the admin's reset bumped it) —
      // at the cap, but must not count.
      localCounts: { s1: { n: 3, e: '2026-08-01T00:00:00Z' } },
    });
    expect(out).toHaveLength(1);
  });

  it('still honours a stored local count whose epoch matches the slot\'s current updated_at', () => {
    const withMatchingEpoch = (n) => run({
      slots: [slot({ updated_at: '2026-08-04T00:00:00Z' })],
      events: [],
      localCounts: { s1: { n, e: '2026-08-04T00:00:00Z' } },
    });
    // Below the cap: the count is read correctly (not corrupted to 0 or NaN).
    expect(withMatchingEpoch(2)).toHaveLength(1);
    // At the cap: the guardrail itself must not regress.
    expect(withMatchingEpoch(3)).toEqual([]);
  });
});

// The year recap's feed card is an ordinary slot whose button opens the story
// (cta_action 'open_year_recap'). Its content is the member's year, so it
// exists only for a member whose year has loaded: ctx.hasYearRecap.
describe('eligiblePromoSlots — the year recap card', () => {
  const yr = (o = {}) => slot({ id: 'yr', cta_action: 'open_year_recap', ...o });

  it('is out while the member has no year loaded', () => {
    expect(run({ slots: [yr()], ctx: { ...CTX, hasYearRecap: false } })).toEqual([]);
    expect(run({ slots: [yr()], ctx: CTX })).toEqual([]);
    expect(run({ slots: [yr()], ctx: null })).toEqual([]);
  });

  it('is in once the year has loaded', () => {
    expect(run({ slots: [yr()], ctx: { ...CTX, hasYearRecap: true } }).map((s) => s.id)).toEqual(['yr']);
  });

  it('stays out without a year even when the card already owns its placement', () => {
    expect(run({ slots: [yr()], ctx: { ...CTX, hasYearRecap: false }, owned: new Set(['yr']) })).toEqual([]);
  });

  it('keeps every other gate: a draft year card is out even with a year', () => {
    expect(run({ slots: [yr({ status: 'draft' })], ctx: { ...CTX, hasYearRecap: true } })).toEqual([]);
  });

  it('leaves other slots alone either way', () => {
    for (const hasYearRecap of [true, false]) {
      const out = run({
        slots: [slot({ id: 'a', cta_action: 'open_stats' }), slot({ id: 'b', cta_action: null })],
        ctx: { ...CTX, hasYearRecap },
      });
      expect(out.map((s) => s.id).sort()).toEqual(['a', 'b']);
    }
  });
});

// The boot race (found 2026-09-29): the feed's boot render usually beats
// loadPromoSlots() on a warm cache, so its injectPromoCards() pass saw an
// empty slot list — and no later pass ran. An active card was invisible to
// every returning user; a cold boot (slow feed) hid the bug in testing.
describe('boot wiring in index.html', () => {
  it('re-injects promo cards once loadPromoSlots() resolves', () => {
    const html = require('fs').readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const boot = html.slice(html.indexOf('loadPromoSlots(),'));
    expect(boot.slice(0, 800)).toMatch(/injectPromoCards\(\);/);
  });
});
