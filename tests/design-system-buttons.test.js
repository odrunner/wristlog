import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { countButtons, readButtonBudget, findButtons, classify, RATCHETED, VARIANTS, SIZES, LIBRARY_OTHER } from '../scripts/ds-buttons.mjs';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// The button ratchet (audit 2026-12-04, B1). Every <button> in the app is a library button
// (.btn + variant + named size, or another library button class), or a component named on purpose in
// scripts/ds-buttons.mjs. What is left over (page-local components, utility-only and classless buttons,
// .btn carrying a style override) is budgeted in tests/design-system-button-budget.json and that
// budget only goes down: `node scripts/ds-buttons.mjs --write` after a cleanup, never by hand upward.
describe('button ratchet', () => {
  const { counts, fails, unusedComponents } = countButtons();
  const budget = readButtonBudget();

  it('every button is a library button or a listed component', () => {
    expect(fails, 'use .btn + a variant + a size (btn-xs / btn-sm / btn-md / btn-lg), or list the component in scripts/ds-buttons.mjs with its reason').toEqual([]);
  });

  it.each(RATCHETED)('%s does not grow', (k) => {
    expect(counts[k], `${k}: ${counts[k]} > budget ${budget[k]} — build the button from the library (see the button section of design-system.css)`).toBeLessThanOrEqual(budget[k]);
  });

  it('budgets exactly the ratcheted kinds', () => {
    expect(Object.keys(budget).sort()).toEqual([...RATCHETED].sort());
  });

  it('lists no component that is gone', () => {
    expect(unusedComponents, 'remove these from COMPONENTS in scripts/ds-buttons.mjs').toEqual([]);
  });

  it('the library classes it counts on exist in design-system.css', () => {
    const css = readFileSync(join(root, 'design-system.css'), 'utf8');
    const missing = [...VARIANTS, ...SIZES, ...LIBRARY_OTHER, 'btn'].filter(c => !new RegExp(`\\.${c}(?![\\w-])[^{}]*\\{`).test(css));
    expect(missing).toEqual([]);
  });

  // .btn-lg names the size .btn already has. If the two drift apart, every button that says btn-lg moves.
  it('.btn-lg repeats the padding and font size of .btn, directly after it', () => {
    const css = readFileSync(join(root, 'design-system.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const base = css.match(/(^|\n)\.btn \{([^}]*)\}\s*\.btn-lg \{([^}]*)\}/);
    expect(base, '.btn-lg must directly follow .btn').not.toBeNull();
    const decl = (body, prop) => (body.match(new RegExp(`(?:^|;|\\s)${prop}\\s*:\\s*([^;]+)`)) || [])[1]?.trim();
    for (const prop of ['padding', 'font-size']) expect(decl(base[3], prop)).toBe(decl(base[2], prop));
  });
});

describe('button classifier', () => {
  const one = (html) => classify(findButtons(html)[0]);
  it('accepts a library button and names what a broken one lacks', () => {
    expect(one('<button class="btn btn-primary btn-sm">x</button>').kind).toBe('library');
    expect(one('<button class="btn btn-sm">x</button>').why).toMatch(/no variant/);
    expect(one('<button class="btn btn-ghost">x</button>').why).toMatch(/no named size/);
    expect(one('<button class="btn btn-ghost btn-reorder">x</button>').kind).toBe('library');
  });
  it('reads class names out of template holes', () => {
    expect(one("<button class=\"btn ${danger ? 'btn-danger' : 'btn-ghost'} btn-sm\">").kind).toBe('library');
    expect(one("<button class=\"follow-btn${on ? ' following' : ''}\">")).toEqual({ kind: 'component', cls: 'follow-btn' });
    expect(one("const cls = on ? 'tag-pill active' : 'tag-pill';\n`<button class=\"${cls}\">`")).toEqual({ kind: 'library-other', cls: 'tag-pill' });
    expect(one('<button class="${mystery}">').kind).toBe('FAIL');
  });
  it('tells utility-only, classless and unknown apart', () => {
    expect(one('<button class="u-bg-gold u-c-white">x</button>').kind).toBe('utility');
    expect(one('<button onclick="x()">x</button>').kind).toBe('unclassed');
    expect(one('<button class="my-new-button">x</button>').why).toMatch(/not in any list/);
    expect(one('<button class="btn btn-ghost btn-lg u-fs-sm">x</button>').override).toBe(true);
    expect(one('<button class="btn btn-ghost btn-lg u-mt-2">x</button>').override).toBe(false);
  });
  it('leaves the sign-in screen out and skips a tag named in a comment', () => {
    expect(findButtons('<div id="auth-screen"><button class="btn-google">G</button></div>\n<!-- ════ NEXT ════ -->\n// a <button> in prose\n<button class="chip">c</button>').map(b => b.tokens.join(' '))).toEqual(['chip']);
  });
});
