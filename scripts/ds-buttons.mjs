#!/usr/bin/env node
// Sorts every <button> in the app into what it is built from, and counts each kind.
//
//   node scripts/ds-buttons.mjs            print the counts (and anything that fails)
//   node scripts/ds-buttons.mjs --list     also list every button that is not a plain library button
//   node scripts/ds-buttons.mjs --write    lower tests/design-system-button-budget.json (refuses to raise)
//
// A button is one of:
//   library     .btn + a variant + a named size                      (design-system.css)
//   library-other  another library button: .btn-plain, .btn-icon, .btn-round, .btn-scrim, .btn-close, .chip, …
//   component   a page-local component of its own, named in COMPONENTS below with its reason
//   utility     styled only by u-* utilities / roles (no button class at all)
//   unclassed   no class; styled by a parent selector, or not at all
// Anything else FAILS the test (tests/design-system-buttons.test.js): a .btn with no variant or no size,
// or a class that is in none of the lists. A new button uses the library; a new component is added to
// COMPONENTS on purpose, with a reason, and raises no budget silently because the budget cannot go up.
//
// Covers static markup and template strings in index.html, model-page.js, p/ and profile/. The sign-in
// screen is left out (it is fenced: never modified). Buttons made with document.createElement are not seen.
import { readFileSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const BUTTON_BUDGET_PATH = join(root, 'tests', 'design-system-button-budget.json');
export const BUTTON_FILES = ['index.html', 'model-page.js', 'p/index.html', 'profile/index.html'];

export const VARIANTS = ['btn-primary', 'btn-ghost', 'btn-danger', 'btn-danger-solid'];
export const SIZES = ['btn-xs', 'btn-sm', 'btn-md', 'btn-lg'];
// A .btn whose size comes from the component it belongs to instead of a named size.
export const SIZED_BY_COMPONENT = {
  'btn-reorder': 'admin up/down arrows: a tight two-row pair',
  'promo-cta': 'promo card call to action: each card layout sizes it',
  'promo-slot-del': 'admin promo slot: icon-sized delete',
};
// Library buttons that are not .btn + variant.
export const LIBRARY_OTHER = ['btn-plain', 'btn-icon', 'btn-round', 'btn-scrim', 'btn-close', 'modal-close', 'chip', 'tag-pill', 'modal-section-hdr'];

// Page-local button components: their own thing, not a .btn. Each has the reason it stays.
export const COMPONENTS = {
  // navigation and header
  'logo': 'the wordmark, a link home',
  'profile-btn': 'the avatar in the header',
  'feed-post-fab': 'floating Post button',
  'shots-back': 'back link on the wrist-shots page',
  // social
  'follow-btn': 'follow / following / requested pill with its own states',
  'friend-icon-btn': 'close-friend toggle: an outlined circle in three states',
  'feed-action-btn': 'like / comment / share row under a post',
  'feed-edit-btn': 'the ⋯ menu on a post',
  'comment-send-btn': 'round send button in a comment box',
  'comment-menu-btn': 'the ⋯ menu on a comment',
  'comment-heart-btn': 'like on a comment',
  'follow-sugg-close': 'dismiss on the suggestions strip (no hover colour; .btn-close would add one)',
  // chips and segmented choices (the chip step of the audit, B2)
  'chart-range-btn': 'range pill on a chart',
  'acc-chip': 'accuracy filter pill',
  'coll-sort-chip': 'collection sort pill',
  'coll-tag-chip': 'collection tag pill',
  'streak-chip': 'streak counter in the header',
  'feed-scope-chip': 'feed scope dropdown',
  'feed-search-pill': 'feed search field look-alike',
  'enh-chip': 'the small Enhance tag on a card',
  'msr-preset-card': 'measure preset: a selectable card',
  'yir-year-btn': 'year stepper in the yearly recap',
  'strap-on-btn': 'the "on" toggle of a strap row',
  // collection, track, post
  'card-edit-btn-noimg': 'edit / add-photo circle on a card without a photo (outlined, not on a photo)',
  'photo-menu-item': 'a row in the photo menu',
  'wear-mark': 'the wear tick on a collection tile',
  'btn-quicklog': 'the tinted "wore it today" button with a logged state',
  'btn-rec-skip': 'skip link beside the recommendation',
  'strap-edit-btn': 'edit glyph on a strap row',
  'strap-del-btn': 'delete glyph on a strap row',
  'snap-btn': 'the dashed "snap a photo" drop zone',
  'np-details-toggle': 'the "more details" text toggle in the post form',
  'np-thumb-add': 'the dashed add-photo tile',
  'sug-no': 'reject on a watch suggestion',
  'funfact-row': 'the fun fact: a line of text that expands',
  'brand-card': 'a brand tile in Watches',
  'shots-cell': 'a photo in the wrist-shots grid',
  // profile
  'prof-section-hdr': 'collapsible section header on the profile',
  'profile-edit-icon': 'pencil beside a profile field',
  'btn-signout': 'the quiet outlined Sign out',
  // Enhance / AI (gold-deep scheme, radius-sm: its own look)
  'af2-btn-confirm': 'AI suggestion: accept (gold-deep fill)',
  'af2-btn-edit': 'AI suggestion: edit (gold-deep outline)',
  'af2-btn-skip': 'AI suggestion: skip (no hover colour; .btn-close would add one)',
  'af2-btn-undo': 'AI suggestion: undo',
  // promo cards
  'promo-cta': 'call to action on a promo card: each card layout draws its own',
  'promo-recap-vote-btn': 'thumbs on the recap card',
  'promo-recap-share': 'share on the recap card',
  // image viewer
  'img-viewer-close': 'white × over the full-screen photo',
  'img-viewer-arrow': 'previous / next over the photo',
  'img-viewer-dot': 'page dot',
  // model and brand pages (model-page.js carries its own CSS; also rendered at /w/ and /b/)
  'mp-act': 'model page action bar (44px, own padding)',
  'mp-link': 'model page text link',
  'mp-fact-nav': 'fact carousel arrow',
  'mp-hbtn': 'section heading that opens a list',
  'mp-shot': 'wrist-shot thumbnail',
  'mp-rel-card': 'related model card',
  'mp-pill': 'reference pill',
  // public share page
  'btn-cta': 'the open-in-app call to action on p/ (white on gold)',
  // admin (one viewer)
  'adm-exp-name': 'experiment name: a text button',
};

const NOT_STYLE = /^(hidden|active|selected|following|follow|requested|friends-pill|remove-follower|notif-follow-inline|liked|logged|danger|is-clamped|today|nowatch|frozen|rest|future|on|open|own|worn|show|suggested)$/;
const isUtility = (t) => /^(u-|text-|row|stack-|title-|body-|caption$|panel$|eyebrow)/.test(t);
const OVERRIDE = /^u-(bg|c|fs|fw|r|bd|bdc|p[trbl]|minh|lh)-/;

export function findButtons(src) {
  // the sign-in screen is fenced
  const a = src.indexOf('<div id="auth-screen"');
  if (a !== -1) { const b = src.indexOf('<!-- ════', a); src = src.slice(0, a) + src.slice(a, b).replace(/<button/g, '<fenced') + src.slice(b); }
  const out = [];
  for (const m of src.matchAll(/<button\b((?:\$\{(?:[^{}]|\{[^{}]*\})*\}|[^>])*)>/g)) {
    const attrs = m[1];
    const c = attrs.match(/class=(\\?["'])((?:\$\{(?:[^{}]|\{[^{}]*\})*\}|(?!\1)[^])*?)\1/);
    let body = c ? c[2] : '';
    // inside ${…}: keep the quoted words (the branches of a ternary), drop the code
    const holes = [...body.matchAll(/\$\{((?:[^{}]|\{[^{}]*\})*)\}/g)].map(h => [...h[1].matchAll(/['"`]([^'"`]*)['"`]/g)].map(q => q[1]).join(' '));
    const lineStart = src.lastIndexOf('\n', m.index) + 1;
    if (/^\s*\/\//.test(src.slice(lineStart, m.index))) continue;                    // "<button>" in a comment
    // class="${cls}": the names come from a variable. Read them from where it is set: an assignment just
    // above, or (when it is a parameter of a small helper) the second argument of each call to that helper.
    let dynamic = false;
    const v = body.match(/^\$\{\s*(\w+)\s*\}$/);
    if (v) {
      const above = src.slice(Math.max(0, m.index - 1500), m.index);
      const set = [...above.matchAll(new RegExp(`\\b${v[1]}\\s*=\\s*([^;\\n]*)`, 'g'))].pop();
      const helper = [...above.matchAll(new RegExp(`const (\\w+) = \\([^)]*\\b${v[1]}\\b[^)]*\\) =>`, 'g'))].pop();
      const from = set ? [set[1]] : helper ? [...src.matchAll(new RegExp(`\\b${helper[1]}\\([^,()]+,\\s*(['"\`][^'"\`]*['"\`])`, 'g'))].map(c => c[1]) : [];
      const words = from.flatMap(x => [...x.matchAll(/['"`]([^'"`]*)['"`]/g)].map(q => q[1]));
      if (words.length) body = words.join(' '); else dynamic = true;
    }
    body = body.replace(/[\w-]*-\$\{(?:[^{}]|\{[^{}]*\})*\}[\w-]*/g, ' ').replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, ' ');   // fi-${state} is no class name; x${…} keeps x
    const tokens = [...new Set((body + ' ' + holes.join(' ')).split(/\s+/).filter(Boolean))];
    out.push({ line: src.slice(0, m.index).split('\n').length, tokens, attrs, dynamic });
  }
  return out;
}

export function classify(b) {
  const t = b.tokens;
  const has = (x) => t.includes(x);
  if (has('btn')) {
    if (!VARIANTS.some(has)) return { kind: 'FAIL', why: '.btn with no variant (btn-primary / btn-ghost / btn-danger / btn-danger-solid)' };
    if (!SIZES.some(has) && !Object.keys(SIZED_BY_COMPONENT).some(has)) return { kind: 'FAIL', why: '.btn with no named size (btn-xs / btn-sm / btn-md / btn-lg)' };
    return { kind: 'library', override: t.some(x => OVERRIDE.test(x)) };
  }
  const lib = LIBRARY_OTHER.find(has);
  if (lib) return { kind: 'library-other', cls: lib };
  const comp = Object.keys(COMPONENTS).find(has);
  if (comp) return { kind: 'component', cls: comp };
  if (/onclick=\\?["']nav\(this\)/.test(b.attrs)) return { kind: 'component', cls: 'nav' };   // the tab bar: `nav button`
  const named = t.filter(x => !isUtility(x) && !NOT_STYLE.test(x) && !VARIANTS.includes(x) && !SIZES.includes(x));
  if (named.length) return { kind: 'FAIL', why: `class not in any list: ${named.join(' ')}` };
  if (b.dynamic) return { kind: 'FAIL', why: 'class built elsewhere (${…}) and not recognised' };
  if (t.some(isUtility)) return { kind: 'utility' };
  return { kind: 'unclassed' };
}

export function countButtons() {
  const counts = { 'library': 0, 'library-other': 0, 'component': 0, 'component-classes': 0, 'utility': 0, 'unclassed': 0, 'btn-with-style-override': 0 };
  const fails = [], rows = [], used = new Set();
  for (const f of BUTTON_FILES) {
    for (const b of findButtons(readFileSync(join(root, f), 'utf8'))) {
      const k = classify(b);
      if (k.kind === 'FAIL') { fails.push(`${f}:${b.line} ${k.why}  [${b.tokens.join(' ')}]`); continue; }
      counts[k.kind]++;
      if (k.override) counts['btn-with-style-override']++;
      if (k.kind === 'component') used.add(k.cls);
      rows.push({ f, line: b.line, ...k, tokens: b.tokens });
    }
  }
  counts['component-classes'] = used.size;
  const unusedComponents = Object.keys(COMPONENTS).filter(c => !used.has(c));
  return { counts, fails, rows, unusedComponents };
}

export function readButtonBudget() { return JSON.parse(readFileSync(BUTTON_BUDGET_PATH, 'utf8')); }
// What may only go down. library / library-other are free to grow.
export const RATCHETED = ['component', 'component-classes', 'utility', 'unclassed', 'btn-with-style-override'];

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { counts, fails, rows, unusedComponents } = countButtons();
  let budget = {}; try { budget = readButtonBudget(); } catch { /* none yet */ }
  for (const [k, n] of Object.entries(counts)) console.log(`  ${k.padEnd(24)} ${String(n).padStart(4)}${budget[k] === undefined ? '' : `  (budget ${budget[k]})`}`);
  if (process.argv.includes('--list')) for (const r of rows.filter(r => r.kind !== 'library' || r.override)) console.log(`${r.kind.padEnd(14)} ${r.f}:${r.line}  ${r.tokens.join(' ')}`);
  for (const f of fails) console.log('FAIL', f);
  if (unusedComponents.length) console.log('FAIL listed but no longer used (remove from COMPONENTS):', unusedComponents.join(', '));
  if (process.argv.includes('--write')) {
    if (fails.length) { console.error('fix the failures first'); process.exit(1); }
    const next = {};
    for (const k of RATCHETED) {
      if (budget[k] !== undefined && counts[k] > budget[k]) { console.error(`refusing to RAISE ${k}: ${budget[k]} -> ${counts[k]}. Use a library button.`); process.exit(1); }
      next[k] = counts[k];
    }
    writeFileSync(BUTTON_BUDGET_PATH, JSON.stringify(next, null, 2) + '\n');
    console.log('wrote', BUTTON_BUDGET_PATH);
  }
  if (fails.length || unusedComponents.length) process.exit(1);
}
