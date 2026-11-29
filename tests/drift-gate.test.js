import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { describe, it, expect } from 'vitest';
import { tgSecondHalfDrift, tgDriftGateBlocks, tgRegDeltaFromLog, tgRegGateBlocks } from '../wrotate_test.js';

// Drift gate (tgknob_driftband, started 2026-10-04) — the weekly review's gate
// table showed "tg moved > 6 s/d over the 2nd half of the run" separates bad
// locks from good at 6.3× (16% of bad blocked at 3% good cost), the best row
// in the table, but no knob implemented it. The gate runs in JS at the moment
// the tg core's convergence would be accepted (JS owns the stop), so it needs
// no new binary: it holds convergence while the second-half range of the tg
// estimate exceeds the band, exactly mirroring the offline drift2h measure
// (max − min of the series' second half, ≥4 samples).
//
// THE CONTRACT: the ship default is 999 = off — behaviour is identical until
// the Sunday loop's trial (or a personal LS override) turns the band on.

const __dirname = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');

describe('tgSecondHalfDrift — mirrors weekly review drift2h', () => {
  it('returns null until 4 samples exist (too early to judge)', () => {
    expect(tgSecondHalfDrift(null)).toBeNull();
    expect(tgSecondHalfDrift(undefined)).toBeNull();
    expect(tgSecondHalfDrift([])).toBeNull();
    expect(tgSecondHalfDrift([1, 2, 3])).toBeNull();
  });
  it('range of the second half at exactly 4 samples', () => {
    expect(tgSecondHalfDrift([0, 0, 5, 1])).toBe(4);
  });
  it('odd length: second half starts at floor(n/2), like the Python slice', () => {
    // tgs[len(tgs)//2:] on 5 samples takes the last 3
    expect(tgSecondHalfDrift([1, 9, 3, 3, 3])).toBe(0);
  });
  it('first-half wander is ignored — only the settled half counts', () => {
    expect(tgSecondHalfDrift([40, -40, 2, 2, 2, 2])).toBe(0);
  });
  it('a stable series reports 0 drift', () => {
    expect(tgSecondHalfDrift([5, 5, 5, 5, 5, 5])).toBe(0);
  });
  it('works on negative rates', () => {
    expect(tgSecondHalfDrift([-30, -30, -20, -28])).toBe(8);
  });
});

describe('tgDriftGateBlocks — holds convergence while the lock wanders', () => {
  const wild = [0, 0, 0, 12, 0, 3];                   // second-half range 12
  it('999 means off, whatever the series does', () => {
    expect(tgDriftGateBlocks(wild, 999)).toBe(false);
  });
  it('null/undefined/0 band means off', () => {
    expect(tgDriftGateBlocks(wild, null)).toBe(false);
    expect(tgDriftGateBlocks(wild, undefined)).toBe(false);
    expect(tgDriftGateBlocks(wild, 0)).toBe(false);
  });
  it('too few samples never blocks (gate fails open)', () => {
    expect(tgDriftGateBlocks([1, 50, 1], 6)).toBe(false);
    expect(tgDriftGateBlocks([], 6)).toBe(false);
  });
  it('blocks when second-half drift exceeds the band', () => {
    expect(tgDriftGateBlocks(wild, 6)).toBe(true);
    expect(tgDriftGateBlocks([-30, -30, -20, -28], 6)).toBe(true);
  });
  it('drift exactly at the band converges (gate is strictly greater-than)', () => {
    expect(tgDriftGateBlocks([0, 0, 6, 0], 6)).toBe(false);
  });
  it('a settled lock converges', () => {
    expect(tgDriftGateBlocks([2, 9, 3, 3, 3, 3], 6)).toBe(false);
  });
});

