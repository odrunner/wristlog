import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { describe, it, expect } from 'vitest';
import { EMAIL_RANGES } from '../scripts/ds-count.mjs';
import { STAMPED, dsHash, stamp, MP_STAMPED, mpHash, stampMp } from '../scripts/ds-stamp.mjs';

// The design tokens used to be copy-pasted into index.html, p/index.html and
// profile/index.html, plus a fourth inline copy under #auth-screen. r.html had
// already drifted on every one of them. design-system.css is now the only place
// these are declared; these tests are the guard that keeps it that way.
//
// Spec: docs/superpowers/specs/2026-08-08-design-system-tokens-design.md

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');
const css = readFileSync(join(root, 'design-system.css'), 'utf8');
// The stylesheet is always loaded by a URL carrying its content hash — see scripts/ds-stamp.mjs.
const DS_URL = `/design-system.css?v=${dsHash()}`;
const DS_LINK = `<link rel="stylesheet" href="${DS_URL}">`;

// Tokens design-system.css owns. Nothing else may declare these.
export const SHARED_LIGHT = {
  '--bg': '#e9edf1',
  '--surface': '#ffffff',
  '--surface2': '#f1f4f7',
  '--border': '#d3d9e1',
  '--gold': '#87661a',
  // Gold as TEXT has its own token from when the surface gold (#9a7628) failed
  // the 4.5:1 AA floor as text (audit U5). The 2a Mineral gold passes as text
  // everywhere; #8b6719 measures 4.40 on the new --bg, marginally under AA
  // (flagged 2026-10-16).
  '--gold-text': '#8b6719',
  '--gold-lt': '#c9a84c',
  '--gold-dim': 'color-mix(in srgb, var(--gold) 12%, transparent)',
  '--text': '#141a24',
  // #566070 (2a Mineral) measures 5.40+ on all three light surfaces, clear of
  // the 4.5:1 WCAG AA floor the pre-Mineral values only just met. Audit U5.
  '--muted': '#566070',
  '--danger': '#bb3535',
  '--success': '#26734f',
  // Danger/success as TEXT, same split as --gold-text: kept from when the old
  // base values failed AA. The 2a Mineral bases and the -text values all clear
  // 4.5:1 on the light surfaces (4.86+). Audit 2026-09-01 A3.
  '--danger-text': '#b03636',
  '--success-text': '#27714b',
  '--radius': '10px',
  '--overlay-bg': 'color-mix(in srgb, var(--bg) 96%, transparent)',
  '--space-1': '.25rem',
  '--space-2': '.5rem',
  '--space-3': '.75rem',
  '--space-4': '1rem',
  '--space-5': '1.25rem',
  '--space-6': '1.5rem',
  '--space-7': '1.75rem',
  '--space-8': '2rem',
  '--space-9': '2.25rem',
  '--space-10': '2.5rem', '--space-12': '3rem', '--space-16': '4rem',
  '--space-0-5': '.125rem',
  '--space-1-5': '.375rem',
  '--space-2-5': '.625rem',
  '--space-3-5': '.875rem',
  '--space-px': '1px',
  '--radius-xs': '4px',
  '--radius-hair': '2px',
  '--radius-sm': '6px',
  '--radius-lg': '16px',
  '--radius-round': '50%',
  // Added 2026-12-04 (audit-results/2026-12-04-design-standardisation-audit.md, step 5): scales for the kinds of
  // value that had none, each at a value the app already typed by hand.
  '--bw-hair': '.5px', '--bw-1': '1px', '--bw-1-5': '1.5px', '--bw-2': '2px', '--bw-2-5': '2.5px', '--bw-3': '3px',
  '--size-22': '88px', '--size-27-5': '110px', '--size-37-5': '150px', '--size-68': '272px',
  '--vh-50': '50vh', '--vh-60': '60vh', '--vh-70': '70vh', '--vh-85': '85vh', '--vh-88': '88vh', '--vh-65': '65vh', '--vh-80': '80vh',
  '--vw-50': '50vw',
  '--tint-6': '6%', '--tint-8': '8%', '--tint-10': '10%', '--tint-12': '12%', '--tint-15': '15%', '--tint-20': '20%', '--tint-25': '25%', '--tint-30': '30%', '--tint-35': '35%', '--tint-40': '40%', '--tint-45': '45%', '--tint-50': '50%', '--tint-55': '55%', '--tint-60': '60%', '--tint-65': '65%', '--tint-70': '70%', '--tint-75': '75%', '--tint-80': '80%', '--tint-85': '85%', '--tint-90': '90%', '--tint-95': '95%',
  '--icon-11': '11px', '--icon-14': '14px', '--icon-16': '16px', '--icon-18': '18px', '--icon-20': '20px',
  '--icon-28': '28px', '--icon-30': '30px', '--icon-32': '32px', '--icon-36': '36px', '--icon-40': '40px', '--icon-48': '48px',
  '--icon-stroke-thin': '1.3', '--icon-stroke-light': '1.5', '--icon-stroke': '1.8', '--icon-stroke-medium': '2', '--icon-stroke-bold': '2.5',
  '--dur-spin': '.7s', '--dur-shimmer': '1.5s', '--dur-pulse': '2.4s', '--dur-none': '.01ms',
  '--blur-sm': '4px', '--blur-md': '6px', '--blur-lg': '12px', '--picker-icon-invert': '.6',
  // Added 2026-12-05: chart and canvas marks, and the share card's type, each at the value the drawing code typed.
  // px on purpose (fixed canvas geometry, fixed-size share bitmap); tests/chart-tokens.test.js holds the rest.
  '--chart-trace': '1.2px', '--chart-glow': '3px', '--chart-fs-label': '9px', '--chart-font-axis': 'monospace',
  '--chart-dot-min': '1.5px', '--chart-point': '2.5px', '--chart-dot': '3.5px', '--chart-dot-row': '4.5px', '--chart-dot-focus': '5px',
  '--chart-dash': '5px', '--chart-hole': '62%',
  '--card-fs-name': '44px', '--card-fs-rate': '72px', '--card-fs-sub': '34px', '--card-fs-amp': '40px', '--card-radius': '28px',
  // The year picture (the yearly recap's share picture): a fixed 1080 x 1920 bitmap, px for the same reason.
  '--card-yr-fs-label': '30px', '--card-yr-fs-sub': '38px', '--card-yr-fs-name': '54px', '--card-yr-fs-num': '88px',
  '--card-yr-fs-type': '100px', '--card-yr-fs-initials': '170px', '--card-yr-hero': '480px',
  // The year link preview (the public year page's og:image, drawn in the app): a fixed 1200 x 630 bitmap.
  '--card-yp-fs-label': '22px', '--card-yp-fs-name': '34px', '--card-yp-fs-type': '52px', '--card-yp-fs-num': '52px',
  '--card-yp-fs-sub': '24px', '--card-yp-fs-stat': '15px', '--card-yp-fs-foot': '20px', '--card-yp-fs-initials': '64px',
  '--card-yp-hero': '260px',
  '--lh-none': '1',
  '--ls-tight': '.04em',
  '--ls-snug': '.02em',
  '--ls-wide': '.16em',
  '--ls-display': '-.02em',
  '--fs-input': '1rem',
  '--fs-3xs': '.56rem',
  '--radius-btn': '8px',
  '--radius-pill': '999px',
  '--fs-body': '.9375rem',
  '--fs-2xs': '.62rem',
  '--fs-xs': '.68rem',
  '--fs-sm': '.75rem',
  '--fs-base': '.82rem',
  '--fs-md': '.88rem',
  '--fs-xl': '1.1rem',
  '--fs-2xl': '1.3rem',
  '--fs-3xl': '1.6rem',
  '--fs-4xl': '2.5rem',
  '--fs-display': '2rem',
  '--fs-icon': '1.75rem',
  '--fs-aside': '.85em',
  '--fs-aside-sm': '.75em',
  '--fw-normal': '400',
  '--fw-medium': '500',
  '--fw-semibold': '600',
  '--fw-bold': '700',
  '--lh-tight': '1.2',
  '--lh-snug': '1.4',
  '--lh-compact': '1.3',
  '--size-px': '1px', '--size-0-5': '2px', '--size-1': '4px', '--size-1-5': '6px', '--size-2': '8px', '--size-2-5': '10px', '--size-3': '12px', '--size-3-5': '14px', '--size-4': '16px', '--size-5': '20px', '--size-6': '24px', '--size-7': '28px', '--size-8': '32px', '--size-8-5': '34px', '--size-9': '36px', '--size-10': '40px', '--size-11': '44px', '--size-12': '48px', '--size-14': '56px', '--size-16': '64px', '--size-18': '72px', '--size-20': '80px', '--size-24': '96px', '--size-30': '120px', '--size-35': '140px', '--size-40': '160px', '--size-45': '180px', '--size-50': '200px', '--size-55': '220px', '--size-65': '260px', '--size-70': '280px', '--size-75': '300px', '--size-80': '320px', '--size-85': '340px', '--size-90': '360px', '--size-95': '380px', '--size-100': '400px', '--size-105': '420px', '--size-115': '460px', '--size-120': '480px', '--size-130': '520px', '--size-170': '680px', '--size-215': '860px', '--size-290': '1160px', '--size-max': '9999px',
  '--bp-xs': '375px', '--bp-sm': '420px', '--bp-md': '640px', '--bp-lg': '760px', '--bp-xl': '1060px',
  '--opacity-ghost': '.1',
  '--opacity-faint': '.3',
  '--opacity-dim': '.5',
  '--opacity-soft': '.7',
  '--opacity-hover': '.85',
  '--opacity-lifted': '.9',
  '--google-ink': '#3c4043',
  '--google-line': '#dadce0',
  '--lh-body': '1.55',
  '--lh-prose': '1.7',
  '--ls-eyebrow': '.08em',
  // Added 2026-09-20 (audit-results/2026-09-20-design-system-audit.md, phase 1):
  // the categories that had no token at all, each at the value the app was
  // already typing by hand, so declaring them changed nothing on screen.
  '--fw-heavy': '800',
  '--font-sans': "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
  '--font-mono': "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace",
  '--dur-fast': '.15s',
  '--dur-base': '.2s',
  '--dur-slow': '.3s',
  '--dur-xslow': '.5s',
  '--ease-standard': 'cubic-bezier(.4, 0, .2, 1)',
  '--shadow-1': '0 1px 4px rgba(0,0,0,.18)',
  '--shadow-2': '0 2px 12px rgba(0,0,0,.18)',
  '--shadow-3': '0 4px 16px rgba(0,0,0,.25)',
  '--shadow-4': '0 8px 32px rgba(0,0,0,.4)',
  '--glow-success': '0 0 6px var(--success)',
  '--shadow-ring-tag': '0 0 0 3px color-mix(in srgb, var(--tag-type) 20%, transparent)',
  '--shadow-ring-win': '0 0 0 3px color-mix(in srgb, var(--tg-ink) 25%, transparent)',
  '--shadow-btn-hover': '0 1px 6px color-mix(in srgb, var(--black) 20%, transparent)',
  '--scrim': 'rgba(0,0,0,.55)',
  '--z-fab': '90',
  '--z-raised': '1', '--z-raised-2': '2', '--z-raised-3': '3', '--z-dropdown': '10', '--z-card-menu': '20',
  '--z-header': '100',
  '--z-modal': '200',
  '--z-modal-top': '210',
  '--z-nav': '300',
  '--z-modal-high': '300',
  '--z-toast': '400',
  '--z-toast-top': '410',
  '--z-auth': '500',
  '--z-menu': '999',
  '--z-skip': '4000',
  '--z-popover-backdrop': '9998',
  '--z-popover': '9999',
  '--z-top': '10000',
  '--white': '#fff',
  '--black': '#000',
  '--tag-type': 'var(--watch-indigo)',
  '--tag-strap': 'var(--watch-slate)',
  '--tag-weather': 'var(--watch-sky)',
  '--vis-friends-lt': '#cbb2ff',
  '--vis-private-lt': '#ff9f9f',
  '--paper': '#f5f5f8', '--sand': '#F0E2B4',
  '--demo-gold': 'var(--watch-gold)',
  '--demo-gold-deep': '#a6842e',
  '--demo-ink': '#16161e',
  '--status-good': '#22c55e',
  '--status-warn': '#eab308',
  '--status-expiring': '#ef7942', '--verified': '#4ea4f6',
  '--danger-fill': '#b91c1c',
  '--streak-frozen-bg': '#cfe8f5', '--streak-frozen-ink': '#0c4a6e', '--chip-warn-bg': '#fde68a', '--chip-warn-ink': '#7c2d12',
  // The clock dial: a cream face, fixed in both themes like the timegrapher readout.
  '--dial-face': '#f6f0e1', '--dial-ink': '#2a2416', '--dial-box': '#fffdf7', '--dial-line': '#d9cfb6', '--dial-acc': '#87661a',
  '--dial-moon': '#f3dfa0', '--dial-sky-1': '#22346b', '--dial-sky-2': '#4c79b8', '--fs-clock': '3.75rem',
  '--tg-ink': '#4ade80',
  '--tg-bg': '#0a1a12',
  '--tg-card-ink': '#e8efd9',
  '--tg-error-bg': 'rgba(127,29,29,.3)',
  // Moved out of index.html 2026-09-20 — values unchanged.
  '--vis-friends': '#a78bfa',
  '--badge-text': 'var(--badge-ink)',
  '--gold-deep': 'var(--gold-deep-fixed)',
  '--gold-deep-fixed': '#6E5514',   // the value itself: the promo band keeps it in dark
  '--on-gold': 'var(--white)',   // text on a gold fill: white on the light gold, black on the dark one
  '--badge-bg': '#FAEEDA',
  '--badge-border': '#BA7517',
  '--badge-ink': '#3D2A14',
  '--badge-onboarding': '#7A8B5C',
  '--badge-onboarding-ink': 'color-mix(in srgb, var(--badge-onboarding) 58%, var(--black))',
  '--badge-connoisseur': '#6B3D52',
  '--badge-connoisseur-ink': 'color-mix(in srgb, var(--badge-connoisseur) 58%, var(--black))',
  '--badge-timegrapher': '#4A6B7D',
  '--badge-timegrapher-ink': 'color-mix(in srgb, var(--badge-timegrapher) 58%, var(--black))',
  '--badge-habit': '#B5663F',
  '--badge-habit-ink': 'color-mix(in srgb, var(--badge-habit) 58%, var(--black))',
  '--badge-hidden': '#7A7A6A',
  '--badge-hidden-ink': 'color-mix(in srgb, var(--badge-hidden) 58%, var(--black))',
  '--badge-chip-bg': 'color-mix(in srgb, var(--badge-hidden) 20%, var(--white))',
  '--badge-locked': '#C9C2A8', '--badge-locked-ink': '#A8A28C',
  '--watch-gold': '#c9a84c',
  '--watch-green': 'var(--success)',
  '--watch-indigo': '#818cf8',
  '--watch-orange': 'var(--status-expiring)',
  '--watch-sky': '#38bdf8',
  '--watch-fuchsia': '#e879f9',
  '--watch-slate': '#94a3b8',
  '--watch-default': 'var(--watch-gold)',
  '--uc-unspecified': '#7a7a95',
  '--chart-grid': 'rgba(128,128,128,.15)', '--chart-series-2': 'var(--watch-indigo)',
  // An alias of --gold: a var() inside a custom property resolves where it is DECLARED,
  // so it is repeated in the dark block rather than inherited from :root.
  '--ring': '0 0 0 1px var(--gold)',
};

