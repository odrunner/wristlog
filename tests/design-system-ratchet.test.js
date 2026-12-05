import { describe, it, expect } from 'vitest';
import { countAll, countHardcoded, isTokenised, isDesignStyle, readBudget, withoutEmailRanges, scriptBuilt, literalFigure, PAGES } from '../scripts/ds-count.mjs';
import * as scales from '../scripts/ds-count.mjs';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// The ratchet. Every page that links design-system.css has a budget of
// hardcoded design values per category (tests/design-system-budget.json). New
// code may not add to it: style with a token or a shared class instead. After
// removing hardcoded values, lock the gain in with
// `node scripts/ds-count.mjs --write` — it refuses to raise a number.
//
// Audit + plan: audit-results/2026-09-20-design-system-audit.md

describe('design-system ratchet', () => {
  const budget = readBudget();
  const now = countAll();

  it.each(PAGES)('%s adds no hardcoded design values', (page) => {
    const over = Object.entries(now[page])
      .filter(([cat, n]) => n > budget[page][cat])
      .map(([cat, n]) => `${cat}: ${n} > budget ${budget[page][cat]}`);
    expect(over, `${page} went over its budget — use a design-system.css token or a shared class`).toEqual([]);
  });

  it('budgets every page and category the counter reports', () => {
    for (const page of PAGES) {
      expect(Object.keys(budget[page] || {}).sort()).toEqual(Object.keys(now[page]).sort());
    }
  });
});

// Every style="" left in the app builds its value or its attributes at runtime (a watch's colour, a progress
// width, a conditional attribute). A style that could have been a class must be one: scripts/design-system/
// inline_to_classes.py converts them, and design-system.css carries the roles and single-purpose classes.
// The generated classes replace inline styles, so they have to win wherever an inline style did. Their
// selector repeats the class name; that repeat must stay above the heaviest class-based selector anyone writes.
describe('generated classes outweigh hand-written selectors', () => {
  const MARK = '/* ── Generated: roles and single-purpose classes ── */';
  const css = readFileSync(join(root, 'design-system.css'), 'utf8');
  const [before, generated] = css.split(MARK);
  const weigh = (sel) => (sel.match(/\.[\w-]+/g) || []).length + (sel.match(/\[[^\]]*\]/g) || []).length + (sel.match(/:(?!:)(?!not\b)[\w-]+/g) || []).length;
  it('repeats the class name more than the heaviest selector in the codebase', () => {
    const hand = [before, ...['index.html', 'p/index.html', 'profile/index.html', 'w/index.html', 'open.html']
      .map(f => readFileSync(join(root, f), 'utf8').match(/<style[^>]*>([\s\S]*?)<\/style>/g)?.join('\n') || '')].join('\n')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    let heaviest = 0;
    for (const [, sel] of hand.matchAll(/([^{}]+)\{/g))
      for (const one of sel.split(','))
        if (!one.trim().startsWith('@') && !one.includes('#')) heaviest = Math.max(heaviest, weigh(one));
    const repeats = Math.min(...[...generated.matchAll(/^(\.[\w-]+)+(?=\s*\{)/gm)].map(m => (m[0].match(/\./g) || []).length));
    expect(repeats, `generated classes repeat ${repeats}x but a hand-written selector weighs ${heaviest}`).toBeGreaterThan(heaviest);
  });
});

// A generated class must not quietly redefine a class the app already has: .text-danger is colour only, and a
// role of the same name once added a font size to every existing use of it.
describe('generated classes do not redefine hand-written ones', () => {
  it('any name shared with hand-written CSS carries the same declarations', () => {
    const MARK = '/* ── Generated: roles and single-purpose classes ── */';
    const css = readFileSync(join(root, 'design-system.css'), 'utf8');
    const [hand, generated] = css.split(MARK);
    const pageCss = ['index.html', 'p/index.html', 'profile/index.html', 'w/index.html', 'open.html']
      .map(f => (readFileSync(join(root, f), 'utf8').match(/<style[^>]*>([\s\S]*?)<\/style>/g) || []).join('\n')).join('\n');
    const norm = (b) => b.split(';').map(d => d.trim().replace(/\s+/g, ' ')).filter(Boolean).sort().join('; ');
    const handRules = new Map();
    for (const m of (hand + pageCss).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(^|\})\s*\.([\w-]+)\s*\{([^}]*)\}/g))
      if (!handRules.has(m[2])) handRules.set(m[2], norm(m[3]));
    const clashes = [];
    for (const m of generated.matchAll(/^\.([\w-]+)(?:\.[\w-]+)*\s*\{([^}]*)\}/gm))
      if (handRules.has(m[1]) && handRules.get(m[1]) !== norm(m[2])) clashes.push(`${m[1]}: app has "${handRules.get(m[1])}", generated has "${norm(m[2])}"`);
    expect(clashes, 'rename the role, or reuse the existing class as it is').toEqual([]);
  });
});

