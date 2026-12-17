import { describe, it, expect } from 'vitest';
import { PROMO_AUDIENCES, promoAudienceMatches } from '../wrotate_test.js';

// A fully-engaged user: every gap audience below should reject them. `all` and
// the positive audiences (POSITIVE: they target something the member HAS done)
// are the exceptions.
const POSITIVE = new Set(['all', 'has_measured', 'can_wear_test']);
const FULL = {
  watchCount: 5, wearCount: 40, wishlistCount: 3, followingCount: 9,
  measureCount: 7, clubCount: 2, rankedEver: true, daysSinceSignup: 90, canMeasure: true,
};

describe('promoAudienceMatches', () => {
  it('matches everyone for `all`', () => {
    expect(promoAudienceMatches('all', FULL)).toBe(true);
    expect(promoAudienceMatches('all', { ...FULL, watchCount: 0 })).toBe(true);
  });

  it('returns false for an unknown key — a typo hides the card, never shows it to everyone', () => {
    expect(promoAudienceMatches('nope', FULL)).toBe(false);
    expect(promoAudienceMatches('', FULL)).toBe(false);
    expect(promoAudienceMatches(undefined, FULL)).toBe(false);
  });

  it('rejects a fully-engaged user for every gap audience', () => {
    for (const key of Object.keys(PROMO_AUDIENCES)) {
      if (POSITIVE.has(key)) continue;
      expect(promoAudienceMatches(key, FULL), `${key} should not match a fully-engaged user`).toBe(false);
    }
  });

  it('never_logged targets people with no wears', () => {
    expect(promoAudienceMatches('never_logged', { ...FULL, wearCount: 0 })).toBe(true);
    expect(promoAudienceMatches('never_logged', { ...FULL, wearCount: 1 })).toBe(false);
  });

  it('no_wishlist targets an empty wishlist', () => {
    expect(promoAudienceMatches('no_wishlist', { ...FULL, wishlistCount: 0 })).toBe(true);
  });

  it('never_measured only targets the apps (iOS + Android) — Measure is hidden on web, so the CTA would be dead', () => {
    expect(promoAudienceMatches('never_measured', { ...FULL, measureCount: 0, canMeasure: true })).toBe(true);
    expect(promoAudienceMatches('never_measured', { ...FULL, measureCount: 0, canMeasure: false })).toBe(false);
  });

  it('has_measured targets app members with a reading', () => {
    expect(promoAudienceMatches('has_measured', FULL)).toBe(true);
    expect(promoAudienceMatches('has_measured', { ...FULL, measureCount: 1, canMeasure: true })).toBe(true);
    expect(promoAudienceMatches('has_measured', { ...FULL, measureCount: 0, canMeasure: true })).toBe(false);
    expect(promoAudienceMatches('has_measured', { ...FULL, measureCount: 4, canMeasure: false })).toBe(false);
  });

  it('can_wear_test targets app members who own a watch, measured or not', () => {
    expect(promoAudienceMatches('can_wear_test', FULL)).toBe(true);
    expect(promoAudienceMatches('can_wear_test', { ...FULL, watchCount: 1, measureCount: 0 })).toBe(true);
    expect(promoAudienceMatches('can_wear_test', { ...FULL, watchCount: 0 })).toBe(false);
    expect(promoAudienceMatches('can_wear_test', { ...FULL, canMeasure: false })).toBe(false);
    expect(promoAudienceMatches('can_wear_test', {})).toBe(false);
  });

  it('no_clubs targets people in no club', () => {
    expect(promoAudienceMatches('no_clubs', { ...FULL, clubCount: 0 })).toBe(true);
  });

  it('follows_few targets fewer than 3 follows, at the boundary', () => {
    expect(promoAudienceMatches('follows_few', { ...FULL, followingCount: 2 })).toBe(true);
    expect(promoAudienceMatches('follows_few', { ...FULL, followingCount: 3 })).toBe(false);
  });

  it('never_ranked targets people who never played the ranking game', () => {
    expect(promoAudienceMatches('never_ranked', { ...FULL, rankedEver: false })).toBe(true);
  });

  it('treats missing ctx fields as zero rather than throwing', () => {
    expect(promoAudienceMatches('never_logged', {})).toBe(true);
    expect(promoAudienceMatches('no_wishlist', {})).toBe(true);
  });

  // internal_only: lets the owner activate a slot that renders ONLY for their
  // own internal_accounts rows, to test end-to-end without showing real users.
  // isInternal is looked up async in loadPromoSlots() (promoCtx() can't do an
  // async lookup) and must default-deny, same as the unknown-key case above.
  it('internal_only matches when the ctx flag is true', () => {
    expect(promoAudienceMatches('internal_only', { ...FULL, isInternal: true })).toBe(true);
  });

  it('internal_only does not match when the ctx flag is false', () => {
    expect(promoAudienceMatches('internal_only', { ...FULL, isInternal: false })).toBe(false);
  });

  it('internal_only does not match when the flag is absent entirely (default-deny)', () => {
    expect(promoAudienceMatches('internal_only', FULL)).toBe(false);
    expect(promoAudienceMatches('internal_only', {})).toBe(false);
  });
});