export const SHARED_DARK = {
  '--bg': '#0b0b10',
  '--surface': '#141419',
  '--surface2': '#1c1c25',
  '--border': '#272734',
  '--gold': '#c9a84c',
  // Dark gold measures 7.40–8.65 on every dark surface, so text and surface share
  // one value. Declared, not inherited — an alias written only in :root resolves
  // against the light value (see the aliases note below).
  '--gold-text': 'var(--gold)',
  // Dark danger/success already pass as text (4.51+ / 6.23+), so text and
  // surface share one value each. Audit 2026-09-01 A3. Declared in dark since
  // the light values went darker (2a Mineral, 2026-10-16).
  '--danger': '#e05555',
  '--success': '#4caf7d',
  '--danger-text': 'var(--danger)',
  '--success-text': 'var(--success)',
  '--gold-lt': '#dbbe72',
  '--gold-dim': 'color-mix(in srgb, var(--gold) 12%, transparent)',
  '--text': '#e6e6f0',
  // Raised from #7a7a95 on 2026-08-14 (audit U5). The old value measured 4.41:1
  // on --surface and 4.06:1 on --surface2, under the 4.5:1 WCAG AA floor for body
  // text; 25 muted labels in the feed failed it. #82829d clears 4.5 on --bg,
  // --surface and --surface2. Light --muted already passed and is unchanged.
  '--muted': '#82829d',
  '--overlay-bg': 'color-mix(in srgb, var(--bg) 94%, transparent)',
  // Badge warm theme, dark variants. --badge-ink is deliberately absent: the
  // medallion disc is cream in both themes, so its glyph ink stays dark.
  '--badge-text': '#e7d9bd',
  '--gold-deep': 'var(--gold-lt)',
  '--on-gold': 'var(--black)',
  '--badge-bg': '#221a0e',
  '--badge-border': 'color-mix(in srgb, var(--gold-lt) 35%, transparent)',
  // An alias of --gold: a var() inside a custom property resolves where it is DECLARED,
  // so it is repeated in the dark block rather than inherited from :root.
  '--ring': '0 0 0 1px var(--gold)',
};

