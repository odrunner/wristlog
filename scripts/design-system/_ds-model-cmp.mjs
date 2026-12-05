// The model (reference) page AND the brand page, old (git ref) vs working tree, in every place model-page.js
// draws them: inside the app (#page-model, #page-brand) and the public links (w/?m=…, b/<slug>/). Both themes,
// 390px. Mock data follows e2e/model-owners.mock.spec.js + e2e/brand-page.mock.spec.js so every section renders.
// (The pages are one scroll since 2026-11; the old three-tab loop waited for a #mp-panel that no longer exists.)
//   compare.sh model [ref]      -> per-view diff + before/after PNGs in $OUT
import { chromium } from '@playwright/test'; import { readFileSync, mkdirSync } from 'fs';
import { mockSupabase, injectSession, waitForAppBoot } from './helpers.js';
const OLD = process.argv[2], OUT = process.argv[3]; mkdirSync(OUT, { recursive: true });
const PROPS = ['display', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'text-transform', 'text-align', 'color', 'background-color',
  'border-top-color', 'border-bottom-color', 'border-top-width', 'border-bottom-width', 'border-top-left-radius', 'padding-top', 'padding-right',
  'padding-bottom', 'padding-left', 'margin-top', 'margin-bottom', 'row-gap', 'column-gap', 'align-items', 'justify-content', 'flex-grow', 'opacity',
  'position', 'top', 'bottom', 'cursor', 'font-family', 'flex-shrink', 'flex-basis', 'min-height', 'min-width', 'width', 'border-left-color', 'border-left-width', 'flex-direction'];
const norm = s => s.replace(/color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)/g, (_, r, g, b2, a) => `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b2 * 255)}, ${a ?? 1})`);

const MODEL_ID = 'aaaaaaaa-0000-0000-0000-000000000001';
const WATCH = { id: 'watch-001', user_id: 'test-user-id-000', brand: 'Rolex', name: 'Submariner', ref: '124060', color: '#c9a84c', model_id: MODEL_ID };
const MODEL_ROW = {
  id: MODEL_ID, brand: 'Rolex', name: 'Submariner', slug: 'rolex-submariner',
  specs: { type: 'Dive watch', size: '40–41mm' }, facts_key: 'rolex|submariner', hero_image: null,
  description: 'The archetypal dive watch.',
  history: 'Launched in 1953, it set the template for every diver since.',
  refs_by_era: [{ reference: '5513', years: '1962–1989', note: 'no-date' }, { reference: '124060', years: '2020–present', note: '41mm' }],
  calibers_by_era: [{ caliber: '1520', years: '1962–1989' }, { caliber: '3230', years: '2020–present' }],
};
const OWNERS = { total_owners: 4, era_min: '1968', era_max: '2021', visible: [] };
const FACTS = [{ fact: 'It once dove very deep indeed.', position: 0 }, { fact: 'Second fact about the bezel.', position: 1 }];
const STATS = {
  owners: 4, wishlisted: 2, wishlisted_by_me: false, top_ref: '124060',
  accuracy: { n_members: 4, n_sessions: 20, med: -2.9, members: [-6, -3, -2.8, 1.1] }, caliber: null,
  specs_agg: { caliber: { v: '3230', n: 3 } }, photos: [], shots: [], shots_total: 0, brand_models: 14,
  related: [{ id: 'aaaaaaaa-0000-0000-0000-000000000009', brand: 'Rolex', name: 'Submariner Date', slug: 'rolex-submariner-date', owners: 11 }],
  mine: [{ id: 'watch-001', brand: 'Rolex', name: 'Submariner', ref: '124060', caliber: '3230', last_rate: -1.2, last_amp: 280, last_at: '2026-11-30T10:00:00Z' }],
};
if (process.env.WISHED) STATS.wishlisted_by_me = true;          // shows the disabled '♥ On your wishlist' button
const BRAND = {
  brand: { id: 'cccccccc-0000-0000-0000-000000000001', brand: 'Rolex', slug: 'rolex', founded: '1905', country: 'Switzerland',
    description: 'A Swiss maker of tool watches.', history: 'Registered in 1905.\n\nMoved to Geneva in 1919.', translations: {} },
  hero: { image: null, credit: null, model: null }, owners: 40,
  accuracy: { n_members: 5, n_sessions: 30, med: 1.2, members: [-4, -1, 1.2, 2, 9] },
  models: [{ id: MODEL_ID, name: 'Submariner', slug: 'rolex-submariner', hero_image: null, has_page: true, owners: 9, med: 1.5, n_measured: 4 },
    ...Array.from({ length: 10 }, (_, i) => ({ id: `bbbbbbbb-0000-0000-0000-00000000001${i}`, name: `Line ${i + 1}`, slug: `rolex-line-${i + 1}`, hero_image: null, has_page: false, owners: 1, med: null, n_measured: 0 }))],
  shots: [], shots_total: 0, shots_shared: 0,
};
const json = (r, d) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(d) });
const VIEWS = { 'model-app': '#page-model', 'model-public': '#model-page-content', 'brand-app': '#page-brand', 'brand-public': '#brand-page-content' };