describe('index.html wiring', () => {
  it('reads the knob with the off default, 999', () => {
    expect(html).toContain("_tgKnob('tg_driftband', 999)");
  });
  it('gates the tg-core convergence acceptance', () => {
    // The JS acceptance line for the tg core must consult the gate.
    expect(html).toMatch(/isTgAlgo && data\.rateStable[\s\S]{0,400}tgDriftGateBlocks\(/);
  });
  it('echoes [TGDRIFT] into the tick log so the Sunday loop can read arms', () => {
    expect(html).toContain("'[TGDRIFT] driftBand='");
  });
  it('has the admin knob input like every other gate knob', () => {
    expect(html).toContain('id="tg-knob-driftband"');
    expect(html).toContain("set('tg-knob-driftband', _tgKnob('tg_driftband', 999))");
  });
});

// Estimate-agreement gate (tg_regband, 2026-11-29) — the engine logs its two rate
// estimates every ~2 s; the weekly review found "|tg − reg| > 10 s/d at the end" on
// 33% of bad locks vs 9% of good ones, and nothing implemented it. Same contract as
// the drift gate: ship default 999 = off, fails open, holds convergence in JS.
describe('tgRegDeltaFromLog — reads |tg − reg| from the engine log line', () => {
  const IOS = '[TGALGO @ 12s] useTg=true reg=+3.1 tg=+14.0 amp=265 be=0.3 win=16 gate=2/40';
  it('parses both estimates on either sign', () => {
    expect(tgRegDeltaFromLog(IOS)).toBeCloseTo(10.9, 5);
    expect(tgRegDeltaFromLog('[TGALGO @ 4s] useTg=true reg=-2.0 tg=+1.5 amp=nil')).toBeCloseTo(3.5, 5);
    expect(tgRegDeltaFromLog('[TGALGO @ 30s] useTg=false reg=+0.0 tg=-0.0')).toBe(0);
  });
  it('is null when an estimate is missing or the line is something else', () => {
    expect(tgRegDeltaFromLog('[TGALGO @ 2s] useTg=true reg=nil tg=+4.0 amp=nil')).toBeNull();
    expect(tgRegDeltaFromLog('[TGALGO @ 2s] useTg=true reg=+4.0 tg=nil amp=nil')).toBeNull();
    expect(tgRegDeltaFromLog('[TGALGO lock-confirm] reg=+1.0 tg=+9.0')).toBeNull();
    expect(tgRegDeltaFromLog('[TGTUNE] regSkip=3 wallMin=15.0')).toBeNull();
    expect(tgRegDeltaFromLog('[TGALGO @ 2s] useTg=true reg=+. tg=+1.0')).toBeNull();
    for (const v of [null, undefined, 42, {}, '']) expect(tgRegDeltaFromLog(v)).toBeNull();
  });
});

describe('tgRegGateBlocks', () => {
  it('is off at 999, zero, negative or a non-number band', () => {
    for (const band of [999, 1000, 0, -1, NaN, undefined, null]) expect(tgRegGateBlocks(50, band)).toBe(false);
  });
  it('blocks only above the band and fails open with no delta', () => {
    expect(tgRegGateBlocks(10.1, 10)).toBe(true);
    expect(tgRegGateBlocks(10, 10)).toBe(false);
    expect(tgRegGateBlocks(2, 10)).toBe(false);
    for (const d of [null, undefined, NaN, Infinity, '12']) expect(tgRegGateBlocks(d, 10)).toBe(false);
  });
});

describe('agreement gate wiring in index.html', () => {
  it('ships off, holds convergence with the drift gate, and echoes its arm', () => {
    expect(html).toContain("tgRegGateBlocks(_msrTgRegDelta, _tgKnob('tg_regband', 999))");
    expect(html).toContain('if (!_driftBlocks && !_regBlocks) jsConverged = true;');
    expect(html).toContain("' regBand=' + _tgKnob('tg_regband', 999)");
    expect(html).toContain('_msrTgRegDelta = null; _msrRegGateFires = 0; _msrRegHolding = false;');
  });
  it('page and test mirror carry the same functions', () => {
    const mirror = readFileSync(join(__dirname, '..', 'wrotate_test.js'), 'utf8');
    for (const name of ['tgRegDeltaFromLog', 'tgRegGateBlocks']) {
      const body = src => { const i = src.indexOf('function ' + name + '('); return src.slice(i, src.indexOf('\n}\n', i)); };
      expect(body(html)).toBe(body(mirror));
    }
  });
});
