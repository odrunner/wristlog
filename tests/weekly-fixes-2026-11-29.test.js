// Guards the 2026-11-29 weekly-report fixes: button names that match the screen, no emoji
// on the feedback chips, an email button's destination surviving Google/Apple sign-in,
// the notification setting's wording, a readable measurement status line, the day-12
// email opening the member's own watch page, and the msr_stop_hint experiment.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const sql = readFileSync(join(root, 'sql', '2026-11-29-weekly-fixes.sql'), 'utf8');
const between = (a, b) => html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a) + a.length));

describe('button names match the screen', () => {
  it('Help, What\'s New and the day-5 email say "Check price"', () => {
    expect(html).not.toContain('Check Value');
    expect(html).toContain('Open a watch and tap <strong>Check price</strong>');
    expect(html).toContain('Tap <strong>Check price</strong> inside any watch');
    expect(sql).toContain("replace(body_html, 'tap <b>Check Value</b>', 'tap <b>Check price</b>')");
  });
  it('the feedback chips carry no emoji', () => {
    const picker = between('id="fb-type-picker"', '</div>\n');
    const chips = html.slice(html.indexOf("setFeedbackType('bug')\">"), html.indexOf('Feature Request</div>') + 30);
    expect(chips).toContain('">Bug Report</div>');
    expect(chips).toContain('">Feature Request</div>');
    expect(chips).not.toMatch(/&#1[0-9]{5};|\p{Extended_Pictographic}/u);
    expect(picker).toBeTruthy();
  });
  it('the quiet-notification setting says where the notification shows', () => {
    expect(html).toContain("tx('Quiet — not on your lock screen')");
    expect(html).toContain("tx('Show on lock screen')");
    expect(html).not.toContain('Deliver prominently\')');
    expect(html).not.toContain("tx('On (quiet)')");
  });
});

describe('an email link survives Google/Apple sign-in', () => {
  const stash = between('function stashLinkParams()', 'function restoreLinkParams()');
  const restore = between('function restoreLinkParams()', 'async function signInWithGoogle()');
  it('both sign-in buttons stash the link first', () => {
    expect(between('async function signInWithGoogle()', 'async function signInWithApple()')).toContain('stashLinkParams();');
    expect(between('async function signInWithApple()', 'function openDeleteAccount()')).toContain('stashLinkParams();');
  });
  it('only a well-formed go key and a capped feedback question are kept, for this tab only', () => {
    expect(stash).toContain('/^[a-z_]{1,40}$/.test(go)');
    expect(stash).toContain('fb.slice(0, 120)');
    expect(stash).toContain('sessionStorage.setItem(LINK_STASH');
    expect(stash).not.toContain('localStorage');
  });
  it('the stash is used once, re-checked, and put back before the readers run', () => {
    expect(restore).toContain('sessionStorage.removeItem(LINK_STASH)');
    expect(restore).toContain('/^[a-z_]{1,40}$/.test(keep.go)');
    expect(html).toContain('  restoreLinkParams();\n  maybeRunGoFromLink();\n  maybeOpenFeedbackFromLink();');
  });
});

describe('measurement status line is readable', () => {
  it('status text is the small size at 70% ink; the coach box is body size', () => {
    expect(html).toContain('<span id="msr-status-text" aria-live="polite" class="u-fs-sm u-c-mix-tg-ink-70 u-ls-tight u-ta-center">');
    const box = html.slice(html.indexOf('<div id="msr-troubleshoot"'), html.indexOf('</div>', html.indexOf('<div id="msr-troubleshoot"')));
    expect(box).toContain('u-fs-base');
    expect(box).not.toContain('u-fs-xs');
  });
});

describe('day-12 email opens the member\'s own watch page', () => {
  const registry = between('const PROMO_ACTIONS = {', 'function promoActionFor');
  it('open_my_model waits for the watches, picks the newest with a page, else Discover', () => {
    const fn = registry.slice(registry.indexOf('open_my_model:'), registry.indexOf('open_ranking_game:'));
    expect(fn).toContain('_userDataReady');
    expect(fn).toContain('watches.filter(w => w.modelId)');
    expect(fn).toContain('openModelPage(mine.modelId)');
    expect(fn).toContain('else openDiscover()');
    expect(html).toContain('open_my_model: "Open the member\'s own watch page"');
  });
  it('the email points its button at it and still says how to find any other watch', () => {
    expect(sql).toContain("cta_action = 'open_my_model'");
    const body = /body_html = \$b\$([\s\S]*?)\$b\$/.exec(sql)[1];
    expect(body.startsWith('Hi {{name}},')).toBe(true);
    expect(body.endsWith('The WRotate team')).toBe(true);
    expect(body).toContain("Tap below to open your watch's page.");
    expect(body).toContain('Open the <b>Watches</b> tab and search for a model by name or reference.');
    expect(body).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(body.replace('{{name}}', '')).not.toMatch(/\{\{/);
    expect(sql).toMatch(/where name = 'Onboarding — Your model page' and is_active;/);
  });
});

describe('experiment msr_stop_hint', () => {
  it('is registered as a draft at 50% on the kept-reading metric', () => {
    expect(sql).toMatch(/\('msr_stop_hint',[\s\S]*?'draft', 50, 'accuracy_reading_saved', 10, 50, 7, 'd7_retained', 5, 'sql'\)/);
    expect(sql).not.toMatch(/'running'/);
  });
  it('treatment only: the running line says how long it takes, until that time or a result', () => {
    expect(html).toContain('const MSR_TYPICAL_SEC = 20;');
    expect(html).toContain("sec < MSR_TYPICAL_SEC && _msrPhase !== 'converged' && experiment('msr_stop_hint')");
    expect(html).toContain("tx('takes about {n}s', { n: MSR_TYPICAL_SEC })");
  });
  it('treatment only: a member-stopped run with no reading says so and is logged', () => {
    const fn = html.slice(html.indexOf("(stopReason === 'user_stopped' || stopReason === 'user_quit_early') && experiment('msr_stop_hint')"));
    expect(fn.slice(0, 700)).toContain("tx('Stopped before a reading. Keep the watch on the microphone for about {n} seconds.', { n: MSR_TYPICAL_SEC })");
    expect(fn.slice(0, 700)).toContain("event: 'msr_stop_hint_shown'");
  });
});
