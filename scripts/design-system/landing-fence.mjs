// The landing fence: is the sign-in screen (#auth-screen in index.html) the
// same in two copies of the site? Run by the `landing-fence` job of
// .github/workflows/test.yml on every pull request, from the BASE commit's
// checkout; the pull request's files are only ever read here as data.
//
//   node scripts/design-system/landing-fence.mjs <old-dir> <new-dir>
//
// Each directory holds the site's files at their repository paths (index.html,
// design-system.css, ...). Exit 0 when the screen is the same, 1 when it
// differs or cannot be compared (a missing file, no #auth-screen, a crash).
//
// What it compares, both sides rendered by Chromium at 390 x 844 with scripts
// OFF and every request answered from the directory (nothing from the network):
// - for every element of #auth-screen, in document order: its tag, id and
//   classes, and the computed value of each property in PROPS below (the
//   sizes `compare.sh landing` compares, plus colour, background colour,
//   opacity, visibility and display);
// - the markup of #auth-screen (its outerHTML): words, attributes, comments
//   and white space, so a reworded line or a changed link fails too.
// What it does NOT compare:
// - anything the page's JavaScript does at run time (scripts are off on both
//   sides: a change that only shows once a script runs is not seen);
// - pseudo-elements (::before / ::after) and their content, other computed
//   properties (borders, shadows, transforms, fonts' families), images' pixels;
// - three kinds of CSS by name, which a change could use to restyle the real
//   sign-in screen while the one compared here stays the same:
//   - CSS that applies only with scripting on (`@media (scripting: enabled)`;
//     with scripts off Chromium matches `scripting: none` instead);
//   - dark mode (`@media (prefers-color-scheme: dark)`; both sides render light);
//   - other widths (any `@media` width rule that does not match 390 px);
// - hover and focus states;
// - anything outside #auth-screen.
// So it fails on any edit inside #auth-screen, even a comment or a space: a
// landing change the owner asked for goes to main without the factory.
import { chromium } from 'playwright';
import { readFileSync } from 'fs';
import { join, normalize } from 'path';

const PROPS = ['font-size', 'font-weight', 'line-height', 'letter-spacing', 'padding-top', 'padding-right',
  'padding-bottom', 'padding-left', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'row-gap',
  'column-gap', 'border-top-left-radius', 'width', 'height', 'color', 'background-color', 'opacity',
  'visibility', 'display'];
const [oldDir, newDir] = process.argv.slice(2);
if (!oldDir || !newDir) {
  console.error('usage: node landing-fence.mjs <old-dir> <new-dir>');
  process.exit(2);
}

function serve(dir) {
  return route => {
    const url = new URL(route.request().url());
    let path = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname;
    path = normalize(decodeURIComponent(path));
    if (url.host !== 'ds.test' || path.includes('..')) return route.fulfill({ status: 404, body: '' });
    try {
      const type = path.endsWith('.css') ? 'text/css' : path.endsWith('.svg') ? 'image/svg+xml'
        : path.endsWith('.js') ? 'text/javascript' : 'text/html';
      return route.fulfill({ body: readFileSync(join(dir, path)), contentType: type });
    } catch {
      return route.fulfill({ status: 404, body: '' });
    }
  };
}

async function look(browser, dir) {
  readFileSync(join(dir, 'index.html'));          // a missing page is an error, not an empty screen
  const ctx = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.route('**', serve(dir));
  await page.goto('http://ds.test/');
  const seen = await page.evaluate(props => {
    const root = document.getElementById('auth-screen');
    if (!root) return null;
    const els = [root, ...root.querySelectorAll('*')].map(e => {
      const cs = getComputedStyle(e);
      const cls = typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).join('.') : '';
      return { t: e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + cls, v: props.map(k => cs.getPropertyValue(k)) };
    });
    return { els, html: root.outerHTML };
  }, PROPS);
  await ctx.close();
  if (!seen) throw new Error(`no #auth-screen in ${dir}/index.html`);
  return seen;
}

const browser = await chromium.launch();
let before, after;
try {
  before = await look(browser, oldDir);
  after = await look(browser, newDir);
} finally {
  await browser.close();
}

const found = [];
if (before.els.length !== after.els.length) found.push(`elements: ${before.els.length} -> ${after.els.length}`);
before.els.forEach((a, i) => {
  const b = after.els[i];
  if (!b) return;
  if (a.t !== b.t) found.push(`element ${i}: ${a.t.slice(0, 60)} -> ${b.t.slice(0, 60)}`);
  a.v.forEach((x, k) => { if (x !== b.v[k]) found.push(`${a.t.slice(0, 50)} ${PROPS[k]}: ${x} -> ${b.v[k]}`); });
});
const sameMarkup = before.html === after.html;
console.log(`landing elements: ${before.els.length}  style differences: ${found.length}  markup: ${sameMarkup ? 'unchanged' : 'CHANGED'}`);
for (const line of found.slice(0, 20)) console.log('  ' + line);
process.exit(found.length === 0 && sameMarkup ? 0 : 1);