describe('no static inline styles', () => {
  it.each(['index.html', 'model-page.js'])('%s styles only what it computes at runtime', (f) => {
    const src = withoutEmailRanges(readFileSync(join(root, f), 'utf8'));
    const BEHAVIOUR = new Set(['display', 'visibility', 'position', 'top', 'right', 'bottom', 'left', 'inset', 'overflow', 'overflow-x', 'overflow-y', 'pointer-events', 'transform', 'clip', 'z-index']);
    const stuck = [];
    for (const m of src.matchAll(/<[a-zA-Z][^<>]*style=(\\?["'])((?:(?!\1).)*)\1[^<>]*>/g)) {
      const [tag, , body] = m;
      if (/\$\{/.test(tag) || /['"`]/.test(body)) continue;                  // built at runtime
      const design = body.split(';').map(d => d.trim()).filter(d => d.includes(':'))
        .filter(d => !BEHAVIOUR.has(d.split(':')[0].trim().toLowerCase()));
      if (design.length) stuck.push(tag.slice(0, 120));
    }
    expect(stuck, 'give these a class (scripts/design-system/inline_to_classes.py)').toEqual([]);
  });
});

describe('countHardcoded', () => {
  it('counts opacity literals; 0, 1 and tokens are not design values', () => {
    expect(countHardcoded('.a { opacity: .6; } .b { opacity: 0; } .c { opacity: 1; } .d { opacity: var(--opacity-soft); }').opacity).toBe(1);
    expect(countHardcoded("el.style.cssText = 'opacity:.4;'").opacity).toBe(1);
  });

  it('counts px/rem sizes and positions not read from a token; %, em and 0 are not figures', () => {
    const c = countHardcoded('.a { width: 32px; } .b { max-width: var(--size-120); } .c { top: calc(-1 * var(--size-1)); } .d { width: 100%; height: 1.75em; left: 0; } .e { right: calc(50vw - 235px); }');
    expect(c.size).toBe(2);
  });

  it('skips only the listed exceptions: first-paint colour, favicon data URL, Google logo colours', () => {
    expect(countHardcoded('<meta name="theme-color" content="#f5f5f8">').color).toBe(0);
    expect(countHardcoded('const svg = `<svg><rect fill="#0b0b10"/><circle fill="#c9a84c"/></svg>`;').color).toBe(0);
    expect(countHardcoded('<path fill="#4285F4"/><path fill="#34A853"/><path fill="#FBBC05"/><path fill="#EA4335"/>').color).toBe(0);
    // anything else next to them still counts
    expect(countHardcoded('<path fill="#4285F5"/><meta name="description" content="#f5f5f8"> <rect fill="#0b0b10"/>').color).toBe(3);
  });

  it('counts literals and skips tokens, neutrals and template holes', () => {
    const c = countHardcoded(`<style>
      .a { color: #fff; background: rgba(0,0,0,.5); font-size: .8rem; padding: 0; margin: 0 auto; }
      .b { color: var(--text); font-size: var(--fs-sm); border-radius: var(--radius-btn); gap: \${g}px; }
      :root { --local: #123456; }
    </style>`);
    expect(c.color).toBe(2);
    expect(c['font-size']).toBe(1);
    expect(c.padding).toBe(0);
    expect(c.margin).toBe(0);
    expect(c['border-radius']).toBe(0);
    expect(c.gap).toBe(0);
  });

  it('counts a half-swapped shorthand as still hardcoded', () => {
    expect(isTokenised('var(--space-2)')).toBe(true);
    expect(isTokenised('0 var(--space-4)')).toBe(true);
    expect(isTokenised('color var(--dur-fast), opacity var(--dur-fast)')).toBe(true);
    expect(isTokenised('.4rem var(--space-2)')).toBe(false);
    expect(isTokenised('calc(var(--header-h) + .6rem)')).toBe(false);
    expect(isTokenised('.5rem')).toBe(false);
  });

  it('ignores HTML entities, fragment links and 4-letter ids that look like hex', () => {
    const c = countHardcoded(`<a href="#feed">&#128512; &#169;</a><a href="/x#abc"><style>#af2-sheet, #abc-list { }</style>`);
    expect(c.color).toBe(0);
  });

  it('counts inline style attributes and design-property assignments in JS', () => {
    const c = countHardcoded(`<div style="x"></div><script>
      el.style.color = '#f00'; el.style.display = 'none'; el.style.color = 'var(--muted)'; el.style.fontSize = '12px';
      h = '<b style=\\"y\\">';
    </script>`);
    expect(c['inline-style-attr']).toBe(2);
    expect(c['js-style-assign']).toBe(2);
  });

  // Phase 4 step 5: behaviour and data are not design decisions. `display:none` is state JS toggles;
  // `width:${pct}%` is a value from the data. Neither would change in a redesign, so neither counts.
  it('does not count device insets, JS-quoted neutral values or runtime token reads', () => {
    expect(isTokenised('env(safe-area-inset-top, 0)')).toBe(true);
    expect(isTokenised('max(var(--space-3), env(safe-area-inset-top, 0))')).toBe(true);
    expect(isTokenised('max(.8rem, env(safe-area-inset-top, 0))')).toBe(false);   // the .8rem is still a figure
    const c = countHardcoded("<script>Object.assign(s, { margin: '0', transition: 'none' }); x = { padding: dsPx('--space-2') };</script>");
    expect(c['margin'] + c['transition'] + c['padding']).toBe(0);
  });

  it('treats a negated token as tokenised, but not a negated figure', () => {
    expect(isTokenised('calc(-1 * var(--space-7))')).toBe(true);
    expect(isTokenised('calc(-1 * var(--space-2)) var(--space-4)')).toBe(true);
    expect(isTokenised('calc(-1 * 28px)')).toBe(false);
    expect(isTokenised('calc(-2 * var(--space-2))')).toBe(false);          // a multiplier other than -1 is a figure
  });

  it('does not count behaviour-only or data-driven inline styles', () => {
    expect(isDesignStyle('display:none')).toBe(false);
    expect(isDesignStyle('display:none;position:absolute;top:0')).toBe(false);
    expect(isDesignStyle('width:${pct}%;background:${w.color}')).toBe(false);
    expect(isDesignStyle('display:none;margin-bottom:var(--space-3)')).toBe(true);   // the margin is a decision
    expect(isDesignStyle('color:var(--muted)')).toBe(true);
    expect(isDesignStyle('width:${pct}%;color:var(--muted)')).toBe(true);
    const c = countHardcoded('<div style="display:none"></div><div style="color:red"></div><i style="width:${w}%"></i>');
    expect(c['inline-style-attr']).toBe(1);
  });

  // Audit 2026-12-04 (A5): nine literals sat in script-built styles that the patterns above pass — a value
  // behind a ternary, a string that mixes var() with a literal, Object.assign(el.style, …), and properties
  // JS_STYLE never read. Each form below is one of the nine as it was written.
  const sb = (src) => countHardcoded(src)['script-built-style'];
  it('counts a literal behind a ternary in a style assignment', () => {
    expect(sb("box.style.opacity = staged ? '1' : '.45';")).toBe(1);
    expect(sb("box.style.opacity = staged ? '1' : 'var(--opacity-dim)';")).toBe(0);
    expect(sb("el.style.color = ok ? 'var(--status-good)' : bad ? 'var(--danger)' : '#f00';")).toBe(1);
    expect(sb("el.style.display = on ? 'block' : 'none'; if (el.style.opacity === '0.5') x();")).toBe(0);
  });
  it('counts a string that reads a token and also types a figure', () => {
    expect(sb("card.style.boxShadow = '0 0 0 2px var(--gold)';")).toBe(1);
    expect(sb("card.style.boxShadow = '0 0 0 var(--size-0-5) var(--gold)';")).toBe(0);
    // a colour-mix strength is a percentage: not a figure here (tint scale is a later step)
    expect(sb("el.style.boxShadow = '0 0 0 var(--size-0-5) color-mix(in srgb, var(--gold) 60%, transparent)';")).toBe(0);
  });
  it('counts transition, transform and zIndex assignments', () => {
    expect(sb("card.style.transition = 'box-shadow .3s';")).toBe(1);
    expect(sb("el.style.transform = 'scale(1.03)'; el.style.zIndex = '9999';")).toBe(2);
    expect(sb("card.style.transition = 'box-shadow var(--dur-slow)'; bar.style.transition = 'none'; nav.style.transform = '';")).toBe(0);
    // built from data: a pull distance, a duration held in a constant, a centring percentage
    expect(sb("s.style.transform = `rotate(${pull / MAX * 360}deg)`; bar.style.transition = `width ${GAME_MS}ms linear`; p.style.transform = 'translateX(-50%)';")).toBe(0);
  });
  it('counts figures in Object.assign(el.style, { … })', () => {
    expect(sb("Object.assign(ghost.style, { position: 'fixed', left: rect.left + 'px', zIndex: '9999', opacity: '0.9', transform: 'scale(1.03)', transition: 'none', borderRadius: '10px' });")).toBe(4);
    expect(sb("Object.assign(ghost.style, { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px' });")).toBe(0);
    expect(sb("Object.assign(win.document.body.style, { margin: '0', background: dsColor('--black'), minHeight: '100vh', boxShadow: 'var(--shadow-4)' });")).toBe(0);
  });
  it('counts quoted alternatives inside a ${} hole, and figures typed around it', () => {
    expect(sb("h = `<span style=\"left:${on ? '20px' : '2px'};width:var(--size-4)\"></span>`;")).toBe(1);
    expect(sb("h = `<div style=\"padding:${first ? '0' : '.6rem'} 0 .1rem;\">`;")).toBe(1);
    expect(sb("h = `<span style=\"left:${on ? 'var(--size-5)' : 'var(--size-0-5)'}\"></span><div style=\"padding:${first ? '0' : 'var(--space-2-5)'} 0 var(--space-0-5);\">`;")).toBe(0);
    // data: a progress width, a pixel offset the code measured, a watch's own colour
    expect(sb("h = `<i style=\"width:${pct}%;left:${x}px;background:${w.color};opacity:${dim ? 'var(--opacity-dim)' : '1'}\"></i>`;")).toBe(0);
  });
  it('literalFigure: tokens, neutrals, percentages and runtime token reads are not figures', () => {
    for (const v of ['', 'none', '0', 'var(--radius)', '0 var(--space-4)', '50%', "dsToken('--radius')", 'translateX(-50%)', 'px']) expect(literalFigure(v), v).toBe(false);
    for (const v of ['10px', '.45', '#b8941f', 'scale(1.03)', 'box-shadow .3s', '0 0 0 2px var(--gold)', '9999']) expect(literalFigure(v), v).toBe(true);
    expect(literalFigure('1', 'opacity')).toBe(false);
    expect(literalFigure('1', 'zIndex')).toBe(true);
    expect(scriptBuilt("el.style.zIndex = '1';")).toEqual([".style.zIndex = '1'"]);
  });
});

// Audit 2026-12-04, step 5: the kinds of value that had no scale. Each counter must see a hand-typed value
// and must pass the same value read from its token.
describe('scales added in step 5', () => {
  it('border-width: a typed border, outline or offset width counts; a --bw-* token, none and 0 do not', () => {
    const found = scales.typedLineWidths('a{border:1px solid red} b{border:var(--bw-1) solid} c{border:0} d{border-left:3px solid ${x ? 1 : 2}} ' +
      'e{outline-offset:calc(-1 * var(--bw-2))} f{border-top:thin solid} g{border:none} h{border-radius:4px} i{outline:2px solid}');
    expect(found).toEqual(['border:1px solid red', 'border-left:3px solid ${x ? 1 : 2', 'border-top:thin solid', 'outline:2px solid']);
  });
  it('tint: a strength typed in color-mix() counts; a --tint-* token and a computed one do not', () => {
    expect(scales.typedTints('a{color:color-mix(in srgb, var(--gold) 12%, transparent)} b{color:color-mix(in srgb, var(--gold) var(--tint-12), transparent)} ' +
      'c{background:linear-gradient(to right, color-mix(in srgb, var(--black) var(--tint-90), transparent) 0%, transparent 55%)} d{color:color-mix(in srgb, var(--tg-ink) ${alpha * 100}%, transparent)}'))
      .toEqual(['color-mix(in srgb, var(--gold) 12%, transparent)']);
  });
  it('animation: a typed time counts; a --dur-* token, none and 0s do not', () => {
    expect(scales.typedAnimations('a{animation:spin .6s linear infinite} b{animation:spin var(--dur-spin) linear infinite} c{animation:none} d{animation-duration:0.01ms !important} ' +
      'e{transition-duration:var(--dur-none) !important} f{animation-delay:0s} g{transition-delay:120ms}'))
      .toEqual(['animation:spin .6s linear infinite', 'animation-duration:0.01ms !important', 'transition-delay:120ms']);
  });
  it('icon-size: an <svg> may only type a size on the --icon-* list; a computed size is not read', () => {
    const sizes = new Set(['14', '16']);
    expect(scales.typedIconSizes('<svg width="14" height="14" viewBox="0 0 24 24"><svg width="15" height="15"><svg viewBox="0 0 24 24" stroke-width="2"><svg width="${size}" height="${size}"><svg width=\\"16\\" height=\\"19\\">', sizes))
      .toEqual(['<svg width="15" height="15">', '<svg width=\\"16\\" height=\\"19\\">']);
    expect(scales.ICON_SIZES.has('14') && scales.ICON_SIZES.has('48') && !scales.ICON_SIZES.has('1.8')).toBe(true);
    // 13 and 15 folded into 14 and 16 on 2026-12-05 (10 -> 11, 17 -> 18): the small sizes are 11, 14, 16, 18, 20
    expect(['10', '13', '15', '17'].some(s => scales.ICON_SIZES.has(s))).toBe(false);
  });
  it('icon-stroke: an <svg> may only type a weight on the --icon-stroke-* list; a stylesheet must use a token; shapes inside are drawing', () => {
    const strokes = new Set(['1.8', '2']);
    expect(scales.typedIconStrokes('<svg width="14" stroke-width="1.8"><path stroke-width="2.2"/></svg><svg stroke-width="1.7"> .a{stroke-width: 1.7} .b{stroke-width: var(--bw-2)}', strokes))
      .toEqual(['<svg stroke-width="1.7">', 'stroke-width: 1.7']);
    expect([...scales.ICON_STROKES].sort()).toEqual(['1.3', '1.5', '1.8', '2', '2.5']);
  });
  it('grid-track: a typed column size counts; a --size-* token and fr do not', () => {
    expect(scales.typedGridTracks('a{grid-template-columns:repeat(auto-fill, minmax(88px,1fr))} b{grid-template-columns:var(--size-8) 1fr} c{grid-auto-rows:2rem} d{grid-template-columns:1fr 1fr}'))
      .toEqual(['grid-template-columns:repeat(auto-fill, minmax(88px,1fr))', 'grid-auto-rows:2rem']);
  });
  it('screen-share: a typed vh / vw counts wherever it is; the whole screen and a token do not', () => {
    expect(scales.typedScreenShares('a{max-height:85vh;min-height:100vh;width:min(92vw, var(--size-105));height:100dvh;top:calc(50vw - 1px);max-height:var(--vh-85);height:72.5svh}'))
      .toEqual(['85vh', '92vw', '50vw', '72.5svh']);
  });
  it('filter: a typed blur or invert amount counts; a token and none do not', () => {
    expect(scales.typedFilters('a{backdrop-filter:blur(4px)} b{-webkit-backdrop-filter:blur(var(--blur-sm))} c{filter:invert(.6)} d{filter:none} e{filter:invert(var(--picker-icon-invert))}'))
      .toEqual(['backdrop-filter:blur(4px)', 'filter:invert(.6)']);
  });
  it('canvas-literal: a typed line width, alpha, dash, font or chart size counts; a token read and a reset do not', () => {
    const src = [
      "ctx.lineWidth = 1.2 * s;", "ctx.lineWidth = dsNum('--bw-1') * s;", "ctx.shadowBlur = 3 * dpr;", "ctx.shadowBlur = 0;",
      "ctx.strokeStyle = dsColor('--tg-ink', .2);", "ctx.fillStyle = dsColor('--tg-ink', dsNum('--tint-20'));", "ctx.fillStyle = dsColor('--tg-ink');",
      "ctx.setLineDash([4 * dpr, 4 * dpr]);", "ctx.setLineDash([dsNum('--size-1') * dpr]);", "ctx.setLineDash([]);",
      "ctx.font = (9 * dpr) + 'px monospace';", "ctx.font = dsNum('--fw-bold') + ' 34px sans-serif';", "ctx.font = dsPx('--fs-sm') + 'px ' + dsToken('--font-sans');",
      "const cfg = { borderWidth: 2, pointRadius: 0, borderDash: [5, 4], tension: 0.3 };", "const ok = { borderWidth: dsNum('--bw-2'), order: 2 };",
      "pointRadius: pts.map((_, i) => i < n ? 2.5 : 0),",
    ].join('\n');
    expect(scales.canvasLiterals(src)).toEqual([
      '.lineWidth = 1.2 * s', '.shadowBlur = 3 * dpr', "dsColor('--tg-ink', .2)", '.setLineDash([4 * dpr, 4 * dpr])',
      ".font = (9 * dpr) + 'px monospace'", ".font = dsNum('--fw-bold') + ' 34px sans-serif'",
      'borderWidth: 2', 'borderDash: [5, 4]', 'pointRadius: pts.map((_, i) => i < n ? 2.5 : 0)',
    ]);
  });
  it('canvas-literal: a typed floor beside a token, a typed corner, glued-on alpha and a typed SVG dot radius count too', () => {
    const src = [
      "const dotR = Math.max(1.5, dsNum('--size-0-5') * dpr);", "const ok = Math.max(dsNum('--chart-dot-min'), dsNum('--size-0-5') * dpr);", "const w = Math.max(1, n);",
      "_roundRectPath(ctx, x, y, w, h, 28);", "_roundRectPath(ctx, x, y, w, h, R);", "ctx.roundRect(0, 0, w, h, 6 * s);", "function _roundRectPath(ctx, x, y, w, h, r) {",
      "const fill = gold + '26';", "const okFill = gold + Math.round(dsNum('--tint-15') * 255).toString(16).padStart(2, '0');", "const id = n + '26' + m;",
      's += `<circle class="acc-dot" cx="${cx}" cy="${cy}" r="${latest ? 5 : 3.5}"/>`;', 's += `<circle class="acc-strip-dot" cx="${f(x)}" cy="${cy}" r="4.5"/>`;',
      's += `<circle cx="${cx}" cy="${cy}" r="${latest ? CHART_DOT_R.focus : CHART_DOT_R.day}"/>`;', '<circle cx="12" cy="12" r="9"/>',
      "ctx.font = (dsNum('--chart-fs-label') * s) + 'px ' + dsFamily('--font-sans');",
    ].join('\n');
    expect(scales.canvasLiterals(src)).toEqual([
      "Math.max(1.5, dsNum('--size-0-5') * dpr)", '_roundRectPath(ctx, x, y, w, h, 28);', 'ctx.roundRect(0, 0, w, h, 6 * s);'.slice(3), "d + '26'",
      '<circle class="acc-dot" cx="${cx}" cy="${cy}" r="${latest ? 5 : 3.5}"'.slice(-60), '<circle class="acc-strip-dot" cx="${f(x)}" cy="${cy}" r="4.5"'.slice(-60),
    ]);
  });
});
