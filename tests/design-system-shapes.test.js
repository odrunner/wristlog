import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { countShapes, readShapeBudget, libraryRoles, topRules, pageCss, repeats, ROLES, ALIASES, KEPT } from '../scripts/ds-shapes.mjs';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// The shape ratchet (audit 2026-12-04, B2-B7). A text style, a surface, an avatar or a tag is defined once,
// in design-system.css. A page class that IS one of them joins that rule's selector list there and keeps
// only what is its own in the page. A page rule that spells a role out again fails here unless it is listed
// in KEPT (scripts/ds-shapes.mjs) with its reason; the count per role is budgeted in
// tests/design-system-shape-budget.json and only goes down (`node scripts/ds-shapes.mjs --write`).
describe('shape ratchet', () => {
  const { counts, fails, stale, missingAliases } = countShapes();
  const budget = readShapeBudget();

  it('no page rule repeats a library role, except the listed ones', () => {
    expect(fails, 'add the selector to the role in design-system.css and delete the copied declarations from the page rule').toEqual([]);
  });

  it.each(Object.keys(ROLES))('%s is not repeated more often', (k) => {
    expect(counts[k], `${k}: ${counts[k]} > budget ${budget[k]}`).toBeLessThanOrEqual(budget[k]);
  });

  it('budgets exactly the roles it counts', () => {
    expect(Object.keys(budget).sort()).toEqual(Object.keys(ROLES).sort());
  });

  it('lists no kept rule that is gone', () => {
    expect(stale, 'remove these from KEPT in scripts/ds-shapes.mjs').toEqual([]);
  });

  it('every kept rule says why', () => {
    expect(Object.entries(KEPT).filter(([, why]) => !why || why.length < 8)).toEqual([]);
  });

  it('the older names of a role are still that role', () => {
    expect(missingAliases).toEqual([]);
    expect(Object.keys(ALIASES).length).toBeGreaterThan(0);
  });
});

describe('the library the shapes rely on', () => {
  const css = readFileSync(join(root, 'design-system.css'), 'utf8');
  const rules = topRules(css);
  const first = (r) => r.selector.split(',')[0].trim();

  // A hook joined to .avatar gets "round" from it; .avatar-square must come later to win for the square ones.
  it('.avatar-square follows .avatar', () => {
    const a = rules.findIndex(r => first(r) === '.avatar'), b = rules.findIndex(r => first(r) === '.avatar-square');
    expect(a).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(a);
  });

  // The shell rules replaced page rules, which beat every library rule of the same weight. They keep doing
  // so only while nothing follows them, and they stay weightless only inside :where().
  it('the public-page shell is the last block and is scoped with :where()', () => {
    const at = css.indexOf('/* ══ Public-page shell ══');
    expect(at).toBeGreaterThan(-1);
    const shell = topRules(css.slice(at));
    expect(shell.length).toBeGreaterThan(10);
    for (const r of shell) for (const one of r.selector.split(/,(?![^(]*\))/)) expect(one.trim(), r.selector).toMatch(/^:where\(\.shell(-doc)?[,)]/);
    expect(first(rules[rules.length - 1])).toMatch(/^:where\(\.shell-doc\)/);
  });

  it.each([['p/index.html', 'shell'], ['profile/index.html', 'shell'], ['privacy.html', 'shell-doc'], ['terms.html', 'shell-doc'], ['delete-account.html', 'shell-doc']])('%s wears the %s class on <html>', (f, cls) => {
    expect(readFileSync(join(root, f), 'utf8')).toMatch(new RegExp(`<html[^>]* class="${cls}"`));
  });

  it('the app and the model pages do not wear a shell class', () => {
    for (const f of ['index.html', 'w/index.html', 'open.html', '404.html']) expect(readFileSync(join(root, f), 'utf8')).not.toMatch(/<html[^>]* class="[^"]*shell/);
  });

  // Utility chains that became one name. If the name loses a declaration, every place that uses it moves.
  it.each([
    ['row-pad', { padding: 'var(--space-1-5) 0' }],
    ['modal-section-summary', { 'font-weight': 'var(--fw-normal)', 'letter-spacing': '0', 'text-overflow': 'ellipsis', 'white-space': 'nowrap', flex: '1', 'margin-left': 'var(--space-2)' }],
    ['img-avatar-sm', { width: 'var(--size-8)', height: 'var(--size-8)', 'border-radius': 'var(--radius-round)', 'object-fit': 'cover', 'flex-shrink': '0' }],
  ])('.%s carries what its utility chain did', (name, want) => {
    const r = rules.find(r => first(r) === '.' + Array(5).fill(name).join('.'));
    expect(r, name).toBeTruthy();
    expect(Object.fromEntries(r.decls)).toEqual(want);
  });
});

describe('shape counter', () => {
  it('reads top-level rules and skips at-rule blocks', () => {
    const r = topRules('/* c */ .a { color: red; } @media (max-width: 640px) { .a { color: blue; } } .b, .c { margin : 0 ; }');
    expect(r.map(x => x.selector)).toEqual(['.a', '.b, .c']);
    expect(r[1].decls.get('margin')).toBe('0');
  });
  it('a rule repeats a role only when it has every declaration with the same value', () => {
    const role = { decls: new Map([['color', 'var(--muted)'], ['font-size', 'var(--fs-sm)']]) };
    const rule = (css) => topRules(css)[0];
    expect(repeats(rule('.x { font-size: var(--fs-sm); color: var(--muted); margin: 0; }'), role)).toBe(true);
    expect(repeats(rule('.x { font-size: var(--fs-xs); color: var(--muted); }'), role)).toBe(false);
    expect(repeats(rule('.x { color: var(--muted); }'), role)).toBe(false);
  });
  it('finds a page stylesheet in a <style> block and in the model-page script', () => {
    expect(pageCss('index.html', '<style>\n.a{}</style><style>.b{}</style>')).toBe('\n.a{}');
    expect(pageCss('privacy.html', '<p>no styles</p>')).toBe('');
    expect(pageCss('model-page.js', 'const CSS = `.m{}`;')).toBe('.m{}');
  });
  it('reads a role with the page classes that joined it', () => {
    const lib = libraryRoles('.avatar, .feed-user-avatar,\n  .post-avatar { display: flex; }');
    expect(lib.avatar.selectors).toEqual(['.avatar', '.feed-user-avatar', '.post-avatar']);
    expect(lib.avatar.decls.get('display')).toBe('flex');
  });
});
