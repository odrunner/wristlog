#!/usr/bin/env node
// Counts page rules that spell out a library shape or text role again.
//
//   node scripts/ds-shapes.mjs            print the count per role (and anything that fails)
//   node scripts/ds-shapes.mjs --list     also list every page rule that still repeats a role, with its reason
//   node scripts/ds-shapes.mjs --write    lower tests/design-system-shape-budget.json (refuses to raise)
//
// A "role" is one rule of design-system.css: a text style (.text-meta), a surface (.panel), an avatar, a tag.
// A page rule REPEATS a role when it declares every declaration of that role with the same values. Such a
// rule should not exist: the page selector joins the role's selector list in design-system.css instead, and
// the page rule keeps only what is its own (audit 2026-12-04, step 4c). The class stays in the markup as the
// hook that code and tests select on.
//
// What still repeats a role is listed in KEPT with the reason it could not join (joining would have changed
// what someone sees, or the rule is fenced). The test (tests/design-system-shapes.test.js) fails on a repeat
// that is not listed, and the count per role is budgeted and can only go down.
//
// Reads the <style> block of each page and the CSS string in model-page.js. Rules inside @media are not
// counted (a role has no breakpoint). The sign-in screen is left out (fenced: never modified).
import { readFileSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SHAPE_BUDGET_PATH = join(root, 'tests', 'design-system-shape-budget.json');
export const PAGE_FILES = ['index.html', 'model-page.js', 'p/index.html', 'profile/index.html', 'privacy.html', 'terms.html', 'delete-account.html'];
const x5 = (n) => '.' + Array(5).fill(n).join('.');

// name -> the first selector of its rule in design-system.css. The declarations are read from the file.
export const ROLES = {
  // text
  'text-meta': x5('text-meta'), 'text-secondary': x5('text-secondary'), 'text-caption': x5('text-caption'),
  'text-caption-xs': x5('text-caption-xs'), 'text-body': x5('text-body'), 'text-body-lg': x5('text-body-lg'),
  'text-default': x5('text-default'), 'note-md': '.note-md',
  'title-lg': x5('title-lg'), 'title-sm': x5('title-sm'), 'title-xs': x5('title-xs'),
  // labels
  'label-xs': x5('label-xs'), 'eyebrow': '.eyebrow', 'eyebrow-xs': x5('eyebrow-xs'), 'card-label': '.card-label',
  'modal-section-hdr-label': '.modal-section-hdr-label',
  // shapes
  'avatar': '.avatar', 'avatar-gold': '.avatar-gold', 'img-cover': x5('img-cover'), 'panel': x5('panel'),
  'tag': '.tag', 'tag-pill': '.tag-pill', 'pill': '.pill', 'chip-selected': '.chip.selected', 'page-header': '.page-header',
  // menus
  'menu': x5('menu'), 'menu-item': x5('menu-item'),
  // rows: things side by side on one line (a list row is avatar or icon + text + action). Three gaps only: 6 (row-tight), 8 (row), 12 (row-lg).
  'row': x5('row'), 'row-tight': x5('row-tight'), 'row-lg': x5('row-lg'),
  'row-between': x5('row-between'), 'row-baseline': x5('row-baseline'), 'row-start': x5('row-start'), 'row-start-lg': x5('row-start-lg'),
  // boxed row: a row that is its own small box
  'box-row': x5('box-row'),
  // list rows: a row of a list, in two heights (the gap and the padding above and below it)
  'list-row': x5('list-row'), 'list-row-compact': x5('list-row-compact'),
  // fields: a field's label (the look every <label> has), and the underline field of the watch and wishlist dialogs
  'form-label': '.form-label', 'field-underline': '.field-underline',
};
// Older names of a role. They sit in the role's selector list, so markup that uses them keeps working.
export const ALIASES = { 'caption': 'text-meta', 'caption-xs': 'text-caption', 'note': 'text-secondary', 'body-muted': 'text-body' };

// Page rules that still repeat a role, each with the reason it stays. "file | selector": reason.
export const KEPT = {
  // one element or one tag: a library selector would reach every page that loads the file
  'index.html | nav button': 'the tab bar: a tag selector, it would apply on every page',
  'index.html | #af2-pill': 'one element, found by its id: an id does not join a library list',
  'index.html | th': 'table headings: a tag selector, it would apply on every page',
  // fenced
  'index.html | .funfact-row': 'fence 4: its font size and line height are coupled to FUNFACT_CLAMP_PX in the script',
  'index.html | .funfact-card': 'fence 4: kept whole beside .funfact-row',
  'index.html | .follow-sugg-reason': 'fence 4: a two-line clamp sized from this font size',
  // joining would let an earlier rule win
  'index.html | .draft-form-row input:not([type="radio"]):not([type="checkbox"]), .draft-form-row textarea': 'the underline-field rule for .watch-modal textarea is as heavy and comes first; moving this would let it win',
  'index.html | .feed-action-btn': 'on a phone an earlier rule makes it inline-flex; from the library this one would stop winning',
  // the same class name means something else on the public profile page
  'profile/index.html | .stat-lbl': 'the app has its own .stat-lbl (a larger size); this one must stay to override it',
  'profile/index.html | .watch-card-brand': 'the app has its own .watch-card-brand; this one must stay to override it',
  // shares the type by coincidence: it is not that role
  'index.html | .help-btn': 'a button, not a title',
  'index.html | .feed-scope-chip': 'a chip, not a title',
  'index.html | .club-card-avatar': 'an avatar: its initials, not a title',
  'p/index.html | .post-avatar': 'an avatar: its initials, not meta text',
  // round and centred, but not an avatar
  'index.html | .card-edit-btn-noimg': 'a round button',
  'index.html | .comment-send-btn': 'a round button',
  'index.html | .help-step-num': 'the numbered circle of a help step',
  'index.html | .promo-tag-dot': 'a ring bullet on a promo card',
  'index.html | .streak-cal-cell.logged': 'a calendar day, not a member avatar',
};

const FENCED = /(^|[^\w-])\.(landing|auth)-|\.btn-google|\.btn-apple|#auth-screen|\.btn-demo/;
const norm = (s) => s.replace(/\s+/g, ' ').trim();

// top-level rules of a stylesheet: [{ selector, decls: Map(prop -> value) }]. At-rule blocks are skipped whole.
export function topRules(css) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = []; let i = 0, start = 0;
  while (i < css.length) {
    const ch = css[i];
    if (ch === ';') { start = i + 1; i++; continue; }           // @import and friends
    if (ch !== '{') { i++; continue; }
    let depth = 1, j = i + 1;
    while (j < css.length && depth) { if (css[j] === '{') depth++; else if (css[j] === '}') depth--; j++; }
    const selector = norm(css.slice(start, i)), body = css.slice(i + 1, j - 1);
    if (selector && !selector.startsWith('@')) {
      const decls = new Map();
      for (const d of body.split(';')) { const k = d.indexOf(':'); if (k > 0) decls.set(d.slice(0, k).trim(), norm(d.slice(k + 1))); }
      out.push({ selector, decls });
    }
    start = j; i = j;
  }
  return out;
}

