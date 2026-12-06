import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { render } from '../scripts/design-system/export_page_tokens.mjs';

// The public share pages and the unsubscribe page are rendered by edge functions on
// another origin, so they cannot load design-system.css. They carry a generated copy
// of the tokens they use (supabase/functions/_shared/page-tokens.ts) and read every
// colour, size, spacing, radius and weight from it. This test keeps both halves true:
// the copy equals the stylesheet, and no page types a value by hand.

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(join(root, f), 'utf8');
const css = read('design-system.css');
const tokensFile = read('supabase/functions/_shared/page-tokens.ts');
const declared = new Set([...tokensFile.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));

const PAGES = [
  ['share-post/lib.ts', 'PAGE_TOKENS_CSS'],
  ['share-collection/lib.ts', 'PAGE_TOKENS_CSS'],
  ['share-wishlist/lib.ts', 'PAGE_TOKENS_CSS'],
  ['share-recap/lib.ts', 'PAGE_TOKENS_CSS'],
  ['share-recap/year.ts', null],                 // the year page's own rules, added to lib.ts htmlPage
  ['email-unsubscribe/lib.ts', 'TOKENS_LIGHT'],   // light only: the page has no dark theme
  ['_shared/share-comments-lib.ts', null],        // the comments block rides inside a share page
];
const styles = (src) => [...src.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');

describe('share pages carry the design system tokens', () => {
  it('page-tokens.ts is what the export script generates from design-system.css', () => {
    // Stale? Run: node scripts/design-system/export_page_tokens.mjs  (then redeploy the functions)
    expect(tokensFile).toBe(render(css));
    expect(declared.size).toBeGreaterThan(40);
  });
  it('no token points at another token: the pages carry only the listed names', () => {
    // --danger-text: var(--danger) left the dark error text with no colour (2026-11-15).
    const values = [...tokensFile.matchAll(/`([^`]*)`/g)].map((m) => m[1]).filter((v) => !v.includes('${')).join(' ');
    expect(values).toContain('--danger-text:');
    expect(values).not.toMatch(/var\(/);
  });
  for (const [file, tokenExport] of PAGES) {
    const src = read(`supabase/functions/${file}`);
    const style = styles(src);
    it(`${file}: no hand-typed value in its styles`, () => {
      expect(style.length).toBeGreaterThan(200);
      if (tokenExport) expect(style).toContain('${' + tokenExport + '}');
      const literals = style.match(/#[0-9a-fA-F]{3,8}\b|\d*\.?\d+(?:px|rem|s)\b|rgba?\(/g) || [];
      expect(literals).toEqual([]);
      for (const prop of ['font-weight', 'line-height', 'letter-spacing', 'opacity', 'z-index']) {
        const raw = [...style.matchAll(new RegExp(`${prop}:\\s*([^;}]+)`, 'g'))].map((m) => m[1]).filter((v) => !v.startsWith('var('));
        expect(`${prop}: ${raw.join(', ')}`).toBe(`${prop}: `);
      }
    });
    it(`${file}: every token it reads is in the copy`, () => {
      const used = new Set([...src.matchAll(/var\((--[a-z0-9-]+)\)/g)].map((m) => m[1]));
      expect(used.size).toBeGreaterThan(5);
      for (const name of used) expect(declared.has(name) ? 'ok' : name).toBe('ok');
    });
  }
});

// The two halves above read a typed list of files and only their <style> blocks. Two things got past that
// (audit 2026-12-04, A3): the link-preview image builders typed the palette as hex constants, and a new
// HTML-returning function (share-watches) was on no list. So: find every function that answers with a page,
// follow its imports, and read the whole source of each file that writes markup.
const FN = join(root, 'supabase/functions');
// A function serves a page when it sets the RESPONSE type (an Accept header asking for HTML is not that).
const servesHtml = (src) => /["']Content-Type["']\s*:\s*["']text\/html/.test(src);
const htmlFunctions = readdirSync(FN, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(FN, d.name, 'index.ts')) && servesHtml(read(`supabase/functions/${d.name}/index.ts`)))
  .map((d) => d.name).sort();

// index.ts and every local module it reaches, as paths under supabase/functions.
function reach(start) {
  const seen = new Set(); const todo = [start];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f) || !existsSync(join(FN, f))) continue;
    seen.add(f);
    for (const m of read(`supabase/functions/${f}`).matchAll(/from\s+["'](\.{1,2}\/[^"']+\.ts)["']/g)) {
      todo.push(join(dirname(f), m[1]).split('\\').join('/'));
    }
  }
  return seen;
}
// Email is the one place literals are right (mail clients have no CSS variables). Since 2026-12-05 every
// email is assembled from _shared/email-shell.ts, which a page function reaches through the share-link
// comment email; the senders themselves no longer type a colour, so only the shell is set aside:
// [first line of the email markup, first line after it — null = end of file].
const EMAIL_BUILDERS = {
  '_shared/email-shell.ts': ['\nexport const EMAIL_GOLD', null],
};
function pageSource(file) {
  let src = read(`supabase/functions/${file}`);
  if (EMAIL_BUILDERS[file]) {
    const [from, to] = EMAIL_BUILDERS[file];
    const a = src.indexOf(from), b = to ? src.indexOf(to, a) : src.length;
    if (a === -1 || b === -1) throw new Error(`${file}: email builder not found — update EMAIL_BUILDERS`);
    if (!src.slice(a, b).includes('<table')) throw new Error(`${file}: the exempt range is not an email`);
    src = src.slice(0, a) + src.slice(b);
  }
  // comments are prose; `(?<!:)` keeps the // of a URL
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(?<![:"'`\w])\/\/[^\n]*/g, '');
}
const writesMarkup = (src) => /<style>|\sstyle="|<svg[\s>]/.test(src);
const pageFiles = [...new Set(htmlFunctions.flatMap((fn) => [...reach(`${fn}/index.ts`)]))]
  .filter((f) => f !== '_shared/page-tokens.ts' && writesMarkup(read(`supabase/functions/${f}`))).sort();
