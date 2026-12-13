import { describe, test, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// The clock page: wiring that must not drift (the page itself is covered by e2e/clock.spec.js).
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const logic = readFileSync(new URL('../wrotate_test.js', import.meta.url), 'utf8');
const pageStart = html.indexOf('<div id="page-clock"');
const page = html.slice(pageStart, html.indexOf('<div id="page-help"'));

describe('clock page wiring', () => {
  test('a header button for every signed-in member opens it', () => {
    expect(html).toMatch(/<button id="clock-btn" class="btn-round clock-nav-btn" onclick="showClockPage\(\)" title="Clock" style="display:none;" aria-label="Clock">/);
    expect(html).toMatch(/clockBtn\.style\.display = '';/);
    expect(html).toMatch(/clockBtn\.style\.display = 'none';/);
    expect(html).not.toMatch(/experiment\('clock|featureFlag\('clock/);
  });

  test('the page says nothing about accuracy or the phone being fast, and has no name', () => {
    expect(pageStart).toBeGreaterThan(0);
    expect(page).not.toMatch(/\bfast\b|\bslow\b|accurate|Atomic|±/i);
    expect(page).not.toMatch(/page-title|<h1|<h2/);
    expect(page).not.toMatch(/Next full moon|Last leap/);
    expect(page).toMatch(/Last full moon/);
  });

  test('the dial has no typed colour: every part reads a class', () => {
    expect(page).not.toMatch(/fill="|stroke="|#[0-9a-f]{3,6}\b/i);
  });

  test('the maths in the page is the tested maths', () => {
    const from = '// ── Clock page maths', a = logic.indexOf(from), b = html.indexOf(from);
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(0);
    const tested = logic.slice(a).replace(/export function/g, 'function').trim();
    expect(html.slice(b, b + tested.length)).toBe(tested);
  });

  test('a failed time check is silent and keeps the last offset', () => {
    const sync = html.slice(html.indexOf('async function clockSync()'), html.indexOf('function clockStart()'));
    expect(sync).toMatch(/if \(off !== null\)/);
    expect(sync).not.toMatch(/toast\(|console\.(error|warn)/);
    expect(sync).toMatch(/cache: 'no-store'/);
  });
});