export function pageCss(file, src) {
  if (file === 'model-page.js') { const a = src.indexOf('const CSS = `'); return a === -1 ? '' : src.slice(a + 13, src.indexOf('`;', a)); }
  const m = src.match(/<style[^>]*>([\s\S]*?)<\/style>/);      // the page's own block: the first one
  return m ? m[1] : '';
}

export function libraryRoles(css = readFileSync(join(root, 'design-system.css'), 'utf8')) {
  const rules = topRules(css), out = {};
  for (const [name, first] of Object.entries(ROLES)) {
    const r = rules.find(r => r.selector.split(',')[0].trim() === first);
    if (r) out[name] = { decls: r.decls, selectors: r.selector.split(',').map(norm) };
  }
  return out;
}

export const repeats = (rule, role) => [...role.decls].every(([p, v]) => rule.decls.get(p) === v);
// A row role lays things out side by side: a rule that stacks them (flex-direction: column) is not that row.
const stacked = (rule) => /column/.test(rule.decls.get('flex-direction') || '');

export function countShapes(read = (f) => readFileSync(join(root, f), 'utf8')) {
  const lib = libraryRoles(read('design-system.css'));
  const counts = Object.fromEntries(Object.keys(ROLES).map(k => [k, 0]));
  const rows = [], fails = [], seen = new Set();
  for (const [name] of Object.entries(ROLES)) if (!lib[name]) fails.push(`design-system.css has no rule that starts with ${ROLES[name]} (role "${name}")`);
  for (const f of PAGE_FILES) {
    for (const rule of topRules(pageCss(f, read(f)))) {
      if (FENCED.test(rule.selector)) continue;
      for (const [name, role] of Object.entries(lib)) {
        if (!repeats(rule, role) || (name.startsWith('row') && stacked(rule))) continue;
        const key = `${f} | ${rule.selector}`;
        counts[name]++; seen.add(key);
        rows.push({ role: name, key, why: KEPT[key] });
        if (!KEPT[key]) fails.push(`${key} repeats .${name}: add the selector to that rule in design-system.css and drop the copies here, or list it in KEPT with the reason`);
      }
    }
  }
  const stale = Object.keys(KEPT).filter(k => !seen.has(k));
  const missingAliases = Object.entries(ALIASES).filter(([a, r]) => !lib[r] || !lib[r].selectors.includes('.' + a)).map(([a, r]) => `.${a} is not in the selector list of .${r}`);
  return { counts, rows, fails: [...new Set(fails)], stale, missingAliases };
}

export function readShapeBudget() { return JSON.parse(readFileSync(SHAPE_BUDGET_PATH, 'utf8')); }

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { counts, rows, fails, stale, missingAliases } = countShapes();
  let budget = {}; try { budget = readShapeBudget(); } catch { /* none yet */ }
  for (const [k, n] of Object.entries(counts)) console.log(`  ${k.padEnd(26)} ${String(n).padStart(3)}${budget[k] === undefined ? '' : `  (budget ${budget[k]})`}`);
  console.log(`  ${'total'.padEnd(26)} ${String(Object.values(counts).reduce((a, b) => a + b, 0)).padStart(3)}`);
  if (process.argv.includes('--list')) for (const r of rows) console.log(`${r.role.padEnd(24)} ${r.key}${r.why ? '   — ' + r.why : ''}`);
  for (const f of fails) console.log('FAIL', f);
  for (const s of stale) console.log('FAIL listed in KEPT but no longer repeats a role (remove it):', s);
  for (const m of missingAliases) console.log('FAIL', m);
  if (process.argv.includes('--write')) {
    if (fails.length || stale.length) { console.error('fix the failures first'); process.exit(1); }
    for (const [k, n] of Object.entries(counts)) if (budget[k] !== undefined && n > budget[k]) { console.error(`refusing to RAISE ${k}: ${budget[k]} -> ${n}. Join the role in design-system.css instead.`); process.exit(1); }
    writeFileSync(SHAPE_BUDGET_PATH, JSON.stringify(counts, null, 2) + '\n');
    console.log('wrote', SHAPE_BUDGET_PATH);
  }
  if (fails.length || stale.length || missingAliases.length) process.exit(1);
}
