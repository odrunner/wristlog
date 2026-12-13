// Measure: which stop reasons count as a failed run, and when the troubleshoot tips show
// (after two failed runs in a row).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { msrRunFailed } from '../wrotate_test.js';
const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'index.html'), 'utf8');

describe('msrRunFailed', () => {
  it('no ticks and running out of time count', () => {
    for (const r of ['no_ticks', 'no_ticks_after_recal', 'duration_timeout', 'duration_cap']) {
      expect(msrRunFailed(r)).toBe(true);
    }
  });
  it('a weak or lost signal does not count', () => {
    for (const r of ['weak_signal', 'no_ticks_signal_lost']) {
      expect(msrRunFailed(r)).toBe(false);
    }
  });
  it('a reading, a manual stop or an early quit is never a failure', () => {
    for (const r of ['converged', 'user_stopped', 'user_quit_early', 'plateau', 'navigated_away', undefined]) {
      expect(msrRunFailed(r)).toBe(false);
    }
  });
});

describe('wiring in index.html', () => {
  it('the tips wait for a second failed run, and a failed run is counted by msrRunFailed', () => {
    expect(html).toMatch(/function showTroubleshootTips\(\) \{\s*\n\s*if \(_msrConsecutiveFailures < 2\) return;/);
    expect(html).toMatch(/if \(msrRunFailed\(stopReason\)\) \{\s*\n\s*_msrConsecutiveFailures\+\+;/);
  });
  it('the notification card logs its showing and the quiet-to-on switch is recorded', () => {
    expect(html).toMatch(/_logPostCtaEvent\('shown', 'push_ask'\)/);
    expect(html).toMatch(/event: 'push_turned_on'/);
  });
});
