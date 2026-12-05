// Counts hardcoded design values — ones that do not go through a design-system
// token — in the pages that link design-system.css. Used by
// tests/design-system-ratchet.test.js (the guard) and as a CLI:
//
//   node scripts/ds-count.mjs            print current counts vs. the budget
//   node scripts/ds-count.mjs --write    lower the budget to the current counts
//
// The budget (tests/design-system-budget.json) only ever goes down. It is the
// to-do list of audit-results/2026-09-20-design-system-audit.md in number form.
import { readFileSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const BUDGET_PATH = join(root, 'tests', 'design-system-budget.json');
// design-system.css is counted too: its token DECLARATIONS are stripped (see withoutDeclarations), so what is
// left is the component rules — a literal value there is as much a hardcoded value as one in a page.
export const PAGES = ['index.html', 'p/index.html', 'profile/index.html', 'privacy.html', 'terms.html', 'open.html', 'w/index.html', 'model-page.js', 'design-system.css'];

// HTML built in index.html that is SENT AS EMAIL (admin Broadcast / Campaign).
// Mail clients have no CSS custom properties and never load design-system.css,
// so these ranges keep literal values on purpose: they are outside the design
// system, are not counted here, and tests/design-system-tokens.test.js asserts
// no var(-- ever lands in them. [start-of-line marker, end-of-line marker).
export const EMAIL_RANGES = [
  ['const FUNFACT_CARD_HTML', 'function renderDevFlags'],
  ['function imgSnippet', 'function updateBroadcastPreview'],
  ['function buildFinalBroadcastHtml', 'const BROADCAST_DRAFTS_KEY'],
  ['function buildCampaignEmailHtml', 'async function createCampaign'],
];

// Literal values that are right on purpose. Each is removed before counting, with its reason, so the counter
// reads 0 when the design system owns everything it can. Add to this list only with a reason that holds
// forever (a brand's own artwork, something that must work before any CSS has loaded).
export const EXEMPT = [
  [/<meta name="theme-color" content="#[0-9a-fA-F]{3,8}">/g, 'first-paint colour: shown before design-system.css loads; applyTheme then sets it from --bg'],
  [/const svg = `<svg[\s\S]*?<\/svg>`;/g, 'favicon: drawn as a data-URL image, which cannot read CSS variables'],
  [/fill="#(?:4285F4|34A853|FBBC05|EA4335)"/g, "Google's \"G\" logo: brand artwork, must not be recoloured"],
  [/\.wl-select-box:checked::after \{[^}]*\}/g, 'the tick in a selected checkbox: a hand-drawn glyph (a rotated L), its coordinates are drawing, not sizes'],
  [/@media[^{]*/g, 'breakpoints: enforced as a named list by tests/design-system-tokens.test.js (media queries cannot read var())'],
];
export function withoutExempt(src) {
  for (const [rx] of EXEMPT) src = src.replace(rx, '');
  return src;
}

export function withoutEmailRanges(src) {
  for (const [from, to] of EMAIL_RANGES) {
    const a = src.indexOf('\n' + from);
    if (a === -1) continue;
    const b = src.indexOf('\n' + to, a);
    if (b > a) src = src.slice(0, a) + src.slice(b);
  }
  return src;
}

// Values that are not a design decision, so are not counted.
const NEUTRAL = new Set(['inherit', 'initial', 'unset', 'none', 'auto', 'normal', '0', '0 auto', 'currentcolor', 'transparent']);

const PROPS = {
  'font-size': /font-size\s*:\s*([^;"'}<]+)/g,
  'font-weight': /font-weight\s*:\s*([^;"'}<]+)/g,
  'font-family': /font-family\s*:\s*([^;"}<]+)/g,
  'line-height': /line-height\s*:\s*([^;"'}<]+)/g,
  'letter-spacing': /letter-spacing\s*:\s*([^;"'}<]+)/g,
  'border-radius': /border-radius\s*:\s*([^;"'}<]+)/g,
  'padding': /(?<![-\w])padding(?:-(?:top|right|bottom|left))?\s*:\s*([^;"'}<]+)/g,
  'margin': /(?<![-\w])margin(?:-(?:top|right|bottom|left))?\s*:\s*([^;"'}<]+)/g,
  'gap': /(?<![-\w])gap\s*:\s*([^;"'}<]+)/g,
  'box-shadow': /box-shadow\s*:\s*([^;"'}<]+)/g,
  'transition': /(?<![-\w])transition\s*:\s*([^;"'}<]+)/g,
  'z-index': /z-index\s*:\s*([^;"'}<]+)/g,
  'opacity': /(?<![-\w])opacity\s*:\s*([^;"'}<`]+)/g,
};

// 3/6/8-digit hex not preceded by '&' (HTML entity) or a word char (URL
// fragment, id). 4-digit is skipped: in this codebase it is "#feed", not #rgba.
// …and not followed by '-' or a word char: #af2-sheet is an element id, not a colour.
const HEX = /(?<![&\w])#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![\w-])/g;
const RGB = /rgba?\([^)]*\)/g;

// el.style.<design prop> = <literal>. Behavioural props (display, transform,
// width…) are state, not design, and are left out.
const JS_STYLE = /\.style\.(?:color|background|backgroundColor|border\w*|fontSize|fontWeight|lineHeight|letterSpacing|padding\w*|margin\w*|gap|boxShadow|opacity)\s*=\s*(['"`])((?:(?!\1).)*)\1/g;

// ── Styles built in script that the patterns above pass (audit 2026-12-04, A5) ──
// The property patterns stop at a quote and skip any value with a `${…}` hole, and JS_STYLE reads only a bare
// string of a few properties. Nine literals lived in those gaps. scriptBuilt() reads the same places for a
// FIGURE — a length, a time, a bare number or a hex colour that no token supplied:
//   1. el.style.<prop> = <anything>          every quoted alternative (a ternary), strings that mix var() with
//                                            a literal, and transition / transform / zIndex, which JS_STYLE omits
//   2. Object.assign(el.style, { … })        the same properties as keys
//   3. `prop:${cond ? '20px' : '2px'} 0 .1rem`   a declaration with a hole: quoted alternatives inside the hole,
//                                            and px / rem / s figures typed around it
// Percentages are not figures here (50%, a colour-mix strength: a later scale), nor is anything inside var().
// Border and outline WIDTHS in a declaration (`border-left:3px solid ${…}`) are left out of form 3: the
// border-width category below counts them, in stylesheets and in script alike.
const SCRIPT_KEYS = 'color|background\\w*|border\\w*|outline\\w*|font\\w*|lineHeight|letterSpacing|padding\\w*|margin\\w*|gap|boxShadow|opacity|zIndex|transform|transition';
const SCRIPT_ASSIGN = new RegExp(`\\.style\\.(${SCRIPT_KEYS})\\s*=(?!=)\\s*([^;\\n]*)`, 'g');
const SCRIPT_OBJECT = /Object\.assign\(\s*[\w.$[\]]+\.style\s*,\s*\{([^{}]*)\}/g;
const SCRIPT_PAIR = new RegExp(`(?<![\\w-])(${SCRIPT_KEYS})\\s*:\\s*((?:'[^']*'|"[^"]*"|\`[^\`]*\`|[^,'"\`])*)`, 'g');
const SCRIPT_DECL = /(?<![\w-])((?:min-|max-)?(?:width|height)|top|right|bottom|left|inset|flex-basis|font-size|font-weight|line-height|letter-spacing|border-radius|padding(?:-[a-z]+)?|margin(?:-[a-z]+)?|gap|box-shadow|transition|transform|z-index|opacity|color|background(?:-color)?)\s*:\s*((?:[^;"'`<>{}$]|\$\{[^{}]*\})*\$\{[^{}]*\}(?:[^;"'`<>{}$]|\$\{[^{}]*\})*)/g;
const QUOTED = /(['"`])((?:(?!\1).)*)\1/g;
const HOLE = /\$\{([^{}]*)\}/g;

// What is left of a value once tokens, holes, percentages and plain zeros are taken out.
function bare(v) {
  return v.replace(HOLE, ' ').replace(/env\([^()]*\)/g, ' ').replace(/var\([^()]*\)/g, ' ').replace(/\d*\.?\d+%/g, ' ')
    .replace(/(?<![\w.#-])0(?:px|rem|s|ms)?(?![\w.])/g, ' ');
}
// A quoted string that types a figure. `prop` settles the two readings of a bare 1: full opacity is a state.
export function literalFigure(v, prop = '') {
  v = v.trim().toLowerCase();
  if (!v || NEUTRAL.has(v) || /^ds(px|token|color)\(/.test(v)) return false;
  if (/^opacity$/i.test(prop) && v === '1') return false;
  const rest = bare(v);
  return /#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})(?![\w-])/.test(rest) || /\d/.test(rest);
}
// Every string literal an expression can produce: the ones inside its holes, then the ones around them.
function literals(expr) {
  const out = [];
  for (const h of expr.matchAll(HOLE)) for (const q of h[1].matchAll(QUOTED)) out.push(q[2]);
  for (const q of expr.replace(HOLE, '${}').matchAll(QUOTED)) out.push(q[2]);
  return out;
}
export function scriptBuilt(text) {
  const found = [];
  for (const m of text.matchAll(SCRIPT_ASSIGN)) if (literals(m[2]).some(l => literalFigure(l, m[1]))) found.push(m[0]);
  for (const o of text.matchAll(SCRIPT_OBJECT))
    for (const m of o[1].matchAll(SCRIPT_PAIR)) if (literals(m[2]).some(l => literalFigure(l, m[1]))) found.push(m[0].trim());
  for (const m of text.matchAll(SCRIPT_DECL)) {
    const inHole = [...m[2].matchAll(HOLE)].some(h => [...h[1].matchAll(QUOTED)].some(q => literalFigure(q[2], m[1])));
    if (inHole || /(?<![\w.-])\d*\.?\d+(?:px|rem|s|ms)\b/.test(bare(m[2]))) found.push(m[0].trim());
  }
  return found;
}

// ── Scales added 2026-12-04 (audit step 5) ──
// Kinds of value the categories above never looked at. Each got a named scale in design-system.css and a
// category here, so a hand-typed one fails the ratchet like a hand-typed colour does.
// What is left of a value once tokens, device insets and `${…}` data are taken out.
const typed = (v) => v.replace(HOLE, ' ').replace(/\$\{[^}]*$/, ' ').replace(/env\([^()]*\)/g, ' ').replace(/var\([^()]*\)/g, ' ');
const LENGTH = /(?<![\w.#-])-?(?!0(?:px|rem|em)?(?![\w.]))\d*\.?\d+(?:px|rem|em)(?![\w-])/;
// border-width: the width in border / border-<side> / border-width / outline / outline-offset. Scale: --bw-*.
const LINE_WIDTH = /(?<![-\w])(?:border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?(?:-width)?|outline(?:-width|-offset)?|column-rule(?:-width)?)\s*:\s*([^;"'}<`]+)/g;
export function typedLineWidths(text) {
  return [...text.matchAll(LINE_WIDTH)].filter(m => LENGTH.test(typed(m[1])) || /(?<![\w-])(?:thin|medium|thick)(?![\w-])/.test(typed(m[1]))).map(m => m[0].trim());
}
// grid-track: a column or row size typed in a grid template. Scale: the --size-* ladder.
const GRID_TRACK = /(?<![-\w])grid-(?:template-(?:columns|rows)|auto-(?:columns|rows))\s*:\s*([^;"'}<`]+)/g;
export const typedGridTracks = (text) => [...text.matchAll(GRID_TRACK)].filter(m => LENGTH.test(typed(m[1]))).map(m => m[0].trim());
// screen-share: a share of the screen (vh, vw and their d/s/l forms) typed anywhere. Scale: --vh-* / --vw-*.
// 100 is the whole screen, like 100%: not a figure.
const SCREEN_SHARE = /(?<![\w.#-])(?!100[dsl]?v)\d*\.?\d+[dsl]?v(?:h|w|min|max)(?![\w-])/g;
export const typedScreenShares = (text) => text.match(SCREEN_SHARE) || [];
// filter: an amount typed in filter / backdrop-filter (a blur radius, an invert share). Scale: --blur-*.
const FILTER = /(?<![-\w])(?:-webkit-)?(?:backdrop-)?filter\s*:\s*([^;"'}<`]+)/g;
export const typedFilters = (text) => [...text.matchAll(FILTER)].filter(m => /\d/.test(typed(m[1]).replace(/(?<![\w.])0(?![\w.])/g, ''))).map(m => m[0].trim());
// tint: a strength typed inside color-mix() — how much of a colour shows. Scale: --tint-*. A token whose own
// definition is a tint (--gold-dim, a shadow) is a declaration and is not read here.
const COLOR_MIX = /color-mix\((?:[^()]|\([^()]*\))*\)/g;
export const typedTints = (text) => (text.match(COLOR_MIX) || []).filter(m => /\d\s*%/.test(typed(m)));
// animation: a time typed in animation / animation-duration / -delay or transition-duration / -delay (the
// transition shorthand has its own category above). Scale: --dur-*.
const ANIMATION = /(?<![-\w])(?:animation(?:-duration|-delay)?|transition-(?:duration|delay))\s*:\s*([^;"'}<`]+)/g;
export const typedAnimations = (text) => [...text.matchAll(ANIMATION)].filter(m => /(?<![\w.#-])(?!0m?s\b)\d*\.?\d+m?s(?![\w-])/.test(typed(m[1]))).map(m => m[0].trim());
// icon-size / icon-stroke: an <svg>'s width, height and stroke-width are ATTRIBUTES, which cannot read var().
// Like breakpoints, they are enforced as a named list: the --icon-* tokens in design-system.css. A width or
// height from `${…}` is computed (a badge, a chart) and is not read; stroke widths on the shapes INSIDE an
// svg are drawing, like path data, and are not read either. A stroke-width in a stylesheet must be a token.
const DS_CSS = readFileSync(join(root, 'design-system.css'), 'utf8');
const scale = (rx) => new Set([...DS_CSS.matchAll(rx)].map(m => String(parseFloat(m[1]))));
export const ICON_SIZES = scale(/--icon-\d[\w-]*:\s*([\d.]+)px\s*;/g);
export const ICON_STROKES = scale(/--icon-stroke[\w-]*:\s*([\d.]+)\s*;/g);
const SVG_TAG = /<svg\b[^>]*>/g;
const attr = (tag, name) => [...tag.matchAll(new RegExp(`(?<![-\\w])${name}=\\\\?["']?([^"'\\s>\\\\]+)`, 'g'))].map(m => m[1]);
export const typedIconSizes = (text, sizes = ICON_SIZES) => (text.match(SVG_TAG) || [])
  .filter(t => [...attr(t, 'width'), ...attr(t, 'height')].some(v => /^[\d.]+(px)?$/.test(v) && !sizes.has(String(parseFloat(v)))));
export const typedIconStrokes = (text, strokes = ICON_STROKES) => [
  ...(text.match(SVG_TAG) || []).filter(t => attr(t, 'stroke-width').some(v => /^[\d.]+$/.test(v) && !strokes.has(String(parseFloat(v))))),
  ...[...text.matchAll(/(?<![-\w])stroke-width\s*:\s*([^;"'}<`]+)/g)].filter(m => /\d/.test(typed(m[1]))).map(m => m[0].trim()),
];

// Strips the token declarations themselves (a page may still own a few local
// ones) so that `--x: #abc` is not counted as a hardcoded use.
function withoutDeclarations(src) {
  return src.replace(/(^|[;{\s])--[A-Za-z0-9_-]+\s*:[^;}]*/g, '$1');
}

// ── Canvas and chart literals (audit 2026-12-04 Part A, the "canvas fence"; counted since 2026-12-05) ──
// Canvas and Chart.js take numbers and strings, never var(): drawing code reads the design system through
// dsNum() / dsPx() / dsColor() / dsToken(). Counted, one per statement, when a typed number is left once
// those reads are taken out: a canvas line width, shadow blur, global alpha, dash pattern or font; an alpha
// handed to dsColor(); a Chart.js border width, dash, point radius or cutout. A bare 0 is a reset, not a value.
// Not counted: where things sit (moveTo / fillText positions, plot padding) and the data maths: that is the
// drawing's geometry. Since 2026-12-05 the count is 0: what had no token got one (--chart-*, and --card-* for the
// share card, a fixed bitmap in px), and four more shapes count: a floor or cap typed beside a token read
// (Math.max(1.5, dsNum(…))), a corner radius typed into a rounded-rectangle call, two hex digits of alpha glued
// onto a colour (gold + '26'), and a typed radius on an SVG dot that a script builds (r="4.5", r="${a ? 5 : 3.5}").
const CANVAS_ASSIGN = /\.(?:lineWidth|shadowBlur|globalAlpha|font)\s*=(?!=)\s*([^;\n]*)|\.setLineDash\(([^;\n]*)|dsColor\(\s*'[^']*'\s*,\s*([^)]*)\)/g;
const DS_READ = /ds(?:Num|Px|Token|Color|Family)\([^()]*\)?/g;
// Math.max / Math.min with a token read among its arguments: the other arguments are floors and caps of the same thing
const CLAMP_CALL = /Math\.(?:max|min)\(([^;\n]*?ds(?:Num|Px)\([^()]*\)[^;\n]*?)\)(?=[;,\n]|\s*$)/gm;
// the radius (last argument) of a rounded rectangle: ctx.roundRect(x, y, w, h, r) or the page's own _roundRectPath
const ROUND_RECT = /(?<!function\s)(?:\.roundRect|_roundRectPath)\(([^;\n]*)\)\s*;/g;
// a colour with two typed hex digits of alpha glued on: gold + '26'
const HEX_ALPHA = /[\w)\]]\s*\+\s*'[0-9a-fA-F]{2}'(?!\s*\+)/g;
// a dot's radius in SVG that script builds on a `s +=` / template line: r="4.5" or r="${latest ? 5 : 3.5}"
const SVG_DOT = /<circle\b[^>\n]*\$\{[^>\n]*?\sr="([^"\n]*)"/g;
const CHART_KEY = /(?<![\w.-])(?:borderWidth|borderDash|pointRadius|pointHoverRadius|cutout)\s*:\s*/g;
// the value of an object key: up to the comma or closing brace that ends it (brackets and calls are skipped whole)
function keyValue(text, from) {
  let depth = 0, i = from;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') { if (!depth) break; depth--; }
    else if ((ch === ',' || ch === '\n') && !depth) break;
  }
  return text.slice(from, i);
}
const typedNumber = (v) => /(?<![\w.])(?!0(?![\d.]))\d*\.?\d+/.test(v.replace(DS_READ, ' '));
export function canvasLiterals(text) {
  const out = [];
  for (const m of text.matchAll(CANVAS_ASSIGN)) if (typedNumber(m[1] ?? m[2] ?? m[3])) out.push(m[0].trim());
  for (const m of text.matchAll(CHART_KEY)) { const v = keyValue(text, m.index + m[0].length); if (typedNumber(v)) out.push((m[0] + v).trim()); }
  for (const m of text.matchAll(CLAMP_CALL)) if (typedNumber(m[1])) out.push(m[0].trim());
  for (const m of text.matchAll(ROUND_RECT)) { const r = m[1].split(',').pop(); if (typedNumber(r)) out.push(m[0].trim()); }
  for (const m of text.matchAll(HEX_ALPHA)) out.push(m[0].trim());
  for (const m of text.matchAll(SVG_DOT)) if (typedNumber(m[1].replace(/\$\{[^{}]*\b[A-Z][A-Z0-9_]*\.\w+[^{}]*\}/g, (e) => e.replace(/[A-Z][A-Z0-9_]*\.\w+/g, ' ')))) out.push(m[0].trim().slice(-60));
  return out;
}

// True when every number in the value comes from a token. `var(--space-2)` and
// `0 var(--space-4)` are tokenised; `.4rem var(--space-2)` is not — a half-swapped
// shorthand still counts, so the budget cannot be gamed by partial edits.
export function isTokenised(v) {
  // env(safe-area-inset-*, 0) is the device's own inset, not a design value
  v = v.replace(/env\([^()]*\)/g, 'var(--env)');
  if (!v.includes('var(')) return false;
  // calc(-1 * var(--space-2)) is a token pointing the other way (a margin that cancels a padding), not a figure
  v = v.replace(/calc\(\s*-1\s*\*\s*(var\([^()]*\))\s*\)/g, '$1');
  const rest = v.replace(/var\([^()]*\)/g, '').replace(/(?<![\d.])0(?![\d.])/g, '');
  return !/\d/.test(rest);
}

export function countHardcoded(src) {
  const text = withoutDeclarations(withoutEmailRanges(withoutExempt(src)));
  const out = {};
  out['color'] = (text.match(HEX) || []).length + (text.match(RGB) || []).filter(v => !v.includes('var(') && !v.includes('${')).length;   // ${…}: built from data
  for (const [name, rx] of Object.entries(PROPS)) {
    let n = 0;
    for (const m of text.matchAll(rx)) {
      const v = m[1].trim().replace(/\s*!important$/, '').toLowerCase();
      // empty: a JS object literal quotes its values (margin: '0', transition: 'none') and the pattern stops at the quote
      if (!v || v.includes('${') || NEUTRAL.has(v)) continue;
      if (name === 'opacity' && v === '1') continue;                // fully shown: a state, not a design value
      if (isTokenised(v)) continue;
      if (/^ds(px|token|color)\(/.test(v)) continue;                 // read from design-system.css at runtime
      n++;
    }
    out[name] = n;
  }
  // Sizes and positions: any px/rem length not read from a token (%, em, vw… are relative, not figures).
  let size = 0;
  for (const m of text.matchAll(/(?<![-\w])(?:(?:min-|max-)?(?:width|height)|flex-basis|inset|top|right|bottom|left)\s*:\s*([^;"'}<`]+)/g)) {
    const v = m[1];
    if (v.includes('${')) continue;
    if (/(?<![\w.-])\d*\.?\d+(px|rem)\b/.test(v.replace(/var\([^()]*\)/g, '').replace(/(?<![\w.])0(px|rem)?\b/g, ''))) size++;
  }
  out['size'] = size;
  let js = 0;
  for (const m of text.matchAll(JS_STYLE)) {
    const v = m[2].trim().toLowerCase();
    if (v === '' || v.includes('var(') || v.includes('${') || NEUTRAL.has(v)) continue;
    js++;
  }
  out['js-style-assign'] = js;
  out['script-built-style'] = scriptBuilt(text).length;
  // (?<![-\w]): `font-style="italic"` on an SVG glyph is not a style attribute
  out['border-width'] = typedLineWidths(text).length;
  out['tint'] = typedTints(text).length;
  out['animation'] = typedAnimations(text).length;
  out['icon-size'] = typedIconSizes(text).length;
  out['icon-stroke'] = typedIconStrokes(text).length;
  out['grid-track'] = typedGridTracks(text).length;
  out['screen-share'] = typedScreenShares(text).length;
  out['filter'] = typedFilters(text).length;
  out['canvas-literal'] = canvasLiterals(text).length;
  out['inline-style-attr'] = [...text.matchAll(/(?<![-\w])style=\\?(["'])((?:(?!\1).)*)\1/g)].filter(m => isDesignStyle(m[2])).length;
  return out;
}

// An inline style is a DESIGN decision only if at least one declaration is: not behavioural (display,
// visibility, position and offsets, overflow, pointer-events — state that JS toggles), and not a data
// value (`${…}` — a watch's colour, a progress width). `style="display:none"` ×90 and `style="width:${pct}%"`
// are not things a redesign would change, so they are not counted.
const BEHAVIOUR = new Set(['display', 'visibility', 'position', 'top', 'right', 'bottom', 'left', 'inset', 'overflow', 'overflow-x', 'overflow-y', 'pointer-events', 'cursor']);
export function isDesignStyle(attr) {
  return attr.split(';').map(d => d.trim()).filter(Boolean).some(d => {
    const prop = d.split(':')[0].trim().toLowerCase();
    return !BEHAVIOUR.has(prop) && !d.includes('${');
  });
}

// Comments inside a page's <style> blocks are prose too. Only there: elsewhere in a page "/*" can be part of
// a CSP meta tag or a URL and would open a bogus comment.
export function withoutStyleComments(src) {
  return src.replace(/(<style[^>]*>)([\s\S]*?)(<\/style>)/g, (_, a, css, b) => a + css.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')) + b);
}

export function countAll() {
  const out = {};
  for (const p of PAGES) {
    let src = readFileSync(join(root, p), 'utf8');
    // A stylesheet's comments quote hex values in prose ("#9a7628 measures 4.20…"); they are not uses.
    // Only for .css: in the HTML pages a CSP meta tag contains "/*" and would open a bogus comment.
    if (p.endsWith('.css')) src = src.replace(/\/\*[\s\S]*?\*\//g, '');
    else src = withoutStyleComments(src);
    out[p] = countHardcoded(src);
  }
  return out;
}

export function readBudget() {
  return JSON.parse(readFileSync(BUDGET_PATH, 'utf8'));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const now = countAll();
  if (process.argv.includes('--canvas')) {   // list what the canvas-literal category found
    for (const p of PAGES) for (const f of canvasLiterals(withoutDeclarations(withoutEmailRanges(withoutExempt(readFileSync(join(root, p), 'utf8')))))) console.log(`${p}: ${f.slice(0, 160)}`);
  }
  if (process.argv.includes('--script')) {   // list what the script-built-style category found
    for (const p of PAGES) for (const f of scriptBuilt(withoutDeclarations(withoutEmailRanges(withoutExempt(readFileSync(join(root, p), 'utf8')))))) console.log(`${p}: ${f.slice(0, 160)}`);
  }
  if (process.argv.includes('--write')) {
    let prev = {};
    try { prev = readBudget(); } catch { /* first run */ }
    for (const [page, cats] of Object.entries(now)) {
      for (const [cat, n] of Object.entries(cats)) {
        const old = prev[page]?.[cat];
        if (old !== undefined && n > old) {
          console.error(`refusing to RAISE ${page} ${cat}: ${old} -> ${n}. Use a token instead.`);
          process.exit(1);
        }
      }
    }
    writeFileSync(BUDGET_PATH, JSON.stringify(now, null, 2) + '\n');
    console.log('budget written');
  }
  let budget = {};
  try { budget = readBudget(); } catch { /* none yet */ }
  for (const [page, cats] of Object.entries(now)) {
    console.log(`\n${page}`);
    for (const [cat, n] of Object.entries(cats)) {
      const b = budget[page]?.[cat];
      console.log(`  ${cat.padEnd(18)} ${String(n).padStart(5)}${b === undefined ? '' : `  (budget ${b})`}`);
    }
  }
}