// Declared in design-system.css outside the two theme blocks: the --header-h
// seed (plain :root, see the note in the file) and the promo component tokens
// (scoped to the promo variants).
export const SHARED_OTHER = [
  '--header-h',
  '--nav-h',
  '--promo-line',
  '--promo-cta-fg',
  '--promo-radius', '--promo-radius-shot', '--promo-fs-streak', '--promo-fs-mark', '--promo-ls-mark', '--promo-lh-eyebrow', '--promo-lh-eyebrow-sm', '--promo-edge',
];
const owned = t => t in SHARED_LIGHT || SHARED_OTHER.includes(t);

// Returns the text between a selector's braces. Takes the first '}' after the
// selector's '{', so this assumes the block isn't nested inside an @media or
// @supports wrapper — if it ever is, this silently returns a truncated block
// instead of the real one.
function blockFor(src, selector) {
  const at = src.indexOf(selector);
  if (at === -1) return null;
  const open = src.indexOf('{', at);
  const close = src.indexOf('}', open);
  return src.slice(open + 1, close);
}

// CSS custom properties declared in a stylesheet, or in an HTML file's <style>
// blocks. HTML is narrowed to <style> content first: a CSP meta tag contains
// "https://*.supabase.co", whose "/*" would otherwise open a bogus comment that
// swallows the real declarations. Block comments are then stripped, so a
// declaration preceded by a /* comment */ still counts and a commented-out one
// does not.
export function declaredIn(src) {
  const styles = [...src.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(m => m[1]);
  const css = styles.length ? styles.join('\n') : src;
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = new Set();
  for (const m of withoutComments.matchAll(/(?:^|[;{])\s*(--[A-Za-z0-9_-]+)\s*:/g)) out.add(m[1]);
  return out;
}

// Custom properties referenced via var(), including the var(--x, fallback) form.
export function referencedIn(src) {
  const out = new Set();
  for (const m of src.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) out.add(m[1]);
  return out;
}

// href of every <link rel="stylesheet"> tag, regardless of attribute order.
// A page that links a second stylesheet — e.g. one that redeclares a token
// like --gold under a different file — would pass every other test in this
// suite; this is the one check that would catch it.
export function stylesheetHrefs(src) {
  const out = [];
  for (const m of src.matchAll(/<link\b[^>]*>/g)) {
    const tag = m[0];
    if (!/rel=["']stylesheet["']/.test(tag)) continue;
    const href = tag.match(/href=["']([^"']+)["']/);
    if (href) out.push(href[1]);
  }
  return out;
}

describe('design-system.css', () => {
  // scripts/design-system/name_styles.py appends helper classes; twice it appended one that was already there.
  it('declares each helper class once', () => {
    const block = css.split('/* ══ Text styles and layout helpers')[1] || '';
    const sels = [...block.matchAll(/^([^{}\n/]+)\{/gm)].map(m => m[1].trim());
    expect(sels.filter((x, i) => sels.indexOf(x) !== i)).toEqual([]);
  });

  it('declares every shared light token with the expected value', () => {
    const block = blockFor(css, ':root, [data-theme="light"]');
    expect(block).not.toBeNull();
    for (const [name, value] of Object.entries(SHARED_LIGHT)) {
      expect(block, `missing ${name}`).toContain(`${name}: ${value};`);
    }
  });

  it('declares every dark override with the expected value', () => {
    const block = blockFor(css, '[data-theme="dark"]');
    expect(block).not.toBeNull();
    for (const [name, value] of Object.entries(SHARED_DARK)) {
      expect(block, `missing ${name}`).toContain(`${name}: ${value};`);
    }
  });

  it('declares in dark exactly the overrides plus the re-resolved aliases', () => {
    const dark = declaredIn(blockFor(css, '[data-theme="dark"]'));
    expect([...dark].sort()).toEqual(Object.keys(SHARED_DARK).sort());
  });

  it('declares nothing outside SHARED_LIGHT and SHARED_OTHER', () => {
    const stray = [...declaredIn(css)].filter(t => !owned(t));
    expect(stray).toEqual([]);
    for (const t of SHARED_OTHER) expect(declaredIn(css).has(t), `missing ${t}`).toBe(true);
  });

  it('keeps the --header-h seed out of the [data-theme="light"] block', () => {
    expect(blockFor(css, ':root, [data-theme="light"]')).not.toContain('--header-h');
  });

  it('pairs :root with [data-theme="light"] so the forced-light landing screen works', () => {
    expect(css).toContain(':root, [data-theme="light"]');
  });
});

const indexHtml = readFileSync(join(root, 'index.html'), 'utf8');

// --bg2, --bg-secondary and --tertiary were referenced for months with only a
// fixed-colour fallback (a near-white skeleton bar in dark mode). Replaced with
// real tokens 2026-09-20; nothing is exempt any more.

// Media queries cannot read var(), so the breakpoint tokens are enforced here: every width any page uses in an
// @media must be a named breakpoint (or md + 1, the first tablet pixel, for min-width).
describe('breakpoints', () => {
  const bp = ['--bp-xs', '--bp-sm', '--bp-md', '--bp-lg', '--bp-xl'].map(n => parseInt(blockFor(css, ':root, [data-theme="light"]').match(new RegExp(n + ':\\s*(\\d+)px'))[1]));
  const allowed = new Set([...bp, bp[2] + 1]);
  it.each(['index.html', 'p/index.html', 'profile/index.html', 'w/index.html', 'privacy.html', 'terms.html', 'open.html', 'design-system.css', 'model-page.js'])('%s uses only named breakpoints', f => {
    const widths = [...readFileSync(join(root, f), 'utf8').matchAll(/@media[^{]*?(?:min|max)-width:\s*(\d+)px/g)].map(m => +m[1]);
    expect(widths.filter(w => !allowed.has(w))).toEqual([]);
  });
});

describe('index.html', () => {
  // Browsers draw a <button> in their own control font and grey unless told otherwise. Until 2026-11-14
  // nothing told them: 22 groups of buttons rendered in Arial, and three `.btn` buttons with no variant
  // (.btn sets no background) showed the browser's grey in both themes.
  it('gives every button the app font, and a size from the scale, from one base rule', () => {
    // font-size too (2026-12-04): unsized buttons computed the browser's 13.33px control size.
    expect(css).toMatch(/^button \{ font-family: inherit; font-size: var\(--fs-base\); \}$/m);
    expect(css).toMatch(/^kbd \{ font-family: var\(--font-mono\); \}$/m);
  });
  it('gives every .btn button a look: a variant class or a background utility', () => {
    const bare = [];
    for (const m of indexHtml.matchAll(/<button[^>]*?class=(["'`])(.*?)\1/g)) {
      const cls = m[2].split(/\s+/);
      if (!cls.includes('btn') || m[2].includes('${')) continue;
      // btn-ghost-gold only recolours a ghost button's border and text; alone it left "In simulation" with no
      // border and the browser's grey fill (fixed 2026-12-04).
      if (!cls.some((c) => (/^btn-(primary|ghost|danger|ai|plain|icon)/.test(c) && c !== 'btn-ghost-gold') || c.startsWith('u-bg-'))) bare.push(m[2]);
    }
    expect(bare).toEqual([]);
  });
  // A watch with no photo shows an initials square. Its colour is the design-system placeholder, never the
  // watch's saved colour: nobody picks that colour (no picker is on any screen), so painting it made the
  // placeholder something a token could not change. The saved value is data only (weather recommendation).
  it('paints the no-photo watch square from the design system, not the saved colour', () => {
    const reads = indexHtml.split('\n').filter(l => /\bw\??\.color\s*\|\|\s*(DEFAULT_WATCH_COLOR|'var)/.test(l) && !/data-(watch|wish)-color=/.test(l));
    expect(reads).toEqual([]);
  });
  it('links design-system.css before its inline style block', () => {
    const link = indexHtml.indexOf(DS_LINK);
    const style = indexHtml.indexOf('<style>');
    expect(link).toBeGreaterThan(-1);
    expect(link).toBeLessThan(style);
  });

  it('re-declares none of the tokens design-system.css owns', () => {
    const dupes = [...declaredIn(indexHtml)].filter(owned);
    expect(dupes).toEqual([]);
  });

  // Inline styles keep turning into classes (scripts/design-system/name_styles.py). Code that FINDS an
  // element through `[style*="…"]` silently stops matching when that happens — on 2026-09-21 demo mode
  // stopped hiding the manual accuracy form this way. Use an id or a class.
  it('never selects an element by its inline style', () => {
    const hits = [...indexHtml.matchAll(/\[style[*^~$|]?=/g)].map(m => indexHtml.slice(0, m.index).split('\n').length);
    expect(hits, `[style…] selector at line(s) ${hits.join(', ')}`).toEqual([]);
  });

  it('links only design-system.css as a stylesheet', () => {
    const hrefs = [...new Set(stylesheetHrefs(indexHtml))];
    expect(hrefs, `unexpected stylesheet link(s): ${hrefs.join(', ') || '(none)'}`).toEqual([DS_URL]);
  });

  // --page-gutter is layout state, not a design value: `main` sets it per
  // breakpoint so full-bleed children can cancel the gutter. Everything else
  // moved to design-system.css on 2026-09-20.
  it('declares no custom property of its own except --page-gutter', () => {
    expect([...declaredIn(indexHtml)]).toEqual(['--page-gutter']);
  });

  it('references no token that nothing declares', () => {
    const declared = declaredIn(indexHtml);
    const orphans = [...referencedIn(indexHtml)]
      .filter(t => !owned(t) && !declared.has(t));
    expect(orphans).toEqual([]);
  });
});

// The admin Broadcast / Campaign builders produce HTML that is SENT AS EMAIL.
// Mail clients do not support CSS custom properties and the message never loads
// design-system.css, so a token there renders as nothing. These ranges stay on
// literal values on purpose; the token swap of 2026-09-20 skipped them.
describe('email HTML builders in index.html', () => {
  const RANGES = EMAIL_RANGES;
  it.each(RANGES)('%s … uses no design token', (from, to) => {
    const a = indexHtml.indexOf('\n' + from);
    const b = indexHtml.indexOf('\n' + to, a);
    expect(a, `marker not found: ${from}`).toBeGreaterThan(-1);
    expect(b, `marker not found: ${to}`).toBeGreaterThan(a);
    expect(indexHtml.slice(a, b)).not.toContain('var(--');
  });
});

describe.each([
  ['p/index.html'],
  ['profile/index.html'],
  ['privacy.html'],
  ['terms.html'],
])('%s', (relPath) => {
  const src = readFileSync(join(root, relPath), 'utf8');

  // privacy and terms have no styles of their own since the public-page shell moved into design-system.css
  const hasStyle = src.includes('<style>');
  it('links design-system.css, before any inline style block', () => {
    const link = src.indexOf(DS_LINK);
    expect(link).toBeGreaterThan(-1);
    if (hasStyle) expect(link).toBeLessThan(src.indexOf('<style>'));
  });

  it('declares no custom properties of its own', () => {
    expect([...declaredIn(src)]).toEqual([]);
  });

  it('links only design-system.css as a stylesheet', () => {
    const hrefs = [...new Set(stylesheetHrefs(src))];
    expect(hrefs, `unexpected stylesheet link(s): ${hrefs.join(', ') || '(none)'}`).toEqual([DS_URL]);
  });

  it('references only tokens that design-system.css owns', () => {
    const unowned = [...referencedIn(src)].filter(t => !owned(t));
    expect(unowned).toEqual([]);
  });

  it('would notice a re-added token declaration', () => {
    const withToken = hasStyle ? src.replace('<style>', '<style>\n    :root { --bg: #fff; }') : src.replace('</head>', '<style>\n    :root { --bg: #fff; }\n</style>\n</head>');
    expect([...declaredIn(withToken)]).toEqual(['--bg']);
  });
});

describe('sw.js', () => {
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');

  // Assets are served stale-while-revalidate, so without a precache entry a
  // token change would land one page-load late, and an offline launch would
  // render untokenized.
  it('precaches design-system.css', () => {
    const match = sw.match(/const PRECACHE = \[(.*?)\];/s);
    expect(match, "couldn't find 'const PRECACHE = [...]' in sw.js").not.toBeNull();
    expect(match[1]).toContain(`'${DS_URL}'`);
  });

  // sw.js serves pages network-first and assets cache-first. Under one fixed URL a returning visitor's
  // first load after a deploy got the NEW page with the PREVIOUS stylesheet (2026-09-20). The hash in
  // the URL is what keeps them a pair, so a stale stamp is a release blocker.
  it.each(STAMPED)('%s loads the stylesheet by its current content hash (else: node scripts/ds-stamp.mjs)', (file) => {
    const src = readFileSync(join(root, file), 'utf8');
    expect(src).toContain(DS_URL);
    expect(stamp(src, dsHash())).toBe(src);
  });

  // Same trap for the shared model-page renderer (2026-09-26): new page + cached old model-page.js drew
  // the old tabbed layout from the new model_stats shape ("±undefined s/d") until a hard refresh.
  it.each(MP_STAMPED)('%s loads model-page.js by its current content hash (else: node scripts/ds-stamp.mjs)', (file) => {
    const src = readFileSync(join(root, file), 'utf8');
    expect(src).toContain(`/model-page.js?v=${mpHash()}`);
    expect(stampMp(src, mpHash())).toBe(src);
  });

  // The branch started at v1042. A bump is what makes activate() purge the old
  // cache, so clients fetch the new design-system.css instead of a stale copy.
  it('has had its cache version bumped past the branch base', () => {
    const match = sw.match(/const CACHE = 'wristlog-v(\d+)';/);
    expect(match, "couldn't find \"const CACHE = 'wristlog-vNN'\" in sw.js").not.toBeNull();
    expect(Number(match[1])).toBeGreaterThan(1043);
  });
});

// open.html is the redirect stub email CTAs point at (/open). It has no <style> block, only inline styles.
describe('open.html', () => {
  const src = readFileSync(join(root, 'open.html'), 'utf8');

  // An inline script waits for every stylesheet linked BEFORE it. Linked first, a slow design-system.css
  // would hold the redirect back; linked after, the redirect runs straight away (measured 2026-09-22).
  it('links design-system.css after the redirect script, never before it', () => {
    const link = src.indexOf(DS_LINK), redirect = src.indexOf('window.location.replace(');
    expect(link).toBeGreaterThan(-1);
    expect(redirect).toBeGreaterThan(-1);
    expect(link).toBeGreaterThan(redirect);
  });

  it('still forwards the query string (campaign parameters reach the app only through here)', () => {
    expect(src).toContain("window.location.replace('https://wrotate.com/' + (window.location.search || ''))");
  });

  it('uses the dark palette, links only design-system.css, and references only owned tokens', () => {
    expect(src).toContain('<html lang="en" data-theme="dark">');
    expect([...new Set(stylesheetHrefs(src))]).toEqual([DS_URL]);
    expect([...declaredIn(src)]).toEqual([]);
    expect([...referencedIn(src)].filter(t => !owned(t))).toEqual([]);
  });
});

// model-page.js draws the model page in the app (#page-model) and at w/. It injects its own <style>, so it
// is the one renderer whose design lives in JavaScript — held to the same rules as the pages.
describe('model-page.js', () => {
  const src = readFileSync(join(root, 'model-page.js'), 'utf8');

  it('references only tokens that design-system.css owns', () => {
    expect([...referencedIn(src)].filter(t => !owned(t))).toEqual([]);
  });

  it('declares no custom properties of its own', () => {
    expect([...declaredIn(src)]).toEqual([]);
  });
});
