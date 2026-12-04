import { describe, it, expect } from 'vitest';
import { todayWearFor, wearUndoAllowed, collWearMarkShown } from '../wrotate_test.js';

const T = '2026-12-03';

describe('todayWearFor', () => {
  const logs = [
    { id: 'a', watchId: 'w1', date: '2026-12-02' },
    { id: 'b', watchId: 'w1', date: T },
    { id: 'c', watchId: 'w2', date: T },
    { id: 'n', watchId: null, date: T, useCase: 'no_watch' },
    { id: 'm', watchId: 'w4', date: T, useCase: 'measurement' },
    { id: 'd', watchId: 'w1', date: T },
  ];
  it('returns the last wear of that watch today', () => expect(todayWearFor(logs, 'w1', T).id).toBe('d'));
  it('ignores other watches, other days, no-watch notes and measurement shares', () => {
    expect(todayWearFor(logs, 'w3', T)).toBe(null);
    expect(todayWearFor(logs, null, T)).toBe(null);
    expect(todayWearFor(logs, 'w4', T)).toBe(null);
    expect(todayWearFor(logs, 'w1', '2026-12-01')).toBe(null);
  });
  it('is null-safe', () => {
    expect(todayWearFor(null, 'w1', T)).toBe(null);
    expect(todayWearFor([null], 'w1', T)).toBe(null);
  });
});

describe('wearUndoAllowed', () => {
  it('allows a bare quick log', () => {
    expect(wearUndoAllowed({ useCase: 'unspecified', notes: '' })).toBe(true);
    expect(wearUndoAllowed({ notes: '  ' })).toBe(true);
  });
  it('refuses anything the member put work into', () => {
    expect(wearUndoAllowed({ photoUrl: 'x' })).toBe(false);
    expect(wearUndoAllowed({ notes: 'dinner' })).toBe(false);
    expect(wearUndoAllowed({ useCase: 'work' })).toBe(false);
    expect(wearUndoAllowed(null)).toBe(false);
  });
});

describe('collWearMarkShown', () => {
  const base = { selecting: false, sim: false, view: 'grid' };
  it('shows in the card and gallery views', () => ['grid', 'gallery'].forEach(view => expect(collWearMarkShown({ ...base, view })).toBe(true)));
  it('hides for each blocker', () => {
    expect(collWearMarkShown({ ...base, selecting: true })).toBe(false);
    expect(collWearMarkShown({ ...base, sim: true })).toBe(false);
    expect(collWearMarkShown({ ...base, view: 'compact' })).toBe(false);
    expect(collWearMarkShown(null)).toBe(false);
  });
});