// '&#39;' is an entity, '#c0' in url(#c0) a fragment, '#comments' an id: none is a colour.
const COLOUR = /(?<![&\w(])#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![\w-])|rgba?\(/g;

describe('every edge-function page, found by scanning', () => {
  it('finds the functions that answer with a page', () => {
    for (const fn of ['email-unsubscribe', 'share-collection', 'share-post', 'share-recap', 'share-watches', 'share-wishlist']) expect(htmlFunctions).toContain(fn);
    // every file the typed list above names is reached this way too
    for (const [file] of PAGES) expect(pageFiles).toContain(file);
  });
  for (const file of pageFiles) {
    const src = pageSource(file);
    it(`${file}: no colour is typed anywhere in the file (constants, inline styles, SVG)`, () => {
      expect(src.match(COLOUR) || []).toEqual([]);
    });
    it(`${file}: inline style attributes read tokens`, () => {
      const typed = [...src.matchAll(/\sstyle=\\?"([^"]*)"/g)].map((m) => m[1])
        .filter((v) => /(?<![\w.-])\d*\.?\d+(?:px|rem|s)\b/.test(v.replace(/var\([^()]*\)/g, '').replace(/\$\{[^{}]*\}/g, '')));
      expect(typed).toEqual([]);
    });
  }
  it('the link-preview images take their palette from the token copy', () => {
    for (const f of ['share-collection/lib.ts', 'share-wishlist/lib.ts', 'share-recap/lib.ts']) {
      expect(read(`supabase/functions/${f}`)).toMatch(/\} = LIGHT_COLOURS;/);
    }
    const light = Object.fromEntries([...tokensFile.match(/TOKENS_LIGHT = `([^`]*)`/)[1].matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
    const values = JSON.parse(tokensFile.match(/LIGHT_COLOURS = (\{[^}]*\})/)[1]);
    expect(Object.keys(values).length).toBeGreaterThan(6);
    for (const [name, v] of Object.entries(values)) expect(`${name}: ${v}`).toBe(`${name}: ${light[name]}`);
  });
});
