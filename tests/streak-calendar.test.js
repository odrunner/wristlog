import { describe, it, expect } from 'vitest';
import { streakCalendarGrid, streakCalDayWatches } from '../wrotate_test.js';

describe('streakCalendarGrid', () => {
  it('Jan 2026 → 4 leading blanks (Jan 1 is Thursday), 35 cells', () => {
    const g = streakCalendarGrid(new Set(), 2026, 0, '2026-01-15');
    expect(g.slice(0, 4).every(c => c === null)).toBe(true);
    expect(g[4]).toMatchObject({ day: 1, date: '2026-01-01' });
    expect(g.length).toBe(35);
  });
  it('flags logged days from a Set', () => {
    const g = streakCalendarGrid(new Set(['2026-01-10', '2026-01-11']), 2026, 0, '2026-01-15');
    expect(g.find(c => c && c.day === 10).logged).toBe(true);
    expect(g.find(c => c && c.day === 12).logged).toBe(false);
  });
  it('accepts an array too', () => {
    const g = streakCalendarGrid(['2026-01-10'], 2026, 0, '2026-01-15');
    expect(g.find(c => c && c.day === 10).logged).toBe(true);
  });
  it('marks today and future', () => {
    const g = streakCalendarGrid(new Set(), 2026, 0, '2026-01-20');
    expect(g.find(c => c && c.day === 20).isToday).toBe(true);
    expect(g.find(c => c && c.day === 25).isFuture).toBe(true);
    expect(g.find(c => c && c.day === 15).isFuture).toBe(false);
  });
});

describe('streakCalDayWatches', () => {
  it('is empty for no logs', () => {
    expect(streakCalDayWatches(null)).toEqual({});
    expect(streakCalDayWatches([])).toEqual({});
  });
  it('lists each day\'s watches once, in the order logged', () => {
    const logs = [
      { date: '2026-12-03', watchId: 'a' },
      { date: '2026-12-03', watchId: 'b' },
      { date: '2026-12-03', watchId: 'a' },
      { date: '2026-12-04', watchId: 'b' },
    ];
    expect(streakCalDayWatches(logs)).toEqual({ '2026-12-03': ['a', 'b'], '2026-12-04': ['b'] });
  });
  it('skips no-watch days, measurement shares, and entries with no date', () => {
    const logs = [
      null,
      { date: '2026-12-05', watchId: null, useCase: 'no_watch' },
      { date: '2026-12-06', watchId: 'a', useCase: 'measurement' },
      { watchId: 'a' },
    ];
    expect(streakCalDayWatches(logs)).toEqual({});
  });
});
