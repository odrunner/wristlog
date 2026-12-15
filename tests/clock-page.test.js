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

  test('every opening is counted, with where it came from, and Admin Usage shows it', () => {
    const fn = html.slice(html.indexOf('function showClockPage(source)'), html.indexOf('function clockBuild()'));
    expect(fn).toContain("if (currentUser && !_isDemoMode) db.from('feature_events').insert({ user_id: currentUser.id, event: 'clock_opened', meta: { source: source || 'header' } })");
    expect(html).toMatch(/\n\s+open_clock:\s+\(slot\) => showClockPage\(slot \? 'promo' : 'link'\),/);
    expect(html).toContain("open_clock: 'Open the clock'");
    // The RPC sits between wl_rec and admin_dm_stats, the same place clockRes is read from.
    expect(html).toMatch(/p_event: 'wl_rec' \}\),\n[^\n]*\n\s+db\.rpc\('admin_feature_event_stats', \{ p_event: 'clock_opened' \}\),/);
    expect(html).toMatch(/wlRecRes, clockRes, dmRes,/);
    expect(html).toContain("statRow('Clock opened', Number(clk.events_total) || 0, Number(clk.events_24h) || 0,");
  });

  test('the promo card is seeded as a draft and never calls the clock atomic', () => {
    const sql = readFileSync(new URL('../sql/2026-12-13-clock-promo-draft.sql', import.meta.url), 'utf8');
    expect(sql).toContain("'open_clock'");
    expect(sql).toMatch(/'draft',/);
    expect(sql).toContain("where cta_action = 'open_clock'");
    expect(sql.replace(/^--.*$/gm, '')).not.toMatch(/atomic/i);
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
