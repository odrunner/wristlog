import { describe, test, expect } from 'vitest';
import { moonPhaseTime, moonLastPhase, moonInfo, daysBetweenLocal, leapCyclePos, pickClockOffset, isFullMoonDay, isoWeek } from '../wrotate_test.js';

const MIN = 60000, DAY = 86400000;
const near = (ms, iso, tol = 10 * MIN) => expect(Math.abs(ms - Date.parse(iso))).toBeLessThan(tol);

describe('clock page: moon', () => {
  test('full moons match published times', () => {
    near(moonLastPhase(Date.parse('2026-12-13T20:00Z'), true), '2026-11-24T14:53Z');
    near(moonLastPhase(Date.parse('2026-12-25T00:00Z'), true), '2026-12-24T01:28Z');
    near(moonLastPhase(Date.parse('2024-02-01T00:00Z'), true), '2024-01-25T17:54Z');
    near(moonLastPhase(Date.parse('2000-01-22T00:00Z'), true), '2000-01-21T04:40Z');
  });
  test('new moons, and "at or before" includes the instant itself', () => {
    near(moonLastPhase(Date.parse('2026-12-13T20:00Z'), false), '2026-12-09T00:52Z');
    near(moonPhaseTime(0), '2000-01-06T18:14Z');
    const f = moonLastPhase(Date.parse('2026-12-13T20:00Z'), true);
    expect(moonLastPhase(f, true)).toBe(f);
    expect(moonLastPhase(f - 1, true)).toBeLessThan(f - 29 * DAY);
  });
  test('moonInfo on 2026-12-13', () => {
    const m = moonInfo(Date.parse('2026-12-13T20:55Z'));
    expect(m.name).toBe('Waxing crescent');
    expect(m.lit).toBeGreaterThan(0.15);
    expect(m.lit).toBeLessThan(0.27);
    near(m.lastFull, '2026-11-24T14:53Z');
    near(m.lastNew, '2026-12-09T00:52Z');
  });
  test('every phase name appears once round a lunation, in order', () => {
    const start = moonLastPhase(Date.parse('2026-12-13T20:00Z'), false), seen = [];
    for (let h = 1; h < 29.4 * 24; h += 3) {
      const n = moonInfo(start + h * 3600000).name;
      if (seen[seen.length - 1] !== n) seen.push(n);
    }
    expect(seen).toEqual(['New moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full moon',
      'Waning gibbous', 'Last quarter', 'Waning crescent', 'New moon']);
    expect(moonInfo(moonLastPhase(start + 20 * DAY, true)).lit).toBeGreaterThan(0.99);
  });
});

describe('Full Moon badge', () => {
  const full = Date.parse('2026-11-24T14:53Z');
  test('true around a real full moon, false at new moon', () => {
    expect(isFullMoonDay(full)).toBe(true);
    expect(isFullMoonDay(full - 1.4 * DAY)).toBe(true);
    expect(isFullMoonDay(full + 1.4 * DAY)).toBe(true);
    expect(isFullMoonDay(full - 1.6 * DAY)).toBe(false);
    expect(isFullMoonDay(full + 1.6 * DAY)).toBe(false);
    expect(isFullMoonDay(Date.parse('2026-12-09T00:52Z'))).toBe(false);
  });
  test('the days the old check awarded it (new moons) no longer count', () => {
    for (const d of ['2026-05-17T03:13Z', '2026-08-12T14:05Z', '2026-10-10T15:02Z', '2026-12-09T00:26Z']) expect(isFullMoonDay(Date.parse(d))).toBe(false);
  });
});

describe('clock page: calendar and time check', () => {
  test('daysBetweenLocal counts local calendar days', () => {
    expect(daysBetweenLocal(Date.parse('2026-11-24T14:53Z'), Date.parse('2026-12-13T20:35Z'), 480, 480)).toBe(19);
    expect(daysBetweenLocal(Date.parse('2026-12-24T01:28Z'), Date.parse('2026-12-24T07:59Z'), 480, 480)).toBe(0);
    expect(daysBetweenLocal(Date.parse('2026-12-24T01:28Z'), Date.parse('2026-12-24T08:01Z'), 480, 480)).toBe(1);
    expect(daysBetweenLocal(Date.parse('2026-12-24T01:28Z'), Date.parse('2026-12-24T07:59Z'), 0, 0)).toBe(0);
    expect(daysBetweenLocal(Date.parse('2026-03-03T10:00Z'), Date.parse('2026-03-10T10:00Z'), 480, 420)).toBe(7);
  });
  test('isoWeek: weeks start Monday, week 1 holds the first Thursday', () => {
    expect(isoWeek(2026, 12, 14)).toBe(51);
    expect(isoWeek(2026, 12, 13)).toBe(50);          // the Sunday before still belongs to week 50
    expect(isoWeek(2026, 1, 1)).toBe(1);             // a Thursday
    expect(isoWeek(2026, 12, 31)).toBe(53);          // 2026 has 53 weeks
    expect(isoWeek(2027, 1, 1)).toBe(53);            // a Friday: still the old year's last week
    expect(isoWeek(2027, 1, 4)).toBe(1);
    expect(isoWeek(2024, 12, 30)).toBe(1);           // a Monday that already belongs to 2025
    expect(isoWeek(2021, 1, 3)).toBe(53);            // a Sunday closing 2020's week 53
    expect(isoWeek(2023, 1, 1)).toBe(52);
  });

  test('leapCyclePos', () => {
    expect([2024, 2025, 2026, 2027, 2028].map(leapCyclePos)).toEqual([0, 1, 2, 3, 0]);
    expect(leapCyclePos(2000)).toBe(0);
    expect(leapCyclePos(2100)).toBe(0);
  });
  test('pickClockOffset takes the shortest round trip and drops unusable samples', () => {
    expect(pickClockOffset([])).toBeNull();
    expect(pickClockOffset([
      { t0: 0, t1: 300, server: 10000, local: 9000 },
      { t0: 0, t1: 40, server: 5020, local: 5000 },
      { t0: 0, t1: 90, server: 7000, local: 5000 },
    ])).toBe(40);
    expect(pickClockOffset([
      { t0: 0, t1: 2500, server: 1, local: 1 }, { t0: 0, t1: NaN, server: 1, local: 1 },
      { t0: 5, t1: 1, server: 1, local: 1 }, { t0: 0, t1: 10, server: NaN, local: 1 }, { t0: 0, t1: 10, server: 1, local: Infinity },
    ])).toBeNull();
    expect(pickClockOffset([{ t0: 100, t1: 100, server: 3600000, local: 0 }])).toBe(3600000);
  });
});