const b = await chromium.launch();
async function view(side, where, theme) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, baseURL: 'http://localhost:3000' });
  const page = await ctx.newPage(); const inApp = where.endsWith('-app'), root = VIEWS[where];
  if (inApp) await mockSupabase(page, { watches: [WATCH] });
  else await page.route('**/rest/v1/**', r => json(r, []));                  // registered first: routes match newest-first
  await page.route('**/rest/v1/watch_models*', r => json(r, MODEL_ROW));
  await page.route('**/rest/v1/rpc/model_owners*', r => json(r, OWNERS));
  await page.route('**/rest/v1/rpc/model_stats*', r => json(r, STATS));
  await page.route('**/rest/v1/watch_facts*', r => json(r, FACTS));
  await page.route('**/rest/v1/rpc/model_page*', r => json(r, { model: MODEL_ROW, owners: OWNERS, stats: STATS, teasers: FACTS.map(f => f.fact) }));
  await page.route('**/rest/v1/rpc/brand_page*', r => json(r, BRAND));
  if (side === 'old') {
    const old = f => readFileSync(OLD + '/' + f);
    await page.route(/localhost:3000\/(\?.*)?$/, r => r.fulfill({ body: old('index.html'), contentType: 'text/html' }));
    await page.route(/localhost:3000\/w\/(\?.*)?$/, r => r.fulfill({ body: old('w/index.html'), contentType: 'text/html' }));
    // The generated brand page inlines the renderer's CSS, so the old side needs the old snapshot too: the new one
    // with the old stylesheet reads tokens that stylesheet does not have (borders drew 0px wide, 2026-12-04).
    await page.route(/localhost:3000\/b\/rolex\/(\?.*)?$/, r => r.fulfill({ body: old('b/rolex/index.html'), contentType: 'text/html' }));
    await page.route('**/design-system.css*', r => r.fulfill({ body: old('design-system.css'), contentType: 'text/css' }));
    await page.route('**/model-page.js*', r => r.fulfill({ body: old('model-page.js'), contentType: 'text/javascript' }));
  }
  if (inApp) {
    await page.addInitScript(() => { try { localStorage.setItem('ff_watch_db', 'true'); } catch (e) {} });
    await injectSession(page); await page.goto('/'); await waitForAppBoot(page);
    await page.evaluate(id => openModelPage(id), MODEL_ID);
    await page.waitForSelector('#page-model h1.mp-title', { timeout: 15000 });
    if (where === 'brand-app') await page.locator('#page-model [data-mp=brand]').click();
  } else {
    await page.goto(where === 'model-public' ? '/w/?m=rolex-submariner' : '/b/rolex/');
  }
  await page.waitForSelector(root + ' h1.mp-title', { timeout: 15000 });
  await page.evaluate(t => document.documentElement.setAttribute('data-theme', t), theme);
  await page.addStyleTag({ content: '*{transition:none!important;animation:none!important}' });
  await page.waitForTimeout(400);
  const rows = (await page.evaluate(([props, root]) => [...document.querySelectorAll(root + ' *')].map(e => {
    const cs = getComputedStyle(e), r = e.getBoundingClientRect();
    return e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '')
      + '§' + props.map(k => cs.getPropertyValue(k)).join('|') + '§' + Math.round(r.width) + 'x' + Math.round(r.height);
  }), [PROPS, root])).map(norm);
  // pictures only (after the dump): hide what floats over the page and unpin the sticky action bar
  await page.addStyleTag({ content: '.toast,.badge-toast,nav{display:none!important} .mp-actions{position:static!important}' });
  const shot = inApp ? page.locator(root) : page;
  await shot.screenshot({ path: `${OUT}/${where}-${theme}-${side === 'old' ? 'before' : 'after'}.png`, ...(inApp ? {} : { fullPage: true }) });
  await ctx.close(); return rows;
}
let total = 0, diffs = 0;
for (const where of Object.keys(VIEWS)) for (const theme of ['light', 'dark']) {
  const [a, c] = [await view('old', where, theme), await view('new', where, theme)];
  if (!a.length) { console.log(`${where} ${theme}: NOTHING RENDERED`); diffs++; continue; }
  if (a.length !== c.length) { console.log(`${where} ${theme}: ELEMENT COUNT DIFFERS ${a.length} -> ${c.length}`); diffs++; continue; }
  const by = {}; let d = 0;
  a.forEach((v, i) => { const x = v.split('§'), y = c[i].split('§'); if (x[1] !== y[1] || x[2] !== y[2]) { d++;
    const xs = x[1].split('|'), ys = y[1].split('|'); xs.forEach((p, k) => { if (p !== ys[k]) (by[`${PROPS[k]}: ${p} => ${ys[k]}`] ||= new Set()).add(x[0]); });
    if (x[2] !== y[2]) (by[`box ${x[2]} => ${y[2]}`] ||= new Set()).add(x[0]); } });
  total += a.length; diffs += d;
  console.log(`${where.padEnd(13)} ${theme.padEnd(5)} ${String(a.length).padStart(4)} elements, ${d} differ`);
  for (const [k, s] of Object.entries(by).sort((p, q) => q[1].size - p[1].size).slice(0, +process.env.TOP || 12)) console.log(`    ${String(s.size).padStart(3)} ${k}  e.g. ${[...s].slice(0, 2).join(', ')}`);
}
console.log(`TOTAL ${total} elements; differing: ${diffs}`); await b.close(); process.exit(diffs ? 1 : 0);
